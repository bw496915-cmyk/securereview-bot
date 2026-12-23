import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { loadAuditBotStore } from './store.ts';
import { startMiniAppServer } from './webapp.ts';

const LATEST_DIR = join(process.cwd(), 'reports', 'audit', 'latest');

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
    const store = await loadAuditBotStore(LATEST_DIR);
    let auditRuns = 0;
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: '',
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

      const reloadPromise = nextSocketMessage(socket, (payload) => payload.type === 'audit_reloaded');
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
});
