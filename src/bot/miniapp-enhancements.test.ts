import { describe, expect, test } from 'bun:test';

import { loadMiniAppFixtureStore, loadTestStore } from '../test-support/test-store.ts';
import {
  buildLocalSessionCookie,
  createMiniAppFetchHandler,
  defineMiniAppServeOptions,
  normalizeBunServeIdleTimeout,
  readRequestCookie,
  resolveBunServePort,
  startMiniAppServer,
} from './webapp.ts';

const callbacks = {
  getWatchlist: () => [],
  addWatch: () => Promise.resolve([]),
  removeWatch: () => Promise.resolve([]),
  runAuditAndReload: () => Promise.resolve(),
};

describe('Bun.serve option normalization', () => {
  test('resolves port precedence, random port 0, and clamps idleTimeout', () => {
    expect(resolveBunServePort(undefined, {})).toBe(3000);
    expect(
      resolveBunServePort(undefined, { BUN_PORT: '4001', PORT: '4002', NODE_PORT: '4003' }),
    ).toBe(4001);
    expect(resolveBunServePort(undefined, { PORT: '4002', NODE_PORT: '4003' })).toBe(4002);
    expect(resolveBunServePort(undefined, { NODE_PORT: '4003' })).toBe(4003);
    expect(resolveBunServePort(0, { BUN_PORT: '4001' })).toBe(0);
    expect(resolveBunServePort(8080, { BUN_PORT: '4001' })).toBe(8080);
    expect(resolveBunServePort(undefined, { BUN_PORT: 'nope', PORT: '-1' })).toBe(3000);
    expect(normalizeBunServeIdleTimeout(undefined)).toBe(30);
    expect(normalizeBunServeIdleTimeout(0)).toBe(0);
    expect(normalizeBunServeIdleTimeout(30)).toBe(30);
    expect(normalizeBunServeIdleTimeout(999)).toBe(255);
    expect(normalizeBunServeIdleTimeout(-5)).toBe(0);
  });

  test('does not imply reusePort for production options (Bun 1.5 #50545)', () => {
    const base = defineMiniAppServeOptions({ port: 0, fetch: () => new Response('ok') });
    expect(base.reusePort).toBeUndefined();
    const explicit = defineMiniAppServeOptions({
      port: 0,
      reusePort: true,
      fetch: () => new Response('ok'),
    });
    expect(explicit.reusePort).toBe(true);
  });

  test('rejects incompatible Bun.serve unix/http2/http3 option combinations', async () => {
    const store = await loadTestStore();
    expect(() =>
      startMiniAppServer({
        allowUnauthenticated: true,
        getStore: () => store,
        ...callbacks,
        port: 0,
        unix: '/tmp/miniapp-test.sock',
        http2: true,
      }),
    ).toThrow('Unix domain sockets cannot be combined');
    expect(() =>
      startMiniAppServer({
        allowUnauthenticated: true,
        getStore: () => store,
        ...callbacks,
        port: 0,
        http3: true,
      }),
    ).toThrow('HTTP/3 requires tls options');
  });
});

