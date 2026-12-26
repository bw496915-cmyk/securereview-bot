import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { UpstreamRateLimitError } from '../core/api-rate-limit.ts';
import { readTlsServerName } from '../core/remote-url.ts';
import { createAuditOptions } from './config.ts';
import {
  buildDomainRollups,
  buildSnapshotDomainRollups,
  managerToolsBetHistoryUrl,
} from './domains.ts';
import {
  buildFantasy402HtmlReport,
  buildFantasy402Report,
  cloudflareAccessHeadersFromEnv,
  detectFantasy402MoneyUnit,
  emptyFantasy402PeerContext,
  type Fantasy402Bundle,
  type Fantasy402PeerContext,
  fetchFantasy402Bundle,
  inspectFantasy402BridgeHealth,
  isFantasy402Host,
  loadFantasy402Bundle,
  loadFantasy402ManualExports,
  resolveFantasy402BridgeSource,
  saveFantasy402Bundle,
  writeFantasy402Outputs,
} from './fantasy402.ts';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function fixtureBundle(): Fantasy402Bundle {
  return {
    version: 1,
    fetchedAt: '2026-12-22T18:00:00.000Z',
    sourceUrl: 'https://bridge.example.test',
    liveWagers: {
      success: true,
      freshness: { asOf: '2026-12-22T17:59:50.000Z' },
      provenance: { source: 'live:/cloud/api/Manager/getBetTicker@test' },
      wagers: [
        {
          wagerNumber: 101,
          customerId: 'ALICE1',
          agentLogin: 'AG_A',
          wagerType: 'S',
          amountWagered: 10000,
          toWinAmount: 9000,
          volumeAmount: 5000,
          writer: 'internet',
          legs: [{ sport: 'Basketball', raw: 'NBA #201 Over 210.5 -110' }],
          insertedAt: '2026-12-22 12:00:00.000',
        },
        {
          wagerNumber: 102,
          customerId: 'BOB2',
          agentLogin: 'AG_B',
          wagerType: 'M',
          amountWagered: 20000,
          toWinAmount: 18000,
          volumeAmount: 20000,
          writer: 'gslive',
          legs: [{ sport: 'Football', raw: 'NFL #102 Team -3.5' }],
          insertedAt: '2026-12-22 12:01:00.000',
        },
        {
          wagerNumber: 103,
          customerId: 'CAROL3',
          agentLogin: 'AG_A',
          wagerType: 'P',
          amountWagered: 50000,
          toWinAmount: 45000,
          volumeAmount: 50000,
          writer: 'alert',
          legs: [
            { sport: 'Hockey', raw: 'NHL #301 Over 5.5' },
            { sport: 'Soccer', raw: 'Soccer #202 Over 2.5' },
          ],
          insertedAt: '2026-12-22 12:02:00.000',
        },
        {
          wagerNumber: 104,
          customerId: 'BOB2',
          agentLogin: 'AG_B',
          wagerType: 'S',
          amountWagered: 5000,
          toWinAmount: 4500,
          volumeAmount: 6000,
          volumeDiffers: true,
          writer: 'gsbuilder',
          legs: [{ sport: 'Basketball', raw: 'NBA #202 Team -1.5' }],
          insertedAt: '2026-12-22 12:03:00.000',
        },
      ],
      flags: [
        {
          rule: 'opposite_sides_across_customers',
          severity: 'high',
          evidence: { event: 'A vs B', market: 'Point spread', sides: ['A -3', 'B +3'] },
          wagerNumbers: ['101', '102'],
        },
        {
          rule: 'clone_bet',
          severity: 'notice',
          evidence: { wagerNumbers: [103] },
        },
      ],
    },
    liveBets: {
      success: true,
      summary: {
        totalPending: 10,
        totalGames: 10,
        totalWagered: 100000,
        totalToWin: 90000,
        bySubSport: {
          NBA: { games: 4, wagered: 40000 },
          NFL: { games: 6, wagered: 60000 },
        },
        byAgent: {
          AG_A: { games: 5, wagered: 50000 },
          AG_B: { games: 5, wagered: 50000 },
        },
      },
    },
    kpis: {
      success: true,
      bridge: {
        jobs: [
          { id: 'bridge3a', label: 'Bet ticker poll (3a)', ok: true, durationMs: 1200 },
          { id: 'bridge3b', label: 'Pending rollup', ok: false, durationMs: 5000 },
        ],
        artifacts: {
          bridge3a: {
            gates: [
              { gate: 'GATE-01', status: 'pass' },
              { gate: 'GATE-02', status: 'fail' },
              { gate: 'GATE-03', status: 'skipped' },
            ],
          },
          extra: { gates: { 'GATE-X': 'pass' } },
        },
      },
      pipeline: {
        r2: {
          'f402-bet-ticker': { state: 'fresh', ageSeconds: 120, stale: false, reason: '2m old' },
          'f402-weblog': {
            state: 'stale',
            ageSeconds: 9000,
            stale: true,
            reason: '2.5h old (SLA 1h30m)',
          },
        },
      },
      weblog: {
        flags: {
          lineShoppers: 5,
          crossOfficeBeards: 2,
          botRingAccounts: 1,
          executionSnipers: 3,
          sniperTwins: 1,
        },
      },
    },
  };
}

