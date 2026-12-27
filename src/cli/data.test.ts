import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  SourceCoverageFeed,
  SourceCoverageReport,
  SourceCoverageStatus,
} from '../audit/source-coverage.ts';
import {
  diffCoverageReports,
  formatCoverageLines,
  loadCoverage,
  parseCollectArgs,
  REQUIRED_COVERAGE_FEEDS,
  runDataCommand,
  verifyCoverage,
} from './data.ts';

const FIXTURE_NOW_MS = Date.parse('2026-12-24T04:36:00.000Z');

function feed(
  id: string,
  label: string,
  status: SourceCoverageStatus,
  overrides: Partial<SourceCoverageFeed> = {},
): SourceCoverageFeed {
  const feedKey =
    id === 'gsLive.bets'
      ? 'gslive'
      : id === 'gsBuilder.bets'
        ? 'ppm'
        : id === 'fantasy402.live'
          ? 'fantasy402'
          : id === 'customerProfiles'
            ? 'customerProfiles'
            : id === 'customerPatterns'
              ? 'customerPatterns'
              : id === 'wagersByState'
                ? 'wagersByState'
                : id === 'clv' || id.startsWith('stream.')
                  ? (id as SourceCoverageFeed['feedKey'])
                  : 'clv';
  const windowFrom = '2026-12-06T05:00:00.000Z';
  const windowTo = '2026-12-22T01:58:30.000Z';
  return {
    id,
    feedKey,
    label,
    status,
    latestRecordAt: status === 'missing' ? null : '2026-12-22T01:58:30.000Z',
    ageHours: status === 'missing' ? null : 50.8,
    staleThresholdHours: 6,
    artifactMtime: null,
    coverageSource: `${id}.maxRecord`,
    recordTimeField: '',
    sourceWindow: { from: windowFrom, to: windowTo },
    windowFrom,
    windowTo,
    coversReportWindow: true,
    detail: 'test fixture',
    ...overrides,
  };
}

function coverageFixture(
  statuses: Partial<
    Record<
      'gsLive.bets' | 'gsBuilder.bets' | 'customerPatterns' | 'wagersByState',
      SourceCoverageStatus
    >
  > = {},
): SourceCoverageReport {
  const gsLive = statuses['gsLive.bets'] ?? 'stale';
  const ppm = statuses['gsBuilder.bets'] ?? 'stale';
  const cp = statuses['customerPatterns'] ?? 'stale';
  const wbs = statuses.wagersByState ?? 'stale';
  const feeds: SourceCoverageFeed[] = [
    feed('gsLive.bets', 'gsLive bets', gsLive, {
      windowTo: '2026-12-22T01:58:30.000Z',
      coversReportWindow: true,
    }),
    feed('gsBuilder.bets', 'gsBuilder / PPM bets', ppm, {
      latestRecordAt: '2026-12-20T21:04:57.000Z',
      ageHours: 79.7,
      windowTo: '2026-12-20T21:04:57.000Z',
      coversReportWindow: false,
    }),
    feed('customerPatterns', 'customer-patterns', cp, {
      latestRecordAt: '2026-12-15T22:15:18.796Z',
      ageHours: 198.5,
      staleThresholdHours: 1,
      windowTo: '2026-12-15T22:15:18.796Z',
      coversReportWindow: false,
    }),
    feed('customerProfiles', 'customer-profiles', 'fresh', {
      latestRecordAt: '2026-12-24T04:30:00.000Z',
      ageHours: 0.1,
      staleThresholdHours: 1,
      coverageSource: 'customerProfiles.harvest.generatedAt',
    }),
    feed('fantasy402.live', 'Fantasy402 live ticker', 'fresh', {
      latestRecordAt: '2026-12-24T04:32:58.000Z',
      ageHours: 0.1,
      staleThresholdHours: 1,
      coverageSource: 'fantasy402.bundle.asOf',
    }),
    feed('wagersByState', 'wagers-by-state (R2)', wbs, {
      latestRecordAt: '2026-12-24T04:00:30.000Z',
      ageHours: 0.6,
      staleThresholdHours: 1,
      coverageSource: 'wagersByState.json.capturedAt',
    }),
  ];
  const staleFeeds = feeds.filter((f) => f.status === 'stale').map((f) => f.id);
  const missingFeeds = feeds.filter((f) => f.status === 'missing').map((f) => f.id);
  const freshFeeds = feeds.filter((f) => f.status === 'fresh').map((f) => f.id);
  const overall: SourceCoverageStatus = missingFeeds.length
    ? 'missing'
    : staleFeeds.length
      ? 'stale'
      : 'fresh';
  const feedMap: Record<string, SourceCoverageFeed> = {};
  for (const item of feeds) feedMap[item.id] = item;
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-24T04:36:00.000Z',
    status: overall,
    feeds,
    feedMap,
    capabilities: {
      clv: {
        status: 'missing',
        available: false,
        priceSnapshots: 0,
        eventLogs: 0,
        message: 'no price snapshots / event logs',
        reason: 'no price snapshots / event logs',
        matchedLegs: null,
      },
      streams: {
        priceSnapshots: { present: false, rowCount: 0 },
        eventLogs: { present: false, rowCount: 0 },
        betLogs: { present: false, rowCount: 0 },
        activityLogs: { present: false, rowCount: 0 },
        systemPlayers: { present: false, rowCount: 0 },
        collectorBundle: { present: false, rowCount: 0 },
      },
    },
    freshFeeds,
    staleFeeds,
    missingFeeds,
    profiles: {
      harvestProfiles: 2620,
      auditUniverse: 4785,
      profilesMatched: 2238,
      matchRatePct: 46.8,
      lifetimeNetNonZero: 49,
      lifetimeVolumeNonZero: 0,
      measuredClvBpsNonZero: 42,
      sharpScoreNonZero: 49,
      measuredDelaySecNonZero: 0,
      wagerLimitUsdNonZero: 0,
      lifetimeFieldsAreUnmeasuredPlaceholders: true,
      missingByDomain: {
        gsLiveOnly: 1035,
        gsBuilderOnly: 547,
        both: 511,
        f402Only: 22,
        noDomain: 405,
        f402PlusOther: 31,
      },
    },
    missingStreams: {
      priceSnapshots: 0,
      eventLogs: 0,
      betLogs: 0,
      activityLogs: 0,
      systemPlayers: 0,
      collectorBundle: 0,
      missing: [
        'priceSnapshots',
        'eventLogs',
        'betLogs',
        'activityLogs',
        'systemPlayers',
        'collectorBundle',
      ],
    },
    clv: {
      status: 'missing',
      available: false,
      priceSnapshots: 0,
      eventLogs: 0,
      message: 'no price snapshots / event logs',
      reason: 'no price snapshots / event logs',
      matchedLegs: null,
    },
    reportWindow: { from: '2026-12-06T02:00:00.000Z', to: '2026-12-22T01:15:00.000Z' },
    sourceWindowShortfalls: ['gsBuilder.bets', 'customerPatterns'],
    scoring: {
      status: 'suppressed',
      suppressedRules: ['closing_line_sharp', 'gsLive.bets-derived scoring'],
      reasons: ['test reason'],
    },
    warnings: ['test warning'],
  };
}

