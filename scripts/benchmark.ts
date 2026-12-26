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
import { buildMarketContext, normalizeTickets } from '../src/audit/normalize.ts';
import { buildPlayerPatterns, type PlayerPatternRow } from '../src/audit/patterns.ts';
import { runSnapshotPredictions } from '../src/audit/predictor.ts';
import { runReplay } from '../src/audit/replay.ts';
import { scorePlayers } from '../src/audit/scoring.ts';
import type {
  EventRecord,
  NormalizedTicket,
  PlayerScore,
  RawBet,
  ReportingMetadata,
} from '../src/audit/types.ts';
import { buildAuditExportBundle } from '../src/bot/export-bundle.ts';
import { queryWinners } from '../src/tools/winners.ts';

export interface BenchResults {
  storeLoadMs: number;
  sliceNetUsdP50Ms: number;
  sliceCompositeP50Ms: number;
  sliceLatencySortP50Ms: number;
  lookalikesP50Ms: number;
  policySimMs: number;
  zipBundleMs: number;
  replayAndPredictionMs: number;
  winnersInMemoryP50Ms: number;
  peakRssMb: number;
}

export type MetricKey = Exclude<keyof BenchResults, 'peakRssMb' | 'winnersInMemoryP50Ms'>;

export const GATED_METRICS: readonly MetricKey[] = [
  'storeLoadMs',
  'sliceNetUsdP50Ms',
  'sliceCompositeP50Ms',
  'sliceLatencySortP50Ms',
  'lookalikesP50Ms',
  'policySimMs',
  'zipBundleMs',
  'replayAndPredictionMs',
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
  const wDomains = ['gslive', 'gsbuilder', 'fantasy402'] as const;
  const wDimensions = ['domain', 'channel', 'subSport', 'marketId', 'subSport_betType'] as const;
  const wChannels = ['live', 'pregame', 'sgp', 'internet', 'gslive|in'] as const;
  const wSports = ['NBA', 'NFL', 'NCAAB', 'MLB', 'NHL'] as const;
  const wBetTypes = ['straight', 'parlay', 'sgp'] as const;
  const winnerRows: string[][] = [];
  for (let i = 0; i < 1500; i++) {
    const dom = wDomains[i % wDomains.length]!;
    const dim = wDimensions[i % wDimensions.length]!;
    const ch = wChannels[i % wChannels.length]!;
    const sport = wSports[(i * 3) % wSports.length]!;
    const bt = wBetTypes[i % wBetTypes.length]!;
    const mkt = 'M' + (10 + (i % 40));
    const openOnly = dom === 'fantasy402';
    const risk = 1000 + (i % 50) * 250;
    const net = openOnly ? '' : String(((i * 97) % 9000) - 4000);
    const openRisk = openOnly ? String(risk) : i % 7 === 0 ? String(Math.round(risk * 0.2)) : '';
    winnerRows.push([
      dim,
      dom,
      `${dom}|${ch}|${sport}|${mkt}|${i}`,
      ch,
      bt,
      sport,
      mkt,
      openOnly ? 'open_liability' : 'settled',
      String(5 + (i % 200)),
      net,
      String(risk),
      openRisk,
      openOnly ? '' : (0.35 + (i % 35) * 0.01).toFixed(3),
      openOnly ? '' : (((i % 25) - 12) * 1.1).toFixed(2),
    ]);
  }
  await writeFile(
    join(dir, 'winner_breakdowns.csv'),
    csvOf(
      [
        'dimension',
        'domain',
        'sliceKey',
        'channel',
        'betType',
        'subSport',
        'marketId',
        'metricScope',
        'count',
        'playerNetUsd',
        'riskUsd',
        'openRiskUsd',
        'winRate',
        'bookHoldPct',
      ],
      winnerRows,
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

function makePrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ReplayBenchFixture {
  tickets: NormalizedTicket[];
  playerScores: PlayerScore[];
  playerPatterns: PlayerPatternRow[];
}

function buildReplayBenchFixture(count = 1_200, seed = 0x5eed1500): ReplayBenchFixture {
  const rand = makePrng(seed);
  const metadata: ReportingMetadata = {
    currency: 'USD',
    marketTemplatesById: {
      '5': { description: 'Total', category: 'Main Lines' },
      '6': { description: 'Spread', category: 'Main Lines' },
    },
    eventsMetadata: {
      sports: { '1': { n: 'Soccer' }, '2': { n: 'Basketball' } },
    },
  };
  const events: EventRecord[] = Array.from({ length: 16 }, (_, idx) => ({
    eventId: `E${idx}`,
    sport: idx % 2 === 0 ? 'Soccer' : 'Basketball',
    league: 'Bench League',
    isMajorLeague: idx % 3 === 0,
  }));
  const marketContext = buildMarketContext(metadata, new Map(events.map((e) => [e.eventId, e])));
  const playerSkill = Array.from({ length: 64 }, () => (rand() - 0.5) * 1.4);
  const baseSec = Math.floor(Date.UTC(2026, 11, 13, 5, 0, 0) / 1000);
  const rawBets: RawBet[] = [];

  for (let i = 0; i < count; i += 1) {
    const playerIdx = i % 64;
    const f0 = rand() * 2 - 1;
    const f1 = rand() * 2 - 1;
    const f2 = rand() * 2 - 1;
    const f3 = rand() * 2 - 1;
    const logit = playerSkill[playerIdx]! + 0.8 * f0 - 0.5 * f1 + 0.3 * f2 - 0.2 * f3;
    const prob = 1 / (1 + Math.exp(-logit));
    const won = rand() < prob;
    const stake = 50 + Math.floor(rand() * 450);
    const americanOdds = -120 + Math.floor(rand() * 60);
    const decimalOdds = round2(1 + 100 / Math.abs(americanOdds));
    const toWin = round2(stake * (decimalOdds - 1));
    const result = won ? toWin : -stake;
    const logSec = baseSec + i * 720;
    const calcSec = logSec + 120;
    const eventStartSec = i % 3 !== 0 ? logSec - 600 : logSec + 600;
    const ticketId = `BT${i}`;
    rawBets.push({
      id: `BL${i}`,
      betGroupId: ticketId,
      sequenceNumber: '1',
      partnerUserID: `PLR${String(playerIdx).padStart(3, '0')}`,
      userID: String(1000 + playerIdx),
      profile: `PROFILE_${playerIdx % 6}`,
      agent: `AG${playerIdx % 8}`,
      sID: String(1 + (i % 2)),
      lID: '10',
      eID: `E${i % 16}`,
      team1: 'Home',
      team2: 'Away',
      period: 'm',
      bet: String(stake),
      betDetails: JSON.stringify({ m: i % 2 === 0 ? 5 : 6, k: 1 }),
      fVal: String(decimalOdds),
      fVal_new: String(decimalOdds),
      isWin: won ? '1' : '0',
      logTime: String(logSec),
      eventStartTime: String(eventStartSec),
      state: '2',
      calcTime: String(calcSec),
      resultTime: String(calcSec),
      currency: 'USD',
      ticketNumber: ticketId,
      result: String(result),
      reversedCredit: null,
      rrSizeMap: '1',
      betGroupFinalOdds: String(decimalOdds),
      betGroupToWin: String(toWin),
      type: '0',
      betGroupResult: String(result),
      marketTypeCategory: 'Main Lines',
      freeBetDetails: null,
      ifBet: null,
      teaserName: null,
      openParlay: null,
      openSpots: null,
    });
  }

  const tickets = normalizeTickets(rawBets, marketContext);
  const playerScores = scorePlayers(tickets, {
    dataDir: 'unused',
    outDir: 'unused',
    minTicketsForPlayer: 5,
    minTicketsForMarket: 10,
  });
  const playerPatterns = buildPlayerPatterns(tickets, playerScores);
  return { tickets, playerScores, playerPatterns };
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
    const replayFixture = buildReplayBenchFixture(1_200, 0x5eed1500);
    const sanityReplay = runReplay(replayFixture.tickets, { minTickets: 5 });
    const sanityPred = runSnapshotPredictions(
      sanityReplay.snapshots,
      replayFixture.playerPatterns,
      replayFixture.playerScores,
    );
    if (
      sanityReplay.events.length < 4 ||
      sanityReplay.snapshots.length === 0 ||
      sanityPred.backtestSummary.testInstances === 0
    ) {
      throw new Error(
        `Degenerate replay benchmark fixture: cutoffs=${sanityReplay.events.length}, snapshots=${sanityReplay.snapshots.length}, testInstances=${sanityPred.backtestSummary.testInstances}`,
      );
    }
    const replayAndPredictionMs = await benchMedian(() => {
      const replayed = runReplay(replayFixture.tickets, { minTickets: 5 });
      const predicted = runSnapshotPredictions(
        replayed.snapshots,
        replayFixture.playerPatterns,
        replayFixture.playerScores,
      );
      return predicted.backtestSummary.auc;
    }, 7);

    const winnersQueryInput = {
      dimension: 'channel',
      domain: 'gslive',
      sortBy: 'playerNetUsd',
      sortOrder: 'desc',
      minCount: 10,
      limit: 25,
    };
    const winnersInMemoryP50Ms = await benchMedian(
      () => queryWinners(store, winnersQueryInput),
      15,
    );

    return {
      storeLoadMs,
      sliceNetUsdP50Ms,
      sliceCompositeP50Ms,
      sliceLatencySortP50Ms,
      lookalikesP50Ms,
      policySimMs,
      zipBundleMs,
      replayAndPredictionMs,
      winnersInMemoryP50Ms,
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
  return (await file.exists())
    ? ((await file.json()) as BaselinesDoc)
    : {
        coverage: { minLinePct: 75, minFunctionPct: 77 },
        benchmarks: {},
      };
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
  console.log(
    `Winners query (informational, 1500 rows): inMemory=${results.winnersInMemoryP50Ms} ms`,
  );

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
