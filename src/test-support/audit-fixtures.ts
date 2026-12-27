import { emptyVigsReport } from '../audit/activity-log-vigs.ts';
import { buildClvReport } from '../audit/clv.ts';
import type { LoadedInput } from '../audit/load.ts';
import { buildMarketRegistry } from '../audit/market-registry.ts';
import { runPatternPredictions, runSnapshotPredictions } from '../audit/predictor.ts';
import { runReplay } from '../audit/replay.ts';
import type { AuditOutputs } from '../audit/report.ts';
import { runSettlementOracle } from '../audit/settlement-oracle.ts';
import type { AuditRunSummary } from '../audit/types.ts';

export type TestLoadedInputOverrides = Omit<Partial<LoadedInput>, 'files'> & {
  files?: Partial<LoadedInput['files']>;
};

export type TestAuditOutputsOverrides = Omit<Partial<AuditOutputs>, 'summary'> & {
  summary?: Omit<Partial<AuditRunSummary>, 'inputFiles'> & {
    inputFiles?: Partial<AuditRunSummary['inputFiles']>;
  };
};

/**
 * Pure, strictly typed `LoadedInput` factory for tests. Avoids duplicated
 * empty-state literals and keeps array/map types accurate (no `never[]`).
 */
export function createTestLoadedInput(overrides: TestLoadedInputOverrides = {}): LoadedInput {
  const { files: fileOverrides, ...rest } = overrides;
  return {
    rawBets: [],
    duplicateLegsSkipped: 0,
    droppedBetRows: 0,
    eventMap: new Map(),
    metadata: {},
    usersReport: [],
    summaryReport: [],
    priceSnapshots: [],
    betLogs: {},
    eventLogs: {},
    activityLog: [],
    systemPlayers: [],
    openBets: [],
    bettorReport: [],
    usersEvReport: [],
    eventsEvReport: [],
    summaryEvReport: [],
    reportErrors: {},
    rbacBlockedReports: {},
    agentSupplement: {
      groupSettings: [],
      groupSettingSchemas: [],
      partnerConfig: null,
      reportPeriods: [],
      vigs: emptyVigsReport(),
      blockedEndpoints: {},
    },
    source: null,
    betFileStats: [],
    ...rest,
    files: {
      bets: [],
      events: '',
      metadata: '',
      bundles: [],
      users: '',
      summary: '',
      priceSnapshots: '',
      betLogs: '',
      eventLogs: '',
      activityLog: '',
      systemPlayers: '',
      ...fileOverrides,
    },
  };
}

/**
 * Pure, strictly typed `AuditOutputs` (and `HtmlReportData`) factory for tests.
 * Derives `replaySummary`, prediction models, `settlementOracle`, `marketRegistry`,
 * and `clvReport` from the real empty-state builders so test fixtures never drift
 * from production contracts.
 */
export function createTestAuditOutputs(overrides: TestAuditOutputsOverrides = {}): AuditOutputs {
  const { summary: summaryOverrides, ...rest } = overrides;
  const { inputFiles: inputFilesOverrides, ...summaryRest } = summaryOverrides ?? {};
  const replay = runReplay([]);
  const patternPred = runPatternPredictions([], replay.alerts);
  const snapshotPred = runSnapshotPredictions(replay.snapshots, [], []);

  const summary: AuditRunSummary = {
    generatedAt: '2026-12-24T00:00:00.000Z',
    dataDir: '',
    outDir: '',
    rawLegs: 0,
    duplicateLegsSkipped: 0,
    tickets: 0,
    freeTickets: 0,
    settledTickets: 0,
    scoredTickets: 0,
    scoredPlayers: 0,
    playerEvidenceRows: 0,
    forensicRows: 0,
    oddsBucketRows: 0,
    accountLinkageRows: 0,
    reconciliationDiagnosticRows: 0,
    statisticsRows: 0,
    summaryReconciliationSegments: 0,
    summaryReconciliationMismatches: 0,
    summaryReconciliationProfitDiff: 0,
    summaryReconciliationLegDiff: 0,
    patternRows: 0,
    patternCatalogRows: 0,
    replayCutoffs: 0,
    replayAlertInstances: 0,
    replayObservableAlertInstances: 0,
    replaySnapshotRows: 0,
    predictionRows: 0,
    predictionBacktestInstances: 0,
    predictionBacktestAuc: 0,
    snapshotPredictionRows: 0,
    snapshotPredictionBacktestInstances: 0,
    snapshotPredictionBacktestAuc: 0,
    dossierCount: 0,
    agentCount: 0,
    deterministicIssues: 0,
    playerAlerts: 0,
    pricingExceptions: 0,
    analysisFrom: '2026-12-14T00:00:00.000Z',
    analysisTo: '2026-12-15T00:00:00.000Z',
    reportReconciliation: null,
    reconciliationGatePassed: true,
    settlementLegs: 0,
    settlementCovered: 0,
    settlementMismatches: 0,
    settlementCoverageRate: 0,
    clvSnapshots: 0,
    clvMatchedLegs: 0,
    clvCoverageRate: 0,
    clvAverage: 0,
    priceMovementRows: 0,
    registryTemplates: 0,
    registryObservedMarkets: 0,
    registrySupportedObservedMarkets: 0,
    registryUnsupportedObservedMarkets: 0,
    issueCounts: {},
    ...summaryRest,
    inputFiles: {
      bets: [],
      events: 'none',
      metadata: 'none',
      bundles: [],
      users: 'none',
      summary: 'none',
      ...inputFilesOverrides,
    },
  };

  return {
    issues: [],
    playerScores: [],
    marketScores: [],
    playerEvidence: [],
    agentSummary: [],
    reconciliation: null,
    reconciliationDiagnostics: [],
    playerForensics: [],
    oddsBuckets: [],
    accountLinkage: [],
    playerStatistics: [],
    summaryReconciliation: null,
    playerPatterns: [],
    patternCatalog: [],
    replayEvents: replay.events,
    replayAlerts: replay.alerts,
    replaySnapshots: replay.snapshots,
    replaySummary: replay.summary,
    predictionModel: patternPred.model,
    predictionBacktest: patternPred.backtest,
    predictionBacktestSummary: patternPred.backtestSummary,
    playerPredictions: patternPred.predictions,
    snapshotPredictionModel: snapshotPred.model,
    snapshotPredictionBacktest: snapshotPred.backtest,
    snapshotPredictionBacktestSummary: snapshotPred.backtestSummary,
    snapshotPlayerPredictions: snapshotPred.predictions,
    settlementOracle: runSettlementOracle([]),
    marketRegistry: buildMarketRegistry({}, {}),
    clvReport: buildClvReport([], []),
    priceMovement: [],
    ...rest,
    summary,
  };
}
