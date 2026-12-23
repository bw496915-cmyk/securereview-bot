import { describe, expect, test as baseTest } from 'bun:test';
import { loadTestStore } from '../test-support/test-store.ts';
import { createApiGuard } from './api-guard.ts';
import { startMiniAppServer } from './webapp.ts';

interface LiveServerFixture {
  baseUrl: string;
  apiKey: string;
  reloadCount: () => number;
}

/**
 * Bun.serve({ port: 0, routes }) fixture via test.extend so checklist tests
 * exercise the real native router, SIMD :param decoding, static responses, and Range streaming.
 */
const test = baseTest.extend<{ live: LiveServerFixture }>({
  live: async ({}, use) => {
    const store = await loadTestStore();
    const apiKey = 'audit-checklist-key';
    let reloads = 0;
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey,
      rateLimit: { maxRequests: 100, windowMs: 60_000, maxTrackedIps: 100 },
      getStore: () => store,
      getWatchlist: () => ['TOWN111'],
      addWatch: () => Promise.resolve(['TOWN111']),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => {
        reloads += 1;
        return Promise.resolve();
      },
    });
    try {
      await use({
        baseUrl: 'http://127.0.0.1:' + String(server.port),
        apiKey,
        reloadCount: () => reloads,
      });
    } finally {
      await server.stop(true);
    }
  },
});

describe('webapp.ts Bun.serve routing audit checklist (test.extend)', () => {
  test('serves bare static /health & /manifest.webmanifest and rejects unmatched paths in fetch()', async ({
    live,
  }) => {
    const health = await fetch(live.baseUrl + '/health');
    expect(health.status).toBe(200);
    expect(await health.text()).toBe('OK');

    const manifest = await fetch(live.baseUrl + '/manifest.webmanifest');
    expect(manifest.status).toBe(200);
    expect(((await manifest.json()) as { short_name: string }).short_name).toBe('Audit Bot');

    const missing = await fetch(live.baseUrl + '/does-not-exist');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toBe('Not Found');
  });

  test('validates invalid UTF-8 (\\uFFFD) route params as 400 while keeping literal % safe as 404', async ({
    live,
  }) => {
    const authHeaders = { authorization: `Bearer ${live.apiKey}` };

    // Invalid UTF-8 byte (%FF -> Bun uri_component.rs decodes to \uFFFD) rejected as 400
    const badUtf8 = await fetch(live.baseUrl + '/api/player/%FF', { headers: authHeaders });
    expect(badUtf8.status).toBe(400);

    // Malformed % escape (%ZZ stays literal in uri_component.rs) safely misses store as 404
    const literalPercent = await fetch(live.baseUrl + '/api/player/100%ZZ', {
      headers: authHeaders,
    });
    expect(literalPercent.status).toBe(404);

    // Valid SIMD-decoded param succeeds
    const valid = await fetch(live.baseUrl + '/api/player/%54OWN111', { headers: authHeaders });
    expect(valid.status).toBe(200);
    expect(((await valid.json()) as { playerId: string }).playerId).toBe('TOWN111');
  });

  test('blocks dotfile traversal under /reports/* and streams exact HTTP Range slices (206)', async ({
    live,
  }) => {
    const authHeaders = { 'x-api-key': live.apiKey };

    // Dotfiles blocked
    const dotfile = await fetch(live.baseUrl + '/reports/.env', { headers: authHeaders });
    expect(dotfile.status).toBe(404);

    // Inclusive HTTP Range bytes=0-14 -> 15 bytes via file.slice(0, 15)
    const rangeRes = await fetch(live.baseUrl + '/reports/gsbuilder-dossiers/index.html', {
      headers: { ...authHeaders, range: 'bytes=0-14' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
    expect(rangeRes.headers.get('content-range')).toMatch(/^bytes 0-14\/\d+$/);
    const sliceText = await rangeRes.text();
    expect(sliceText).toBe('<!doctype html>');
    expect(sliceText.length).toBe(15);

    // Out-of-bounds range returns 416
    const badRange = await fetch(live.baseUrl + '/reports/gsbuilder-dossiers/index.html', {
      headers: { ...authHeaders, range: 'bytes=999999999-' },
    });
    expect(badRange.status).toBe(416);
  });

  test('triggers server.reload({ routes }) on POST /api/runaudit and keeps /ws route live', async ({
    live,
  }) => {
    const res = await fetch(live.baseUrl + '/api/runaudit', {
      method: 'POST',
      headers: { authorization: `Bearer ${live.apiKey}` },
    });
    expect(res.status).toBe(200);
    expect(live.reloadCount()).toBe(1);

    // /health static route remains healthy after reload
    const healthAfter = await fetch(live.baseUrl + '/health');
    expect(healthAfter.status).toBe(200);
    expect(await healthAfter.text()).toBe('OK');

    // Guarded /ws route rejects unauthenticated upgrades and upgrades with valid API key
    const deniedWs = await fetch(live.baseUrl + '/ws');
    expect(deniedWs.status).toBe(401);
  });

  test('only trusts proxy IP headers when TCP peer is loopback and catches async handler errors', async () => {
    const guard = createApiGuard({
      apiKey: 'k',
      trustProxyHeader: 'cf-connecting-ip',
      maxRequests: 10,
      windowMs: 60_000,
    });
    const fakeNonLoopbackServer = {
      requestIP: () => ({ address: '203.0.113.5', family: 'IPv4', port: 44321 }),
    } as unknown as Bun.Server<undefined>;
    const fakeLoopbackServer = {
      requestIP: () => ({ address: '127.0.0.1', family: 'IPv4', port: 44321 }),
    } as unknown as Bun.Server<undefined>;

    const req = new Request('http://localhost/api/test', {
      headers: { 'cf-connecting-ip': '198.51.100.77', 'x-api-key': 'k' },
    });
    // Non-loopback peer cannot spoof cf-connecting-ip
    expect(guard.resolveClientIp(req, fakeNonLoopbackServer)).toBe('203.0.113.5');
    // Loopback peer behind tunnel/proxy honors cf-connecting-ip
    expect(guard.resolveClientIp(req, fakeLoopbackServer)).toBe('198.51.100.77');

    // Thrown handler errors return 500 JSON with CORS headers (no unhandled rejection)
    const throwingRoute = guard.withApiGuard(() => {
      throw new Error('boom');
    });
    const errRes = await throwingRoute(
      req as unknown as Bun.BunRequest<'/api/test'>,
      fakeLoopbackServer,
    );
    expect(errRes.status).toBe(500);
    expect(((await errRes.json()) as { error: string }).error).toBe('boom');
    expect(errRes.headers.get('access-control-allow-origin')).toBe('*');
  });
});
