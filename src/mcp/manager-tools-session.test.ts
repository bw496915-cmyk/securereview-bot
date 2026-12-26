import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readTlsServerName } from '../core/remote-url.ts';
import {
  checkManagerToolsSession,
  clearStoredManagerToolsSession,
  ensureManagerToolsSession,
  fetchManagerToolsJson,
  getManagerToolsAuthStatus,
  getManagerToolsAuthStatusAsync,
  inspectManagerToolsEnvMetadata,
  probeManagerToolsSession,
  pruneManagerToolsSessions,
  readStoredManagerToolsSession,
  signInManagerTools,
} from './manager-tools-session.ts';

const tempDirs: string[] = [];

async function makeTempSessionFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mt-session-test-'));
  tempDirs.push(dir);
  return join(dir, 'mt-sessions.json');
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function asFetch(
  impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(impl, { preconnect: () => undefined });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('manager-tools automated sign-in & session management', () => {
  test('signInManagerTools persists GSID cookie and ganchrowSessionId without ever storing password', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'staff-user',
      GSLIVE_MT_PASSWORD: 'super-secret-password-123',
    };
    const calls: Array<{ url: string; method: string }> = [];
    const fakeFetch = asFetch((input, init) => {
      calls.push({ url: urlOf(input), method: init?.method ?? 'GET' });
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'GSID=sess-abc; Path=/; HttpOnly; Secure');
      return Promise.resolve(
        new Response(
          JSON.stringify({ e: 0, r: { ganchrowSessionId: 'sess-abc', flavor: 'live' } }),
          {
            status: 200,
            headers,
          },
        ),
      );
    });

    const result = await signInManagerTools('gslive', { env, fetch: fakeFetch });
    expect(result.ok).toBe(true);
    expect(result.hasCookie).toBe(true);
    expect(result.hasSessionId).toBe(true);
    expect(result.flavor).toBe('live');
    expect(calls[0]).toEqual({
      url: 'https://plive.sportswidgets.pro/api/v3/manager-tools/signin/',
      method: 'POST',
    });

    const rawFile = await readFile(sessionFile, 'utf8');
    expect(rawFile).not.toContain('super-secret-password-123');
    expect(rawFile).toContain('GSID=sess-abc');

    const status = await getManagerToolsAuthStatusAsync('gslive', env);
    expect(status.status).toBe('ready');
    expect(status.authMode).toBe('cookie');
    expect(status.hasCredentials).toBe(true);
    expect(status.hasStoredSession).toBe(true);

    await clearStoredManagerToolsSession('gslive', env);
    expect(await readStoredManagerToolsSession('gslive', env)).toBeNull();
  });

  test('fetchManagerToolsJson auto-refreshes once on 401 and retries request with new cookie', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'staff-user',
      GSLIVE_MT_PASSWORD: 'pw',
      GSLIVE_MT_COOKIE: '',
    };
    let getCount = 0;
    let signInCount = 0;
    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/api/v3/manager-tools/signin/')) {
        signInCount += 1;
        const headers = new Headers({ 'content-type': 'application/json' });
        headers.append('set-cookie', 'GSID=fresh-cookie; Path=/; HttpOnly');
        return Promise.resolve(
          new Response(JSON.stringify({ e: 0, r: { ganchrowSessionId: 'fresh-cookie' } }), {
            status: 200,
            headers,
          }),
        );
      }
      getCount += 1;
      const cookieHeader = new Headers(init?.headers).get('cookie');
      if (cookieHeader === 'GSID=fresh-cookie') {
        return Promise.resolve(
          new Response(JSON.stringify([{ id: '118', allow: '1' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ e: 1, d: 'Unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });

    const ensured = await ensureManagerToolsSession('gslive', { env, fetch: fakeFetch });
    expect(ensured.ok).toBe(true);
    expect(ensured.refreshed).toBe(true);
    expect(ensured.headers?.cookie).toBe('GSID=fresh-cookie');
    expect(signInCount).toBe(1);
    expect(getCount).toBe(1);
  });

  test('fetchManagerToolsJson prefers freshly refreshed stored session over stale env cookie', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=stale-env-cookie',
      GSLIVE_MT_USERNAME: 'staff-user',
      GSLIVE_MT_PASSWORD: 'pw',
    };
    const seenCookies: string[] = [];
    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/api/v3/manager-tools/signin/')) {
        const headers = new Headers({ 'content-type': 'application/json' });
        headers.append('set-cookie', 'GSID=fresh-after-401; Path=/; HttpOnly');
        return Promise.resolve(
          new Response(JSON.stringify({ e: 0, r: { ganchrowSessionId: 'fresh-after-401' } }), {
            status: 200,
            headers,
          }),
        );
      }
      const cookie = new Headers(init?.headers).get('cookie') ?? '';
      seenCookies.push(cookie);
      if (cookie === 'GSID=fresh-after-401') {
        return Promise.resolve(
          new Response(JSON.stringify([{ id: '118', allow: '1' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ e: 1, d: 'Expired' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });

    const res = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(res.ok).toBe(true);
    expect(res.refreshed).toBe(true);
    expect(seenCookies).toEqual(['GSID=stale-env-cookie', 'GSID=fresh-after-401']);
  });

  test('fetchManagerToolsJson separates HTTP 403 RBAC from 401 expiry without retrying sign-in', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'agent-user',
      GSLIVE_MT_PASSWORD: 'pw',
      GSLIVE_MT_COOKIE: 'GSID=valid-agent-session',
    };
    let signInCount = 0;
    const fakeFetch = asFetch((input) => {
      if (urlOf(input).endsWith('/api/v3/manager-tools/signin/')) {
        signInCount += 1;
        return Promise.resolve(new Response('{}', { status: 200 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ e: 1, r: [], d: 'This report is not available for agent accounts' }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    const res = await fetchManagerToolsJson('gslive', '/manager-tools/reports/systemPlayers/', {
      env,
      fetch: fakeFetch,
    });
    expect(res.ok).toBe(false);
    expect(res.authExpired).toBe(false);
    expect(res.permissionDenied).toBe(true);
    expect(res.httpStatus).toBe(403);
    expect(res.error).toBe('This report is not available for agent accounts');
    expect(signInCount).toBe(0);
  });

  test('fetchManagerToolsJson fails closed on HTTP 429 HTML without retrying or refreshing sign-in', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'agent-user',
      GSLIVE_MT_PASSWORD: 'pw',
      GSLIVE_MT_COOKIE: 'GSID=valid-agent-session',
    };
    let fetchCount = 0;
    const fakeFetch = asFetch(() => {
      fetchCount += 1;
      return Promise.resolve(
        new Response('<!DOCTYPE html><html><body>Too Many Requests</body></html>', {
          status: 429,
          headers: { 'content-type': 'text/html', 'retry-after': '120' },
        }),
      );
    });

    const res = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(res.ok).toBe(false);
    expect(res.authExpired).toBe(false);
    expect(res.permissionDenied).toBe(false);
    expect(res.httpStatus).toBe(429);
    expect(res.error).toContain('Retry-After: 120');
    expect(res.error).toContain('without retry or sign-in refresh');
    expect(fetchCount).toBe(1);
  });

  test('probeManagerToolsSession detects HTML login pages as unauthenticated', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=expired',
    };
    const fakeFetch = asFetch(() =>
      Promise.resolve(
        new Response('<!doctype html><html><body>Login</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    );

    const probe = await probeManagerToolsSession('gslive', { env, fetch: fakeFetch });
    expect(probe.authenticated).toBe(false);
    expect(probe.detail).toContain('HTML login page');
  });

  test('concurrent signInManagerTools calls deduplicate into a single HTTP POST', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'staff-user',
      GSLIVE_MT_PASSWORD: 'pw',
    };
    let signInCount = 0;
    const fakeFetch = asFetch(async () => {
      signInCount += 1;
      await Bun.sleep(20);
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'GSID=shared-sess; Path=/; HttpOnly');
      return new Response(JSON.stringify({ e: 0, r: { ganchrowSessionId: 'shared-sess' } }), {
        status: 200,
        headers,
      });
    });

    const [a, b] = await Promise.all([
      signInManagerTools('gslive', { env, fetch: fakeFetch }),
      signInManagerTools('gslive', { env, fetch: fakeFetch }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(signInCount).toBe(1);
  });

  test('captures and rotates x-gsid, x-gs-session, and x-pfeed headers on gsBuilder (ppm)', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSBUILDER_MT_USERNAME: 'staff-user',
      GSBUILDER_MT_PASSWORD: 'pw',
    };
    const seenHeaders: Array<{
      gsid: string | null;
      gsSession: string | null;
      pfeed: string | null;
    }> = [];
    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/api/v3/manager-tools/signin/')) {
        const headers = new Headers({
          'content-type': 'application/json',
          'x-gsid': 'gsid-1',
          'x-gs-session': 'roll-1',
          'x-pfeed': 'pfeed-v2',
        });
        return Promise.resolve(
          new Response(JSON.stringify({ e: 0, r: { flavor: 'prematch' } }), {
            status: 200,
            headers,
          }),
        );
      }
      const reqHeaders = new Headers(init?.headers);
      seenHeaders.push({
        gsid: reqHeaders.get('x-gsid'),
        gsSession: reqHeaders.get('x-gs-session'),
        pfeed: reqHeaders.get('x-pfeed'),
      });
      const outHeaders = new Headers({
        'content-type': 'application/json',
        'x-gs-session': seenHeaders.length === 1 ? 'roll-2' : 'roll-3',
      });
      return Promise.resolve(
        new Response(JSON.stringify([{ id: '118', name: 'Buckeye 2', allow: '1', test: '0' }]), {
          status: 200,
          headers: outHeaders,
        }),
      );
    });

    const login = await signInManagerTools('gsbuilder', { env, fetch: fakeFetch });
    expect(login.ok).toBe(true);
    expect(login.flavor).toBe('prematch');

    const r1 = await fetchManagerToolsJson('gsbuilder', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(r1.ok).toBe(true);
    const r2 = await fetchManagerToolsJson('gsbuilder', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(r2.ok).toBe(true);

    expect(seenHeaders).toEqual([
      { gsid: null, gsSession: 'roll-1', pfeed: 'pfeed-v2' },
      { gsid: null, gsSession: 'roll-2', pfeed: 'pfeed-v2' },
    ]);
    const stored = await readStoredManagerToolsSession('gsbuilder', env);
    expect(stored?.gsSession).toBe('roll-3');
    expect(stored?.pfeed).toBe('pfeed-v2');
  });

  test('accepts JSON payloads labeled text/html by PHP and rejects empty 200 signin bodies', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=valid-php-session',
    };
    const jsonAsHtmlFetch = asFetch(() =>
      Promise.resolve(
        new Response('[{"id":"118","name":"Buckeye 2","allow":"1"}]', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        }),
      ),
    );
    const probe = await probeManagerToolsSession('gslive', { env, fetch: jsonAsHtmlFetch });
    expect(probe.authenticated).toBe(true);
    expect(probe.partnerCount).toBe(1);

    const emptySigninEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSBUILDER_MT_USERNAME: 'u',
      GSBUILDER_MT_PASSWORD: 'p',
    };
    const emptySigninFetch = asFetch(() => {
      const headers = new Headers({ 'content-type': 'text/html; charset=UTF-8' });
      headers.append('set-cookie', 'GSID=anon-empty; Path=/');
      return Promise.resolve(new Response('', { status: 200, headers }));
    });
    const login = await signInManagerTools('gsbuilder', {
      env: emptySigninEnv,
      fetch: emptySigninFetch,
    });
    expect(login.ok).toBe(false);
    expect(login.error).toContain('empty or non-JSON');
  });

  test('parses live top-level FLAVOR, tickerUrl, agentName role and does not echo x-gsid with cookie', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'agent-u',
      GSLIVE_MT_PASSWORD: 'p',
    };
    let sawXgsidWithCookie = false;
    const fakeFetch = asFetch((input, init) => {
      if (urlOf(input).endsWith('/api/v3/manager-tools/signin/')) {
        const headers = new Headers({
          'content-type': 'text/html; charset=UTF-8',
          'x-gsid': 'should-not-echo',
        });
        headers.append('set-cookie', 'GSID=live-cookie; Path=/; HttpOnly');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ganchrowSessionId: 'gsid-val',
              FLAVOR: 'live',
              tickerUrl: 'https://ganchrow.com/live-wager-server',
              agentName: 'AGENT_1',
            }),
            { status: 200, headers },
          ),
        );
      }
      const reqHeaders = new Headers(init?.headers);
      if (reqHeaders.get('cookie') && reqHeaders.get('x-gsid')) sawXgsidWithCookie = true;
      return Promise.resolve(
        new Response('[{"id":"118","name":"Buckeye 2","allow":"1"}]', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        }),
      );
    });
    const login = await signInManagerTools('gslive', { env, fetch: fakeFetch });
    expect(login.ok).toBe(true);
    expect(login.flavor).toBe('live');
    expect(login.accountRole).toBe('agent');
    expect(login.tickerUrl).toBe('https://ganchrow.com/live-wager-server');
    const res = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(res.ok).toBe(true);
    expect(sawXgsidWithCookie).toBe(false);
  });

  test('falls back x-gs-session to ganchrowSessionId matching JsModules requestor', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'u',
      GSLIVE_MT_PASSWORD: 'p',
    };
    const sentGsSessions: Array<string | null> = [];
    const fakeFetch = asFetch((input, init) => {
      if (urlOf(input).endsWith('/api/v3/manager-tools/signin/')) {
        const headers = new Headers({ 'content-type': 'text/html; charset=UTF-8' });
        headers.append('set-cookie', 'GSID=cookie-1; Path=/; HttpOnly');
        return Promise.resolve(
          new Response(JSON.stringify({ ganchrowSessionId: 'gs-sess-from-json', FLAVOR: 'live' }), {
            status: 200,
            headers,
          }),
        );
      }
      sentGsSessions.push(new Headers(init?.headers).get('x-gs-session'));
      return Promise.resolve(
        new Response('[{"id":"118"}]', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        }),
      );
    });

    const login = await signInManagerTools('gslive', { env, fetch: fakeFetch });
    expect(login.ok).toBe(true);
    const res = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(res.ok).toBe(true);
    expect(sentGsSessions).toEqual(['gs-sess-from-json']);
  });

  test('checkManagerToolsSession posts { checkSession: true } and handles valid & empty 200', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=existing-cookie',
    };
    let sawBody: unknown = null;
    const validFetch = asFetch(async (_input, init) => {
      sawBody = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      await Promise.resolve();
      return new Response(
        JSON.stringify({
          ganchrowSessionId: 'checked-sess',
          FLAVOR: 'live',
          tickerUrl: 'https://ganchrow.com/live-wager-server',
        }),
        { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } },
      );
    });
    const ok = await checkManagerToolsSession('gslive', { env, fetch: validFetch });
    expect(sawBody).toEqual({ checkSession: true });
    expect(ok.authenticated).toBe(true);
    expect(ok.flavor).toBe('live');
    expect(ok.accountRole).toBe('staff');
    expect(ok.hasSessionId).toBe(true);
    const stored = await readStoredManagerToolsSession('gslive', env);
    expect(stored?.gsSession).toBe('checked-sess');

    const emptyFetch = asFetch(() =>
      Promise.resolve(
        new Response('', { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } }),
      ),
    );
    const expired = await checkManagerToolsSession('gslive', { env, fetch: emptyFetch });
    expect(expired.authenticated).toBe(false);
    expect(expired.error).toContain('empty body');
  });

  test('persists session contract fields (nested permissions, partner, lineSetObfuscated, marketsFilterBySport) and summarizes them', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'contract-user',
      GSLIVE_MT_PASSWORD: 'pw',
    };
    const permissions = {
      users: { 'find-user': true, 'user-groups': 1 },
      reports: { 'summary-report': '1' },
    };
    const fakeFetch = asFetch(() => {
      const headers = new Headers({ 'content-type': 'text/html; charset=UTF-8' });
      headers.append('set-cookie', 'GSID=cookie-contract; Path=/; HttpOnly');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ganchrowSessionId: 'gsid-contract',
            FLAVOR: 'live',
            partner: '118',
            permissions,
            lineSetObfuscated: 'obf-token',
            marketsFilterBySport: { '1': ['5', '6'] },
          }),
          { status: 200, headers },
        ),
      );
    });
    const login = await signInManagerTools('gslive', { env, fetch: fakeFetch });
    expect(login.ok).toBe(true);

    const stored = await readStoredManagerToolsSession('gslive', env);
    expect(stored?.partner).toBe('118');
    expect(stored?.permissions).toEqual(permissions);
    expect(stored?.lineSetObfuscated).toBe('obf-token');
    expect(stored?.marketsFilterBySport).toEqual({ '1': ['5', '6'] });

    const status = await getManagerToolsAuthStatusAsync('gslive', env);
    expect(status.channel).toBe('LinePros Live');
    expect(status.partner).toBe('118');
    expect(status.hasPermissions).toBe(true);
    expect(status.permissionCount).toBe(3);
    expect(status.hasLineSetObfuscated).toBe(true);
    expect(status.marketsFilterBySportSports).toBe(1);

    const { queryManagerToolsSession } = await import('../audit/audit-tools.ts');
    const permissionsResult = await queryManagerToolsSession(
      {} as never,
      {
        action: 'permissions',
        domain: 'plive',
        permissionKey: 'users/find-user',
        permissionKeys: ['events/last-bets'],
      },
      { mcpEnv: env },
    );
    const results = permissionsResult.results as Array<{
      domain: string;
      channel: string;
      evaluation: { allowed: boolean };
      evaluations: Array<{ key: string; allowed: boolean }>;
      featureAccess: Record<string, boolean>;
      allowedKeys: string[];
    }>;
    expect(results[0]).toMatchObject({ domain: 'gslive', channel: 'LinePros Live' });
    expect(results[0]?.evaluation.allowed).toBe(true);
    expect(results[0]?.evaluations.find((entry) => entry.key === 'users/find-user')?.allowed).toBe(
      true,
    );
    expect(results[0]?.evaluations.find((entry) => entry.key === 'events/last-bets')?.allowed).toBe(
      false,
    );
    expect(results[0]?.featureAccess.find_player).toBe(true);
    expect(results[0]?.featureAccess.live_events).toBe(false);
    expect(results[0]?.allowedKeys).toContain('users/find-user');
    expect(results[0]?.allowedKeys).not.toContain('users/missing');
  });

  test('fetchManagerToolsJson supports POST JSON body with auth refresh and preserves 403 separation', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=stale-post-cookie',
      GSLIVE_MT_USERNAME: 'post-user',
      GSLIVE_MT_PASSWORD: 'pw',
    };
    const seen: Array<{
      method: string;
      contentType: string | null;
      body: unknown;
      cookie: string | null;
    }> = [];
    let ajaxCalls = 0;
    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/api/v3/manager-tools/signin/')) {
        const headers = new Headers({ 'content-type': 'text/html; charset=UTF-8' });
        headers.append('set-cookie', 'GSID=fresh-post-cookie; Path=/; HttpOnly');
        return Promise.resolve(
          new Response(JSON.stringify({ ganchrowSessionId: 'gs-post-1', FLAVOR: 'live' }), {
            status: 200,
            headers,
          }),
        );
      }
      const reqHeaders = new Headers(init?.headers);
      const parsedBody =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      seen.push({
        method: init?.method ?? 'GET',
        contentType: reqHeaders.get('content-type'),
        body: parsedBody,
        cookie: reqHeaders.get('cookie'),
      });
      ajaxCalls += 1;
      if (ajaxCalls === 1) {
        return Promise.resolve(new Response('Unauthorized', { status: 401 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ r: { bets: [{ id: 'B1' }] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });

    const payload = { action: 'getBetReport', partnerIds: [118], from: 100, to: 200 };
    const res = await fetchManagerToolsJson('gslive', '/manager-tools/ajax.php', {
      env,
      fetch: fakeFetch,
      method: 'POST',
      body: payload,
    });
    expect(res.ok).toBe(true);
    expect(res.refreshed).toBe(true);
    expect(res.data).toEqual({ r: { bets: [{ id: 'B1' }] } });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual({
      method: 'POST',
      contentType: 'application/json',
      body: payload,
      cookie: 'GSID=stale-post-cookie',
    });
    expect(seen[1]).toEqual({
      method: 'POST',
      contentType: 'application/json',
      body: payload,
      cookie: 'GSID=fresh-post-cookie',
    });

    const forbiddenFetch = asFetch(() =>
      Promise.resolve(
        new Response(JSON.stringify({ e: 1, r: [], d: 'Denied' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const denied = await fetchManagerToolsJson('gslive', '/manager-tools/ajax.php', {
      env,
      fetch: forbiddenFetch,
      method: 'POST',
      body: { action: 'getBetLog', betId: 'B1', partnerId: 118 },
    });
    expect(denied.ok).toBe(false);
    expect(denied.permissionDenied).toBe(true);
    expect(denied.authExpired).toBe(false);
    expect(denied.error).toBe('Denied');
  });

  test('corrupt session store is rejected instead of being treated as empty or overwritten', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mt-session-corrupt-'));
    try {
      const sessionFile = join(dir, 'mt-sessions.json');
      const corrupt = '{"gslive": {"origin": "https://plive.sportswidgets.pro"';
      await writeFile(sessionFile, corrupt, 'utf8');
      const env = { AUDIT_TOOLS_LIVE_NETWORK: '1', MANAGER_TOOLS_SESSION_FILE: sessionFile };
      const { clearStoredManagerToolsSession, readAllStoredManagerToolsSessions } =
        await import('./manager-tools-session.ts');
      await expect(readAllStoredManagerToolsSessions(env)).rejects.toThrow(
        'Corrupt Manager Tools session store',
      );
      await expect(clearStoredManagerToolsSession('gslive', env)).rejects.toThrow(
        'Corrupt Manager Tools session store',
      );
      expect(await Bun.file(sessionFile).text()).toBe(corrupt);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('subsequent fetchManagerToolsJson calls reuse fresh stored session over stale env cookie', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=stale-env-v1',
      GSLIVE_MT_USERNAME: 'u',
      GSLIVE_MT_PASSWORD: 'p',
    };
    const seenCookies: string[] = [];
    let signInCalls = 0;
    const fakeFetch = asFetch((input, init) => {
      if (urlOf(input).endsWith('/api/v3/manager-tools/signin/')) {
        signInCalls += 1;
        const headers = new Headers({ 'content-type': 'application/json' });
        headers.append('set-cookie', 'GSID=fresh-stored-v2; Path=/; HttpOnly');
        return Promise.resolve(
          new Response(JSON.stringify({ e: 0, r: { ganchrowSessionId: 'fresh-stored-v2' } }), {
            status: 200,
            headers,
          }),
        );
      }
      const cookie = new Headers(init?.headers).get('cookie') ?? '';
      seenCookies.push(cookie);
      if (cookie === 'GSID=fresh-stored-v2') {
        return Promise.resolve(
          new Response(JSON.stringify([{ id: '118' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('Unauthorized', { status: 401 }));
    });

    const first = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    const second = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.refreshed).toBe(false);
    expect(signInCalls).toBe(1);
    expect(seenCookies).toEqual([
      'GSID=stale-env-v1',
      'GSID=fresh-stored-v2',
      'GSID=fresh-stored-v2',
    ]);
  });

  test('checkManagerToolsSession merges cookies and ignores deleted/Max-Age=0 headers; API calls rotate Set-Cookie and x-gsid', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=keep-me',
    };
    const auxCheckFetch = asFetch(() => {
      const headers = new Headers({ 'content-type': 'text/html; charset=UTF-8' });
      headers.append('set-cookie', 'theme=dark; Path=/');
      headers.append('set-cookie', 'GSID=deleted; Max-Age=0; Path=/');
      return Promise.resolve(
        new Response(JSON.stringify({ ganchrowSessionId: 'gs-1', FLAVOR: 'live' }), {
          status: 200,
          headers,
        }),
      );
    });
    const checked = await checkManagerToolsSession('gslive', { env, fetch: auxCheckFetch });
    expect(checked.authenticated).toBe(true);
    const afterCheck = await readStoredManagerToolsSession('gslive', env);
    expect(afterCheck?.cookie).toContain('GSID=keep-me');
    expect(afterCheck?.cookie).toContain('theme=dark');
    expect(afterCheck?.cookie).not.toContain('deleted');

    const sentCookies: string[] = [];
    const rotateFetch = asFetch((_input, init) => {
      sentCookies.push(new Headers(init?.headers).get('cookie') ?? '');
      const headers = new Headers({ 'content-type': 'application/json' });
      if (sentCookies.length === 1) {
        headers.append('set-cookie', 'GSID=rotated-2; Path=/; HttpOnly');
      } else {
        headers.set('x-gsid', 'rotated-3');
      }
      return Promise.resolve(
        new Response(JSON.stringify([{ id: '118' }]), { status: 200, headers }),
      );
    });
    await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: rotateFetch,
    });
    await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: rotateFetch,
    });
    expect(sentCookies[0]).toContain('GSID=keep-me');
    expect(sentCookies[1]).toContain('GSID=rotated-2');
    const afterRotate = await readStoredManagerToolsSession('gslive', env);
    expect(afterRotate?.cookie).toContain('GSID=rotated-3');
    expect(afterRotate?.cookie).toContain('theme=dark');
  });

  test('does not silently pair mismatched credential prefixes', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSBUILDER_MT_USERNAME: 'ppm-user',
      MANAGER_TOOLS_PASSWORD: 'shared-password-wrong-pair',
    };
    let fetchCalls = 0;
    const fakeFetch = asFetch(() => {
      fetchCalls += 1;
      return Promise.resolve(new Response('', { status: 200 }));
    });
    const login = await signInManagerTools('gsbuilder', { env, fetch: fakeFetch });
    expect(login.ok).toBe(false);
    expect(login.error).toContain('Incomplete credential pair');
    expect(login.error).toContain('GSBUILDER_MT_USERNAME');
    expect(login.error).toContain('GSBUILDER_MT_PASSWORD');
    expect(fetchCalls).toBe(0);
  });

  test('surfaces auto sign-in failure diagnostics and enforces failure cooldown unless forced', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=expired',
      GSLIVE_MT_USERNAME: 'u',
      GSLIVE_MT_PASSWORD: 'p',
    };
    let signInCount = 0;
    const fakeFetch = asFetch((input) => {
      if (urlOf(input).endsWith('/api/v3/manager-tools/signin/')) {
        signInCount += 1;
        return Promise.resolve(
          new Response('', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=UTF-8', 'cf-mitigated': 'challenge' },
          }),
        );
      }
      return Promise.resolve(new Response('Unauthorized', { status: 401 }));
    });

    const res = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: fakeFetch,
    });
    expect(res.ok).toBe(false);
    expect(res.authExpired).toBe(true);
    expect(res.error).toContain('auto sign-in failed:');
    expect(res.error).toContain('empty or non-JSON');
    expect(res.error).toContain('bodyLen=0');
    expect(res.error).toContain('cfMitigated=challenge');
    expect(res.error).toContain('creds=GSLIVE_MT_USERNAME+GSLIVE_MT_PASSWORD');
    expect(signInCount).toBe(1);

    const cooled = await signInManagerTools('gslive', { env, fetch: fakeFetch });
    expect(cooled.ok).toBe(false);
    expect(cooled.error).toContain('cooldown');
    expect(signInCount).toBe(1);

    const forced = await signInManagerTools('gslive', {
      env,
      fetch: fakeFetch,
      force: true,
      failureCooldownMs: 0,
    });
    expect(forced.ok).toBe(false);
    expect(signInCount).toBe(2);
  });

  test('signInManagerTools honors HTTP 429 Retry-After cooldown and skips fetch when aborted', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_USERNAME: 'u',
      GSLIVE_MT_PASSWORD: 'p',
    };
    let signInCalls = 0;
    const rateLimitFetch = asFetch((_input, init) => {
      signInCalls += 1;
      expect(readTlsServerName(init)).toBe('plive.sportswidgets.pro');
      return Promise.resolve(
        new Response('Too many requests', {
          status: 429,
          headers: { 'retry-after': '180' },
        }),
      );
    });

    const controller = new AbortController();
    controller.abort();
    const aborted = await signInManagerTools('gslive', {
      env,
      fetch: rateLimitFetch,
      signal: controller.signal,
    });
    expect(aborted.ok).toBe(false);
    expect(aborted.error).toBe('Aborted');
    expect(signInCalls).toBe(0);

    const first = await signInManagerTools('gslive', {
      env,
      fetch: rateLimitFetch,
      failureCooldownMs: 1000,
    });
    expect(first.ok).toBe(false);
    expect(first.httpStatus).toBe(429);
    expect(first.error).toContain('Retry-After: 180s');
    expect(signInCalls).toBe(1);

    const second = await signInManagerTools('gslive', {
      env,
      fetch: rateLimitFetch,
      failureCooldownMs: 1000,
    });
    expect(second.ok).toBe(false);
    expect(second.error).toContain('cooldown');
    expect(second.error).toMatch(/\b1[78]\d s|\b1[78]\ds/);
    expect(signInCalls).toBe(1);

    let headerlessCalls = 0;
    const headerless429Fetch = asFetch((_input, init) => {
      headerlessCalls += 1;
      expect(readTlsServerName(init)).toBe('plive.sportswidgets.pro');
      return Promise.resolve(new Response('Too many requests', { status: 429 }));
    });
    const forced = await signInManagerTools('gslive', {
      env,
      fetch: headerless429Fetch,
      force: true,
      failureCooldownMs: 1000,
    });
    expect(forced.ok).toBe(false);
    expect(forced.httpStatus).toBe(429);
    expect(headerlessCalls).toBe(1);

    const afterHeaderless = await signInManagerTools('gslive', {
      env,
      fetch: headerless429Fetch,
      failureCooldownMs: 1000,
    });
    expect(afterHeaderless.ok).toBe(false);
    expect(afterHeaderless.error).toContain('cooldown');
    expect(afterHeaderless.error).toMatch(/\b(?:29\d|300)s\b/);
    expect(headerlessCalls).toBe(1);
  });

  test('RFC 6265 Set-Cookie filtering ignores past Expires, Max-Age=-1, and cross-domain cookies while preserving tokens and case-insensitive rotation', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSLIVE_MT_COOKIE: 'GSID=keep-me',
    };
    const checkFetch = asFetch(() => {
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'GSID=expired; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/');
      headers.append('set-cookie', 'GSID=neg; Max-Age=-1; Path=/');
      headers.append('set-cookie', 'cross=nope; Domain=evil.example.com; Path=/');
      headers.append('set-cookie', 'sub=ok%2F1==; Domain=.sportswidgets.pro; Path=/');
      return Promise.resolve(
        new Response(JSON.stringify({ ganchrowSessionId: 'gs-1', FLAVOR: 'live' }), {
          status: 200,
          headers,
        }),
      );
    });
    const checked = await checkManagerToolsSession('gslive', { env, fetch: checkFetch });
    expect(checked.authenticated).toBe(true);
    const afterCheck = await readStoredManagerToolsSession('gslive', env);
    expect(afterCheck?.cookie).toContain('GSID=keep-me');
    expect(afterCheck?.cookie).toContain('sub=ok%2F1==');
    expect(afterCheck?.cookie).not.toContain('expired');
    expect(afterCheck?.cookie).not.toContain('neg');
    expect(afterCheck?.cookie).not.toContain('cross=nope');

    const rotateFetch = asFetch(() => {
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'gsid=rot%2F2==; Domain=.sportswidgets.pro; Path=/');
      headers.set('x-gsid', 'should-not-duplicate');
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200, headers }));
    });
    await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env,
      fetch: rotateFetch,
    });
    const afterRotate = await readStoredManagerToolsSession('gslive', env);
    expect(afterRotate?.cookie).toBe('gsid=rot%2F2==; sub=ok%2F1==');
    expect(afterRotate?.cookie).not.toContain('should-not-duplicate');
    expect(afterRotate?.cookie).not.toContain('keep-me');
  });

  test('reports sessionAgeHours and sessionLikelyExpired deterministically', () => {
    const baseMs = Date.parse('2026-12-25T12:00:00.000Z');
    const noneStatus = getManagerToolsAuthStatus('gsbuilder', {}, null, baseMs);
    expect(noneStatus.sessionAgeHours).toBeNull();
    expect(noneStatus.sessionLikelyExpired).toBe(false);

    const freshStatus = getManagerToolsAuthStatus(
      'gslive',
      {},
      {
        domain: 'gslive',
        origin: 'https://plive.sportswidgets.pro',
        cookie: 'GSID=fresh',
        updatedAt: '2026-12-25T11:00:00.000Z',
      },
      baseMs,
    );
    expect(freshStatus.sessionAgeHours).toBe(1);
    expect(freshStatus.sessionLikelyExpired).toBe(false);

    const oldStatus = getManagerToolsAuthStatus(
      'gslive',
      {},
      {
        domain: 'gslive',
        origin: 'https://plive.sportswidgets.pro',
        cookie: 'GSID=old',
        updatedAt: '2026-12-24T01:00:00.000Z',
      },
      baseMs,
    );
    expect(oldStatus.sessionAgeHours).toBe(35);
    expect(oldStatus.sessionLikelyExpired).toBe(true);
  });

  test('signInManagerTools includes safe cookie-name/pwLen diagnostics on empty 200 and strips query on 302', async () => {
    const sessionFile = await makeTempSessionFile();
    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSBUILDER_MT_USERNAME: 'ppmuser',
      GSBUILDER_MT_PASSWORD: 's3cr3t$#Password',
    };

    const emptyRes = await signInManagerTools('gsbuilder', {
      env,
      force: true,
      fetch: asFetch(() => {
        const headers = new Headers({ 'content-type': 'text/html' });
        headers.append('set-cookie', 'GSID=secret-cookie-val-999; Path=/');
        return Promise.resolve(new Response('', { status: 200, headers }));
      }),
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.error).toContain(`pwLen=${env.GSBUILDER_MT_PASSWORD.length}`);
    expect(emptyRes.error).toContain('setCookies=GSID');
    expect(emptyRes.error).toContain('single quotes');
    expect(emptyRes.error).not.toContain('s3cr3t$#Password');
    expect(emptyRes.error).not.toContain('secret-cookie-val-999');

    const redirectRes = await signInManagerTools('gsbuilder', {
      env,
      force: true,
      fetch: asFetch(() =>
        Promise.resolve(
          new Response('', {
            status: 302,
            headers: { location: '/login?token=secret123#frag' },
          }),
        ),
      ),
    });
    expect(redirectRes.ok).toBe(false);
    expect(redirectRes.httpStatus).toBe(302);
    expect(redirectRes.error).toContain('location=/login');
    expect(redirectRes.error).not.toContain('secret123');
    expect(redirectRes.error).not.toContain('#frag');
  });

  test('inspectManagerToolsEnvMetadata reports secret-free lengths, whitespace/CR, and incomplete pairs', () => {
    const meta = inspectManagerToolsEnvMetadata('gsbuilder', {
      GSBUILDER_MT_USERNAME: ' alice_ppm ',
      GSBUILDER_MT_PASSWORD: 'pw$#123\r',
      GSBUILDER_MT_COOKIE: 'GSID=never-echo-me',
    });
    expect(meta).toEqual({
      domain: 'gsbuilder',
      usernameEnv: 'GSBUILDER_MT_USERNAME',
      usernameLen: 11,
      passwordEnv: 'GSBUILDER_MT_PASSWORD',
      passwordLen: 8,
      hasEdgeSpace: true,
      hasCR: true,
      hasCookieEnv: true,
      hasTokenEnv: false,
      incompletePair: null,
    });
    const serialized = JSON.stringify(meta);
    expect(serialized).not.toContain('alice_ppm');
    expect(serialized).not.toContain('pw$#123');
    expect(serialized).not.toContain('never-echo-me');

    const incomplete = inspectManagerToolsEnvMetadata('gslive', {
      GSLIVE_MT_USERNAME: 'onlyuser',
    });
    expect(incomplete.incompletePair).toEqual({
      setEnv: 'GSLIVE_MT_USERNAME',
      missingEnv: 'GSLIVE_MT_PASSWORD',
    });
    expect(incomplete.usernameLen).toBe(8);
    expect(incomplete.passwordLen).toBeNull();
  });

  test('pruneManagerToolsSessions supports dryRun and removes only expired sessions', async () => {
    const sessionFile = await makeTempSessionFile();
    await writeFile(
      sessionFile,
      JSON.stringify({
        gslive: {
          domain: 'gslive',
          origin: 'https://plive.sportswidgets.pro',
          cookie: 'GSID=live-cookie',
          updatedAt: '2026-12-25T10:00:00.000Z',
        },
        gsbuilder: {
          domain: 'gsbuilder',
          origin: 'https://ppm.sportswidgets.pro',
          cookie: 'GSID=dead-cookie',
          updatedAt: '2026-12-24T01:00:00.000Z',
        },
      }),
    );
    const env = { AUDIT_TOOLS_LIVE_NETWORK: '1', MANAGER_TOOLS_SESSION_FILE: sessionFile };
    const mockFetch = asFetch((input) => {
      const url = urlOf(input);
      if (url.includes('plive.sportswidgets.pro')) {
        return Promise.resolve(
          new Response(JSON.stringify({ r: { ganchrowSessionId: 'live-sess' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('', { status: 403 }));
    });

    const dry = await pruneManagerToolsSessions(['gslive', 'gsbuilder'], {
      dryRun: true,
      env,
      fetch: mockFetch,
    });
    expect(
      dry.map((r) => ({ domain: r.domain, status: r.status, httpStatus: r.httpStatus })),
    ).toEqual([
      { domain: 'gslive', status: 'alive', httpStatus: 200 },
      { domain: 'gsbuilder', status: 'would_prune', httpStatus: 403 },
    ]);
    expect(await readStoredManagerToolsSession('gsbuilder', env)).not.toBeNull();

    const real = await pruneManagerToolsSessions(['gslive', 'gsbuilder'], {
      dryRun: false,
      env,
      fetch: mockFetch,
    });
    expect(
      real.map((r) => ({ domain: r.domain, status: r.status, httpStatus: r.httpStatus })),
    ).toEqual([
      { domain: 'gslive', status: 'alive', httpStatus: 200 },
      { domain: 'gsbuilder', status: 'pruned', httpStatus: 403 },
    ]);
    expect(await readStoredManagerToolsSession('gslive', env)).not.toBeNull();
    expect(await readStoredManagerToolsSession('gsbuilder', env)).toBeNull();
  });
});
