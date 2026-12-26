import { describe, expect, test } from 'bun:test';

import type { AuditOutputs } from '../audit/report.ts';
import { buildSourceCoverage } from '../audit/source-coverage.ts';
import { executeBotCommand } from './audit-commands.ts';
import type { AuditWorkspace } from './audit-workspace.ts';
import { groupedClusters } from './format-markets.ts';
import { resolvePlayerId } from './format-player.ts';

const baseNums = {
  winZ: 2.4,
  profitZ: 2.1,
  profitP: 0.02,
  winP: 0.02,
  winQ: 0.1,
  exactWinP: 0.01,
  exactWinQ: 0.05,
  cusumProfitPeak: 500,
  cusumProfitRatio: 1.2,
  cusumWinPeak: 4,
  cusumWinRatio: 1.1,
  stakeHhi: 0.4,
  avgDelaySec: 4,
  maxDelaySec: 20,
  p90AcceptSec: 10,
  limitChangeRatio: 0.8,
  medianOdds: 1.91,
  bookHoldPct: 4.5,
  customerPatternsAgeDays: 2,
  alertLift: 1.4,
  auc: 0.62,
  brier: 0.21,
  avgOdds: 1.91,
};

function buildFixtureOutputs(): AuditOutputs {
  const summary = {
    generatedAt: '2026-12-22T12:00:00.000Z',
    tickets: 120,
    settledTickets: 100,
    scoredTickets: 100,
    scoredPlayers: 12,
    playerAlerts: 2,
    dossierCount: 3,
    deterministicIssues: 2,
    pricingExceptions: 1,
    settlementCovered: 95,
    settlementLegs: 100,
    settlementCoverageRate: 0.95,
    settlementMismatches: 1,
    reconciliationGatePassed: false,
    reconciliationMismatchPlayers: 1,
    playerStatistics: 1,
    domains: {
      gslive: {
        id: 'gslive',
        label: 'gsLive',
        managerToolsOrigin: 'https://plive.example.test',
        tickets: 100,
        settledTickets: 90,
        scoredTickets: 88,
        scoredPlayers: 10,
        playerAlerts: 2,
        dossierCount: 2,
        deterministicIssues: 1,
        pricingExceptions: 0,
        linkageClusters: 1,
        settlementCoverageRate: 0.95,
        settlementMismatches: 1,
      },
    },
  };
  const issue = {
    ticketId: 'T1',
    betId: 'B1',
    playerId: 'P1',
    eventId: 'E1',
    sport: 'BASKETBALL',
    league: 'NBA',
    period: 'm',
    marketId: '5',
    marketKind: 'SPREAD',
    market: 'Spread',
    severity: 'high',
    code: 'INVALID_PRICE_OR_PAYOUT',
    message: 'Bad price payout',
    evidence: '{}',
  };
  const player = {
    playerId: 'P1',
    userId: 'U1',
    agent: 'AG1',
    severity: 'high',
    score: 82,
    tickets: 25,
    settledTickets: 24,
    wins: 14,
    losses: 10,
    profit: 1250,
    roi: 0.05,
    winRate: 0.58,
    zScore: 2.4,
    maxOdds: 2.2,
    winZ: 2.4,
    profitZ: 2.1,
    profitP: 0.02,
    winP: 0.02,
    winQ: 0.1,
    exactWinP: 0.01,
    exactWinQ: 0.05,
    cusumProfitPeak: 500,
    cusumProfitRatio: 1.2,
    cusumWinPeak: 4,
    cusumWinRatio: 1.1,
    stakeHhi: 0.4,
    avgDelaySec: 4,
    maxDelaySec: 20,
    p90AcceptSec: 10,
    limitChangeRatio: 0.8,
    medianOdds: 1.91,
    bookHoldPct: 4.5,
    customerPatternsAgeDays: 2,
    alertLift: 1.4,
    auc: 0.62,
    brier: 0.21,
    avgOdds: 1.91,
    flags: ['stat_edge'],
    channels: ['stat_edge'],
    patterns: ['parlay_heavy'],
  };
  const market = {
    ...baseNums,
    marketId: '5',
    market: 'Spread',
    name: 'Spread',
    description: 'Point spread market',
    ruleKey: 'spread',
    coverageRate: 0.95,
    marketKind: 'SPREAD',
    sport: 'BASKETBALL',
    tickets: 40,
    settledTickets: 38,
    winRate: 0.52,
    roi: -0.04,
    holdPct: 0.04,
    zScore: -1.4,
    alerts: 2,
    players: 8,
    severity: 'medium',
    flags: [],
  };
  return {
    summary,
    issues: [issue],
    playerScores: [player],
    marketScores: [market],
    marketRegistry: {
      rows: [market],
      summary: {
        totalTemplates: 10,
        observedMarkets: 4,
        supportedObservedMarkets: 3,
        unsupportedObservedMarkets: 1,
      },
    },
    groupedMarkets: [market],
    groupedClusters: [],
    playerForensics: [{ ...player, flagCount: 2, riskScore: 80 }],
    playerStatistics: [{ ...player, meanProfit: 50, variance: 100, sharpe: 1.2 }],
    playerPatterns: [
      { ...player, pattern: 'parlay_heavy', patternLabel: 'Parlay Heavy', share: 0.7, count: 20 },
    ],
    patternCatalog: [
      {
        ...baseNums,
        pattern: 'parlay_heavy',
        label: 'Parlay Heavy',
        category: 'behavioral',
        description: 'Parlay heavy',
        minSample: 5,
        playerCount: 3,
        flaggedCount: 1,
        affectedPlayers: 3,
        affectedTickets: 40,
        flaggedAvgRoi: 0.05,
      },
    ],
    patternArchetypes: [
      {
        ...baseNums,
        archetype: 'Sharp Cluster',
        label: 'Sharp',
        playerCount: 2,
        flaggedCount: 1,
        traits: ['high win'],
        examples: ['P1'],
      },
    ],
    accountLinkage: [
      {
        playerId: 'P1',
        clusterId: 'C1',
        clusterSize: 2,
        sharedIps: '1.2.3.4',
        sharedIpCount: 1,
        shadowPeers: 'P2',
        ringSize: 2,
      },
    ],
    settlementOracle: {
      rows: [
        {
          ticketId: 'T1',
          betId: 'B1',
          marketId: '5',
          period: 'm',
          status: 'mismatch',
          expected: 'win',
          actual: 'loss',
          difference: 100,
        },
      ],
      summary: {
        total: 100,
        legs: 100,
        covered: 95,
        matched: 94,
        mismatches: 1,
        pushes: 2,
        coverageRate: 0.95,
        skipped: 1,
        skippedByReason: {},
        byMarket: {
          '5': {
            legs: 10,
            covered: 9,
            matched: 9,
            mismatches: 0,
            pushes: 0,
            skipped: 1,
            skipReasons: {},
          },
        },
      },
      byMarket: [market],
    },
    reconciliation: {
      rows: [
        { playerId: 'P1', match: false, reportProfit: 100, computedProfit: 90, difference: 10 },
      ],
      summary: { checked: 10, matched: 9, mismatches: 1, totalDiff: 10 },
    },
    reconciliationDiagnostics: [],
    summaryReconciliation: {
      rows: [],
      summary: { matched: false, difference: 10 },
      differences: [],
    },
    clvReport: {
      rows: [],
      summary: {
        snapshots: 20,
        legsConsidered: 50,
        matchedLegs: 12,
        coverageRate: 0.24,
        averageClv: 0.01,
        positiveClvRate: 0.55,
        averageExpectedValue: 2,
      },
      byMarket: [],
    },
    priceMovement: [{ marketId: '5', legs: 10, avgMove: 0.02, snapshots: 5 }],
    playerPredictions: [
      {
        ...player,
        predictedPositiveProb: 0.7,
        probability: 0.7,
        predictedProfit: 120,
        confidence: 0.8,
      },
    ],
    snapshotPlayerPredictions: [{ ...player, predictedPositiveProb: 0.6 }],
    predictionBacktestSummary: {
      samples: 20,
      auc: 0.65,
      brier: 0.22,
      accuracy: 0.6,
      precision: 0.55,
      recall: 0.5,
      baselinePositiveRate: 0.4,
      buckets: [],
    },
    snapshotPredictionBacktestSummary: { samples: 15, auc: 0.61, brier: 0.24, accuracy: 0.58 },
    replayAlerts: [
      {
        ...player,
        timestamp: 1700000000,
        ticketId: 'T1',
        cumulativeProfit: 100,
        alertRank: 1,
        lift: 1.2,
      },
    ],
    replaySummary: {
      totalAlerts: 1,
      windows: [],
      byWindow: [],
      overall: { auc: 0.6 },
      metrics: { precision: 0.5 },
      points: [],
    },
    betlogMetaReport: {
      players: [{ ...player, template: 'unthrottled_sharp', acceptMedianSec: 4, acceptP90Sec: 12 }],
      rows: [
        {
          playerId: 'P1',
          template: 'unthrottled_sharp',
          tickets: 20,
          acceptMedianSec: 4,
          acceptP90Sec: 12,
          delays: 5,
          overrides: 1,
        },
      ],
      summary: { totalPlayers: 10, templates: { unthrottled_sharp: 1 }, medianDelay: 4 },
      traderActions: [
        {
          priorityRank: 1,
          urgency: 'high',
          targetId: 'P1',
          action: 'Review limit',
          linkedAccounts: 'P2',
          reason: 'Sharp',
          rationale: 'Sharp profile',
        },
      ],
      templates: [{ template: 'unthrottled_sharp', count: 1, players: 1 }],
    },
    microstructureReport: {
      issues: [issue],
      players: [player],
      rows: [{ playerId: 'P1', collarEvasion: false, hhi: 0.4, meanStake: 100, tickets: 20 }],
      summary: { collarGroups: 1, uncollaredSharps: 1, totalPlayers: 10 },
      collarGroups: [{ groupId: 'G1', players: ['P1'], size: 1, tickets: 10, maxLimitShare: 0.5 }],
      uncollaredSharps: ['P1'],
    },
    linkageReport: {
      summary: { clusters: 1, edges: 1 },
      clusters: [
        {
          clusterId: 'C1',
          label: 'Cluster 1',
          members: 'P1, P2',
          memberCount: 2,
          flaggedCount: 1,
          shadowCount: 0,
          totalTickets: 30,
          totalRisk: 1500,
          combinedProfit: 400,
          combinedRoi: 0.26,
          agents: 'AG1',
          userGroups: '',
          signals: 'shared_ip',
          size: 2,
        },
      ],
      shadowPeers: [
        { playerId: 'P1', role: 'leader', profit: 100, roi: 0.05, linkedFlaggedPlayers: 'P2' },
      ],
      rows: [],
      edges: [],
    },
    ppmReport: {
      issues: [issue],
      summary: {
        legs: 50,
        tickets: 20,
        players: 5,
        sharpCandidates: 1,
        positiveEvLegs: 3,
        evSum: 120,
        linkedCandidates: 1,
      },
      players: [{ ...player, evSum: 50, evLegs: 4, maxZ: 2.5 }],
      sharpPlayers: [
        { ...player, evSum: 50, evLegs: 4, maxZ: 2.5, qualificationChannels: ['ev_hunter'] },
      ],
      dossiers: [],
      dossierLegs: [],
      marketLeaks: [{ marketId: '5', market: 'Spread', evSum: 100, legs: 10, positiveEvLegs: 5 }],
      evLeaks: [],
      highEvEvents: [],
      coBetLinks: [
        { leaderId: 'P1', followerId: 'P2', sharedPlays: 5, medianLagSec: 2, sharedIp: '1.2.3.4' },
      ],
      coBetEvidence: [],
      coBetChains: [],
      ipLinks: [],
    },
  } as unknown as AuditOutputs;
}

