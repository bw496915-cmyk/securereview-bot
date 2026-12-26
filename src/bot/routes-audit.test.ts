import { describe, expect, test as baseTest } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { createApiGuard } from './api-guard.ts';
import { buildMiniAppHtml } from './miniapp-html.ts';
import {
  buildAllowedWebSocketOrigins,
  createMiniAppFetchHandler,
  isAllowedWebSocketOrigin,
  resolveMiniAppTlsFromEnv,
  startMiniAppServer,
} from './webapp.ts';

interface LiveServerFixture {
  server: ReturnType<typeof startMiniAppServer>;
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
    const store = await loadMiniAppFixtureStore();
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
        server,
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

    const ready = await fetch(live.baseUrl + '/ready');
    expect(ready.status).toBe(200);
    expect(await ready.text()).toBe('Ready');
    expect(ready.headers.get('x-ready')).toBe('1');

    // In Bun 1.5, server.fetch() invokes the fallback fetch() handler directly, bypassing `routes`
    const readyViaServerFetch = await live.server.fetch(new Request(live.baseUrl + '/ready'));
    expect(readyViaServerFetch.status).toBe(404);

    const manifest = await fetch(live.baseUrl + '/manifest.webmanifest');
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get('content-type')).toContain('application/manifest+json');
    const manifestJson = (await manifest.json()) as {
      short_name: string;
      id: string;
      scope: string;
      icons: Array<{ src: string }>;
    };
    expect(manifestJson.short_name).toBe('Audit Bot');
    expect(manifestJson.id).toBe('/');
    expect(manifestJson.scope).toBe('/');
    expect(manifestJson.icons).toHaveLength(2);

    // Zero-alloc buffered static public branding paths (/logo.png, /brand/logo.png, /apple-touch-icon.png, /favicon.ico)
    for (const pngPath of ['/logo.png', '/brand/logo.png', '/apple-touch-icon.png']) {
      const res = await fetch(live.baseUrl + pngPath);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('cache-control')).toContain('public, max-age=86400');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('etag')).toBeTruthy();
      const bytes = new Uint8Array(await res.arrayBuffer());
      // PNG magic bytes: 89 50 4E 47
      expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }

    const ico = await fetch(live.baseUrl + '/favicon.ico');
    expect(ico.status).toBe(200);
    expect(ico.headers.get('content-type')).toBe('image/x-icon');
    expect(ico.headers.get('cache-control')).toContain('public, max-age=86400');
    expect(ico.headers.get('etag')).toBeTruthy();
    const icoBytes = new Uint8Array(await ico.arrayBuffer());
    // ICO header (00 00 01 00 01 00) followed at offset 22 by PNG magic
    expect(Array.from(icoBytes.slice(0, 6))).toEqual([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
    expect(Array.from(icoBytes.slice(22, 26))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // Mini App HTML resolves absolute og:image when PUBLIC_BASE_URL is configured, falling back to /logo.png locally
    const absHtml = buildMiniAppHtml({ publicBaseUrl: 'https://audit.example.com/subpath' });
    expect(absHtml).toContain(
      '<meta property="og:image" content="https://audit.example.com/logo.png">',
    );
    expect(absHtml).toContain(
      '<meta name="twitter:image" content="https://audit.example.com/logo.png">',
    );

    const localHtml = buildMiniAppHtml({ publicBaseUrl: '' });
    expect(localHtml).toContain('<link rel="shortcut icon" href="/favicon.ico">');
    expect(localHtml).toContain(
      '<link rel="apple-touch-icon" sizes="192x192" href="/apple-touch-icon.png">',
    );
    expect(localHtml).toContain('<meta property="og:image" content="/logo.png">');

    const appHtml = await (await fetch(live.baseUrl + '/')).text();
    expect(appHtml).toContain('<link rel="shortcut icon" href="/favicon.ico">');
    expect(appHtml).toContain(
      '<link rel="apple-touch-icon" sizes="192x192" href="/apple-touch-icon.png">',
    );
    expect(appHtml).toContain('property="og:image"');

    const statusHtml = await (await fetch(live.baseUrl + '/status')).text();
    expect(statusHtml).toContain('Securereview Live Status');
    expect(statusHtml).toContain('content="/logo.png"');
    expect(statusHtml).toContain('name="theme-color"');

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
    let captured: unknown;
    const guard = createApiGuard({
      apiKey: 'k',
      trustProxyHeader: 'cf-connecting-ip',
      maxRequests: 10,
      windowMs: 60_000,
      onError: (error) => {
        captured = error;
      },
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

    // Thrown handler errors return generic 500 JSON (no exception reflection, no unhandled rejection)
    const throwingRoute = guard.withApiGuard(() => {
      throw new Error('boom');
    });
    const errRes = await throwingRoute(
      req as unknown as Bun.BunRequest<'/api/test'>,
      fakeLoopbackServer,
    );
    expect(errRes.status).toBe(500);
    expect(((await errRes.json()) as { error: string }).error).toBe('Internal Server Error');
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).message).toBe('boom');
    // No wildcard CORS origin is emitted unless explicitly configured.
    expect(errRes.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('serves GET /api/data-inventory and GET /api/manager-tools/contract with API guard and 405 on POST', async ({
    live,
  }) => {
    const authHeaders = { 'x-api-key': live.apiKey };

    const invUnauth = await fetch(live.baseUrl + '/api/data-inventory');
    expect(invUnauth.status).toBe(401);

    const invPost = await fetch(live.baseUrl + '/api/data-inventory', {
      method: 'POST',
      headers: authHeaders,
    });
    expect(invPost.status).toBe(405);

    const invRes = await fetch(live.baseUrl + '/api/data-inventory?includeSessions=true', {
      headers: authHeaders,
    });
    expect(invRes.status).toBe(200);
    const invJson = (await invRes.json()) as {
      intake?: unknown[];
      reports?: { exists: boolean };
      freshness?: { coherent: boolean };
      sessions?: unknown[];
    };
    expect(Array.isArray(invJson.intake)).toBe(true);
    expect(typeof invJson.reports?.exists).toBe('boolean');
    expect(typeof invJson.freshness?.coherent).toBe('boolean');
    expect(Array.isArray(invJson.sessions)).toBe(true);

    const mtUnauth = await fetch(live.baseUrl + '/api/manager-tools/contract');
    expect(mtUnauth.status).toBe(401);

    const mtPost = await fetch(live.baseUrl + '/api/manager-tools/contract', {
      method: 'POST',
      headers: authHeaders,
    });
    expect(mtPost.status).toBe(405);

    const mtRes = await fetch(live.baseUrl + '/api/manager-tools/contract?topic=channels', {
      headers: authHeaders,
    });
    expect(mtRes.status).toBe(200);
    const mtJson = (await mtRes.json()) as {
      contractVersion?: number;
      version?: number;
      channels?: Array<{ domain: string; channel: string }>;
    };
    expect(mtJson.contractVersion ?? mtJson.version).toBe(1);
    expect(Array.isArray(mtJson.channels)).toBe(true);
    expect(mtJson.channels?.length).toBeGreaterThanOrEqual(2);
  });

  test('serves /brand/showcase and /architecture/module-map as native Bun file routes and exposes hub links on /status', async ({
    live,
  }) => {
    for (const docPath of ['/brand/showcase', '/architecture/module-map']) {
      const docRes = await fetch(live.baseUrl + docPath);
      expect(docRes.status).toBe(200);
      expect(docRes.headers.get('content-type')).toContain('text/html');
      expect(docRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(docRes.headers.get('content-security-policy')).toContain("default-src 'none'");
      const lastModified = docRes.headers.get('last-modified');
      expect(lastModified).toBeTruthy();

      const notModified = await fetch(live.baseUrl + docPath, {
        headers: { 'if-modified-since': lastModified! },
      });
      expect(notModified.status).toBe(304);

      const rangeRes = await fetch(live.baseUrl + docPath, {
        headers: { range: 'bytes=0-14' },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('content-range')).toMatch(/^bytes 0-14\/\d+$/);
      expect((await rangeRes.text()).length).toBe(15);

      const headRes = await fetch(live.baseUrl + docPath, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect((await headRes.text()).length).toBe(0);

      const postRes = await fetch(live.baseUrl + docPath, { method: 'POST' });
      expect(postRes.status).toBe(405);
    }

    for (const [assetPath, contentType] of [
      ['/brand/showcase.json', 'application/json'],
      ['/brand/showcase.png', 'image/png'],
      ['/brand/showcase.zip', 'application/zip'],
    ] as const) {
      const assetRes = await fetch(live.baseUrl + assetPath);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-type')).toContain(contentType);
    }

    const connRes = await fetch(live.baseUrl + '/api/connections', {
      headers: { 'x-api-key': live.apiKey },
    });
    expect(connRes.status).toBe(200);
    const connJson = (await connRes.json()) as {
      pendingRequests?: number;
      pendingWebSockets?: number;
      auditSubscribers?: number;
      development?: boolean;
      serverUrl?: string | null;
    };
    expect(typeof connJson.pendingRequests).toBe('number');
    expect(typeof connJson.pendingWebSockets).toBe('number');
    expect(typeof connJson.auditSubscribers).toBe('number');
    expect(typeof connJson.development).toBe('boolean');
    expect(connJson.serverUrl).toBe(live.baseUrl);

    const statusHtml = await (await fetch(live.baseUrl + '/status')).text();
    expect(statusHtml).toContain('id="server-telemetry-pills"');
    expect(statusHtml).toContain('href="/architecture/module-map"');
    expect(statusHtml).toContain('href="/reports/dossiers/index.html"');
    expect(statusHtml).toContain('href="/reports/gsbuilder-dossiers/index.html"');
    expect(statusHtml).toContain('href="/reports/fantasy402/index.html"');
  });

  test('resolveMiniAppTlsFromEnv loads TLS BunFiles only when both cert and key are set', () => {
    expect(resolveMiniAppTlsFromEnv({})).toBeUndefined();
    expect(resolveMiniAppTlsFromEnv({ MINIAPP_TLS_CERT: 'cert.pem' })).toBeUndefined();
    expect(resolveMiniAppTlsFromEnv({ MINIAPP_TLS_KEY: 'key.pem' })).toBeUndefined();

    const tls = resolveMiniAppTlsFromEnv({
      MINIAPP_TLS_CERT: 'cert.pem',
      MINIAPP_TLS_KEY: 'key.pem',
      MINIAPP_TLS_CA: 'ca.pem',
      MINIAPP_TLS_PASSPHRASE: 'secret',
    });
    expect(tls).toBeDefined();
    expect(tls?.passphrase).toBe('secret');
    expect((tls?.cert as Bun.BunFile).name).toBe('cert.pem');
    expect((tls?.key as Bun.BunFile).name).toBe('key.pem');
    expect((tls?.ca as Bun.BunFile).name).toBe('ca.pem');
  });

  test('isAllowedWebSocketOrigin blocks CSWSH cross-origin upgrades and allows configured origins', async ({
    live,
  }) => {
    const mkReq = (origin?: string) =>
      new Request('http://127.0.0.1:8787/ws', {
        headers: origin !== undefined ? { origin } : {},
      });

    expect(isAllowedWebSocketOrigin(mkReq(), {})).toBe(true);
    expect(isAllowedWebSocketOrigin(mkReq('http://127.0.0.1:8787'), {})).toBe(true);
    expect(isAllowedWebSocketOrigin(mkReq('null'), {})).toBe(false);
    expect(isAllowedWebSocketOrigin(mkReq('not-a-url'), {})).toBe(false);
    expect(isAllowedWebSocketOrigin(mkReq('https://evil.example'), {})).toBe(false);
    expect(
      isAllowedWebSocketOrigin(mkReq('https://evil.example'), { MINIAPP_ALLOWED_ORIGIN: '*' }),
    ).toBe(false);
    expect(
      isAllowedWebSocketOrigin(mkReq('https://app.example.com'), {
        MINIAPP_ALLOWED_ORIGIN: 'https://app.example.com/sub',
      }),
    ).toBe(true);
    expect(
      isAllowedWebSocketOrigin(mkReq('https://tma.example.com'), {
        MINIAPP_PUBLIC_URL: 'https://tma.example.com/miniapp',
      }),
    ).toBe(true);

    // Precomputed Set fast path (zero per-request Set allocation)
    const precomputed = buildAllowedWebSocketOrigins({
      MINIAPP_ALLOWED_ORIGIN: 'https://app.example.com/sub',
      MINIAPP_PUBLIC_URL: '*',
      TELEGRAM_MINIAPP_URL: 'https://tma.example.com/miniapp',
    });
    expect(precomputed.size).toBe(2);
    expect(precomputed.has('https://app.example.com')).toBe(true);
    expect(precomputed.has('https://tma.example.com')).toBe(true);
    expect(isAllowedWebSocketOrigin(mkReq('https://app.example.com'), precomputed)).toBe(true);
    expect(isAllowedWebSocketOrigin(mkReq('http://127.0.0.1:8787'), precomputed)).toBe(true);
    expect(isAllowedWebSocketOrigin(mkReq('https://evil.example'), precomputed)).toBe(false);

    const blocked = await fetch(live.baseUrl + `/ws?api_key=${live.apiKey}`, {
      headers: {
        origin: 'https://evil.example',
        upgrade: 'websocket',
        connection: 'Upgrade',
      },
    });
    expect(blocked.status).toBe(403);

    const sameOrigin = await fetch(live.baseUrl + `/ws?api_key=${live.apiKey}`, {
      headers: {
        origin: live.baseUrl,
        upgrade: 'websocket',
        connection: 'Upgrade',
      },
    });
    expect(sameOrigin.status).not.toBe(403);
    expect(sameOrigin.status).not.toBe(401);
  });

  test('upgrades /ws with typed WsClientData and streams native server telemetry on status', async ({
    live,
  }) => {
    const wsUrl = live.baseUrl.replace(/^http/, 'ws') + `/ws?api_key=${live.apiKey}`;
    const ws = new WebSocket(wsUrl);
    const messages: Array<Record<string, unknown>> = [];

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS telemetry timeout')), 3000);
        ws.addEventListener('error', () => {
          clearTimeout(timer);
          reject(new Error('WS error'));
        });
        ws.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          messages.push(msg);
          if (msg.type === 'connected') {
            ws.send(JSON.stringify({ type: 'status' }));
          } else if (msg.type === 'status') {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    } finally {
      ws.close();
    }

    const connected = messages.find((m) => m.type === 'connected');
    expect(connected).toBeDefined();
    expect(Number(connected?.clients)).toBeGreaterThanOrEqual(1);
    expect(Number(connected?.auditSubscribers)).toBeGreaterThanOrEqual(1);
    expect(typeof connected?.connectedAt).toBe('number');
    expect(Number(connected?.connectedAt)).toBeGreaterThan(0);

    const status = messages.find((m) => m.type === 'status');
    expect(status).toBeDefined();
    expect(Number(status?.clients)).toBeGreaterThanOrEqual(1);
    expect(Number(status?.auditSubscribers)).toBeGreaterThanOrEqual(1);
    expect(typeof status?.pendingRequests).toBe('number');
    expect(typeof status?.development).toBe('boolean');
    expect(status?.serverUrl).toBe(live.baseUrl);
    expect(typeof status?.connectedAt).toBe('number');
    expect(status?.connectedAt).toBe(connected?.connectedAt);
  });

  baseTest(
    'GET /api/manager-tools supports offline diagnose and forces dryRun on prune',
    async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), 'mt-webapp-guard-'));
      try {
        const sessionFile = join(tmpDir, 'mt-sessions.json');
        await Bun.write(
          sessionFile,
          JSON.stringify({
            gsbuilder: {
              domain: 'gsbuilder',
              origin: 'https://ppm.sportswidgets.pro',
              cookie: 'GSID=never-leak-cookie',
              updatedAt: '2026-12-24T01:00:00.000Z',
            },
          }),
        );
        const store = await loadMiniAppFixtureStore();
        const apiKey = 'test-key-manager-tools-guard';
        const handler = createMiniAppFetchHandler({
          getStore: () => store,
          getWatchlist: () => [],
          addWatch: () => Promise.resolve([]),
          removeWatch: () => Promise.resolve([]),
          runAuditAndReload: () => Promise.resolve(),
          apiKey,
          mcpEnv: {
            MANAGER_TOOLS_SESSION_FILE: sessionFile,
            GSBUILDER_MT_USERNAME: 'ppmuser',
            GSBUILDER_MT_PASSWORD: 'pw$#never-leak',
            AUDIT_TOOLS_LIVE_NETWORK: '1',
          },
          mcpFetch: (() =>
            Promise.resolve(new Response('', { status: 403 }))) as unknown as typeof fetch,
        });
        const authHeaders = { 'x-api-key': apiKey };

        const diagRes = await handler(
          new Request('http://localhost/api/manager-tools?action=diagnose&domain=gsbuilder', {
            headers: authHeaders,
          }),
        );
        expect(diagRes.status).toBe(200);
        const diagText = await diagRes.text();
        expect(diagText).not.toContain('pw$#never-leak');
        expect(diagText).not.toContain('never-leak-cookie');
        const diagJson = JSON.parse(diagText) as {
          action: string;
          envMetadata: Array<{ passwordLen: number }>;
        };
        expect(diagJson.action).toBe('diagnose');
        expect(diagJson.envMetadata[0]?.passwordLen).toBe(14);

        const blockRes = await handler(
          new Request('http://localhost/api/manager-tools?action=prune&dryRun=false', {
            headers: authHeaders,
          }),
        );
        expect(blockRes.status).toBe(405);
        expect(await Bun.file(sessionFile).json()).toHaveProperty('gsbuilder');

        const pruneRes = await handler(
          new Request('http://localhost/api/manager-tools?action=prune&domain=gsbuilder', {
            headers: authHeaders,
          }),
        );
        expect(pruneRes.status).toBe(200);
        const pruneJson = (await pruneRes.json()) as {
          dryRun: boolean;
          results: Array<{ domain: string; status: string }>;
        };
        expect(pruneJson.dryRun).toBe(true);
        expect(pruneJson.results).toMatchObject([{ domain: 'gsbuilder', status: 'would_prune' }]);
        expect(await Bun.file(sessionFile).json()).toHaveProperty('gsbuilder');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
  );
});
