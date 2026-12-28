import { describe, expect, test } from 'bun:test';

import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import {
  createApiGuard,
  createRateLimiter,
  encodeApiKeyBytes,
  extractHeaderApiKey,
  parseTrustedProxyHeader,
  verifyApiKey,
} from './api-guard.ts';
import {
  createMiniAppFetchHandler,
  resolveConfiguredCorsOrigin,
  startMiniAppServer,
} from './webapp.ts';

const baseCallbacks = {
  getWatchlist: () => [],
  addWatch: () => Promise.resolve([]),
  removeWatch: () => Promise.resolve([]),
  runAuditAndReload: () => Promise.resolve(),
};

describe('API guard (constant-time auth + bounded monotonic rate limiter)', () => {
  test('verifies API keys in constant time and parses headers cleanly', () => {
    const expected = encodeApiKeyBytes('super-secret-key-🔐');
    expect(verifyApiKey('super-secret-key-🔐', expected)).toBe(true);
    expect(verifyApiKey('super-secret-key-🔑', expected)).toBe(false);
    expect(verifyApiKey('short', expected)).toBe(false);
    expect(verifyApiKey('', expected)).toBe(false);
    expect(verifyApiKey(null, expected)).toBe(false);
    expect(verifyApiKey('anything', encodeApiKeyBytes(''))).toBe(false);

    expect(
      extractHeaderApiKey(
        new Request('http://localhost/api/health', { headers: { 'x-api-key': 'k1' } }),
      ),
    ).toBe('k1');
    expect(
      extractHeaderApiKey(
        new Request('http://localhost/api/health', {
          headers: { authorization: 'Bearer k2-bearer' },
        }),
      ),
    ).toBe('k2-bearer');
    expect(
      extractHeaderApiKey(
        new Request('http://localhost/api/health', { headers: { authorization: 'Basic abc' } }),
      ),
    ).toBeNull();

    expect(parseTrustedProxyHeader('CF-Connecting-IP')).toBe('cf-connecting-ip');
    expect(parseTrustedProxyHeader('x-forwarded-for')).toBe('x-forwarded-for');
    expect(parseTrustedProxyHeader('x-evil-header')).toBeUndefined();
  });

  test('enforces bounded monotonic rate limits and evicts oldest IP buckets under spray', () => {
    let clock = 10_000;
    const limiter = createRateLimiter(2, 5_000, 3, () => clock);

    expect(limiter.check('10.0.0.1')).toEqual({ allowed: true, remaining: 1, retryAfterSec: 0 });
    expect(limiter.check('10.0.0.1')).toEqual({ allowed: true, remaining: 0, retryAfterSec: 0 });
    const blocked = limiter.check('10.0.0.1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBe(5);

    // Advance monotonic clock past window -> bucket resets
    clock += 5_001;
    expect(limiter.check('10.0.0.1').allowed).toBe(true);

    // Bounded IP spray: maxTrackedIps = 3 evicts oldest entry
    limiter.check('10.0.0.2');
    limiter.check('10.0.0.3');
    expect(limiter.size()).toBe(3);
    limiter.check('10.0.0.4');
    expect(limiter.size()).toBe(3);
  });

  test('rate-limits before auth, accepts Bearer & X-API-Key, and respects opt-in proxy header', async () => {
    const store = await loadMiniAppFixtureStore();
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: 'guard-secret-123',
      rateLimit: { maxRequests: 3, windowMs: 60_000, maxTrackedIps: 100 },
      trustProxyHeader: 'cf-connecting-ip',
      getStore: () => store,
      ...baseCallbacks,
    });
    try {
      const base = 'http://127.0.0.1:' + String(server.port);

      // Static OPTIONS preflight returns 204 without consuming rate-limit quota
      for (let i = 0; i < 5; i += 1) {
        const pre = await fetch(base + '/api/health', {
          method: 'OPTIONS',
          headers: { 'cf-connecting-ip': '198.51.100.10' },
        });
        expect(pre.status).toBe(204);
      }

      // 1. Authorization: Bearer works on parameterized :id route
      const bearerRes = await fetch(base + '/api/player/TOWN111', {
        headers: {
          authorization: 'Bearer guard-secret-123',
          'cf-connecting-ip': '198.51.100.10',
        },
      });
      expect(bearerRes.status).toBe(200);
      expect(((await bearerRes.json()) as { playerId: string }).playerId).toBe('TOWN111');

      // 2 & 3. Failed guesses count against IP bucket and return 401
      const bad1 = await fetch(base + '/api/health', {
        headers: { 'x-api-key': 'wrong-1', 'cf-connecting-ip': '198.51.100.10' },
      });
      expect(bad1.status).toBe(401);
      const bad2 = await fetch(base + '/api/health', {
        headers: { 'x-api-key': 'wrong-2', 'cf-connecting-ip': '198.51.100.10' },
      });
      expect(bad2.status).toBe(401);

      // 4. Fourth request from same IP is rate-limited (429 + Retry-After) BEFORE auth
      const limited = await fetch(base + '/api/health', {
        headers: { 'x-api-key': 'guard-secret-123', 'cf-connecting-ip': '198.51.100.10' },
      });
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

      // Separate client IP via trusted proxy header is still allowed
      const otherIp = await fetch(base + '/api/health', {
        headers: { 'x-api-key': 'guard-secret-123', 'cf-connecting-ip': '198.51.100.99' },
      });
      expect(otherIp.status).toBe(200);
    } finally {
      await server.stop(true);
    }
  });
});

