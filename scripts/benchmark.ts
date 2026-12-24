import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AUDIT_POLICIES, simulatePolicyOnCustomers } from '../src/audit/policy.ts';
import type { ProfileLeg } from '../src/audit/profiling-data.ts';
import { aggregateSlices, medianOf } from '../src/audit/slice-analytics.ts';
import { loadAuditBotStore } from '../src/bot/store.ts';
import { elapsedMsSince, startMonotonicTimer } from '../src/core/monotonic-timer.ts';
const AUDIT_CONS = AUDIT_POLICIES.conservative;
import { queryLookalikesTool } from '../src/audit/lookalikes-tool.ts';
import { runSnapshotPredictions, type SnapshotFeatureRow } from '../src/audit/predictor.ts';
import { buildAuditExportBundle } from '../src/bot/export-bundle.ts';

export interface BenchResults {
  storeLoadMs: number;
  sliceNetUsdP50Ms: number;
  sliceCompositeP50Ms: number;
  sliceLatencySortP50Ms: number;
  lookalikesP50Ms: number;
  policySimMs: number;
  zipBundleMs: number;
  snapshotPredictP50Ms: number;
  peakRssMb: number;
}

export type MetricKey = Exclude<keyof BenchResults, 'peakRssMb'>;

export const GATED_METRICS: readonly MetricKey[] = [
  'storeLoadMs',
  'sliceNetUsdP50Ms',
  'sliceCompositeP50Ms',
  'sliceLatencySortP50Ms',
  'lookalikesP50Ms',
  'policySimMs',
  'zipBundleMs',
  'snapshotPredictP50Ms',
];

function makeLeg(i: number): ProfileLeg {
  const markets = ['SPREAD', 'TOTAL', 'MONEYLINE'] as const;
  const periods = ['FULL_GAME', 'Q1', 'Q2', '1H', '2H'] as const;
  const subs = ['NBA', 'NFL', 'NCAAB', 'MLB'] as const;
  const m = markets[i % markets.length]!;
  const cPeriod = periods[(i * 7) % periods.length]!;
  const win = i % 3 !== 0;
  return {
    domain: i % 5 === 0 ? 'gsbuilder' : 'gslive',
    playerId: 'PLR' + String(i % 2400).padStart(4, '0'),
    agent: 'AG' + (i % 40),
    profile: 'PROFILE_' + (i % 6),
    betType: i % 4 === 0 ? 'parlay' : 'straight',
    ticketId: 'TK' + i,
    legId: 'LG' + i,
    eventId: 'EV' + (i % 5000),
    sport: i % 2 === 0 ? 'BASKETBALL' : 'FOOTBALL',
    subSport: subs[i % subs.length]!,
    marketId: String(10 + (i % 20)),
    marketKind: m.toLowerCase(),
    marketLabel: m,
    canonicalMarket: m,
    period: cPeriod,
    canonicalPeriod: cPeriod,
    periodGroup: cPeriod.startsWith('Q') ? 'QUARTER' : 'GAME',
    odds: 1.91 + (i % 7) * 0.05,
    openingOdds: 1.95,
    outcome: win ? 'win' : 'loss',
    riskUsd: 50 + (i % 200),
    netUsd: win ? 45 + (i % 30) : -(50 + (i % 200)),
    riskBasis: 'leg',
    evUsd: (i % 11) - 5,
    uncorrelatedOdds: 1.95,
    acceptLatencySec: 2 + (i % 25),
    configuredDelaySec: 3,
    acceptCode: 'OK',
    acceptAnyMove: i % 5 === 0,
    supplementalState: i % 17 === 0 ? 'REJECTED' : '',
    feedSource: i % 9 === 0 ? 'omega' : 'main',
    gradeAfterResultSec: 30 + (i % 120),
    betToGradeSec: 120 + (i % 600),
    live: i % 3 !== 0,
    ipAddress: '10.0.' + (i % 200) + '.' + (i % 50),
    timestamp: 1_700_000_000 + i * 60,
  };
}

function csvOf(cols: readonly string[], rows: readonly string[][]): string {
  return cols.join(',') + '\n' + rows.map((r) => r.join(',')).join('\n') + '\n';
}

