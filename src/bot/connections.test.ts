import { describe, expect, test } from 'bun:test';

import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { startMiniAppServer } from './webapp.ts';

function nextSocketMessage(
  socket: WebSocket,
  predicate: (payload: Record<string, unknown>) => boolean,
  timeoutMs = 4000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.removeEventListener('message', onMessage);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);
    const onMessage = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(String(event.data)) as Record<string, unknown>;
        if (!predicate(payload)) return;
        clearTimeout(timer);
        socket.removeEventListener('message', onMessage);
        resolve(payload);
      } catch {
        // Ignore malformed frames while waiting.
      }
    };
    socket.addEventListener('message', onMessage);
  });
}

describe('Mini App connection registry and live WebSocket stream', () => {
  test('exposes connection metadata and broadcasts audit reload events', async () => {
    const store = await loadMiniAppFixtureStore();
    let auditRuns = 0;
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: '',
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: () => Promise.resolve([]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => {
        auditRuns += 1;
        return Promise.resolve();
      },
    });
    try {
      const port = server.port;
      expect(port).toBeGreaterThan(0);
      const infoResponse = await fetch('http://127.0.0.1:' + port + '/api/connections');
      expect(infoResponse.status).toBe(200);
      const info = (await infoResponse.json()) as {
        ok: boolean;
        websocketPath: string;
        apiKeyRequired: boolean;
        localUrl: string;
        lanUrls: string[];
      };
      expect(info.ok).toBe(true);
      expect(info.websocketPath).toBe('/ws');
      expect(info.apiKeyRequired).toBe(false);
      expect(info.localUrl).toBe('http://127.0.0.1:' + port);
      expect(Array.isArray(info.lanUrls)).toBe(true);

      const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws');
      const connectedPromise = nextSocketMessage(socket, (payload) => payload.type === 'connected');
      await connectedPromise;
      const pongPromise = nextSocketMessage(socket, (payload) => payload.type === 'pong');
      socket.send(JSON.stringify({ type: 'ping' }));
      expect((await pongPromise).type).toBe('pong');

      const reloadPromise = nextSocketMessage(
        socket,
        (payload) => payload.type === 'audit_reloaded',
      );
      const refreshResponse = await fetch('http://127.0.0.1:' + port + '/api/runaudit', {
        method: 'POST',
      });
      expect(refreshResponse.status).toBe(200);
      expect(auditRuns).toBe(1);
      const reloadEvent = await reloadPromise;
      expect(reloadEvent.type).toBe('audit_reloaded');
      socket.close();
    } finally {
      await server.stop(true);
    }
  });

  test('dispatches static, SIMD-decoded :param, method-restricted, and wildcard routes via Bun.serve routes', async () => {
    const store = await loadMiniAppFixtureStore();
    let watched = ['TOWN111'];
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: '',
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => watched,
      addWatch: (id) => {
        watched = [...new Set([...watched, id])];
        return Promise.resolve(watched);
      },
      removeWatch: (id) => {
        watched = watched.filter((item) => item !== id);
        return Promise.resolve(watched);
      },
      runAuditAndReload: () => Promise.resolve(),
    });
    try {
      const base = 'http://127.0.0.1:' + String(server.port);

      // Zero-allocation static routes
      const manifestRes = await fetch(base + '/manifest.webmanifest');
      expect(manifestRes.status).toBe(200);
      const manifest = (await manifestRes.json()) as { short_name: string };
      expect(manifest.short_name).toBe('Audit Bot');

      const rootRes = await fetch(base + '/');
      expect(rootRes.status).toBe(200);
      expect(await rootRes.text()).toContain('Security &amp; Betting Integrity Mini App');

      // SIMD-decoded :param routes (percent-encoded valid ID + malformed % stays literal without 500)
      const encodedPlayerRes = await fetch(base + '/api/player/%54OWN111');
      expect(encodedPlayerRes.status).toBe(200);
      const playerBody = (await encodedPlayerRes.json()) as { playerId: string };
      expect(playerBody.playerId).toBe('TOWN111');

      const malformedRes = await fetch(base + '/api/player/100%ZZ');
      expect(malformedRes.status).toBe(404);

      const badgeRes = await fetch(base + '/brand/domains/gslive.png');
      expect(badgeRes.status).toBe(200);
      expect(badgeRes.headers.get('content-type')).toContain('image/png');

      // Watchlist POST + DELETE :id via native method routing
      const addRes = await fetch(base + '/api/watchlist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'TD114' }),
      });
      expect(addRes.status).toBe(200);
      expect(((await addRes.json()) as { watchlist: string[] }).watchlist).toContain('TD114');

      const delRes = await fetch(base + '/api/watchlist/%54D114', { method: 'DELETE' });
      expect(delRes.status).toBe(200);
      expect(((await delRes.json()) as { watchlist: string[] }).watchlist).not.toContain('TD114');

      // Native per-method 405 & CORS OPTIONS preflight
      const badMethodRes = await fetch(base + '/api/health', { method: 'POST' });
      expect(badMethodRes.status).toBe(405);

      const preflightRes = await fetch(base + '/api/player/TOWN111', { method: 'OPTIONS' });
      expect(preflightRes.status).toBe(204);
      expect(preflightRes.headers.get('access-control-allow-methods')).toContain('DELETE');

      // Wildcard /reports/* route serving mirrored gsbuilder-dossiers
      const linkageRes = await fetch(base + '/reports/gsbuilder-dossiers/index.html');
      expect(linkageRes.status).toBe(200);
      expect(await linkageRes.text()).toContain('gsBuilder (PPM) Matching-Play Lead/Lag');
    } finally {
      await server.stop(true);
    }
  });
});