describe('fail-closed Mini App auth, CORS default and error hygiene', () => {
  test('missing API key denies guarded routes unless allowUnauthenticated is explicit', async () => {
    const store = await loadMiniAppFixtureStore();
    const handler = createMiniAppFetchHandler({ getStore: () => store, ...baseCallbacks });

    const denied = await handler(new Request('http://localhost/api/summary'));
    expect(denied.status).toBe(503);
    expect(denied.headers.get('cache-control')).toBe('no-store');
    expect(((await denied.json()) as { error: string }).error).toBe(
      'Mini App API key not configured',
    );
    expect((await handler(new Request('http://localhost/api/connections'))).status).toBe(503);
    // The static shell stays public so the Mini App can explain/supply a key.
    expect((await handler(new Request('http://localhost/'))).status).toBe(200);

    const optIn = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      ...baseCallbacks,
    });
    expect((await optIn(new Request('http://localhost/api/summary'))).status).toBe(200);
  });

  test('createApiGuard fails closed for an empty or whitespace key', async () => {
    const server = undefined as unknown as Bun.Server<undefined>;
    const req = new Request('http://localhost/api/test') as unknown as Bun.BunRequest<'/api/test'>;

    for (const apiKey of ['', '   ']) {
      const closed = createApiGuard({ apiKey, onError: () => {} });
      const denied = await closed.withApiGuard(() => new Response('ok'))(req, server);
      expect(denied.status).toBe(503);
      expect(((await denied.json()) as { error: string }).error).toBe(
        'Mini App API key not configured',
      );
    }

    const opened = createApiGuard({ apiKey: '', allowUnauthenticated: true });
    const allowed = await opened.withApiGuard(() => new Response('ok'))(req, server);
    expect(allowed.status).toBe(200);
  });

  test('CORS origin is only emitted when explicitly configured and errors are not reflected', async () => {
    expect(resolveConfiguredCorsOrigin(undefined)).toBeNull();
    expect(resolveConfiguredCorsOrigin('')).toBeNull();
    expect(resolveConfiguredCorsOrigin('*')).toBeNull();
    expect(resolveConfiguredCorsOrigin('not a url')).toBeNull();
    expect(resolveConfiguredCorsOrigin('https://app.example.com/path?x=1')).toBe(
      'https://app.example.com',
    );

    let captured: unknown;
    const guard = createApiGuard({
      apiKey: '',
      allowUnauthenticated: true,
      corsHeaders: { 'access-control-allow-origin': 'https://app.example.com' },
      onError: (error) => {
        captured = error;
      },
    });
    const server = undefined as unknown as Bun.Server<undefined>;
    const req = new Request('http://localhost/api/test') as unknown as Bun.BunRequest<'/api/test'>;
    const res = await guard.withApiGuard(() => {
      throw new Error('sensitive token=abc');
    })(req, server);
    expect(res.status).toBe(500);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(((await res.json()) as { error: string }).error).toBe('Internal Server Error');
    expect((captured as Error).message).toBe('sensitive token=abc');
  });

  test('canonicalizes forwarded client IPs, resists leftmost XFF spoofing, and ignores non-IP garbage', () => {
    const xffGuard = createApiGuard({
      apiKey: 'k',
      trustProxyHeader: 'x-forwarded-for',
    });
    const fakeLoopback = {
      requestIP: () => ({ address: '::ffff:127.0.0.1', family: 'IPv6', port: 50000 }),
    } as unknown as Bun.Server<undefined>;
    const fakeDirectPeer = {
      requestIP: () => ({ address: '::ffff:198.51.100.50', family: 'IPv6', port: 50001 }),
    } as unknown as Bun.Server<undefined>;

    // Attacker prepends spoofed leftmost IP -> rightmost proxy-appended IP wins
    expect(
      xffGuard.resolveClientIp(
        new Request('http://127.0.0.1/api/health', {
          headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.50' },
        }),
        fakeLoopback,
      ),
    ).toBe('198.51.100.50');

    // Non-IP garbage falls back to canonicalized peer IP
    expect(
      xffGuard.resolveClientIp(
        new Request('http://127.0.0.1/api/health', {
          headers: { 'x-forwarded-for': 'not-an-ip' },
        }),
        fakeLoopback,
      ),
    ).toBe('127.0.0.1');

    // Non-loopback peer cannot spoof XFF and IPv4-mapped peer unwraps to canonical IPv4
    expect(
      xffGuard.resolveClientIp(
        new Request('http://127.0.0.1/api/health', {
          headers: { 'x-forwarded-for': '203.0.113.9' },
        }),
        fakeDirectPeer,
      ),
    ).toBe('198.51.100.50');
  });
});