export async function buildBenchStoreDir(): Promise<{ dir: string; legs: ProfileLeg[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'bench-store-'));
  const legs = Array.from({ length: 20_000 }, (_, i) => makeLeg(i));
  await writeFile(
    join(dir, 'run_summary.json'),
    JSON.stringify({ generatedAt: '2026-12-23T00:00:00Z', tickets: 20000 }),
  );

  const psRows: string[][] = [];
  const fRows: string[][] = [];
  for (let i = 0; i < 2000; i++) {
    const id = 'PLR' + String(i).padStart(4, '0');
    psRows.push([
      id,
      i % 3 === 0 ? 'none' : 'medium',
      String(120 + (i % 50)),
      String(3000 + i),
      String(200 + i),
      '2.2',
      '2.4',
      '2.5',
      'BASKETBALL',
    ]);
    fRows.push([id, String(150 + (i % 40)), '0.2', '428916']);
  }
  await writeFile(
    join(dir, 'player_scores.csv'),
    csvOf(
      [
        'playerId',
        'severity',
        'tickets',
        'risk',
        'profit',
        'winZ',
        'profitZ',
        'cusumWinRatio',
        'topSport',
      ],
      psRows,
    ),
  );
  await writeFile(
    join(dir, 'player_forensics.csv'),
    csvOf(['playerId', 'profitExcludingTopWin', 'topWinShare', 'userGroupIds'], fRows),
  );
  await writeFile(
    join(dir, 'player_patterns.csv'),
    csvOf(
      ['playerId', 'patterns'],
      psRows.map((r) => [r[0]!, 'flat_staker;live_only']),
    ),
  );
  await writeFile(
    join(dir, 'data_quality_issues.csv'),
    csvOf(
      ['playerId', 'code'],
      Array.from({ length: 500 }, (_, i) => [
        'PLR' + String(i % 2000).padStart(4, '0'),
        'CHECK_' + (i % 4),
      ]),
    ),
  );
  await writeFile(
    join(dir, 'customer_audit.csv'),
    csvOf(
      ['customerId', 'auditScore', 'tier'],
      Array.from({ length: 3000 }, (_, i) => [
        'C' + i,
        String(i % 100),
        i % 100 >= 50 ? 'high' : i % 100 >= 25 ? 'medium' : 'watch',
      ]),
    ),
  );
  await writeFile(
    join(dir, 'profiling_legs.json'),
    JSON.stringify({ version: 1, fingerprint: 'bench', builtAt: '2026-12-23T00:00:00Z', legs }),
  );
  return { dir, legs };
}

export { elapsedMsSince, startMonotonicTimer } from '../src/core/monotonic-timer.ts';