function fixturePeers(): Fantasy402PeerContext {
  return {
    gslivePlayers: new Map([
      ['ALICE1', { severity: 'high' }],
      ['BOB2', { severity: 'none' }],
      ['GS_ONLY', { severity: 'medium' }],
    ]),
    gsbuilderPlayers: new Map([
      ['ALICE1', { severity: 'medium' }],
      ['BOB2', { severity: 'none' }],
      ['GS_ONLY', { severity: 'none' }],
    ]),
    gsliveAgents: new Set(['AG_A']),
    gsbuilderAgents: new Set(['AG_A', 'AG_B']),
  };
}

describe('fantasy402 domain & cross-domain analysis', () => {
  test('normalizes cents to dollars, excludes alert/blocked from book risk, and resolves overlaps & flags', () => {
    const report = buildFantasy402Report(fixtureBundle(), fixturePeers());
    const s = report.summary;
    expect(s.wagers).toBe(4);
    expect(s.countedWagers).toBe(3);
    expect(s.excludedWagers).toBe(1);
    expect(s.openRisk).toBe(350); // 100 + 200 + 50 (alert $500 excluded)
    expect(s.excludedRisk).toBe(500);
    expect(s.gsliveWriterWagers).toBe(1);
    expect(s.gsbuilderWriterWagers).toBe(1);
    expect(s.crossWriterWagers).toBe(2);
    expect(s.crossWriterRisk).toBe(250);
    expect(s.customers).toBe(3);
    expect(s.volumeMismatches).toBe(1);
    expect(s.overlapGsLive).toBe(2);
    expect(s.overlapGsBuilder).toBe(2);
    expect(s.overlapPlayers).toBe(2); // 3-way overlap
    expect(s.crossDomainFlaggedPlayers).toBe(1); // only ALICE1 is flagged in peers
    expect(s.flaggedCustomers).toBe(3); // ALICE1, BOB2 via flag 1; CAROL3 via flag 2

    const alice = report.players.find((p) => p.playerId === 'ALICE1');
    expect(alice?.openRisk).toBe(100);
    expect(alice?.crossDomainSeverity).toBe('high');
    expect(alice?.domainsActive).toBe(3);

    const bob = report.players.find((p) => p.playerId === 'BOB2');
    expect(bob?.wagers).toBe(2);
    expect(bob?.openRisk).toBe(250);
    expect(bob?.crossWriterWagers).toBe(2);
    expect(bob?.crossDomainSeverity).toBe('medium');

    const carol = report.players.find((p) => p.playerId === 'CAROL3');
    expect(carol?.openRisk).toBe(0); // only alert-writer stake
    expect(carol?.wagers).toBe(1);
    expect(carol?.flagsCount).toBe(1);

    expect(report.flags).toHaveLength(2);
    expect(report.flags[0]?.playerIds).toBe('ALICE1;BOB2');
    expect(report.flags[0]?.crossDomainFlagged).toBe(1);
    expect(report.flags[0]?.eventId).toBe('201');
    expect(report.flags[1]?.playerIds).toBe('CAROL3');
    expect(report.flags[1]?.severity).toBe('watch');
    expect(report.flags[1]?.code).toBe('clone_bet');

    const html = buildFantasy402HtmlReport(report);
    expect(html).toContain('Agent Manual v43.0.27 (PDF)');
    expect(html).toContain('Agent Login');
    expect(html).toContain('https://fantasy402.com');
    expect(html).toContain('Unverified alternate login host');
    expect(html).toContain('fantasy402.net');
    expect(html).toContain('Recommended Fantasy402 Controls (v43.0.27)');
    expect(html).toContain('3rd Party Limits → Dynamic Live');
    expect(html).toContain('Global Team Limit');
    expect(html).toContain('hide_lines_graphical_only');
  });

  test('detects dollar-denominated wagers and preserves explicit cents units', () => {
    const cents = fixtureBundle();
    const dollarWagers = ((cents.liveWagers?.wagers as Record<string, unknown>[]) ?? []).map(
      (w) => ({
        ...w,
        amountWagered: Number(w.amountWagered) / 100,
        toWinAmount: Number(w.toWinAmount) / 100,
        volumeAmount: Number(w.volumeAmount) / 100,
      }),
    );
    expect(detectFantasy402MoneyUnit(dollarWagers)).toBe('dollars');
    expect(
      detectFantasy402MoneyUnit([{ amountWagered: 100, toWinAmount: 90, amountUnit: 'cents' }]),
    ).toBe('cents');
    const dollarBundle: Fantasy402Bundle = {
      ...cents,
      liveWagers: { ...cents.liveWagers, wagers: dollarWagers },
    };
    const report = buildFantasy402Report(dollarBundle, fixturePeers());
    expect(report.summary.openRisk).toBe(350);
    expect(report.summary.excludedRisk).toBe(500);
    expect(report.summary.crossWriterRisk).toBe(250);
    expect(report.players.find((p) => p.playerId === 'ALICE1')?.openRisk).toBe(100);
  });

  test('summarizes bridge gates, R2 freshness, pending liability and cross-domain connections', () => {
    const report = buildFantasy402Report(fixtureBundle(), fixturePeers());
    const c = report.crossDomain;
    expect(c.bridge.jobsOk).toBe(1);
    expect(c.bridge.jobsTotal).toBe(2);
    expect(c.bridge.gatesPass).toBe(2); // 1 array pass + 1 object-map pass
    expect(c.bridge.gatesFail).toBe(1);
    expect(c.bridge.gatesSkipped).toBe(1);
    expect(c.bridge.failedGates).toBe('bridge3a:GATE-02');
    expect(c.bridge.gatePassRate).toBeCloseTo(2 / 3, 5);
    expect(c.bridge.r2Fresh).toBe(1);
    expect(c.bridge.r2Total).toBe(2);
    expect(c.weblog.lineShoppers).toBe(5);
    expect(c.weblog.crossOfficeBeards).toBe(2);
    expect(c.pending.risk).toBe(1000);
    expect(c.pending.sportsText.indexOf('NFL')).toBeGreaterThanOrEqual(0);
    expect(c.overlap.gsLiveWithGsBuilder).toBe(3); // ALICE1, BOB2, GS_ONLY in both peer maps
    expect(c.overlap.multiDomainPlayers).toBe(3); // ALICE1, BOB2, GS_ONLY in ≥2 domains
    expect(c.overlap.f402Only).toBe(1); // CAROL3 only in fantasy402
    expect(report.connections.length).toBeGreaterThan(0);
    expect(report.connections.every((r) => r.sourceDomain === 'fantasy402')).toBe(true);

    // Rollup integration through domain adapters
    const options = createAuditOptions({ dataDir: '/tmp/d', outDir: '/tmp/o' });
    const rollups = buildDomainRollups({
      tickets: [],
      allTickets: [],
      playerScores: [],
      issues: [],
      marketScores: [],
      linkageReport: { summary: { clusters: 0 }, clusters: [], edges: [] } as never,
      settlementSummary: { coverageRate: 0, mismatches: 0 } as never,
      ppmReport: null,
      fantasy402Report: report,
      dossierCount: 0,
      options,
    });
    expect(rollups.fantasy402.openRisk).toBe(350);
    expect(rollups.fantasy402.overlapPlayers).toBe(2);
    expect(rollups.fantasy402.crossDomainFlaggedPlayers).toBe(1);

    const snapRollups = buildSnapshotDomainRollups({
      runSummary: {},
      ppmSummary: {},
      fantasy402Summary: { ...report.summary },
      settlementSummary: {},
      linkageClusterCount: 0,
      ppmSharpCount: 0,
      ppmCoBetLinkCount: 0,
      ppmDedicatedIpLinkCount: 0,
    });
    expect(snapRollups.fantasy402.openRisk).toBe(350);
    expect(snapRollups.fantasy402.overlapPlayers).toBe(2);

    expect(managerToolsBetHistoryUrl('fantasy402', { partnerUserId: 'ALICE1' })).toBe(
      'https://fantasy402.com/manager.html?player=ALICE1',
    );
    expect(managerToolsBetHistoryUrl('fantasy402')).toBe('https://fantasy402.com/manager.html');
    expect(managerToolsBetHistoryUrl('gslive', { partnerUserId: 'T1' })).toContain(
      '#/events/bet-history',
    );

    const empty = buildFantasy402Report(null, emptyFantasy402PeerContext());
    expect(empty.summary.wagers).toBe(0);
    expect(empty.summary.openRisk).toBe(0);
  });

  test('saves, loads and fetches fantasy402 bundles with CF Access headers and error handling', async () => {
    const dir = await makeTempDir('f402-bundle-test-');
    expect(await loadFantasy402Bundle(dir)).toBeNull();
    expect(await loadFantasy402Bundle(join(dir, 'missing-subdir'))).toBeNull();

    const bundle = fixtureBundle();
    await saveFantasy402Bundle(dir, bundle);
    const loaded = await loadFantasy402Bundle(dir);
    expect(loaded?.fetchedAt).toBe(bundle.fetchedAt);
    expect(loaded?.sourceUrl).toBe('https://bridge.example.test');

    const seenHeaders: Headers[] = [];
    const seenServerNames: Array<string | undefined> = [];
    const urls: string[] = [];
    const fakeFetch = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const path =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      urls.push(path);
      seenHeaders.push(new Headers(init?.headers));
      seenServerNames.push(readTlsServerName(init));
      const body = path.includes('live-wagers')
        ? bundle.liveWagers
        : path.includes('live-bets')
          ? bundle.liveBets
          : bundle.kpis;
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as unknown as typeof fetch;

    const fetched = await fetchFantasy402Bundle({
      baseUrl: 'https://bridge.example.test/',
      env: {
        CF_ACCESS_CLIENT_ID: 'cid-123',
        CF_ACCESS_CLIENT_SECRET: 'secret-xyz',
        FANTASY402_ALLOW_LIVE: '1',
      },
      fetch: fakeFetch,
    });
    expect(fetched.liveWagers).not.toBeNull();
    expect(urls).toHaveLength(3);
    expect(urls.every((u) => u.startsWith('https://bridge.example.test/'))).toBe(true);
    expect(urls).toContain('https://bridge.example.test/api/live-wagers?source=file');
    expect(urls).toContain('https://bridge.example.test/api/live-bets?source=file');
    expect(urls).toContain('https://bridge.example.test/api/kpis');
    expect(seenHeaders[0]?.get('cf-access-client-id')).toBe('cid-123');
    expect(seenHeaders[0]?.get('cf-access-client-secret')).toBe('secret-xyz');
    expect(seenServerNames).toEqual([
      'bridge.example.test',
      'bridge.example.test',
      'bridge.example.test',
    ]);

    expect(resolveFantasy402BridgeSource(undefined, {})).toBe('file');
    expect(resolveFantasy402BridgeSource(undefined, { FANTASY402_BRIDGE_SOURCE: 'AUTO' })).toBe(
      'auto',
    );
    expect(resolveFantasy402BridgeSource('cache', { FANTASY402_BRIDGE_SOURCE: 'auto' })).toBe(
      'cache',
    );
    expect(resolveFantasy402BridgeSource('invalid', {})).toBe('file');

    const autoUrls: string[] = [];
    const autoFetch = ((input: string | URL | Request): Promise<Response> => {
      const path =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      autoUrls.push(path);
      return Promise.resolve(
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as unknown as typeof fetch;
    await fetchFantasy402Bundle({
      baseUrl: 'https://bridge.example.test',
      env: { FANTASY402_BRIDGE_SOURCE: 'auto', FANTASY402_ALLOW_LIVE: '1' },
      fetch: autoFetch,
    });
    expect(autoUrls).toContain('https://bridge.example.test/api/live-wagers?source=auto');
    expect(autoUrls).toContain('https://bridge.example.test/api/live-bets?source=auto');

    const rateLimitFetch = (() =>
      Promise.resolve(
        new Response('too many', { status: 429, headers: { 'retry-after': '45' } }),
      )) as unknown as typeof fetch;
    try {
      await fetchFantasy402Bundle({
        fetch: rateLimitFetch,
        baseUrl: 'https://bridge.example.test',
        env: { FANTASY402_ALLOW_LIVE: '1' },
      });
      throw new Error('expected UpstreamRateLimitError');
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamRateLimitError);
      expect((err as UpstreamRateLimitError).status).toBe(429);
      expect((err as UpstreamRateLimitError).retryAfterMs).toBe(45_000);
    }

    const redirectInits: Array<RequestInit['redirect']> = [];
    const redirectFetch = ((_input: string | URL | Request, init?: RequestInit) => {
      redirectInits.push(init?.redirect);
      return Promise.resolve(
        new Response('', {
          status: 302,
          headers: { location: 'https://login.cloudflareaccess.com/' },
        }),
      );
    }) as unknown as typeof fetch;
    await expect(
      fetchFantasy402Bundle({
        fetch: redirectFetch,
        baseUrl: 'https://bridge.example.test',
        env: { FANTASY402_ALLOW_LIVE: '1' },
      }),
    ).rejects.toThrow(/HTTP 302, redirect\/Access login response/);
    expect(redirectInits.every((r) => r === 'manual')).toBe(true);

    // Same-origin 308 API version redirect is followed with redirect: 'manual'
    const v1Urls: string[] = [];
    const v1Inits: Array<RequestInit['redirect']> = [];
    const v1Fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      v1Urls.push(url);
      v1Inits.push(init?.redirect);
      if (url === 'https://bridge.example.test/api/live-bets?source=file') {
        return Promise.resolve(
          new Response('', {
            status: 308,
            headers: { location: '/api/v1/live-bets?source=file' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ success: true, from: url }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as unknown as typeof fetch;
    const v1Bundle = await fetchFantasy402Bundle({
      fetch: v1Fetch,
      baseUrl: 'https://bridge.example.test',
      env: { FANTASY402_ALLOW_LIVE: '1' },
    });
    expect(v1Bundle.liveBets?.from).toBe(
      'https://bridge.example.test/api/v1/live-bets?source=file',
    );
    expect(v1Urls).toContain('https://bridge.example.test/api/v1/live-bets?source=file');
    expect(v1Inits.every((r) => r === 'manual')).toBe(true);

    // Same-origin 308 redirect that omits query string preserves ?source=file
    const strippedUrls: string[] = [];
    const strippedFetch = ((input: string | URL | Request) => {
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      strippedUrls.push(url);
      if (url === 'https://bridge.example.test/api/live-bets?source=file') {
        return Promise.resolve(
          new Response('', {
            status: 308,
            headers: { location: '/api/v1/live-bets' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ success: true, from: url }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as unknown as typeof fetch;
    const strippedBundle = await fetchFantasy402Bundle({
      fetch: strippedFetch,
      baseUrl: 'https://bridge.example.test',
      env: { FANTASY402_ALLOW_LIVE: '1' },
    });
    expect(strippedBundle.liveBets?.from).toBe(
      'https://bridge.example.test/api/v1/live-bets?source=file',
    );
    expect(strippedUrls).toContain('https://bridge.example.test/api/v1/live-bets?source=file');
    expect(strippedUrls).not.toContain('https://bridge.example.test/api/v1/live-bets');

    // Same-origin /cdn-cgi/access redirect must still fail closed
    const accessRedirectFetch = (() =>
      Promise.resolve(
        new Response('', {
          status: 302,
          headers: { location: '/cdn-cgi/access/login' },
        }),
      )) as unknown as typeof fetch;
    await expect(
      fetchFantasy402Bundle({
        fetch: accessRedirectFetch,
        baseUrl: 'https://bridge.example.test',
        env: { FANTASY402_ALLOW_LIVE: '1' },
      }),
    ).rejects.toThrow(/HTTP 302, redirect\/Access login response/);

    expect(inspectFantasy402BridgeHealth(bundle)).toEqual({
      degraded: false,
      liveOk: true,
      liveStatus: null,
      diagnosticCode: null,
      diagnosticMessage: null,
    });
    const degradedBundle: Fantasy402Bundle = {
      ...bundle,
      liveWagers: {
        ...bundle.liveWagers,
        live: {
          ok: false,
          status: 'unavailable',
          diagnostic: {
            code: 'transport_unavailable',
            message: 'No F402 replay transport is available',
          },
        },
      },
    };
    expect(inspectFantasy402BridgeHealth(degradedBundle)).toEqual({
      degraded: true,
      liveOk: false,
      liveStatus: 'unavailable',
      diagnosticCode: 'transport_unavailable',
      diagnosticMessage: 'No F402 replay transport is available',
    });

    expect(cloudflareAccessHeadersFromEnv({ FANTASY402_CF_ACCESS_CLIENT_ID: 'a' })).toEqual({});
    expect(cloudflareAccessHeadersFromEnv({ FANTASY402_AUTH_TOKEN: 'tok' })).toEqual({
      Authorization: 'Bearer tok',
    });

    const htmlFetch = (() =>
      Promise.resolve(
        new Response('<html><title>Sign in ・ Cloudflare Access</title></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      )) as unknown as typeof fetch;
    await expect(
      fetchFantasy402Bundle({
        fetch: htmlFetch,
        baseUrl: 'https://bridge.example.test',
        env: { FANTASY402_ALLOW_LIVE: '1' },
      }),
    ).rejects.toThrow(/HTML\/Access login response/);

    const failFetch = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: false, error: 'token expired' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )) as unknown as typeof fetch;
    await expect(
      fetchFantasy402Bundle({
        fetch: failFetch,
        baseUrl: 'https://bridge.example.test',
        env: { FANTASY402_ALLOW_LIVE: '1' },
      }),
    ).rejects.toThrow(/token expired/);
  });

  test('fetchFantasy402Bundle aborts in-flight sibling requests when one endpoint returns HTTP 429', async () => {
    const siblingSignals: AbortSignal[] = [];
    const abortedUrls: string[] = [];
    const fakeFetch = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      if (url.includes('/api/live-wagers')) {
        return new Promise<Response>((resolve) => {
          queueMicrotask(() =>
            resolve(new Response('slow down', { status: 429, headers: { 'retry-after': '20' } })),
          );
        });
      }
      const sig = init?.signal;
      if (!sig) throw new Error('Expected AbortSignal on sibling fetch');
      siblingSignals.push(sig);
      return new Promise<Response>((_resolve, reject) => {
        sig.addEventListener(
          'abort',
          () => {
            abortedUrls.push(url);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    }) as unknown as typeof fetch;

    try {
      await fetchFantasy402Bundle({
        baseUrl: 'https://bridge.example.test',
        env: { FANTASY402_ALLOW_LIVE: '1' },
        fetch: fakeFetch,
      });
      throw new Error('Expected UpstreamRateLimitError');
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamRateLimitError);
      expect((err as UpstreamRateLimitError).retryAfterMs).toBe(20_000);
    }
    expect(siblingSignals).toHaveLength(2);
    expect(siblingSignals.every((s) => s.aborted)).toBe(true);
    expect(abortedUrls).toContain('https://bridge.example.test/api/live-bets?source=file');
    expect(abortedUrls).toContain('https://bridge.example.test/api/kpis');
  });

  test('loads optional v43.0.27 manual exports, renders HTML summary, and writes aggregate JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'f402-manual-exports-'));
    tempDirs.push(dir);
    expect(await loadFantasy402ManualExports(dir)).toBeNull();
    expect(await loadFantasy402ManualExports(join(dir, 'does-not-exist'))).toBeNull();

    await writeFile(
      join(dir, 'closing-line-2026-12-23.csv'),
      'Customer,Beat Line,Total Bets,Percentage,Win/Loss\nOLD1,1,2,50%,10\n',
    );
    await writeFile(
      join(dir, 'closing-line-2026-12-24.csv'),
      'Customer,Beat Line,Total Bets,Percentage,Win/Loss\nNEW1,14,20,70%,800\n',
    );
    await writeFile(
      join(dir, 'deleted-wagers-2026-12-24.json'),
      JSON.stringify({
        rows: [
          {
            'Customer ID': 'NEW1',
            'Date/Time deleted': '2026-12-24T20:10:00Z',
            Scheduled: '2026-12-24T20:00:00Z',
            Risk: 300,
          },
        ],
      }),
    );
    await writeFile(
      join(dir, 'customer-performance-2026-12-24.csv'),
      'Customer,Agent,Won,Lost,Volume,Activity\nNEW1,AG1,900,500,2000,Live Betting Only\n',
    );
    await writeFile(
      join(dir, 'ip-tracker-2026-12-24.csv'),
      'IP,User ID,Action,Reason\n198.51.100.1,NEW1,attempt,changed line\n198.51.100.1,NEW2,attempt,over limit\n',
    );

    const loaded = await loadFantasy402ManualExports(dir);
    expect(loaded).not.toBeNull();
    expect(loaded?.loadedFiles.closingLineAnalysis).toBe('closing-line-2026-12-24.csv');
    expect(loaded?.closingLineAnalysis?.summary.sharpClvPlayers).toBe(1);
    expect(loaded?.deletedWagers?.summary.postStartDeleted).toBe(1);
    expect(loaded?.customerPerformance?.summary.liveBettingOnlyPlayers).toBe(1);
    expect(loaded?.ipTracker?.summary.sharedIpCount).toBe(1);

    const report = buildFantasy402Report(fixtureBundle(), fixturePeers(), loaded);
    expect(report.manualExports?.closingLineAnalysis?.players).toBe(1);
    const html = buildFantasy402HtmlReport(report);
    expect(html).toContain('Fantasy402 Manual Exports (v43.0.27)');
    expect(html).toContain('closing-line-2026-12-24.csv');
    expect(html).toContain('1 post-start');

    const outDir = join(dir, 'out');
    await mkdir(outDir, { recursive: true });
    await writeFantasy402Outputs(outDir, report);
    const written = JSON.parse(
      await readFile(join(outDir, 'fantasy402_manual_exports.json'), 'utf8'),
    ) as { loadedFiles: { deletedWagers: string }; deletedWagers: { postStartDeleted: number } };
    expect(written.loadedFiles.deletedWagers).toBe('deleted-wagers-2026-12-24.json');
    expect(written.deletedWagers.postStartDeleted).toBe(1);
  });

  test('fetchFantasy402Bundle fails closed with [PAUSED] by default without calling fetch', async () => {
    let called = false;
    const fakeFetch = (() => {
      called = true;
      return Promise.resolve(new Response('{}'));
    }) as unknown as typeof fetch;
    await expect(
      fetchFantasy402Bundle({
        baseUrl: 'https://bridge.example.test',
        env: {},
        fetch: fakeFetch,
      }),
    ).rejects.toThrow(/\[PAUSED\] fetchFantasy402Bundle/);
    expect(called).toBe(false);
  });

  test('isFantasy402Host matches Fantasy402 domains and bridge origins only', () => {
    expect(isFantasy402Host('fantasy402.com', {})).toBe(true);
    expect(isFantasy402Host('sub.fantasy402.com', {})).toBe(true);
    expect(
      isFantasy402Host('https://fantasy402.com/cloud/api/System/authenticateCustomer', {}),
    ).toBe(true);
    expect(isFantasy402Host('fantasy402.net', {})).toBe(true);
    expect(isFantasy402Host('www.fantasy402.net', {})).toBe(true);
    expect(isFantasy402Host('https://fantasy402.net/manager', {})).toBe(true);
    expect(
      isFantasy402Host('dashboard.bookdeskops.com', {
        FANTASY402_BRIDGE_URL: 'https://bridge.custom.test',
      }),
    ).toBe(true);
    for (const bridgeHost of [
      'ticker.bookdeskops.com',
      'feeds.bookdeskops.com',
      'desk.bookdeskops.com',
      'desk-ws.bookdeskops.com',
      'portal.bookdeskops.com',
      'ads.bookdeskops.com',
      'terminal.factory-wager.com',
    ]) {
      expect(isFantasy402Host(bridgeHost, {})).toBe(true);
    }
    expect(
      isFantasy402Host('bridge.custom.test', {
        FANTASY402_BRIDGE_URL: 'https://bridge.custom.test',
      }),
    ).toBe(true);
    expect(isFantasy402Host('plive.sportswidgets.pro', {})).toBe(false);
    expect(isFantasy402Host('ppm.sportswidgets.pro', {})).toBe(false);
    expect(isFantasy402Host('bookdeskops.com', {})).toBe(true);
    expect(isFantasy402Host('www.bookdeskops.com', {})).toBe(true);
    expect(isFantasy402Host('mcp.bookdeskops.com', {})).toBe(true);
    expect(isFantasy402Host('mcp-portal.bookdeskops.com', {})).toBe(true);
    expect(isFantasy402Host('api.bookdeskops.com', {})).toBe(true);
    expect(isFantasy402Host('', {})).toBe(false);
  });
});
