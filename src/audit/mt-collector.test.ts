import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { UpstreamRateLimitError } from '../core/api-rate-limit.ts';
import {
  AGENT_OK_ENDPOINT_IDS,
  BLOCKED_AGENT_ENDPOINT_IDS,
  collectManagerToolsDomain,
  saveManagerToolsBundle,
} from './mt-collector.ts';

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function asFetch(fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
  return fn as unknown as typeof fetch;
}

const BLOCKED_URL_FRAGMENTS = [
  '/eventsWarehouse/getLines.php',
  '/groups/botDelay/',
  '/playerRatings/',
  '/partnerRatingTranches/',
  '/fixedOddsParlays/',
  '/reports/systemPlayers/',
  '/freeBets/',
  '/reports/activityLog/',
  'liveEvents',
];

const BLOCKED_AJAX_ACTIONS = new Set([
  'addBetLogEntries',
  'changeBetResult',
  'deleteBetNote',
  'modifyTicketNumber',
  'removeOpenSpots',
  'logout',
]);

function jsonResponse(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

describe('mt-collector', () => {
  test('derives agent-ok and blocked RBAC endpoint sets from MANAGER_TOOLS_RBAC_ENDPOINTS', () => {
    expect(AGENT_OK_ENDPOINT_IDS).toContain('partnerConfig');
    expect(AGENT_OK_ENDPOINT_IDS).toContain('groupSettings');
    expect(AGENT_OK_ENDPOINT_IDS).toContain('reportPeriods');
    expect(AGENT_OK_ENDPOINT_IDS).toContain('vigs');
    expect(AGENT_OK_ENDPOINT_IDS).toContain('betLogs');
    expect(AGENT_OK_ENDPOINT_IDS).toContain('eventLogs');
    expect(BLOCKED_AGENT_ENDPOINT_IDS).toEqual([
      'warehouseLines',
      'botDelay',
      'playerRatings',
      'partnerRatingTranches',
      'fixedOddsParlays',
      'systemPlayers',
      'freeBets',
      'activityLog',
      'liveEvents',
    ]);
  });

  test('collects only agent-ok endpoints, fetches betLogs/eventLogs with caps, and never calls blocked paths', async () => {
    const requestedUrls: string[] = [];
    const ajaxActions: Array<{ action: string; body: Record<string, unknown> }> = [];
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-collector-test.json'),
      GSLIVE_MT_COOKIE: 'GSID=test-cookie',
    };

    const sampleBets = [
      { id: 'B1', eID: 'E1', logTime: 1700001000, bet: 100, manualLogExists: '1' },
      { id: 'B2', eID: 'E1', logTime: 1700001010, bet: 50 }, // same 120s bucket as B1
      { id: 'B3', eID: 'E2', logTime: 1700002000, bet: 300, adminUser: 'trader1' },
      { id: 'B4', eID: 'E3', logTime: 1700003000, bet: 10 },
    ];

    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      requestedUrls.push(url);
      for (const fragment of BLOCKED_URL_FRAGMENTS) {
        expect(url).not.toContain(fragment);
      }

      if (url.endsWith('/manager-tools/partnerConfig/')) {
        return jsonResponse([{ id: '222', name: 'Test Partner', allow: '1' }]);
      }
      if (url.endsWith('/manager-tools/groups/settings/')) {
        return jsonResponse([{ key: 'delay' }]);
      }
      if (url.endsWith('/manager-tools/reports/periods/index.php')) {
        return jsonResponse(['today', 'yesterday']);
      }
      if (url.includes('/manager-tools/reports/?')) {
        const parsed = new URL(url);
        expect(parsed.searchParams.get('partnerId')).toBe('222');
        const kind = parsed.searchParams.get('kind');
        return jsonResponse({ r: [{ kind }] });
      }
      if (url.endsWith('/manager-tools/ajax.php')) {
        expect(init?.method).toBe('POST');
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >;
        const action = typeof body.action === 'string' ? body.action : '';
        expect(BLOCKED_AJAX_ACTIONS.has(action)).toBe(false);
        ajaxActions.push({ action, body });
        if (action === 'getBetReport') {
          if (body.dateFilterBy === 'calcTime') {
            return jsonResponse({ r: { bets: sampleBets.slice(0, 3) } });
          }
          // Duplicate B1 to confirm dedupe by id across bases.
          return jsonResponse({ r: { bets: [sampleBets[0], sampleBets[3]] } });
        }
        if (action === 'getBetLog') {
          return jsonResponse({ r: [{ betId: body.betId, event: 'accepted' }] });
        }
        if (action === 'getEventLog') {
          return jsonResponse({ r: [{ eventId: body.eventId, odds: 1.95 }] });
        }
      }
      throw new Error(`Unexpected URL in mock fetch: ${url}`);
    });

    const bundle = await collectManagerToolsDomain('gslive', {
      env: fakeEnv,
      fetch: fakeFetch,
      fromUnix: 1700000000,
      toUnix: 1700010000,
      maxLogBets: 3,
      maxEventLogs: 2,
      logConcurrency: 2,
      nowIso: '2026-12-24T12:00:00.000Z',
    });

    expect(bundle.domain).toBe('gslive');
    expect(bundle.flavor).toBe('live');
    expect(bundle.metadata).toBeNull();
    expect(bundle.partnerConfig).toEqual([{ id: '222', name: 'Test Partner', allow: '1' }]);
    expect(bundle.groupSettings).toEqual([{ key: 'delay' }]);
    expect(bundle.reportPeriods).toEqual(['today', 'yesterday']);
    expect(bundle.events).toEqual({ r: [{ kind: 'events-report' }] });
    expect(bundle.users).toEqual({ r: [{ kind: 'users-report' }] });
    expect(bundle.summary).toEqual({ r: [{ kind: 'summary-report' }] });
    expect(bundle.openBets).toEqual({ r: [{ kind: 'open-bet-report' }] });
    expect(bundle.bettorReport).toEqual({ r: [{ kind: 'bettor-report' }] });
    expect(bundle.eventsEv).toEqual({ r: [{ kind: 'events-ev-report' }] });
    expect(bundle.usersEv).toEqual({ r: [{ kind: 'users-ev-report' }] });
    expect(bundle.summaryEv).toEqual({ r: [{ kind: 'summary-ev-report' }] });
    expect(bundle.vigsReport).toEqual({ r: [{ kind: 'vigs-report' }] });
    expect(bundle.priceSnapshots).toEqual([]);
    expect(bundle.reportErrors).toEqual({});
    expect(
      bundle.bets
        .map((b) => (typeof b.id === 'string' ? b.id : ''))
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(['B1', 'B2', 'B3', 'B4']);

    // Capped at maxLogBets = 3, prioritized (B1 manualLogExists, B3 adminUser, B2 stake 50 > B4 stake 10).
    const betLogCalls = ajaxActions.filter((entry) => entry.action === 'getBetLog');
    expect(betLogCalls).toHaveLength(3);
    expect(Object.keys(bundle.betLogs).sort()).toEqual(['B1', 'B2', 'B3']);

    // Deduped by 120s event bucket (B1 & B2 share E1 bucket -> only 2 eventLog calls: B1 and B3).
    const eventLogCalls = ajaxActions.filter((entry) => entry.action === 'getEventLog');
    expect(eventLogCalls).toHaveLength(2);
    expect(Object.keys(bundle.eventLogs).sort()).toEqual(['B1', 'B3']);

    expect(bundle.source).toEqual({
      collectorVersion: 'mt-collector-v1',
      domain: 'gslive',
      flavor: 'live',
      origin: 'https://plive.sportswidgets.pro',
      fromUnix: 1700000000,
      toUnix: 1700010000,
      partnerId: 222,
      agentOnlyRbac: true,
      collectedAt: '2026-12-24T12:00:00.000Z',
    });
    expect(requestedUrls.length).toBeGreaterThan(10);
  });

  test('splits getBetReport window recursively on 504 down to minSpanSeconds', async () => {
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-split-test.json'),
      GSBUILDER_MT_COOKIE: 'GSID=test-cookie',
    };
    const ranges: Array<{ from: number; to: number }> = [];
    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/manager-tools/partnerConfig/')) return jsonResponse([]);
      if (url.endsWith('/manager-tools/groups/settings/')) return jsonResponse([]);
      if (url.endsWith('/manager-tools/reports/periods/index.php')) return jsonResponse([]);
      if (url.includes('/manager-tools/reports/?')) return jsonResponse({ r: [] });
      if (url.endsWith('/manager-tools/ajax.php')) {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >;
        if (body.action === 'getBetReport') {
          const from = Number(body.from);
          const to = Number(body.to);
          ranges.push({ from, to });
          if (to - from + 1 > 10_000) {
            return Promise.resolve(new Response('Gateway timeout', { status: 504 }));
          }
          return jsonResponse({ r: { bets: [{ id: `B-${from}` }] } });
        }
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const bundle = await collectManagerToolsDomain('gsbuilder', {
      env: fakeEnv,
      fetch: fakeFetch,
      fromUnix: 100_000,
      toUnix: 119_999, // span = 20_000 -> splits into two 10_000 chunks
      dateFilterBys: ['logTime'],
      maxLogBets: 0,
      maxEventLogs: 0,
      nowIso: '2026-12-24T12:00:00.000Z',
    });

    expect(ranges).toEqual([
      { from: 100_000, to: 119_999 },
      { from: 100_000, to: 109_999 },
      { from: 110_000, to: 119_999 },
    ]);
    expect(
      bundle.bets
        .map((b) => (typeof b.id === 'string' ? b.id : ''))
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(['B-100000', 'B-110000']);
    expect(bundle.domain).toBe('gsbuilder');
    expect(bundle.flavor).toBe('prematch');
    expect(bundle.source.flavor).toBe('prematch');
    expect(bundle.source.origin).toBe('https://ppm.sportswidgets.pro');
    expect(bundle.source.partnerId).toBe(118); // fallback when partnerConfig empty
    expect(bundle.reportErrors).toEqual({});
  });

  test('captures partial endpoint errors in reportErrors without aborting', async () => {
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-partial-test.json'),
      GSLIVE_MT_COOKIE: 'GSID=test-cookie',
    };
    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/manager-tools/partnerConfig/')) return jsonResponse([{ id: '118' }]);
      if (url.endsWith('/manager-tools/groups/settings/')) {
        return Promise.resolve(new Response('Server error', { status: 500 }));
      }
      if (url.endsWith('/manager-tools/reports/periods/index.php')) return jsonResponse(['today']);
      if (url.includes('kind=vigs-report')) {
        return Promise.resolve(new Response('Vigs unavailable', { status: 503 }));
      }
      if (url.includes('/manager-tools/reports/?')) return jsonResponse({ r: [{ ok: true }] });
      if (url.endsWith('/manager-tools/ajax.php')) {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >;
        if (body.action === 'getBetReport') {
          return jsonResponse({ r: { bets: [{ id: 'B1', eID: 'E1', logTime: 1700001000 }] } });
        }
        if (body.action === 'getBetLog') {
          return Promise.resolve(new Response('Log missing', { status: 404 }));
        }
        if (body.action === 'getEventLog') {
          return jsonResponse({ r: [{ tick: 1 }] });
        }
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const bundle = await collectManagerToolsDomain('gslive', {
      env: fakeEnv,
      fetch: fakeFetch,
      fromUnix: 1700000000,
      toUnix: 1700005000,
      dateFilterBys: ['logTime'],
      nowIso: '2026-12-24T12:00:00.000Z',
    });

    expect(bundle.groupSettings).toBeNull();
    expect(bundle.vigsReport).toBeNull();
    expect(bundle.reportErrors.groupSettings).toContain('HTTP 500');
    expect(bundle.reportErrors.vigsReport).toContain('HTTP 503');
    expect(bundle.reportErrors['betLog:B1']).toContain('HTTP 404');
    expect(bundle.events).toEqual({ r: [{ ok: true }] });
    expect(bundle.eventLogs.B1).toEqual([{ tick: 1 }]);
  });

  test('fails fast when initial auth probe returns authExpired', async () => {
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-auth-test.json'),
      GSLIVE_MT_COOKIE: 'GSID=expired',
    };
    let calls = 0;
    const fakeFetch = asFetch(() => {
      calls += 1;
      return Promise.resolve(new Response('Unauthorized', { status: 401 }));
    });

    await expect(
      collectManagerToolsDomain('gslive', { env: fakeEnv, fetch: fakeFetch }),
    ).rejects.toThrow(/unauthorized|expired/i);
    expect(calls).toBe(1);
  });

  test('fails fast on initial partnerConfig HTTP 429', async () => {
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-429-test.json'),
      GSLIVE_MT_COOKIE: 'GSID=valid-cookie',
    };
    let calls = 0;
    const fakeFetch = asFetch(() => {
      calls += 1;
      return Promise.resolve(new Response('Too many requests', { status: 429 }));
    });

    await expect(
      collectManagerToolsDomain('gslive', { env: fakeEnv, fetch: fakeFetch }),
    ).rejects.toBeInstanceOf(UpstreamRateLimitError);
    expect(calls).toBe(1);
  });

  test('aborts betLogs pool and skips eventLogs when getBetLog hits HTTP 429', async () => {
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-pool-429-test.json'),
      GSLIVE_MT_COOKIE: 'GSID=valid-cookie',
    };
    let betLogCalls = 0;
    let eventLogCalls = 0;
    const bets = Array.from({ length: 10 }, (_, i) => ({
      id: `B${i + 1}`,
      eID: `E${i + 1}`,
      logTime: 1700001000 + i * 200,
    }));
    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/manager-tools/partnerConfig/')) return jsonResponse([{ id: '118' }]);
      if (url.endsWith('/manager-tools/groups/settings/')) return jsonResponse({});
      if (url.endsWith('/manager-tools/reports/periods/index.php')) return jsonResponse(['today']);
      if (url.includes('/manager-tools/reports/?')) return jsonResponse({ r: [] });
      if (url.endsWith('/manager-tools/ajax.php')) {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >;
        if (body.action === 'getBetReport') return jsonResponse({ r: { bets } });
        if (body.action === 'getBetLog') {
          betLogCalls += 1;
          return Promise.resolve(new Response('Rate limited', { status: 429 }));
        }
        if (body.action === 'getEventLog') {
          eventLogCalls += 1;
          return jsonResponse({ r: [] });
        }
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const bundle = await collectManagerToolsDomain('gslive', {
      env: fakeEnv,
      fetch: fakeFetch,
      fromUnix: 1700000000,
      toUnix: 1700005000,
      dateFilterBys: ['logTime'],
      logConcurrency: 1,
      maxLogBets: 10,
      maxEventLogs: 10,
      nowIso: '2026-12-24T12:00:00.000Z',
    });

    expect(bundle.reportErrors._aborted).toContain('429');
    expect(betLogCalls).toBe(1);
    expect(eventLogCalls).toBe(0);
  });

  test('aborts in-flight sibling getBetLog requests via shared AbortSignal on HTTP 429', async () => {
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-abort-429-test.json'),
      GSLIVE_MT_COOKIE: 'GSID=valid-cookie',
    };
    const siblingSignals: AbortSignal[] = [];
    const siblingAbortedIds: string[] = [];
    let eventLogCalls = 0;
    const bets = Array.from({ length: 6 }, (_, i) => ({
      id: `B${i + 1}`,
      eID: `E${i + 1}`,
      logTime: 1700001000 + i * 200,
    }));

    const fakeFetch = asFetch((input, init) => {
      const url = urlOf(input);
      if (url.endsWith('/manager-tools/partnerConfig/')) return jsonResponse([{ id: '118' }]);
      if (url.endsWith('/manager-tools/groups/settings/')) return jsonResponse({});
      if (url.endsWith('/manager-tools/reports/periods/index.php')) return jsonResponse(['today']);
      if (url.includes('/manager-tools/reports/?')) return jsonResponse({ r: [] });
      if (url.endsWith('/manager-tools/ajax.php')) {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >;
        if (body.action === 'getBetReport') return jsonResponse({ r: { bets } });
        if (body.action === 'getEventLog') {
          eventLogCalls += 1;
          return jsonResponse({ r: [] });
        }
        if (body.action === 'getBetLog') {
          const betId = String(body.betId);
          if (betId === 'B1') {
            // Defer 429 by one microtask so sibling B2/B3 requests are genuinely in flight.
            return new Promise<Response>((resolve) => {
              queueMicrotask(() => resolve(new Response('Rate limited', { status: 429 })));
            });
          }
          const sig = init?.signal;
          if (!sig) throw new Error('Expected AbortSignal on getBetLog');
          siblingSignals.push(sig);
          return new Promise<Response>((_resolve, reject) => {
            sig.addEventListener(
              'abort',
              () => {
                siblingAbortedIds.push(betId);
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true },
            );
          });
        }
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const bundle = await collectManagerToolsDomain('gslive', {
      env: fakeEnv,
      fetch: fakeFetch,
      fromUnix: 1700000000,
      toUnix: 1700005000,
      dateFilterBys: ['logTime'],
      logConcurrency: 3,
      maxLogBets: 6,
      maxEventLogs: 6,
      nowIso: '2026-12-24T12:00:00.000Z',
    });

    expect(bundle.reportErrors._aborted).toContain('429');
    expect(siblingSignals.length).toBe(2);
    expect(siblingSignals.every((s) => s.aborted)).toBe(true);
    expect(siblingAbortedIds.sort()).toEqual(['B2', 'B3']);
    expect(bundle.reportErrors['betLog:B2']).toBeUndefined();
    expect(bundle.reportErrors['betLog:B3']).toBeUndefined();
    expect(bundle.reportErrors['betLog:B4']).toBeUndefined();
    expect(eventLogCalls).toBe(0);
  });

  test('saveManagerToolsBundle writes canonical atomic bundle filenames', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mt-collector-save-'));
    try {
      const liveBundle = {
        domain: 'gslive' as const,
        flavor: 'live' as const,
        metadata: null,
        events: null,
        users: null,
        summary: null,
        openBets: null,
        bettorReport: null,
        eventsEv: null,
        usersEv: null,
        summaryEv: null,
        vigsReport: null,
        groupSettings: null,
        partnerConfig: null,
        reportPeriods: null,
        betLogs: {},
        eventLogs: {},
        priceSnapshots: [],
        reportErrors: {},
        bets: [],
        source: {
          collectorVersion: 'mt-collector-v1' as const,
          domain: 'gslive' as const,
          flavor: 'live' as const,
          origin: 'https://plive.sportswidgets.pro',
          fromUnix: 1700000000,
          toUnix: 1700003600,
          partnerId: 118,
          agentOnlyRbac: true as const,
          collectedAt: '2026-12-24T15:04:05.000Z',
        },
      };
      const livePath = await saveManagerToolsBundle(
        join(root, 'gslive'),
        'gslive',
        liveBundle,
        liveBundle.source.collectedAt,
      );
      expect(livePath).toMatch(/gslive-audit-bundle-20261224-150405\.json$/);
      expect(await Bun.file(livePath).json()).toEqual(liveBundle);
      expect(await readdir(join(root, 'gslive'))).toEqual([
        'gslive-audit-bundle-20261224-150405.json',
      ]);

      const builderPath = await saveManagerToolsBundle(
        join(root, 'ppm'),
        'gsbuilder',
        { domain: 'gsbuilder', flavor: 'prematch', bets: [{ id: 'B1' }] },
        '2026-12-24T01:02:03.000Z',
      );
      expect(builderPath).toMatch(/gsbuilder-audit-bundle-20261224-010203\.json$/);
      expect(await Bun.file(builderPath).json()).toEqual({
        domain: 'gsbuilder',
        flavor: 'prematch',
        bets: [{ id: 'B1' }],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('snaps default toUnix to whole UTC hours while passing explicit non-hour toUnix through verbatim', async () => {
    const fakeEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      MANAGER_TOOLS_SESSION_FILE: join(tmpdir(), 'nonexistent-mt-session-hour-snap.json'),
      GSLIVE_MT_COOKIE: 'GSID=test-cookie',
    };
    const fakeFetch = asFetch((input) => {
      const url = urlOf(input);
      if (url.endsWith('/manager-tools/partnerConfig/')) return jsonResponse([{ id: '118' }]);
      if (url.endsWith('/manager-tools/groups/settings/')) return jsonResponse([]);
      if (url.endsWith('/manager-tools/reports/periods/index.php')) return jsonResponse([]);
      if (url.includes('/manager-tools/reports/?')) return jsonResponse({ r: [] });
      if (url.endsWith('/manager-tools/ajax.php')) return jsonResponse({ r: { bets: [] } });
      throw new Error(`Unexpected URL: ${url}`);
    });

    const defaulted = await collectManagerToolsDomain('gslive', {
      env: fakeEnv,
      fetch: fakeFetch,
      dateFilterBys: ['logTime'],
      maxLogBets: 0,
      maxEventLogs: 0,
      nowIso: '2026-12-24T17:14:29.500Z',
    });
    const expectedHour = Math.floor(Date.parse('2026-12-24T17:00:00.000Z') / 1000);
    expect(defaulted.source.toUnix).toBe(expectedHour);
    expect(defaulted.source.toUnix % 3600).toBe(0);
    expect(defaulted.source.fromUnix).toBe(expectedHour - 7 * 86_400);

    const explicit = await collectManagerToolsDomain('gslive', {
      env: fakeEnv,
      fetch: fakeFetch,
      fromUnix: expectedHour - 1234,
      toUnix: expectedHour + 14,
      dateFilterBys: ['logTime'],
      maxLogBets: 0,
      maxEventLogs: 0,
      nowIso: '2026-12-24T17:14:29.500Z',
    });
    expect(explicit.source.fromUnix).toBe(expectedHour - 1234);
    expect(explicit.source.toUnix).toBe(expectedHour + 14);
  });
});