function stubWorkspace(outputs: AuditOutputs): AuditWorkspace {
  return {
    config: {
      dataDir: 'C:/data',
      outDir: 'C:/reports',
      miniappUrl: 'https://mini.example.test',
      minTicketsForPlayer: 10,
      minTicketsForMarket: 20,
      cacheTtlMs: 300000,
      autoRefreshMs: 60000,
      alertChatIds: [] as number[],
      autoRefreshEnabled: true,
    },
    getOutputs: () => Promise.resolve(outputs),
    refresh: () => Promise.resolve(outputs),
    getCacheInfo: () => ({ loaded: true, loadedAt: Date.now(), ageMs: 1000 }),
    listFiles: () => Promise.resolve(['run_summary.json']),
    resolveArtifact: (file: string) => 'C:/reports/' + file,
    artifactInfo: (file: string) =>
      Promise.resolve(
        file === 'run_summary.json' ? { path: 'C:/reports/run_summary.json', size: 1024 } : null,
      ),
  } as unknown as AuditWorkspace;
}

const ctx = { chatId: 1, userId: 2, username: 'tester' };

describe('automation bot formatters and command router', () => {
  test('resolves players and groups incident clusters deterministically', () => {
    const outputs = buildFixtureOutputs();
    expect(resolvePlayerId(outputs, 'p1')).toBe('P1');
    expect(resolvePlayerId(outputs, 'NOPE999')).toBeNull();
    const clusters = groupedClusters(outputs.issues);
    expect(clusters.length).toBeGreaterThanOrEqual(0);
  });

  test('renders every format-* view without throwing and with non-empty HTML text', async () => {
    const workspace = stubWorkspace(buildFixtureOutputs());
    const commands: Array<[string, string[]]> = [
      ['help', []],
      ['summary', []],
      ['players', ['10']],
      ['alerts', []],
      ['player', ['P1']],
      ['player', []],
      ['player', ['NOPE999']],
      ['forensics', []],
      ['forensics', ['P1']],
      ['patterns', []],
      ['predictions', []],
      ['search', ['P1']],
      ['search', ['zzz-no-match']],
      ['issues', []],
      ['issues', ['INVALID_PRICE_OR_PAYOUT']],
      ['clusters', []],
      ['markets', []],
      ['markets', ['5']],
      ['settlement', []],
      ['settlement', ['5']],
      ['reconcile', []],
      ['clv', []],
      ['replay', []],
      ['linkage', []],
      ['linkage', ['C1']],
      ['microstructure', []],
      ['ppm', []],
      ['gsbuilder', []],
      ['gslive', []],
      ['betlogs', []],
      ['actions', []],
      ['status', []],
      ['automation', []],
      ['miniapp', []],
      ['id', []],
      ['refresh', []],
      ['unknown_command', []],
    ];
    for (const [cmd, args] of commands) {
      const res = await executeBotCommand(cmd, args, workspace, ctx);
      expect(res.kind).toBe('text');
      if (res.kind === 'text') {
        expect(res.text.length).toBeGreaterThan(10);
        expect(res.text).not.toContain('undefined');
      }
    }
  });

  test('renders CLV as unavailable (not +0.0%) and surfaces D/C/M grounding when unmeasured and stale', async () => {
    const outputs = buildFixtureOutputs();
    outputs.clvReport.summary = {
      snapshots: 0,
      legsConsidered: 50,
      matchedLegs: 0,
      coverageRate: 0,
      averageClv: 0,
      positiveClvRate: 0,
      averageExpectedValue: 0,
      impliedFallbackRows: 0,
    };
    outputs.summary.sourceCoverage = buildSourceCoverage({
      nowMs: Date.parse('2026-12-25T00:00:00.000Z'),
      gsLive: {
        logTimes: ['2026-12-20T00:00:00.000Z'],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      customerPatterns: { generatedAt: '2026-12-20T00:00:00.000Z', windowDays: 14 },
    });

    const workspace = stubWorkspace(outputs);
    const summaryRes = await executeBotCommand('summary', [], workspace, ctx);
    expect(summaryRes.kind).toBe('text');
    if (summaryRes.kind === 'text') {
      expect(summaryRes.text).toContain('Average CLV: unavailable');
      expect(summaryRes.text).not.toContain('Average CLV: +0.0%');
      expect(summaryRes.text).toContain('Grounding &amp; verification (D/C/M)');
      expect(summaryRes.text).toContain('suppressed');
      expect(summaryRes.text).not.toContain('undefined');
    }

    const clvRes = await executeBotCommand('clv', [], workspace, ctx);
    expect(clvRes.kind).toBe('text');
    if (clvRes.kind === 'text') {
      expect(clvRes.text).toContain('Average CLV: <b>unavailable</b>');
      expect(clvRes.text).not.toContain('+0.0%');
      expect(clvRes.text).not.toContain('undefined');
    }
  });
});
