import { describe, expect, test } from 'bun:test';
import { connect } from 'node:http2';

import { loadTestStore } from '../test-support/test-store.ts';
import { startMiniAppServer } from './webapp.ts';

const callbacks = {
  getWatchlist: () => [],
  addWatch: () => Promise.resolve([]),
  removeWatch: () => Promise.resolve([]),
  runAuditAndReload: () => Promise.resolve(),
};

describe('Mini App Bun.serve HTTP/2 support', () => {
  test('http2: true serves requests over cleartext HTTP/2 prior knowledge while HTTP/1.1 still works', async () => {
    const store = await loadTestStore();
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: 'h2-secret',
      http2: true,
      getStore: () => store,
      ...callbacks,
    });
    const base = 'http://127.0.0.1:' + String(server.port);
    try {
      const client = connect(base);
      try {
        const body = await new Promise<{ status: number; text: string }>((resolve, reject) => {
          const req = client.request({ ':method': 'GET', ':path': '/manifest.webmanifest' });
          const chunks: Uint8Array[] = [];
          let status = 0;
          req.on('response', (headers) => {
            const raw = headers[':status'];
            status = typeof raw === 'number' ? raw : Number(raw ?? 0);
          });
          req.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          req.on('end', () => {
            const total = chunks.reduce((n, c) => n + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
              merged.set(chunk, offset);
              offset += chunk.byteLength;
            }
            resolve({ status, text: new TextDecoder().decode(merged) });
          });
          req.on('error', reject);
          req.end();
        });
        expect(body.status).toBe(200);
        const manifest = JSON.parse(body.text) as { name?: string };
        expect(typeof manifest).toBe('object');
      } finally {
        client.close();
      }

      // HTTP/1.1 fallback remains available for browsers and WebSocket upgrades.
      const fallback = await fetch(base + '/manifest.webmanifest');
      expect(fallback.status).toBe(200);
      const connections = await fetch(base + '/api/connections', {
        headers: { 'x-api-key': 'h2-secret' },
      });
      const payload = (await connections.json()) as { http2?: boolean };
      expect(payload.http2).toBe(true);
    } finally {
      await server.stop(true);
    }
  });
});