describe('Mini App auth bootstrap, live UI and domain skew', () => {
  test('HTML ships auth gate/live UI and API accepts valid session cookies securely', async () => {
    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      apiKey: 'cookie-secret',
      getStore: () => store,
      ...callbacks,
    });
    const html = await (await handler(new Request('http://localhost/'))).text();
    expect(html).toContain('auth-gate');
    expect(html).toContain('live-pill');
    expect(html).toContain('new WebSocket');
    expect(html).toContain('renderFreshness');
    expect(html).toContain('Source coverage');
    expect(html).toContain('sourceCoverage');
    expect(html).toContain('groundingAccounting');
    expect(html).toContain('Determination (D)');
    expect(html).toContain('artifactCoherence');
    expect((await handler(new Request('http://localhost/api/summary'))).status).toBe(401);
    expect(
      (
        await handler(
          new Request('http://localhost/api/summary', {
            headers: { cookie: 'miniapp_session=wrong' },
          }),
        )
      ).status,
    ).toBe(401);
    const res = await handler(
      new Request('http://localhost/api/summary', {
        headers: { cookie: 'miniapp_session=cookie-secret' },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      domainSkew?: { expectedDomains: string[]; domains: unknown[] };
    };
    expect(body.domainSkew?.expectedDomains).toEqual([
      'gslive',
      'gsbuilder',
      'fantasy402',
      'customeraudit',
    ]);
    expect(Array.isArray(body.domainSkew?.domains)).toBe(true);
  });

  test('Bun.serve routes handle static manifest, SIMD-decoded :domain badge params, wildcard auth and fallback', async () => {
    const store = await loadTestStore();
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: 'route-secret',
      getStore: () => store,
      ...callbacks,
    });
    try {
      const base = 'http://127.0.0.1:' + String(server.port);
      const manifest = await fetch(base + '/manifest.webmanifest');
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get('content-type') ?? '').toContain('json');
      const manifestBody = (await manifest.json()) as { name?: string };
      expect(typeof manifestBody).toBe('object');

      const badge = await fetch(base + '/brand/domains/ppm.png');
      expect(badge.status).toBe(200);
      expect(badge.headers.get('content-type') ?? '').toContain('image/png');
      expect(badge.headers.get('etag')).toBeTruthy();
      expect((await fetch(base + '/brand/domains/not-a-domain')).status).toBe(404);

      // Wildcard /reports/* route must hit dispatch auth before file serving.
      expect((await fetch(base + '/reports/run_summary.json')).status).toBe(401);
      expect((await fetch(base + '/api/summary')).status).toBe(401);
      // Unmatched requests fall through to the fetch handler.
      expect((await fetch(base + '/does-not-exist')).status).toBe(404);
    } finally {
      await server.stop(true);
    }
  });

  test('Bun.serve method-map routes handle watchlist CRUD, decoded :id params, auth and 405s', async () => {
    const store = await loadTestStore();
    let watchlist: string[] = [];
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: 'watch-secret',
      getStore: () => store,
      getWatchlist: () => watchlist,
      addWatch: (id: string) => Promise.resolve((watchlist = [...new Set([...watchlist, id])])),
      removeWatch: (id: string) =>
        Promise.resolve((watchlist = watchlist.filter((entry) => entry !== id))),
      runAuditAndReload: () => Promise.resolve(),
    });
    try {
      const base = 'http://127.0.0.1:' + String(server.port);
      const auth = { 'x-api-key': 'watch-secret' };
      const jsonAuth = { ...auth, 'content-type': 'application/json' };

      expect((await fetch(base + '/api/watchlist')).status).toBe(401);
      const initial = await fetch(base + '/api/watchlist', { headers: auth });
      expect(initial.status).toBe(200);
      expect(await initial.json()).toEqual({ watchlist: [] });

      const added = await fetch(base + '/api/watchlist', {
        method: 'POST',
        headers: jsonAuth,
        body: JSON.stringify({ id: 'PLAYER 42' }),
      });
      expect(added.status).toBe(200);
      expect(await added.json()).toEqual({ watchlist: ['PLAYER 42'] });

      const listed = await fetch(base + '/api/watchlist', { headers: auth });
      expect(await listed.json()).toEqual({ watchlist: ['PLAYER 42'] });

      // Bun.serve decodes the :id parameter before dispatch; encoded spaces arrive as a space.
      const removed = await fetch(base + '/api/watchlist/PLAYER%2042', {
        method: 'DELETE',
        headers: auth,
      });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ watchlist: [] });

      const badPost = await fetch(base + '/api/watchlist', {
        method: 'POST',
        headers: jsonAuth,
        body: JSON.stringify({}),
      });
      expect(badPost.status).toBe(400);

      const noPut = await fetch(base + '/api/watchlist', { method: 'PUT', headers: auth });
      expect(noPut.status).toBe(405);
      expect(noPut.headers.get('allow')).toContain('GET, POST, OPTIONS');
      const noGet = await fetch(base + '/api/watchlist/PLAYER%2042', { headers: auth });
      expect(noGet.status).toBe(405);
      expect(noGet.headers.get('allow')).toContain('DELETE, OPTIONS');
    } finally {
      await server.stop(true);
    }
  });

  test('ServerWebSocket.subscriptions is reflected in connected, status and subscribe responses', async () => {
    const store = await loadTestStore();
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: 'ws-secret',
      getStore: () => store,
      ...callbacks,
    });
    try {
      const ws = new WebSocket('ws://127.0.0.1:' + String(server.port) + '/ws?api_key=ws-secret');
      const queue: Array<Record<string, unknown>> = [];
      let wake: (() => void) | null = null;
      ws.onmessage = (event) => {
        const parsed: unknown = JSON.parse(String(event.data));
        if (parsed && typeof parsed === 'object') {
          queue.push(parsed as Record<string, unknown>);
          wake?.();
          wake = null;
        }
      };
      const next = async (): Promise<Record<string, unknown>> => {
        if (queue.length === 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('WebSocket message timeout')), 2000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        return queue.shift()!;
      };
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('WebSocket connection failed'));
      });

      const connected = (await next()) as { type?: string; subscriptions?: string[] };
      expect(connected.type).toBe('connected');
      expect(connected.subscriptions).toContain('audit');

      ws.send(JSON.stringify({ type: 'status' }));
      const status = (await next()) as { type?: string; subscriptions?: string[] };
      expect(status.type).toBe('status');
      expect(status.subscriptions).toContain('audit');

      ws.send(JSON.stringify({ type: 'subscribe', channel: 'profiles' }));
      const subscribed = (await next()) as { type?: string; subscriptions?: string[] };
      expect(subscribed.type).toBe('subscribed');
      expect(subscribed.subscriptions).toContain('audit');
      expect(subscribed.subscriptions).toContain('profiles');

      ws.send(JSON.stringify({ type: 'unsubscribe', channel: 'profiles' }));
      const unsubscribed = (await next()) as { type?: string; subscriptions?: string[] };
      expect(unsubscribed.type).toBe('unsubscribed');
      expect(unsubscribed.subscriptions).toContain('audit');
      expect(unsubscribed.subscriptions).not.toContain('profiles');
      ws.close();
    } finally {
      await server.stop(true);
    }
  });

  test('loopback page load sets an HttpOnly SameSite cookie that authenticates API calls', async () => {
    const store = await loadTestStore();
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: 'loopback-secret',
      getStore: () => store,
      ...callbacks,
    });
    try {
      const base = 'http://127.0.0.1:' + String(server.port);
      const root = await fetch(base + '/');
      expect(root.status).toBe(200);
      const setCookie = root.headers.get('set-cookie') ?? '';
      expect(setCookie).toBe(
        'miniapp_session=loopback-secret; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict',
      );
      expect(setCookie).not.toContain('Secure');
      expect(setCookie).not.toContain('Domain=');
      expect(buildLocalSessionCookie('a;b=c d/e').toString()).toBe(
        'miniapp_session=a%3Bb%3Dc%20d%2Fe; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict',
      );
      expect(buildLocalSessionCookie('', 0).toString()).toBe(
        'miniapp_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict',
      );
      expect(readRequestCookie(null, 'miniapp_session')).toBe('');
      expect(readRequestCookie('', 'miniapp_session')).toBe('');
      expect(
        readRequestCookie(
          'foo=bar; ' + buildLocalSessionCookie('a;b=c d/e').toString().split(';')[0]!,
          'miniapp_session',
        ),
      ).toBe('a;b=c d/e');
      expect(readRequestCookie('miniapp_session=k+1=2&3', 'miniapp_session')).toBe('k+1=2&3');
      // Bun.CookieMap decodes malformed UTF-8 percent sequences lossily without throwing
      expect(readRequestCookie('miniapp_session=%E0%A4%A', 'miniapp_session')).toBe('\uFFFD%A');
      // Duplicate cookie names are rejected (fail closed) while preserving unrelated cookies
      expect(
        readRequestCookie(
          'miniapp_session=loopback-secret; other=1; miniapp_session=shadow',
          'miniapp_session',
        ),
      ).toBe('');
      expect(new Bun.CookieMap('a=1; a=2').size).toBe(2);
      const cookie = setCookie.split(';')[0]!;
      const proxied = await fetch(base + '/', { headers: { 'x-forwarded-for': '203.0.113.9' } });
      expect(proxied.headers.get('set-cookie')).toBeNull();
      expect((await fetch(base + '/api/summary')).status).toBe(401);
      expect(
        (
          await fetch(base + '/api/summary', {
            headers: { cookie: cookie + '; miniapp_session=shadow' },
          })
        ).status,
      ).toBe(401);
      expect((await fetch(base + '/api/summary', { headers: { cookie } })).status).toBe(200);
    } finally {
      await server.stop(true);
    }
  });

  test('direct loopback HTML report navigation bootstraps session while JSON and proxied requests stay guarded', async () => {
    const store = await loadMiniAppFixtureStore();
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: 'loopback-report-secret',
      getStore: () => store,
      ...callbacks,
    });
    try {
      const base = 'http://127.0.0.1:' + String(server.port);

      // A direct browser navigation to /reports/* must receive the local session cookie
      // and serve the report instead of returning JSON 401.
      const report = await fetch(base + '/reports/index.html', {
        headers: { accept: 'text/html,application/xhtml+xml' },
      });
      expect(report.status).toBe(200);
      expect(report.headers.get('content-type') ?? '').toContain('text/html');
      expect(report.headers.get('set-cookie') ?? '').toContain(
        'miniapp_session=loopback-report-secret',
      );
      expect(await report.text()).toContain('id="gsbuilder"');

      // Programmatic/JSON-style unauthenticated fetches remain denied.
      expect((await fetch(base + '/reports/run_summary.json')).status).toBe(401);

      // A proxied browser navigation must not receive the loopback cookie.
      const proxied = await fetch(base + '/reports/index.html', {
        headers: {
          accept: 'text/html',
          'x-forwarded-for': '203.0.113.9',
        },
      });
      expect(proxied.status).toBe(401);
      expect(proxied.headers.get('set-cookie')).toBeNull();

      // A direct browser navigation carrying stale duplicate cookies replaces them
      // and succeeds while preserving unrelated cookies.
      const withDupCookie = await fetch(base + '/reports/index.html', {
        headers: {
          accept: 'text/html',
          cookie: 'miniapp_session=wrong-1; other=keep; miniapp_session=wrong-2',
        },
      });
      expect(withDupCookie.status).toBe(200);
      expect(withDupCookie.headers.getSetCookie()).toEqual([
        'miniapp_session=loopback-report-secret; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict',
      ]);
    } finally {
      await server.stop(true);
    }
  });
});