function captureIo(): {
  out: string[];
  err: string[];
  io: { out: (line: string) => void; err: (line: string) => void };
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    },
  };
}

interface LiveFixtureTimes {
  gsLive: string;
  ppm: string;
  customerPatterns: string;
  customerProfiles: string;
  fantasy402: string;
  wagersByState: string;
}

const STALE_LIVE_TIMES: LiveFixtureTimes = {
  gsLive: '2026-12-22T01:58:30.000Z',
  ppm: '2026-12-20T21:04:57.000Z',
  customerPatterns: '2026-12-15T22:15:18.796Z',
  customerProfiles: '2026-12-24T04:30:00.000Z',
  fantasy402: '2026-12-24T04:32:58.000Z',
  wagersByState: '2026-12-24T02:00:00.000Z',
};

const FRESH_LIVE_TIMES: LiveFixtureTimes = {
  gsLive: '2026-12-24T04:30:00.000Z',
  ppm: '2026-12-24T04:30:00.000Z',
  customerPatterns: '2026-12-24T04:30:00.000Z',
  customerProfiles: '2026-12-24T04:30:00.000Z',
  fantasy402: '2026-12-24T04:30:00.000Z',
  wagersByState: '2026-12-24T04:30:00.000Z',
};

function ppmCsvTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} ${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())}/${date.getUTCFullYear()}`;
}

async function writeLiveFixture(
  root: string,
  outDir: string,
  times: LiveFixtureTimes = STALE_LIVE_TIMES,
): Promise<void> {
  const gsLiveDir = join(root, 'data', 'gslive');
  const ppmDir = join(root, 'data', 'ppm');
  const f402Dir = join(root, 'data', 'fantasy402');
  await mkdir(gsLiveDir, { recursive: true });
  await mkdir(ppmDir, { recursive: true });
  await mkdir(f402Dir, { recursive: true });
  await writeFile(
    join(gsLiveDir, 'bets-1.json'),
    JSON.stringify({
      r: {
        bets: [
          {
            id: 'B1',
            betGroupId: 'G1',
            partnerUserID: 'P1',
            logTime: times.gsLive,
          },
        ],
      },
    }),
    'utf8',
  );
  await writeFile(join(gsLiveDir, 'events.json'), JSON.stringify({ events: [] }), 'utf8');
  await writeFile(
    join(ppmDir, 'bet-report-1.csv'),
    [
      'Id,Bet Time,Player,Agent,Profile,Event Id,Sport / League,Event Details,Type,Market,Market Id,Period,Side,Figure,Risk,To Win,Result,EV,Bet price,Grade Time,State,Accept Type,Bet Group,Ticket,Partner',
      `L1,${ppmCsvTime(times.ppm)},P1,AG,,E1,Basketball / NBA,A vs B,straight,MONEYLINE,M1,FULL,GAME,A,10,10,0,0,-110,,win,normal,G1,T1,P`,
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    join(f402Dir, 'customer-patterns.json'),
    JSON.stringify({
      generatedAt: times.customerPatterns,
      windowDays: 30,
      rows: [],
    }),
    'utf8',
  );
  await writeFile(
    join(f402Dir, 'wagers-by-state.json'),
    JSON.stringify({
      capturedAt: times.wagersByState,
      window: {
        observedStart: times.wagersByState,
        observedEnd: times.wagersByState,
      },
    }),
    'utf8',
  );
  await writeFile(
    join(f402Dir, 'live-bundle.json'),
    JSON.stringify({
      version: 1,
      fetchedAt: times.fantasy402,
      sourceUrl: 'fixture://fantasy402',
      liveWagers: {
        freshness: { asOf: times.fantasy402 },
        provenance: { source: 'fixture' },
        wagers: [
          {
            wagerNumber: 'W1',
            customerId: 'P1',
            insertedAt: times.fantasy402,
            amountWagered: 100,
            toWinAmount: 100,
            legs: [],
          },
        ],
      },
      liveBets: {},
      kpis: {},
    }),
    'utf8',
  );
  await writeFile(
    join(outDir, 'customer-profiles-harvest.json'),
    JSON.stringify({
      fetchedAt: times.customerProfiles,
      generatedAt: times.customerProfiles,
      sourceKey: 'fixture://profiles',
      rows: [],
    }),
    'utf8',
  );
}

async function withTempCoverage(
  report: SourceCoverageReport | null,
  run: (outDir: string, cwd: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'sr-data-cli-'));
  try {
    const outDir = join(root, 'reports', 'audit', 'latest');
    await mkdir(outDir, { recursive: true });
    if (report) {
      await writeFile(
        join(outDir, 'run_summary.json'),
        JSON.stringify({
          generatedAt: '2026-12-24T04:36:00.000Z',
          sourceCoverage: report,
        }),
        'utf8',
      );
    }
    await run(outDir, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('data CLI verification', () => {
  test('accepts only fresh required feeds that cover the report window', () => {
    const stale = verifyCoverage(coverageFixture(), REQUIRED_COVERAGE_FEEDS, {
      nowMs: FIXTURE_NOW_MS,
    });
    expect(stale.ok).toBe(false);
    expect(stale.failures).toHaveLength(3);
    expect(stale.failures.join('\n')).toContain('gsLive.bets: stale');
    expect(stale.failures.join('\n')).toContain('gsBuilder.bets: stale');
    expect(stale.failures.join('\n')).toContain('customerPatterns: stale');
    expect(stale.warnings.join('\n')).toContain('CLV unavailable');
    expect(stale.warnings.join('\n')).toContain('wagersByState: stale');

    const freshReport = coverageFixture({
      'gsLive.bets': 'fresh',
      'gsBuilder.bets': 'fresh',
      customerPatterns: 'fresh',
      wagersByState: 'fresh',
    });
    // PPM/customer-patterns fixtures end before the report window: fresh records are not enough.
    const shortfall = verifyCoverage(freshReport, REQUIRED_COVERAGE_FEEDS, {
      nowMs: FIXTURE_NOW_MS,
    });
    expect(shortfall.ok).toBe(false);
    expect(shortfall.failures.join('\n')).toContain('before report window end');

    const fullyCovered: SourceCoverageReport = {
      ...freshReport,
      feeds: freshReport.feeds.map((f) => ({ ...f, coversReportWindow: true })),
    };
    expect(
      verifyCoverage(fullyCovered, REQUIRED_COVERAGE_FEEDS, { nowMs: FIXTURE_NOW_MS }).ok,
    ).toBe(true);
    const staleSnapshot = verifyCoverage(fullyCovered, REQUIRED_COVERAGE_FEEDS, {
      nowMs: FIXTURE_NOW_MS + 2 * 3_600_000,
    });
    expect(staleSnapshot.ok).toBe(false);
    expect(staleSnapshot.failures.join('\n')).toContain('sourceCoverage snapshot is 2.0h old');
    expect(staleSnapshot.failures.join('\n')).toContain(
      'exceeding the tightest required threshold 1h',
    );
    const strictFailed = verifyCoverage(fullyCovered, REQUIRED_COVERAGE_FEEDS, {
      strict: true,
      nowMs: FIXTURE_NOW_MS,
    });
    expect(strictFailed.ok).toBe(false);
    expect(strictFailed.failures.join('\n')).toContain('CLV unavailable');
    expect(strictFailed.failures.join('\n')).toContain('scoring suppressed');
    const strictPass: SourceCoverageReport = {
      ...fullyCovered,
      clv: {
        status: 'fresh',
        available: true,
        priceSnapshots: 2,
        eventLogs: 1,
        message: 'priceSnapshots=2, eventLogs=1',
        reason: 'price snapshots and event logs available',
        matchedLegs: 42,
      },
      scoring: { status: 'allowed', suppressedRules: [], reasons: [] },
    };
    expect(
      verifyCoverage(strictPass, REQUIRED_COVERAGE_FEEDS, {
        strict: true,
        nowMs: FIXTURE_NOW_MS,
      }).ok,
    ).toBe(true);
    expect(REQUIRED_COVERAGE_FEEDS).toEqual(['gsLive.bets', 'gsBuilder.bets', 'customerPatterns']);
  });

  test('formats feed status, CLV unavailable and profile fill', () => {
    const lines = formatCoverageLines(coverageFixture(), {
      runGeneratedAt: '2026-12-24T04:36:00.000Z',
    });
    const text = lines.join('\n');
    expect(text).toContain('Source coverage: STALE');
    expect(text).toContain('[STALE  ] gsLive bets');
    expect(text).toContain('latest 2026-12-22T01:58:30.000Z');
    expect(text).toContain('CLV: UNAVAILABLE');
    expect(text).toContain('no price snapshots / event logs');
    expect(text).toContain('Profiles: 2238/4785 matched (46.8%)');
    expect(text).toContain('lifetimeNet fill 49/2620');
    expect(text).toContain('unmeasured placeholders, not $0');
    expect(text).toContain('does not reach report window end');
    expect(text).toContain(
      'Grounding (D/M; pass runSummary or run `securereview data status` with run_summary.json for C): Determination=',
    );
    expect(text).not.toContain('Grounding (D/C/M):');

    const withSummary = formatCoverageLines(coverageFixture(), {
      runSummary: { reconciliationGatePassed: true, settlementMismatches: 0 },
    }).join('\n');
    expect(withSummary).toContain('Grounding (D/C/M): Determination=');
    expect(withSummary).toContain('Certifiability=discharged (voucher)');
  });

  test('formats threshold rationale with --verbose', () => {
    const text = formatCoverageLines(coverageFixture(), {
      verbose: true,
      env: {},
    }).join('\n');
    expect(text).toContain('Feed              Status   Threshold  Cadence  Missed  Rationale');
    expect(text).toContain('customerProfiles');
    expect(text).toContain('10min');
    expect(text).toContain('Same 10-min R2 cycle');
    expect(text).toContain('Manual browser export');
  });

  test('diffCoverageReports flags stale snapshots and per-feed status changes', () => {
    const stored = coverageFixture();
    const live = {
      ...stored,
      generatedAt: new Date(FIXTURE_NOW_MS).toISOString(),
      feeds: stored.feeds.map((f) =>
        f.id === 'gsLive.bets' ? { ...f, status: 'fresh' as const } : f,
      ),
    };
    const diff = diffCoverageReports(live, stored, {
      nowMs: FIXTURE_NOW_MS + 3 * 3_600_000,
      env: {},
    });
    expect(diff.snapshotTooOld).toBe(true);
    expect(diff.snapshotAgeHours).toBeCloseTo(3, 5);
    expect(diff.feedsDiffering).toContainEqual({
      feedKey: 'gslive',
      storedStatus: 'stale',
      liveStatus: 'fresh',
      storedLatest: '2026-12-22T01:58:30.000Z',
      liveLatest: '2026-12-22T01:58:30.000Z',
    });
    expect(diffCoverageReports(live, null, { nowMs: FIXTURE_NOW_MS }).snapshotTooOld).toBe(true);
  });
});

describe('runDataCommand', () => {
  test('status --json returns live coverage plus diff against stored snapshot', async () => {
    await withTempCoverage(coverageFixture(), async (outDir, cwd) => {
      await writeLiveFixture(cwd, outDir);
      const jsonCapture = captureIo();
      const jsonCode = await runDataCommand(['status', '--json'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: jsonCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(jsonCode).toBe(0);
      const parsed = JSON.parse(jsonCapture.out.join('\n')) as {
        schemaVersion: number;
        live: SourceCoverageReport;
        stored: SourceCoverageReport;
        diff: { snapshotTooOld: boolean; feedsDiffering: unknown[] };
      };
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.live.status).toBe('stale');
      expect(parsed.live.feeds.find((f) => f.id === 'gsLive.bets')?.latestRecordAt).toBe(
        '2026-12-22T01:58:30.000Z',
      );
      expect(parsed.stored.status).toBe('stale');
      expect(parsed.diff.snapshotTooOld).toBe(false);
      expect(parsed.diff.feedsDiffering).toEqual([]);

      const textCapture = captureIo();
      const textCode = await runDataCommand(['status', '--out-dir', outDir, '--json'], {
        cwd,
        env: {},
        io: textCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(textCode).toBe(0);
      expect(textCapture.out.join('\n')).toContain('"schemaVersion": 1');

      const prettyCapture = captureIo();
      await runDataCommand(['status', '--out-dir', outDir], {
        cwd,
        env: {},
        io: prettyCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(prettyCapture.out.join('\n')).toContain('Source coverage: STALE');
      expect(prettyCapture.out.join('\n')).toContain('Stored snapshot vs live:');
      expect(prettyCapture.out.join('\n')).toContain(
        'No feed status differs from stored snapshot.',
      );

      const verboseCapture = captureIo();
      await runDataCommand(['status', '--verbose'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: verboseCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(verboseCapture.out.join('\n')).toContain('Feed              Status   Threshold');
      expect(verboseCapture.out.join('\n')).toContain('Same 10-min R2 cycle');
    });
  });

  test('verify exits 1 on stale live feeds and 0 once all required feeds are fresh', async () => {
    await withTempCoverage(coverageFixture(), async (outDir, cwd) => {
      await writeLiveFixture(cwd, outDir, STALE_LIVE_TIMES);
      const staleCapture = captureIo();
      const staleCode = await runDataCommand(['verify'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: staleCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(staleCode).toBe(1);
      expect(staleCapture.err.join('\n')).toContain('Verify failed');
      expect(staleCapture.err.join('\n')).toContain('gsLive.bets: stale');
      expect(staleCapture.err.join('\n')).toContain('customerPatterns: stale');

      const freshReport = coverageFixture({
        'gsLive.bets': 'fresh',
        'gsBuilder.bets': 'fresh',
        customerPatterns: 'fresh',
        wagersByState: 'fresh',
      });
      const freshCovered: SourceCoverageReport = {
        ...freshReport,
        generatedAt: new Date(FIXTURE_NOW_MS).toISOString(),
        feeds: freshReport.feeds.map((f) => ({ ...f, coversReportWindow: true })),
      };
      await writeFile(
        join(outDir, 'run_summary.json'),
        JSON.stringify({
          generatedAt: new Date(FIXTURE_NOW_MS).toISOString(),
          sourceCoverage: freshCovered,
        }),
        'utf8',
      );
      await writeLiveFixture(cwd, outDir, FRESH_LIVE_TIMES);
      const freshCapture = captureIo();
      const freshCode = await runDataCommand(['verify', '--json'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: freshCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(freshCode).toBe(0);
      expect(JSON.parse(freshCapture.out.join('\n'))).toMatchObject({ ok: true, failures: [] });

      await writeFile(
        join(outDir, 'customer-profiles-harvest.json'),
        JSON.stringify({
          fetchedAt: '2026-12-24T02:36:00.000Z',
          generatedAt: '2026-12-24T02:36:00.000Z',
          sourceKey: 'fixture://profiles',
          rows: [],
        }),
        'utf8',
      );
      const profilesCapture = captureIo();
      const profilesCode = await runDataCommand(['verify'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: profilesCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(profilesCode).toBe(1);
      expect(profilesCapture.err.join('\n')).toContain('customerProfiles: stale');
    });
  });

  test('verify fails when live feeds diverge from a fresh stored snapshot or snapshot is stale', async () => {
    await withTempCoverage(coverageFixture(), async (outDir, cwd) => {
      const freshReport = coverageFixture({
        'gsLive.bets': 'fresh',
        'gsBuilder.bets': 'fresh',
        customerPatterns: 'fresh',
        wagersByState: 'fresh',
      });
      const freshCovered: SourceCoverageReport = {
        ...freshReport,
        generatedAt: new Date(FIXTURE_NOW_MS).toISOString(),
        feeds: freshReport.feeds.map((f) => ({ ...f, coversReportWindow: true })),
      };
      await writeFile(
        join(outDir, 'run_summary.json'),
        JSON.stringify({
          generatedAt: new Date(FIXTURE_NOW_MS).toISOString(),
          sourceCoverage: freshCovered,
        }),
        'utf8',
      );
      await writeLiveFixture(cwd, outDir, STALE_LIVE_TIMES);
      const divergeCapture = captureIo();
      const divergeCode = await runDataCommand(['verify', '--json'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: divergeCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(divergeCode).toBe(1);
      const diverge = JSON.parse(divergeCapture.out.join('\n')) as {
        ok: boolean;
        failures: string[];
        diff: ReturnType<typeof diffCoverageReports>;
      };
      expect(diverge.ok).toBe(false);
      expect(diverge.failures.join('\n')).toContain('gsLive.bets: stale');
      expect(diverge.diff.feedsDiffering).toContainEqual({
        feedKey: 'gslive',
        storedStatus: 'fresh',
        liveStatus: 'stale',
        storedLatest: '2026-12-22T01:58:30.000Z',
        liveLatest: '2026-12-22T01:58:30.000Z',
      });

      const oldCovered = {
        ...freshCovered,
        generatedAt: new Date(FIXTURE_NOW_MS - 3 * 3_600_000).toISOString(),
      };
      await writeFile(
        join(outDir, 'run_summary.json'),
        JSON.stringify({
          generatedAt: new Date(FIXTURE_NOW_MS - 3 * 3_600_000).toISOString(),
          sourceCoverage: oldCovered,
        }),
        'utf8',
      );
      await writeLiveFixture(cwd, outDir, FRESH_LIVE_TIMES);
      const staleCapture = captureIo();
      const staleCode = await runDataCommand(['verify', '--json'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: staleCapture.io,
        nowMs: FIXTURE_NOW_MS,
      });
      expect(staleCode).toBe(1);
      const stale = JSON.parse(staleCapture.out.join('\n')) as { failures: string[] };
      expect(stale.failures.join('\n')).toContain('sourceCoverage snapshot is 3.0h old');
      expect(stale.failures.join('\n')).toContain('exceeding the tightest required threshold 1h');
    });
  });

  test('missing run_summary or missing sourceCoverage fails closed with guidance', async () => {
    await withTempCoverage(null, async (outDir, cwd) => {
      const missing = captureIo();
      const code = await runDataCommand(['status'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: missing.io,
      });
      expect(code).toBe(1);
      expect(missing.err.join('\n')).toContain('No run_summary.json');

      await writeFile(
        join(outDir, 'run_summary.json'),
        JSON.stringify({ generatedAt: '2026-12-24T04:36:00.000Z' }),
        'utf8',
      );
      const noCoverage = captureIo();
      const code2 = await runDataCommand(['verify'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: noCoverage.io,
      });
      expect(code2).toBe(1);
      expect(noCoverage.err.join('\n')).toContain('has no sourceCoverage');
      await expect(loadCoverage(outDir)).rejects.toThrow('has no sourceCoverage');
    });
  });

  test('where documents the real exporters and env variables', async () => {
    const capture = captureIo();
    const code = await runDataCommand(['where'], { cwd: process.cwd(), env: {}, io: capture.io });
    expect(code).toBe(0);
    const text = capture.out.join('\n');
    expect(text).toContain('scripts/gslive-collect.browser.js');
    expect(text).toContain('gslive-audit-bundle-*.json');
    expect(text).toContain('gsbuilder-audit-bundle-*.json');
    expect(text).toContain('securereview data collect gslive');
    expect(text).toContain('securereview data collect gsbuilder');
    expect(text).toContain('ppm-bets-*.csv');
    expect(text).toContain('AUDIT_GSBUILDER_DIR');
    expect(text).toContain('AUDIT_PPM_DIR');
    expect(text).toContain('AUDIT_GSLIVE_DIR');
    expect(text).toContain('AUDIT_DATA_DIR');
    expect(text).toContain('AUDIT_OUT_DIR');
  });

  test('warns on legacy env aliases and prefers canonical names', async () => {
    const legacy = captureIo();
    const legacyCode = await runDataCommand(['help'], {
      env: { AUDIT_GSBUILDER_DIR: '/legacy/ppm', AUDIT_DATA_DIR: '/legacy/gslive' },
      io: legacy.io,
    });
    expect(legacyCode).toBe(0);
    expect(legacy.err.join('\n')).toContain('AUDIT_GSBUILDER_DIR is deprecated');
    expect(legacy.err.join('\n')).toContain('AUDIT_PPM_DIR');
    expect(legacy.err.join('\n')).toContain('AUDIT_DATA_DIR is deprecated');
    expect(legacy.err.join('\n')).toContain('AUDIT_GSLIVE_DIR');

    const canonical = captureIo();
    await runDataCommand(['help'], {
      env: {
        AUDIT_PPM_DIR: '/canonical/ppm',
        AUDIT_GSBUILDER_DIR: '/legacy/ppm',
        AUDIT_GSLIVE_DIR: '/canonical/gslive',
        AUDIT_DATA_DIR: '/legacy/gslive',
      },
      io: canonical.io,
    });
    expect(canonical.err.join('\n')).toContain('Both AUDIT_PPM_DIR and legacy AUDIT_GSBUILDER_DIR');
    expect(canonical.err.join('\n')).toContain('Both AUDIT_GSLIVE_DIR and legacy AUDIT_DATA_DIR');
  });

  test('watch --once reports status without rebuilding when no input is newer', async () => {
    await withTempCoverage(coverageFixture(), async (outDir, cwd) => {
      const capture = captureIo();
      const code = await runDataCommand(['watch', '--once'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir },
        io: capture.io,
      });
      expect(code).toBe(0);
      expect(capture.out.join('\n')).toContain('Source coverage: STALE');
      expect(capture.out.join('\n')).toContain('No newer local input files');
      expect(capture.out.join('\n')).not.toContain('Newer input files detected');
    });
  });

  test('watch --once detects newer gsbuilder-audit-bundle JSON in ppmDir', async () => {
    await withTempCoverage(coverageFixture(), async (outDir, cwd) => {
      const ppmDir = join(cwd, 'data', 'ppm');
      await mkdir(ppmDir, { recursive: true });
      await Bun.sleep(20);
      await writeFile(join(ppmDir, 'gsbuilder-audit-bundle-20261227-010000.json'), '{}', 'utf8');
      const capture = captureIo();
      await runDataCommand(['watch', '--once'], {
        cwd,
        env: { AUDIT_OUT_DIR: outDir, AUDIT_PPM_DIR: ppmDir },
        io: capture.io,
      });
      expect(capture.out.join('\n')).toContain('Newer input files detected');
      expect(capture.out.join('\n')).not.toContain('No newer local input files');
    });
  });

  test('unknown data subcommands print usage and return 1', async () => {
    const capture = captureIo();
    const code = await runDataCommand(['bogus'], { env: {}, io: capture.io });
    expect(code).toBe(1);
    expect(capture.err.join('\n')).toContain('Unknown data subcommand: bogus');
  });

  test('collect argument parsing preserves target and flag values', () => {
    expect(parseCollectArgs(['f402', '--out-dir', '/tmp/out', '--no-rebuild'])).toEqual({
      target: 'f402',
      flagArgs: ['--out-dir', '/tmp/out', '--no-rebuild'],
      noRebuild: true,
    });
    expect(parseCollectArgs(['--out-dir', '/tmp/out', 'r2'])).toEqual({
      target: 'r2',
      flagArgs: ['--out-dir', '/tmp/out'],
      noRebuild: false,
    });
    expect(parseCollectArgs(['gslive', '--no-rebuild'])).toEqual({
      target: 'gslive',
      flagArgs: ['--no-rebuild'],
      noRebuild: true,
    });
    expect(parseCollectArgs(['gsbuilder'])).toEqual({
      target: 'gsbuilder',
      flagArgs: [],
      noRebuild: false,
    });
    expect(
      parseCollectArgs([
        'gslive',
        '--from',
        '2026-12-20T00:00:00Z',
        '--to',
        '2026-12-24T00:00:00Z',
        '--partner-id',
        '118',
        '--max-log-bets',
        '50',
        '--max-event-logs',
        '20',
      ]),
    ).toEqual({
      target: 'gslive',
      flagArgs: [
        '--from',
        '2026-12-20T00:00:00Z',
        '--to',
        '2026-12-24T00:00:00Z',
        '--partner-id',
        '118',
        '--max-log-bets',
        '50',
        '--max-event-logs',
        '20',
      ],
      noRebuild: false,
    });
    expect(parseCollectArgs(['bogus'])).toBeNull();
    expect(parseCollectArgs(['--out-dir', 'r2'])).toBeNull();
    expect(parseCollectArgs(['f402', '--data-dir', 'gslive'])).toEqual({
      target: 'f402',
      flagArgs: ['--data-dir', 'gslive'],
      noRebuild: false,
    });
  });

  test('watch rejects unknown --collect targets and lists gslive/gsbuilder', async () => {
    const capture = captureIo();
    const code = await runDataCommand(['watch', '--once', '--collect', 'bogus'], {
      env: {},
      io: capture.io,
    });
    expect(code).toBe(1);
    expect(capture.err.join('\n')).toContain('--collect must be f402, r2, gslive, or gsbuilder');
  });

  test('watch rejects --collect without a target value', async () => {
    const capture = captureIo();
    const code = await runDataCommand(['watch', '--once', '--collect'], {
      env: {},
      io: capture.io,
    });
    expect(code).toBe(1);
    expect(capture.err.join('\n')).toContain('--collect must be f402, r2, gslive, or gsbuilder');
  });

  test('collect gslive validates flag values before making network calls', async () => {
    const badFrom = captureIo();
    expect(
      await runDataCommand(['collect', 'gslive', '--from', 'not-a-date', '--no-rebuild'], {
        env: { AUDIT_TOOLS_LIVE_NETWORK: '1' },
        io: badFrom.io,
      }),
    ).toBe(1);
    expect(badFrom.err.join('\n')).toContain('Invalid --from timestamp');

    const badLogs = captureIo();
    expect(
      await runDataCommand(['collect', 'gsbuilder', '--max-log-bets', '-1', '--no-rebuild'], {
        env: { AUDIT_TOOLS_LIVE_NETWORK: '1' },
        io: badLogs.io,
      }),
    ).toBe(1);
    expect(badLogs.err.join('\n')).toContain('--max-log-bets must be a non-negative integer');
  });

  test('collect refuses cleanly when AUDIT_TOOLS_LIVE_NETWORK disables live network access', async () => {
    const capture = captureIo();
    const code = await runDataCommand(['collect', 'r2', '--no-rebuild'], {
      env: {},
      io: capture.io,
    });
    expect(code).toBe(1);
    expect(capture.err.join('\n')).toContain('AUDIT_TOOLS_LIVE_NETWORK');
    expect(capture.err.join('\n')).toContain('data collect r2');

    const offCapture = captureIo();
    const offCode = await runDataCommand(['collect', 'r2', '--no-rebuild'], {
      env: { AUDIT_TOOLS_LIVE_NETWORK: 'off' },
      io: offCapture.io,
    });
    expect(offCode).toBe(1);
    expect(offCapture.err.join('\n')).toContain('AUDIT_TOOLS_LIVE_NETWORK');
  });

  test('collect f402 and watch --collect f402 fail closed with [PAUSED] when FANTASY402_ALLOW_LIVE is unset', async () => {
    const c1 = captureIo();
    expect(await runDataCommand(['collect', 'f402', '--no-rebuild'], { env: {}, io: c1.io })).toBe(
      1,
    );
    expect(c1.err.join('\n')).toContain('[PAUSED]');

    const c2 = captureIo();
    expect(
      await runDataCommand(['watch', '--once', '--collect', 'f402'], { env: {}, io: c2.io }),
    ).toBe(1);
    expect(c2.err.join('\n')).toContain('[PAUSED]');
  });

  test('f402-exports inspects local manual exports offline and where documents filenames', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cli-f402-exports-'));
    try {
      const empty = captureIo();
      expect(
        await runDataCommand(['f402-exports', '--json', '--dir', dir], { env: {}, io: empty.io }),
      ).toBe(0);
      expect(JSON.parse(empty.out.join('\n'))).toEqual({
        dir,
        loaded: false,
        exports: null,
      });

      await writeFile(
        join(dir, 'closing-line-2026-12-24.csv'),
        'Customer,Beat Line,Total Bets,Percentage,Win/Loss\nP1,12,20,60%,500\n',
      );
      await writeFile(
        join(dir, 'deleted-wagers-2026-12-24.csv'),
        'Customer ID,Date/Time deleted,Scheduled,Risk\nP1,2026-12-24T20:10:00Z,2026-12-24T20:00:00Z,250\n',
      );
      const populated = captureIo();
      expect(
        await runDataCommand(['f402-exports', '--json', '--dir', dir], {
          env: {},
          io: populated.io,
        }),
      ).toBe(0);
      const parsed = JSON.parse(populated.out.join('\n')) as {
        loaded: boolean;
        exports: {
          closingLineAnalysis: { sharpClvPlayers: number };
          deletedWagers: { postStartDeleted: number };
        };
      };
      expect(parsed.loaded).toBe(true);
      expect(parsed.exports.closingLineAnalysis.sharpClvPlayers).toBe(1);
      expect(parsed.exports.deletedWagers.postStartDeleted).toBe(1);

      const whereOut = captureIo();
      expect(await runDataCommand(['where'], { env: {}, io: whereOut.io })).toBe(0);
      expect(whereOut.out.join('\n')).toContain('f402-exports');
      expect(whereOut.out.join('\n')).toContain('deleted-wagers');
      expect(whereOut.out.join('\n')).toContain('AUDIT_R2_DIR');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('data feeds classifies active/unread/misplaced/orphan files and migrate-r2 moves safely', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'cli-feeds-migrate-'));
    const outDir = join(cwd, 'reports', 'audit', 'latest');
    try {
      await mkdir(join(cwd, 'data', 'gslive'), { recursive: true });
      await mkdir(join(cwd, 'data', 'ppm'), { recursive: true });
      await mkdir(join(cwd, 'data', 'fantasy402'), { recursive: true });
      await mkdir(outDir, { recursive: true });

      await writeFile(join(cwd, 'data', 'gslive', 'gslive-audit-bundle-20261224.json'), '{}');
      await writeFile(join(cwd, 'data', 'gslive', 'bets-all-118-log.json'), '[]');
      await writeFile(join(cwd, 'data', 'gslive', 'events-wide-118.json'), '[]');
      await writeFile(join(cwd, 'data', 'gslive', 'events-all-118.json'), '[]');
      await writeFile(join(cwd, 'data', 'gslive', 'summary-PQ156-day1.json'), '{}');
      await writeFile(join(cwd, 'data', 'ppm', 'bet-report.csv'), 'id\n');
      await writeFile(join(cwd, 'data', 'fantasy402', 'live-bundle.json'), '{}');
      await writeFile(join(cwd, 'data', 'fantasy402', 'customer-patterns.json'), '{"rows":[]}');
      await writeFile(join(cwd, 'data', 'fantasy402', 'wagers-by-state.json'), '{"states":[]}');
      await writeFile(join(outDir, 'customer-profiles-harvest.json'), '{"rows":[]}');
      await writeFile(join(cwd, 'data', 'profiles-customer-profiles-raw.json'), '{}');

      const feedsCap = captureIo();
      expect(await runDataCommand(['feeds', '--json'], { cwd, env: {}, io: feedsCap.io })).toBe(0);
      const feedsJson = JSON.parse(feedsCap.out.join('\n')) as {
        domains: Array<{
          domain: string;
          canonicalFileUrl?: string;
          canonicalR2Urls?: string[];
          resolvedR2Endpoint?: string | null;
          resolvedR2Server?: {
            protocol: string;
            hostname: string;
            port: number;
            host: string;
            origin: string;
            jurisdiction: string | null;
            virtualHosted: boolean;
          } | null;
          activeFiles: string[];
          unreadOrSupersededFiles: string[];
          misplacedFiles: Array<{ file: string }>;
        }>;
        orphanFilesInDataRoot: string[];
      };
      const gs = feedsJson.domains.find((d) => d.domain === 'gslive')!;
      expect(gs.activeFiles).toEqual([
        'bets-all-118-log.json',
        'events-wide-118.json',
        'gslive-audit-bundle-20261224.json',
      ]);
      expect(gs.unreadOrSupersededFiles).toEqual([
        'events-all-118.json',
        'summary-PQ156-day1.json',
      ]);
      const r2Before = feedsJson.domains.find((d) => d.domain === 'r2')!;
      expect(r2Before.canonicalFileUrl?.startsWith('file:///')).toBe(true);
      expect(r2Before.canonicalR2Urls).toEqual([
        'r2://sportsdesk-ops-reports/customer-patterns/latest.json',
        'r2://sportsdesk-ops-reports/wagers-by-state/latest.json',
        'r2://sportsdesk-ops-reports/customer-profiles/latest.json',
      ]);
      expect(r2Before.resolvedR2Endpoint).toBeNull();
      expect(r2Before.resolvedR2Server).toBeNull();
      expect(r2Before.misplacedFiles.map((m) => m.file).sort()).toEqual([
        'customer-patterns.json',
        'customer-profiles-harvest.json',
        'wagers-by-state.json',
      ]);
      expect(feedsJson.orphanFilesInDataRoot).toEqual(['profiles-customer-profiles-raw.json']);

      // Dry-run must not mutate disk.
      const dryCap = captureIo();
      expect(
        await runDataCommand(['migrate-r2', '--dry-run', '--json'], {
          cwd,
          env: {},
          io: dryCap.io,
        }),
      ).toBe(0);
      const dryJson = JSON.parse(dryCap.out.join('\n')) as { dryRun: boolean; movedCount: number };
      expect(dryJson.dryRun).toBe(true);
      expect(dryJson.movedCount).toBe(0);
      expect(
        await Bun.file(join(cwd, 'data', 'fantasy402', 'customer-patterns.json')).exists(),
      ).toBe(true);

      // Real move relocates all 3 sidecars into data/r2/.
      const moveCap = captureIo();
      expect(await runDataCommand(['migrate-r2', '--json'], { cwd, env: {}, io: moveCap.io })).toBe(
        0,
      );
      const moveJson = JSON.parse(moveCap.out.join('\n')) as { movedCount: number };
      expect(moveJson.movedCount).toBe(3);
      expect(await Bun.file(join(cwd, 'data', 'r2', 'customer-patterns.json')).exists()).toBe(true);
      expect(await Bun.file(join(cwd, 'data', 'r2', 'wagers-by-state.json')).exists()).toBe(true);
      expect(
        await Bun.file(join(cwd, 'data', 'r2', 'customer-profiles-harvest.json')).exists(),
      ).toBe(true);
      expect(
        await Bun.file(join(cwd, 'data', 'fantasy402', 'customer-patterns.json')).exists(),
      ).toBe(false);
      expect(await Bun.file(join(outDir, 'customer-profiles-harvest.json')).exists()).toBe(false);

      // Feeds report now shows zero misplaced files and 3 active R2 files.
      const feedsAfter = captureIo();
      expect(await runDataCommand(['feeds', '--json'], { cwd, env: {}, io: feedsAfter.io })).toBe(
        0,
      );
      const afterJson = JSON.parse(feedsAfter.out.join('\n')) as {
        domains: Array<{
          domain: string;
          activeFiles: string[];
          misplacedFiles: Array<{ file: string }>;
        }>;
      };
      const r2After = afterJson.domains.find((d) => d.domain === 'r2')!;
      expect(r2After.misplacedFiles).toEqual([]);
      expect(r2After.activeFiles.sort()).toEqual([
        'customer-patterns.json',
        'customer-profiles-harvest.json',
        'wagers-by-state.json',
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