function benchMedian(fn: () => unknown, runs: number): Promise<number> {
  return (async () => {
    // 2 warmups
    await fn();
    await fn();
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      // Bun.nanoseconds() is a monotonic high-resolution process timer; convert ns -> ms.
      const start = startMonotonicTimer();
      await fn();
      times.push(elapsedMsSince(start));
    }
    return round2(medianOf(times) ?? 0);
  })();
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export async function runBenchmarks(): Promise<BenchResults> {
  const { dir, legs } = await buildBenchStoreDir();
  try {
    const storeLoadMs = await benchMedian(async () => {
      await loadAuditBotStore(dir);
    }, 5);
    const store = await loadAuditBotStore(dir);
    const customerClv = { byId: new Map<string, number>(), byStem: new Map<string, number[]>() };
    const clvMap = new Map<string, number>();

    const sliceNetUsdP50Ms = await benchMedian(
      () =>
        aggregateSlices(legs, clvMap, customerClv, {
          dimension: 'player',
          sortBy: 'netUsd',
          minCount: 5,
          limit: 25,
        }),
      11,
    );
    const sliceCompositeP50Ms = await benchMedian(
      () =>
        aggregateSlices(legs, clvMap, customerClv, {
          dimension: 'subSport_market_period',
          sortBy: 'netUsd',
          minCount: 5,
          limit: 25,
        }),
      11,
    );
    const sliceLatencySortP50Ms = await benchMedian(
      () =>
        aggregateSlices(legs, clvMap, customerClv, {
          dimension: 'player',
          sortBy: 'latencyP90',
          minCount: 5,
          limit: 25,
        }),
      9,
    );
    const lookalikesP50Ms = await benchMedian(
      () =>
        queryLookalikesTool(store, {
          domain: 'gslive',
          unflaggedOnly: false,
          limit: 25,
          minZOrCusum: 0,
          maxTopWinShare: 0.95,
        }),
      9,
    );
    const policyRows = Array.from({ length: 5000 }, (_, i) => ({
      customerId: 'C' + i,
      auditScore: i % 100,
      tier: i % 2 ? 'high' : 'watch',
    }));
    const policySimMs = await benchMedian(
      () => simulatePolicyOnCustomers(policyRows, AUDIT_CONS),
      11,
    );
    const zipBundleMs = await benchMedian(() => buildAuditExportBundle(store), 7);
    const benchSnapshots: SnapshotFeatureRow[] = [];
    for (let c = 0; c < 6; c += 1) {
      const cutoffIso = `2026-12-${String(10 + c).padStart(2, '0')}T00:00:00.000Z`;
      for (let p = 0; p < 200; p += 1) {
        const signal = (p % 10) / 10;
        const positive = signal + (c % 2) * 0.1 >= 0.6 ? 1 : 0;
        benchSnapshots.push({
          cutoffIso,
          playerId: `P${p}`,
          userId: String(p),
          agent: 'AG1',
          severity: positive ? 'medium' : 'none',
          tickets: 10 + (p % 25),
          risk: 1000 + p * 10,
          profit: positive ? 250 : -180,
          roi: signal - 0.3,
          winZ: signal * 2.5 - 0.5,
          profitZ: signal * 2.2 - 0.4,
          cusumWinRatio: 0.5 + signal,
          cusumProfitRatio: 0.4 + signal,
          avgOdds: 1.9,
          liveShare: 0.6,
          parlayShare: 0.1,
          topMarketShare: 0.5,
          stakeHhi: 0.25,
          longestWinStreak: 2 + (p % 5),
          patterns: positive ? 'steam;sharp_timing' : 'recreational',
          futureTickets: 8,
          futureRisk: 800,
          futureProfit: positive ? 120 : -90,
          futureRoi: positive ? 0.15 : -0.11,
          futurePositive: positive,
          observable: true,
        });
      }
    }
    const snapshotPredictP50Ms = await benchMedian(
      () => runSnapshotPredictions(benchSnapshots, [], []),
      5,
    );

    return {
      storeLoadMs,
      sliceNetUsdP50Ms,
      sliceCompositeP50Ms,
      sliceLatencySortP50Ms,
      lookalikesP50Ms,
      policySimMs,
      zipBundleMs,
      snapshotPredictP50Ms,
      peakRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function budgetFor(measured: number): number {
  return Math.ceil(measured * 2.5 + 20);
}

interface BaselinesDoc {
  coverage: { minLinePct: number; minFunctionPct: number };
  benchmarks: Partial<Record<MetricKey, { baseline: number; maxBudget: number }>>;
}

async function loadDoc(): Promise<BaselinesDoc> {
  const p = join(import.meta.dirname, '..', 'benchmarks', 'baselines.json');
  const file = Bun.file(p);
  if (await file.exists()) return (await file.json()) as BaselinesDoc;
  return { coverage: { minLinePct: 75, minFunctionPct: 77 }, benchmarks: {} };
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  const results = await runBenchmarks();
  const doc = await loadDoc();

  if (args.has('--write-baselines')) {
    const nextBench: BaselinesDoc['benchmarks'] = {};
    for (const k of GATED_METRICS) {
      const base = round2(results[k]);
      nextBench[k] = { baseline: base, maxBudget: budgetFor(base) };
    }
    doc.benchmarks = nextBench;
    await Bun.write(
      join(import.meta.dirname, '..', 'benchmarks', 'baselines.json'),
      JSON.stringify(doc, null, 2) + '\n',
    );
    console.log('Wrote ratcheted benchmark baselines to benchmarks/baselines.json');
  }

  console.log('\nMetric                     Measured      Baseline      Max budget');
  let failed = false;
  for (const k of GATED_METRICS) {
    const entry = doc.benchmarks[k];
    const measured = results[k];
    const base = entry?.baseline ?? '-';
    const budget = entry?.maxBudget ?? '-';
    const over = typeof budget === 'number' && measured > budget;
    if (over) failed = true;
    console.log(
      (k + ' ').slice(0, 26).padEnd(26) +
        String(measured + ' ms').padEnd(14) +
        String(base === '-' ? '-' : base + ' ms').padEnd(14) +
        String(budget === '-' ? '-' : budget + ' ms') +
        (over ? '  FAIL' : ''),
    );
  }
  console.log(`Peak RSS (informational): ${results.peakRssMb} MB`);

  if ((args.has('--check') || args.has('--ci')) && failed) {
    console.error('Benchmark budget exceeded (regression detected).');
    process.exit(1);
  }
  if (args.has('--check') && Object.keys(doc.benchmarks).length === 0) {
    console.error(
      'No committed benchmarks in benchmarks/baselines.json — run --write-baselines first.',
    );
    process.exit(1);
  }
}
