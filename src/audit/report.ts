import { mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { writeTextAtomic } from './atomic-write.ts';
import type {
  BetlogMetaReport,
  BetlogSpecialSliceRow,
  CrossPlatformProfileAsymmetryRow,
  DeepAuditLogEventRow,
  PlayerBetlogMetaRow,
  ProfileTemplateAuditRow,
  TraderActionRow,
} from './betlog-meta.ts';
import { buildBrandCandidateReport, writeBrandCoverageOutputs } from './brand-candidates.ts';
import type { ClvReport, ClvRow, PriceMovementRow } from './clv.ts';
import { toCsv } from './csv.ts';
import { type CustomerAuditReport, writeCustomerAuditOutputs } from './customer-audit.ts';
import type { DataCompletenessReport } from './data-completeness.ts';
import { buildDictionaryAudit, type DictionaryAuditReport } from './dictionary-audit.ts';
import { getDomainAdapter } from './domains.ts';
import type { AgentSummaryRow, PlayerEvidenceRow } from './evidence.ts';
import { type Fantasy402Report, writeFantasy402Outputs } from './fantasy402.ts';
import type { AccountLinkageRow, OddsBucketRow, PlayerForensicRow } from './forensics.ts';
import {
  buildDashboardHtml,
  buildDossierHtml,
  buildDossierIndexHtml,
  safeFileName,
} from './html.ts';
import type { LinkageClusterRow, LinkageEdgeRow, LinkageReport, ShadowPeerRow } from './linkage.ts';
import type { MarketRegistryRow, MarketRegistrySummary } from './market-registry.ts';
import { round } from './math.ts';
import type {
  CollarEvasionGroupRow,
  MicrostructureReport,
  PlayerMicrostructureRow,
} from './microstructure.ts';
import type { BettorPnlCrossCheckRow, EvPlayerDeltaRow } from './mt-reports.ts';
import type {
  PatternArchetypeRow,
  PatternCatalogRow,
  PatternCooccurrenceRow,
  PlayerPatternRow,
} from './patterns.ts';
import { buildPpmDossierHtml, buildPpmDossierIndexHtml } from './ppm-html.ts';
import type {
  PpmCoBetChainRow,
  PpmCoBetLinkRow,
  PpmCoBetPlayRow,
  PpmEventEvRow,
  PpmIssueRow,
  PpmLegEvidenceRow,
  PpmMarketEvRow,
  PpmOddsBucketRow,
  PpmPlayerScoreRow,
  PpmReport,
} from './ppm.ts';
import type {
  LogisticModel,
  PatternModel,
  PlayerPredictionRow,
  PredictionBacktestRow,
  PredictionBacktestSummary,
  SnapshotPlayerPredictionRow,
  SnapshotPredictionBacktestRow,
  SnapshotPredictionBacktestSummary,
} from './predictor.ts';
import type { ProfilingReport } from './profiling-engine.ts';
import { writeProfilingOutputs } from './profiling-output.ts';
import type { ReportReconciliationRow, ReportReconciliationSummary } from './reconcile.ts';
import type { ReconciliationDiagnosticRow } from './reconciliation-diagnostics.ts';
import type { ReplayAlertRow, ReplayEventRow, ReplaySnapshotRow, ReplaySummary } from './replay.ts';
import type { SettlementOracleResult, SettlementOracleRow } from './settlement-oracle.ts';
import type { PlayerStatisticalRow } from './statistics.ts';
import type {
  SummaryReconciliationRow,
  SummaryReconciliationSummary,
} from './summary-reconciliation.ts';
import type {
  AuditIssue,
  AuditRunSummary,
  MarketScore,
  PlayerScore,
  ReportingMetadata,
} from './types.ts';
import { type WinnerBreakdownReport, writeWinnerBreakdownOutputs } from './winner-breakdowns.ts';
import { assertFreshWriter, recordWriterGuard } from './writer-guard.ts';

export interface AuditOutputs {
  summary: AuditRunSummary;
  issues: AuditIssue[];
  playerScores: PlayerScore[];
  marketScores: MarketScore[];
  playerEvidence: PlayerEvidenceRow[];
  agentSummary: AgentSummaryRow[];
  reconciliation: { rows: ReportReconciliationRow[]; summary: ReportReconciliationSummary } | null;
  reconciliationDiagnostics: ReconciliationDiagnosticRow[];
  playerForensics: PlayerForensicRow[];
  oddsBuckets: OddsBucketRow[];
  accountLinkage: AccountLinkageRow[];
  linkageReport?: LinkageReport;
  playerStatistics: PlayerStatisticalRow[];
  summaryReconciliation: {
    rows: SummaryReconciliationRow[];
    summary: SummaryReconciliationSummary;
  } | null;
  playerPatterns: PlayerPatternRow[];
  patternCatalog: PatternCatalogRow[];
  patternArchetypes?: PatternArchetypeRow[];
  patternCooccurrence?: PatternCooccurrenceRow[];
  replayEvents: ReplayEventRow[];
  replayAlerts: ReplayAlertRow[];
  replaySnapshots: ReplaySnapshotRow[];
  replaySummary: ReplaySummary;
  predictionModel: PatternModel;
  predictionBacktest: PredictionBacktestRow[];
  predictionBacktestSummary: PredictionBacktestSummary;
  playerPredictions: PlayerPredictionRow[];
  snapshotPredictionModel: LogisticModel;
  snapshotPredictionBacktest: SnapshotPredictionBacktestRow[];
  snapshotPredictionBacktestSummary: SnapshotPredictionBacktestSummary;
  snapshotPlayerPredictions: SnapshotPlayerPredictionRow[];
  settlementOracle: SettlementOracleResult;
  marketRegistry: { rows: MarketRegistryRow[]; summary: MarketRegistrySummary };
  clvReport: ClvReport;
  priceMovement: PriceMovementRow[];
  ppmReport?: PpmReport | null;
  fantasy402Report?: Fantasy402Report;
  customerAuditReport?: CustomerAuditReport;
  winnerBreakdownReport?: WinnerBreakdownReport;
  profilingReport?: ProfilingReport;
  microstructureReport?: MicrostructureReport;
  betlogMetaReport?: BetlogMetaReport;
  dataCompleteness?: DataCompletenessReport;
  dictionaryAudit?: DictionaryAuditReport;
  metadata?: ReportingMetadata;
}

const ISSUE_COLUMNS: readonly (keyof AuditIssue)[] = [
  'ticketId',
  'betId',
  'playerId',
  'eventId',
  'sport',
  'marketId',
  'marketKind',
  'market',
  'severity',
  'code',
  'message',
  'evidence',
];

const PLAYER_COLUMNS: readonly (keyof PlayerScore)[] = [
  'playerId',
  'userId',
  'agent',
  'tickets',
  'wins',
  'losses',
  'risk',
  'profit',
  'roi',
  'expectedWins',
  'winZ',
  'winP',
  'winQ',
  'profitZ',
  'profitP',
  'profitQ',
  'cusumWinPeak',
  'cusumWinRatio',
  'cusumProfitPeak',
  'cusumProfitRatio',
  'avgOdds',
  'maxWin',
  'topSport',
  'topLeague',
  'topMarketId',
  'topMarket',
  'flags',
  'severity',
  'score',
];

const MARKET_COLUMNS: readonly (keyof MarketScore)[] = [
  'sport',
  'marketTypeCategory',
  'market',
  'periodGroup',
  'tickets',
  'wins',
  'losses',
  'risk',
  'playerProfit',
  'houseProfit',
  'roi',
  'hold',
  'expectedWins',
  'winZ',
  'winP',
  'winQ',
  'profitZ',
  'profitP',
  'profitQ',
  'avgOdds',
  'flags',
  'severity',
  'score',
];

const EVIDENCE_COLUMNS: readonly (keyof PlayerEvidenceRow)[] = [
  'playerId',
  'userId',
  'agent',
  'ticketId',
  'ticketNumber',
  'eventStartTimeIso',
  'calcTimeIso',
  'bet',
  'finalOdds',
  'toWin',
  'groupResult',
  'won',
  'expectedWinProb',
  'winZContribution',
  'profitZContribution',
  'topSport',
  'topMarket',
  'ticketEventId',
  'ticketSport',
  'ticketLeague',
  'ticketMarketId',
  'ticketMarketKind',
  'ticketMarket',
  'offeredLimit',
  'isMaxLimit',
  'isToWinSized',
  'hasAltLine',
  'profile',
  'configuredDelay',
  'acceptLatencySec',
  'acceptMode',
  'supplementalState',
  'feedSource',
  'hasCorrelatedSgp',
  'hasMarketSet',
  'settlement',
];

const AGENT_COLUMNS: readonly (keyof AgentSummaryRow)[] = [
  'agent',
  'players',
  'tickets',
  'wins',
  'losses',
  'risk',
  'profit',
  'roi',
  'expectedWins',
  'winZ',
  'profitZ',
  'flaggedPlayers',
  'topFlaggedPlayer',
];

const RECONCILIATION_COLUMNS: readonly (keyof ReportReconciliationRow)[] = [
  'playerId',
  'userId',
  'agent',
  'rawRisk',
  'rawBet',
  'rawToWin',
  'rawProfit',
  'rawWagerCount',
  'rawLegCount',
  'reportRisk',
  'reportBet',
  'reportToWin',
  'reportProfit',
  'reportWagerCount',
  'reportLegCount',
  'riskDiff',
  'betDiff',
  'toWinDiff',
  'profitDiff',
  'wagerCountDiff',
  'legCountDiff',
  'match',
  'note',
];

const FORENSIC_COLUMNS: readonly (keyof PlayerForensicRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'tickets',
  'legs',
  'liveTickets',
  'liveShare',
  'straightTickets',
  'parlayTickets',
  'parlayShare',
  'firstTicketAt',
  'lastTicketAt',
  'risk',
  'profit',
  'roi',
  'profitExcludingTopWin',
  'maxWin',
  'topWinShare',
  'longestWinStreak',
  'currentWinStreak',
  'avgStake',
  'stakeHhi',
  'avgOdds',
  'medianOdds',
  'ipCount',
  'userGroupIds',
  'sameGroupFlaggedPeers',
  'sameIpFlaggedPeers',
  'suspectedBot',
];

const ODDS_BUCKET_COLUMNS: readonly (keyof OddsBucketRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'bucket',
  'tickets',
  'wins',
  'risk',
  'profit',
  'roi',
  'expectedWins',
  'winZ',
];

const ACCOUNT_LINKAGE_COLUMNS: readonly (keyof AccountLinkageRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'ipCount',
  'sharedIpPeerCount',
  'sharedIpFlaggedPeerCount',
  'sharedIpFlaggedPeers',
  'dedicatedIpPeerCount',
  'dedicatedIpPeers',
  'relayIpPeerCount',
  'sameGroupIds',
  'sameGroupPeerCount',
  'sameGroupFlaggedPeerCount',
  'sameGroupFlaggedPeers',
  'syncCoBetPeerCount',
  'syncCoBetPeers',
  'linkageScore',
  'suspectedBot',
  'flags',
];

const LINKAGE_EDGE_COLUMNS: readonly (keyof LinkageEdgeRow)[] = [
  'playerA',
  'severityA',
  'agentA',
  'profitA',
  'playerB',
  'severityB',
  'agentB',
  'profitB',
  'combinedProfit',
  'confidenceScore',
  'confidenceTier',
  'primarySignal',
  'signals',
  'dedicatedIps',
  'relayIps',
  'sharedGroups',
  'sameAgent',
  'handleStem',
  'syncCoBets',
  'minCoBetDeltaSec',
];

const LINKAGE_CLUSTER_COLUMNS: readonly (keyof LinkageClusterRow)[] = [
  'clusterId',
  'label',
  'memberCount',
  'flaggedCount',
  'shadowCount',
  'shadowProfitableCount',
  'totalTickets',
  'totalRisk',
  'flaggedProfit',
  'shadowProfit',
  'combinedProfit',
  'combinedRoi',
  'agents',
  'userGroups',
  'dedicatedIps',
  'signals',
  'members',
];

const SHADOW_PEER_COLUMNS: readonly (keyof ShadowPeerRow)[] = [
  'playerId',
  'userId',
  'agent',
  'userGroupIds',
  'tickets',
  'wins',
  'risk',
  'profit',
  'roi',
  'winZ',
  'suspectedBot',
  'role',
  'whyUnflagged',
  'linkedFlaggedPlayers',
  'maxConfidence',
  'signals',
  'sharedDedicatedIps',
  'syncCoBets',
];

const DIAGNOSTIC_COLUMNS: readonly (keyof ReconciliationDiagnosticRow)[] = [
  'playerId',
  'userId',
  'agent',
  'reportLegs',
  'eventLegs',
  'calcLegs',
  'logLegs',
  'resultLegs',
  'reportProfit',
  'eventProfit',
  'calcProfit',
  'logProfit',
  'resultProfit',
  'profitDiff',
  'legDiff',
  'bestMatchingBasis',
  'causeHint',
];

const STATISTICS_COLUMNS: readonly (keyof PlayerStatisticalRow)[] = [
  'playerId',
  'userId',
  'agent',
  'tickets',
  'wins',
  'expectedWins',
  'exactWinP',
  'exactWinQ',
  'roiCiLow',
  'roiCiHigh',
  'bootstrapIterations',
];

const SUMMARY_RECON_COLUMNS: readonly (keyof SummaryReconciliationRow)[] = [
  'sport',
  'marketTypeCategory',
  'market',
  'rawRisk',
  'rawBet',
  'rawToWin',
  'rawProfit',
  'rawWagerCount',
  'rawLegCount',
  'reportRisk',
  'reportBet',
  'reportToWin',
  'reportProfit',
  'reportWagerCount',
  'reportLegCount',
  'profitDiff',
  'legDiff',
  'match',
  'note',
];

const PLAYER_PATTERN_COLUMNS: readonly (keyof PlayerPatternRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'archetype',
  'ringClusterId',
  'tickets',
  'activeDays',
  'ticketsPerActiveDay',
  'liveShare',
  'parlayShare',
  'straightShare',
  'favoriteShare',
  'midOddsShare',
  'longshotShare',
  'avgOdds',
  'medianOdds',
  'topSport',
  'topSportShare',
  'topLeague',
  'topLeagueShare',
  'topMarketId',
  'topMarket',
  'topMarketShare',
  'longestWinStreak',
  'maxEventStack',
  'positiveOddsMoveShare',
  'maxLimitShare',
  'toWinSizingShare',
  'altLineShare',
  'stakeHhi',
  'stakeEscalation',
  'maxTicketsInHour',
  'singleWinShare',
  'roi',
  'profit',
  'sameGroupFlaggedPeers',
  'sameIpFlaggedPeers',
  'dedicatedIpPeers',
  'syncCoBetPeers',
  'ipCount',
  'suspectedBot',
  'patternCount',
  'patterns',
];

const PATTERN_CATALOG_COLUMNS: readonly (keyof PatternCatalogRow)[] = [
  'pattern',
  'category',
  'playerCount',
  'flaggedCount',
  'shadowRingCount',
  'profitableCount',
  'profitableRate',
  'populationShare',
  'alertShare',
  'alertLift',
  'flaggedProfit',
  'flaggedAvgRoi',
  'totalProfit',
  'avgRoi',
  'avgProfit',
];

const PATTERN_ARCHETYPE_COLUMNS: readonly (keyof PatternArchetypeRow)[] = [
  'archetype',
  'description',
  'playerCount',
  'flaggedCount',
  'shadowRingCount',
  'profitableCount',
  'alertLift',
  'flaggedProfit',
  'totalProfit',
  'avgRoi',
  'topPlayers',
];

const PATTERN_COOCCURRENCE_COLUMNS: readonly (keyof PatternCooccurrenceRow)[] = [
  'patternA',
  'patternB',
  'coPlayerCount',
  'coFlaggedCount',
  'coRingCount',
  'sharpShare',
  'alertLift',
  'flaggedOrRingProfit',
  'examplePlayers',
];

const MICROSTRUCTURE_PLAYER_COLUMNS: readonly (keyof PlayerMicrostructureRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'ringClusterId',
  'collarStatus',
  'recommendedAction',
  'sharpExecutionScore',
  'tickets',
  'gsliveProfit',
  'gsliveRoi',
  'avgOfferedLimit',
  'firstOfferedLimit',
  'lastOfferedLimit',
  'limitChangeRatio',
  'maxLimitTickets',
  'maxLimitShare',
  'toWinSizedTickets',
  'toWinSizingShare',
  'altLineTickets',
  'altLineShare',
  'favorableSlippageShare',
  'medianLiveElapsedMin',
  'lateGameLiveShare',
  'ppmLegs',
  'ppmProfit',
  'ppmEvSum',
  'ppmPositiveEvLegs',
  'ppmPositiveEvShare',
  'combinedPlatformProfit',
];

const COLLAR_EVASION_COLUMNS: readonly (keyof CollarEvasionGroupRow)[] = [
  'groupId',
  'platform',
  'mechanism',
  'agentSummary',
  'accountCount',
  'flaggedCount',
  'perAccountAvgLimit',
  'syntheticEffectiveLimit',
  'avgMaxLimitShare',
  'totalTicketsOrLegs',
  'gsliveProfit',
  'ppmProfit',
  'ppmEvSum',
  'combinedProfit',
  'targetFocus',
  'members',
];

const PLAYER_BETLOG_META_COLUMNS: readonly (keyof PlayerBetlogMetaRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'ringClusterId',
  'primaryProfile',
  'profileKind',
  'profileCount',
  'profileSwitched',
  'allProfiles',
  'minDelaySec',
  'maxDelaySec',
  'avgDelaySec',
  'delayIncreased',
  'throttleStatus',
  'medianAcceptLatencySec',
  'maxAcceptLatencySec',
  'acceptOverrunLegs',
  'acceptAnyMovementShare',
  'suppTriggeredLegs',
  'suppTriggerShare',
  'suppRejectedLegs',
  'nonOmegaFeedLegs',
  'correlatedSgpLegs',
  'marketSetLegs',
  'manualInterventionLegs',
  'regradeClawbackLegs',
  'freeBetLegs',
  'betLogEventsCount',
  'activityLogEventsCount',
  'systemPlayerStatus',
  'tickets',
  'legs',
  'profit',
  'roi',
  'ppmProfile',
  'ppmSeverity',
  'ppmProfit',
  'ppmEvSum',
  'combinedProfit',
  'openRiskUsd',
  'openToWinUsd',
  'openWagerCount',
  'platformEvUsd',
  'evDeltaUsd',
  'bettorProfitDeltaUsd',
];

const PROFILE_TEMPLATE_COLUMNS: readonly (keyof ProfileTemplateAuditRow)[] = [
  'profile',
  'profileKind',
  'players',
  'flaggedPlayers',
  'ringPlayers',
  'tickets',
  'legs',
  'avgOfferedLimit',
  'maxOfferedLimit',
  'avgDelaySec',
  'maxDelaySec',
  'maxLimitShare',
  'suppTriggerShare',
  'risk',
  'playerProfit',
  'houseHold',
  'topWinningPlayer',
  'topWinningProfit',
];

const BETLOG_SPECIAL_SLICE_COLUMNS: readonly (keyof BetlogSpecialSliceRow)[] = [
  'sliceKey',
  'category',
  'legs',
  'tickets',
  'players',
  'flaggedPlayers',
  'risk',
  'playerProfit',
  'roi',
  'winShare',
  'avgDelaySec',
  'avgOfferedLimit',
  'notes',
];

const EV_PLAYER_DELTA_COLUMNS: readonly (keyof EvPlayerDeltaRow)[] = [
  'playerId',
  'agent',
  'status',
  'platformEvUsd',
  'localGsLiveEvUsd',
  'localPpmEvUsd',
  'localCombinedEvUsd',
  'evDeltaUsd',
  'absEvDeltaUsd',
  'toleranceUsd',
  'platformRiskUsd',
  'platformProfitUsd',
  'platformWagerCount',
];

const BETTOR_PNL_CROSSCHECK_COLUMNS: readonly (keyof BettorPnlCrossCheckRow)[] = [
  'playerId',
  'agent',
  'status',
  'platformHouseProfitUsd',
  'localHouseProfitUsd',
  'profitDeltaUsd',
  'toleranceUsd',
  'platformRiskUsd',
  'localRiskUsd',
  'platformWagerCount',
];

const DEEP_AUDIT_EVENT_COLUMNS: readonly (keyof DeepAuditLogEventRow)[] = [
  'source',
  'timestampIso',
  'eventKind',
  'playerId',
  'agent',
  'ticketId',
  'betId',
  'eventId',
  'actor',
  'detail',
];

const CROSS_PLATFORM_ASYMMETRY_COLUMNS: readonly (keyof CrossPlatformProfileAsymmetryRow)[] = [
  'playerId',
  'agent',
  'asymmetryKind',
  'ringClusterId',
  'gsliveSeverity',
  'gsliveProfile',
  'gsliveMaxDelaySec',
  'gsliveAvgCollar',
  'gsliveTickets',
  'gsliveProfit',
  'ppmSeverity',
  'ppmProfile',
  'ppmLegs',
  'ppmPositiveEvLegs',
  'ppmEvSum',
  'ppmProfit',
  'combinedProfit',
  'remediationNote',
];

const TRADER_ACTION_COLUMNS: readonly (keyof TraderActionRow)[] = [
  'priorityRank',
  'urgency',
  'targetType',
  'targetId',
  'agent',
  'linkedAccounts',
  'vulnerability',
  'gsliveProfile',
  'ppmProfile',
  'currentCollar',
  'currentDelaySec',
  'maxLimitShare',
  'gsliveProfit',
  'ppmProfit',
  'ppmEvSum',
  'combinedProfit',
  'recommendedCollar',
  'recommendedDelaySec',
  'recommendedActionSpec',
];

const REPLAY_EVENT_COLUMNS: readonly (keyof ReplayEventRow)[] = [
  'cutoffIso',
  'horizonEndIso',
  'lookbackTickets',
  'eligiblePlayers',
  'alerts',
  'observableAlerts',
  'futureTickets',
  'futureRisk',
  'futureProfit',
  'futureRoi',
  'baselineFutureRoi',
  'lift',
  'precisionPositive',
  'avgFutureProfit',
];

const REPLAY_ALERT_COLUMNS: readonly (keyof ReplayAlertRow)[] = [
  'cutoffIso',
  'playerId',
  'userId',
  'agent',
  'severity',
  'lookbackTickets',
  'lookbackRisk',
  'lookbackProfit',
  'winZ',
  'profitZ',
  'cusumWinRatio',
  'futureTickets',
  'futureRisk',
  'futureProfit',
  'futureRoi',
  'futureWins',
  'futurePositive',
  'observable',
  'patterns',
];

const PLAYER_PREDICTION_COLUMNS: readonly (keyof PlayerPredictionRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'patterns',
  'predictedPositiveProb',
  'expectedLift',
  'topDrivers',
  'tickets',
  'profit',
  'roi',
];

const PREDICTION_BACKTEST_COLUMNS: readonly (keyof PredictionBacktestRow)[] = [
  'cutoffIso',
  'playerId',
  'severity',
  'actualFuturePositive',
  'actualFutureRoi',
  'predictedPositiveProb',
  'patterns',
];

const REPLAY_SNAPSHOT_COLUMNS: readonly (keyof ReplaySnapshotRow)[] = [
  'cutoffIso',
  'playerId',
  'userId',
  'agent',
  'severity',
  'tickets',
  'risk',
  'profit',
  'roi',
  'winZ',
  'profitZ',
  'cusumWinRatio',
  'cusumProfitRatio',
  'avgOdds',
  'liveShare',
  'parlayShare',
  'topMarketShare',
  'stakeHhi',
  'longestWinStreak',
  'patterns',
  'futureTickets',
  'futureRisk',
  'futureProfit',
  'futureRoi',
  'futurePositive',
  'observable',
];

const SNAPSHOT_PLAYER_PREDICTION_COLUMNS: readonly (keyof SnapshotPlayerPredictionRow)[] = [
  'playerId',
  'userId',
  'agent',
  'severity',
  'patterns',
  'predictedPositiveProb',
  'expectedLift',
  'topDrivers',
  'tickets',
  'profit',
  'roi',
];

const SNAPSHOT_BACKTEST_COLUMNS: readonly (keyof SnapshotPredictionBacktestRow)[] = [
  'cutoffIso',
  'playerId',
  'severity',
  'actualFuturePositive',
  'actualFutureRoi',
  'predictedPositiveProb',
  'patterns',
];

interface SettlementMarketRow {
  marketId: string;
  legs: number;
  covered: number;
  coverageRate: number;
  matched: number;
  mismatches: number;
  pushes: number;
  skipped: number;
  skipReasons: Record<string, number>;
}

const SETTLEMENT_ORACLE_COLUMNS: readonly (keyof SettlementOracleRow)[] = [
  'ticketId',
  'betId',
  'playerId',
  'eventId',
  'sport',
  'market',
  'marketId',
  'period',
  'selection',
  'line',
  'eventResult',
  'expected',
  'actual',
  'status',
];

const SETTLEMENT_MARKET_COLUMNS: readonly (keyof SettlementMarketRow)[] = [
  'marketId',
  'legs',
  'covered',
  'coverageRate',
  'matched',
  'mismatches',
  'pushes',
  'skipped',
  'skipReasons',
];

const CLV_COLUMNS: readonly (keyof ClvRow)[] = [
  'ticketId',
  'betId',
  'playerId',
  'eventId',
  'marketId',
  'period',
  'selection',
  'offeredOdds',
  'closingOdds',
  'fairProb',
  'fairProbSource',
  'clv',
  'expectedValue',
  'snapshotSource',
];

const PRICE_MOVEMENT_COLUMNS: readonly (keyof PriceMovementRow)[] = [
  'playerId',
  'userId',
  'agent',
  'legs',
  'avgMovement',
  'medianMovement',
  'positiveMovementShare',
  'avgImpliedProbMove',
  'liveShare',
];

const PPM_PLAYER_COLUMNS: readonly (keyof PpmPlayerScoreRow)[] = [
  'playerId',
  'agent',
  'severity',
  'qualificationChannels',
  'legs',
  'tickets',
  'distinctEvents',
  'activeDays',
  'wins',
  'losses',
  'risk',
  'profit',
  'profitExTopLeg',
  'maxWin',
  'topWinShare',
  'roi',
  'expectedWins',
  'winZ',
  'winQ',
  'profitZ',
  'evAlphaZ',
  'cusumWinRatio',
  'evSum',
  'alphaOverEv',
  'positiveEvLegs',
  'positiveEvShare',
  'avgStake',
  'avgOdds',
  'medianOdds',
  'parlayShare',
  'longestWinStreak',
  'currentWinStreak',
  'firstBetAt',
  'lastBetAt',
  'topEventId',
  'topSport',
  'topLeague',
  'topMarketId',
  'topMarketKind',
  'topMarket',
  'gsliveSeverity',
  'gsliveProfit',
  'combinedProfit',
  'primaryProfile',
  'allProfiles',
  'profileSwitched',
  'maxDelaySec',
  'ipCount',
  'userGroups',
  'sameAgentPeers',
  'localBotSigns',
  'localBotPoints',
  'flags',
];

const PPM_DOSSIER_LEG_COLUMNS: readonly (keyof PpmLegEvidenceRow)[] = [
  'playerId',
  'agent',
  'legId',
  'betGroup',
  'ticket',
  'eventId',
  'sport',
  'league',
  'matchup',
  'eventDetails',
  'type',
  'marketId',
  'marketKind',
  'market',
  'period',
  'side',
  'figure',
  'risk',
  'decimalOdds',
  'toWin',
  'result',
  'ev',
  'won',
  'expectedWinProb',
  'winZContribution',
  'betTimeIso',
  'gradeTimeIso',
  'state',
  'acceptType',
];

const PPM_ODDS_BUCKET_COLUMNS: readonly (keyof PpmOddsBucketRow)[] = [
  'playerId',
  'bucket',
  'legs',
  'wins',
  'risk',
  'profit',
  'roi',
  'expectedWins',
  'winZ',
  'evSum',
];

const PPM_COBET_LINKAGE_COLUMNS: readonly (keyof PpmCoBetLinkRow)[] = [
  'sharpPlayerId',
  'sharpSeverity',
  'sharpAgent',
  'peerPlayerId',
  'peerIsSharp',
  'peerSeverity',
  'peerAgent',
  'peerLegs',
  'peerProfit',
  'peerEvSum',
  'matchingPlays',
  'distinctEvents',
  'syncWithin60s',
  'syncWithin300s',
  'peerBeforeCount',
  'peerAfterCount',
  'sameSecondCount',
  'medianDeltaSec',
  'minAbsDeltaSec',
  'timingRole',
  'sameAgent',
  'sameHandleStem',
  'sharedUserGroups',
  'dedicatedSharedIps',
  'relaySharedIps',
  'sharpIpCount',
  'peerIpCount',
  'ipCrossRefStatus',
  'confidenceScore',
  'samePriceCount',
  'worseForFollowerCount',
  'betterForFollowerCount',
  'sharedWinRate',
  'sharedCombinedRisk',
  'sharedCombinedProfit',
  'bothPositiveEvCount',
  'mechanism',
  'signals',
  'sampleMatches',
];

const PPM_COBET_EVIDENCE_COLUMNS: readonly (keyof PpmCoBetPlayRow)[] = [
  'pairKey',
  'sharpPlayerId',
  'peerPlayerId',
  'eventId',
  'sport',
  'league',
  'marketId',
  'marketKind',
  'market',
  'eventDetails',
  'leaderId',
  'leaderAgent',
  'leaderBetTimeIso',
  'leaderOdds',
  'leaderRisk',
  'leaderResult',
  'leaderEv',
  'leaderState',
  'followerId',
  'followerAgent',
  'followerBetTimeIso',
  'followerOdds',
  'followerRisk',
  'followerResult',
  'followerEv',
  'followerState',
  'deltaSec',
  'oddsMove',
  'priceImpact',
  'sameAgent',
  'sharedIp',
];

const PPM_COBET_CHAIN_COLUMNS: readonly (keyof PpmCoBetChainRow)[] = [
  'chainId',
  'label',
  'firingSummary',
  'memberCount',
  'sharpCount',
  'shadowCount',
  'agents',
  'dedicatedIps',
  'relayIps',
  'sharedGroups',
  'totalEdgeMatches',
  'tightSync60s',
  'samePriceShare',
  'combinedRisk',
  'combinedProfit',
  'membersOrdered',
];

const PPM_MARKET_COLUMNS: readonly (keyof PpmMarketEvRow)[] = [
  'sport',
  'league',
  'marketId',
  'marketKind',
  'market',
  'legs',
  'wins',
  'losses',
  'risk',
  'playerProfit',
  'roi',
  'evSum',
  'positiveEvLegs',
  'positiveEvShare',
  'avgOdds',
];

const PPM_EVENT_COLUMNS: readonly (keyof PpmEventEvRow)[] = [
  'eventId',
  'sport',
  'league',
  'matchup',
  'topMarketId',
  'topMarketKind',
  'topMarket',
  'legs',
  'players',
  'wins',
  'losses',
  'risk',
  'playerProfit',
  'roi',
  'evSum',
  'positiveEvLegs',
  'positiveEvShare',
];

const PPM_ISSUE_COLUMNS: readonly (keyof PpmIssueRow)[] = [
  'severity',
  'code',
  'legId',
  'betGroup',
  'ticket',
  'playerId',
  'eventId',
  'sport',
  'league',
  'marketId',
  'marketKind',
  'market',
  'risk',
  'toWin',
  'result',
  'ev',
  'message',
];

interface RegistryFamilyRow {
  ruleFamily: string;
  markets: number;
  supportedMarkets: number;
  observedMarkets: number;
  observedLegs: number;
  coveredLegs: number;
}

const MARKET_REGISTRY_COLUMNS: readonly (keyof MarketRegistryRow)[] = [
  'marketId',
  'description',
  'category',
  'behavior',
  'flags',
  'ruleKey',
  'ruleFamily',
  'supported',
  'requires',
  'notes',
  'observedLegs',
  'coveredLegs',
  'coverageRate',
  'mismatches',
  'pushes',
  'skipped',
  'skipReasons',
];

const MARKET_AUDIT_COLUMNS: readonly (keyof MarketRegistryRow)[] = [
  'marketId',
  'description',
  'category',
  'behavior',
  'ruleKey',
  'ruleFamily',
  'supported',
  'requires',
  'observedLegs',
  'coveredLegs',
  'coverageRate',
  'mismatches',
  'pushes',
  'skipped',
  'skipReasons',
];

const MARKET_REGISTRY_FAMILY_COLUMNS: readonly (keyof RegistryFamilyRow)[] = [
  'ruleFamily',
  'markets',
  'supportedMarkets',
  'observedMarkets',
  'observedLegs',
  'coveredLegs',
];

function roundedPlayer(score: PlayerScore): PlayerScore {
  return {
    ...score,
    risk: round(score.risk, 2),
    profit: round(score.profit, 3),
    roi: round(score.roi, 6),
    expectedWins: round(score.expectedWins, 4),
    winZ: round(score.winZ, 4),
    winP: round(score.winP, 8),
    winQ: round(score.winQ, 8),
    profitZ: round(score.profitZ, 4),
    profitP: round(score.profitP, 8),
    profitQ: round(score.profitQ, 8),
    cusumWinPeak: round(score.cusumWinPeak, 4),
    cusumWinRatio: round(score.cusumWinRatio, 4),
    cusumProfitPeak: round(score.cusumProfitPeak, 4),
    cusumProfitRatio: round(score.cusumProfitRatio, 4),
    avgOdds: round(score.avgOdds, 4),
    maxWin: round(score.maxWin, 2),
    score: round(score.score, 4),
  };
}

function roundedMarket(score: MarketScore): MarketScore {
  return {
    ...score,
    risk: round(score.risk, 2),
    playerProfit: round(score.playerProfit, 3),
    houseProfit: round(score.houseProfit, 3),
    roi: round(score.roi, 6),
    hold: round(score.hold, 6),
    expectedWins: round(score.expectedWins, 4),
    winZ: round(score.winZ, 4),
    winP: round(score.winP, 8),
    winQ: round(score.winQ, 8),
    profitZ: round(score.profitZ, 4),
    profitP: round(score.profitP, 8),
    profitQ: round(score.profitQ, 8),
    avgOdds: round(score.avgOdds, 4),
    score: round(score.score, 4),
  };
}

function roundedEvidence(row: PlayerEvidenceRow): PlayerEvidenceRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    ticketId: row.ticketId,
    ticketNumber: row.ticketNumber,
    eventStartTimeIso: row.eventStartTimeIso,
    calcTimeIso: row.calcTimeIso,
    bet: round(row.bet, 2),
    finalOdds: round(row.finalOdds, 4),
    toWin: round(row.toWin, 2),
    groupResult: round(row.groupResult, 3),
    won: row.won,
    expectedWinProb: round(row.expectedWinProb, 6),
    winZContribution: round(row.winZContribution, 4),
    profitZContribution: round(row.profitZContribution, 4),
    topSport: row.topSport,
    topMarket: row.topMarket,
    ticketEventId: row.ticketEventId,
    ticketSport: row.ticketSport,
    ticketLeague: row.ticketLeague,
    ticketMarketId: row.ticketMarketId,
    ticketMarketKind: row.ticketMarketKind,
    ticketMarket: row.ticketMarket,
    offeredLimit: row.offeredLimit,
    isMaxLimit: row.isMaxLimit,
    isToWinSized: row.isToWinSized,
    hasAltLine: row.hasAltLine,
    profile: row.profile,
    configuredDelay: row.configuredDelay,
    acceptLatencySec: row.acceptLatencySec !== null ? round(row.acceptLatencySec, 3) : null,
    acceptMode: row.acceptMode,
    supplementalState: row.supplementalState,
    feedSource: row.feedSource,
    hasCorrelatedSgp: row.hasCorrelatedSgp,
    hasMarketSet: row.hasMarketSet,
    settlement: row.settlement,
  };
}

function roundedAgent(row: AgentSummaryRow): AgentSummaryRow {
  return {
    agent: row.agent,
    players: row.players,
    tickets: row.tickets,
    wins: row.wins,
    losses: row.losses,
    risk: round(row.risk, 2),
    profit: round(row.profit, 3),
    roi: round(row.roi, 6),
    expectedWins: round(row.expectedWins, 4),
    winZ: round(row.winZ, 4),
    profitZ: round(row.profitZ, 4),
    flaggedPlayers: row.flaggedPlayers,
    topFlaggedPlayer: row.topFlaggedPlayer,
  };
}

function roundedReconciliation(row: ReportReconciliationRow): ReportReconciliationRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    rawRisk: round(row.rawRisk, 3),
    rawBet: round(row.rawBet, 3),
    rawToWin: round(row.rawToWin, 3),
    rawProfit: round(row.rawProfit, 3),
    rawWagerCount: round(row.rawWagerCount, 6),
    rawLegCount: round(row.rawLegCount, 3),
    reportRisk: round(row.reportRisk, 3),
    reportBet: round(row.reportBet, 3),
    reportToWin: round(row.reportToWin, 3),
    reportProfit: round(row.reportProfit, 3),
    reportWagerCount: round(row.reportWagerCount, 6),
    reportLegCount: round(row.reportLegCount, 3),
    riskDiff: round(row.riskDiff, 3),
    betDiff: round(row.betDiff, 3),
    toWinDiff: round(row.toWinDiff, 3),
    profitDiff: round(row.profitDiff, 3),
    wagerCountDiff: round(row.wagerCountDiff, 6),
    legCountDiff: round(row.legCountDiff, 3),
    match: row.match,
    note: row.note,
  };
}

function roundedForensic(row: PlayerForensicRow): PlayerForensicRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    tickets: row.tickets,
    legs: row.legs,
    liveTickets: row.liveTickets,
    liveShare: round(row.liveShare, 6),
    straightTickets: row.straightTickets,
    parlayTickets: row.parlayTickets,
    parlayShare: round(row.parlayShare, 6),
    firstTicketAt: row.firstTicketAt,
    lastTicketAt: row.lastTicketAt,
    risk: round(row.risk, 2),
    profit: round(row.profit, 3),
    roi: round(row.roi, 6),
    profitExcludingTopWin: round(row.profitExcludingTopWin, 3),
    maxWin: round(row.maxWin, 2),
    topWinShare: round(row.topWinShare, 6),
    longestWinStreak: row.longestWinStreak,
    currentWinStreak: row.currentWinStreak,
    avgStake: round(row.avgStake, 2),
    stakeHhi: round(row.stakeHhi, 6),
    avgOdds: round(row.avgOdds, 4),
    medianOdds: round(row.medianOdds, 4),
    ipCount: row.ipCount,
    userGroupIds: row.userGroupIds,
    sameGroupFlaggedPeers: row.sameGroupFlaggedPeers,
    sameIpFlaggedPeers: row.sameIpFlaggedPeers,
    suspectedBot: row.suspectedBot,
  };
}

function roundedOddsBucket(row: OddsBucketRow): OddsBucketRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    bucket: row.bucket,
    tickets: row.tickets,
    wins: row.wins,
    risk: round(row.risk, 2),
    profit: round(row.profit, 3),
    roi: round(row.roi, 6),
    expectedWins: round(row.expectedWins, 4),
    winZ: round(row.winZ, 4),
  };
}

function roundedDiagnostic(row: ReconciliationDiagnosticRow): ReconciliationDiagnosticRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    reportLegs: row.reportLegs,
    eventLegs: row.eventLegs,
    calcLegs: row.calcLegs,
    logLegs: row.logLegs,
    resultLegs: row.resultLegs,
    reportProfit: round(row.reportProfit, 3),
    eventProfit: round(row.eventProfit, 3),
    calcProfit: round(row.calcProfit, 3),
    logProfit: round(row.logProfit, 3),
    resultProfit: round(row.resultProfit, 3),
    profitDiff: round(row.profitDiff, 3),
    legDiff: round(row.legDiff, 3),
    bestMatchingBasis: row.bestMatchingBasis,
    causeHint: row.causeHint,
  };
}

function roundedStatistic(row: PlayerStatisticalRow): PlayerStatisticalRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    tickets: row.tickets,
    wins: row.wins,
    expectedWins: round(row.expectedWins, 4),
    exactWinP: round(row.exactWinP, 8),
    exactWinQ: round(row.exactWinQ, 8),
    roiCiLow: round(row.roiCiLow, 6),
    roiCiHigh: round(row.roiCiHigh, 6),
    bootstrapIterations: row.bootstrapIterations,
  };
}

function roundedSummaryRecon(row: SummaryReconciliationRow): SummaryReconciliationRow {
  return {
    sport: row.sport,
    marketTypeCategory: row.marketTypeCategory,
    market: row.market,
    rawRisk: round(row.rawRisk, 3),
    rawBet: round(row.rawBet, 3),
    rawToWin: round(row.rawToWin, 3),
    rawProfit: round(row.rawProfit, 3),
    rawWagerCount: round(row.rawWagerCount, 6),
    rawLegCount: round(row.rawLegCount, 3),
    reportRisk: round(row.reportRisk, 3),
    reportBet: round(row.reportBet, 3),
    reportToWin: round(row.reportToWin, 3),
    reportProfit: round(row.reportProfit, 3),
    reportWagerCount: round(row.reportWagerCount, 6),
    reportLegCount: round(row.reportLegCount, 3),
    profitDiff: round(row.profitDiff, 3),
    legDiff: round(row.legDiff, 3),
    match: row.match,
    note: row.note,
  };
}

function roundedPlayerPattern(row: PlayerPatternRow): PlayerPatternRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    archetype: row.archetype,
    ringClusterId: row.ringClusterId,
    tickets: row.tickets,
    activeDays: row.activeDays,
    ticketsPerActiveDay: round(row.ticketsPerActiveDay, 4),
    liveShare: round(row.liveShare, 6),
    parlayShare: round(row.parlayShare, 6),
    straightShare: round(row.straightShare, 6),
    favoriteShare: round(row.favoriteShare, 6),
    midOddsShare: round(row.midOddsShare, 6),
    longshotShare: round(row.longshotShare, 6),
    avgOdds: round(row.avgOdds, 4),
    medianOdds: round(row.medianOdds, 4),
    topSport: row.topSport,
    topSportShare: round(row.topSportShare, 6),
    topLeague: row.topLeague,
    topLeagueShare: round(row.topLeagueShare, 6),
    topMarketId: row.topMarketId,
    topMarket: row.topMarket,
    topMarketShare: round(row.topMarketShare, 6),
    longestWinStreak: row.longestWinStreak,
    maxEventStack: row.maxEventStack,
    positiveOddsMoveShare: round(row.positiveOddsMoveShare, 6),
    maxLimitShare: round(row.maxLimitShare, 6),
    toWinSizingShare: round(row.toWinSizingShare, 6),
    altLineShare: round(row.altLineShare, 6),
    stakeHhi: round(row.stakeHhi, 6),
    stakeEscalation: round(row.stakeEscalation, 4),
    maxTicketsInHour: row.maxTicketsInHour,
    singleWinShare: round(row.singleWinShare, 6),
    roi: round(row.roi, 6),
    profit: round(row.profit, 3),
    sameGroupFlaggedPeers: row.sameGroupFlaggedPeers,
    sameIpFlaggedPeers: row.sameIpFlaggedPeers,
    dedicatedIpPeers: row.dedicatedIpPeers,
    syncCoBetPeers: row.syncCoBetPeers,
    ipCount: row.ipCount,
    suspectedBot: row.suspectedBot,
    patternCount: row.patternCount,
    patterns: row.patterns,
  };
}

function roundedPatternCatalog(row: PatternCatalogRow): PatternCatalogRow {
  return {
    pattern: row.pattern,
    category: row.category,
    playerCount: row.playerCount,
    flaggedCount: row.flaggedCount,
    shadowRingCount: row.shadowRingCount,
    profitableCount: row.profitableCount,
    profitableRate: row.profitableRate,
    populationShare: row.populationShare,
    alertShare: row.alertShare,
    alertLift: row.alertLift,
    flaggedProfit: row.flaggedProfit,
    flaggedAvgRoi: row.flaggedAvgRoi,
    totalProfit: round(row.totalProfit, 3),
    avgRoi: round(row.avgRoi, 6),
    avgProfit: round(row.avgProfit, 3),
  };
}

function roundedReplayEvent(row: ReplayEventRow): ReplayEventRow {
  return {
    cutoffIso: row.cutoffIso,
    horizonEndIso: row.horizonEndIso,
    lookbackTickets: row.lookbackTickets,
    eligiblePlayers: row.eligiblePlayers,
    alerts: row.alerts,
    observableAlerts: row.observableAlerts,
    futureTickets: row.futureTickets,
    futureRisk: round(row.futureRisk, 2),
    futureProfit: round(row.futureProfit, 3),
    futureRoi: round(row.futureRoi, 6),
    baselineFutureRoi: round(row.baselineFutureRoi, 6),
    lift: round(row.lift, 6),
    precisionPositive: round(row.precisionPositive, 6),
    avgFutureProfit: round(row.avgFutureProfit, 3),
  };
}

function roundedReplayAlert(row: ReplayAlertRow): ReplayAlertRow {
  return {
    cutoffIso: row.cutoffIso,
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    lookbackTickets: row.lookbackTickets,
    lookbackRisk: round(row.lookbackRisk, 2),
    lookbackProfit: round(row.lookbackProfit, 3),
    winZ: round(row.winZ, 4),
    profitZ: round(row.profitZ, 4),
    cusumWinRatio: round(row.cusumWinRatio, 4),
    futureTickets: row.futureTickets,
    futureRisk: round(row.futureRisk, 2),
    futureProfit: round(row.futureProfit, 3),
    futureRoi: round(row.futureRoi, 6),
    futureWins: row.futureWins,
    futurePositive: row.futurePositive,
    observable: row.observable,
    patterns: row.patterns,
  };
}

function roundedPlayerPrediction(row: PlayerPredictionRow): PlayerPredictionRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    patterns: row.patterns,
    predictedPositiveProb: round(row.predictedPositiveProb, 8),
    expectedLift: round(row.expectedLift, 8),
    topDrivers: row.topDrivers,
    tickets: row.tickets,
    profit: round(row.profit, 3),
    roi: round(row.roi, 6),
  };
}

function roundedPredictionBacktest(row: PredictionBacktestRow): PredictionBacktestRow {
  return {
    cutoffIso: row.cutoffIso,
    playerId: row.playerId,
    severity: row.severity,
    actualFuturePositive: row.actualFuturePositive,
    actualFutureRoi: round(row.actualFutureRoi, 6),
    predictedPositiveProb: round(row.predictedPositiveProb, 8),
    patterns: row.patterns,
  };
}

function roundedReplaySnapshot(row: ReplaySnapshotRow): ReplaySnapshotRow {
  return {
    cutoffIso: row.cutoffIso,
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    tickets: row.tickets,
    risk: round(row.risk, 2),
    profit: round(row.profit, 3),
    roi: round(row.roi, 6),
    winZ: round(row.winZ, 4),
    profitZ: round(row.profitZ, 4),
    cusumWinRatio: round(row.cusumWinRatio, 4),
    cusumProfitRatio: round(row.cusumProfitRatio, 4),
    avgOdds: round(row.avgOdds, 4),
    liveShare: round(row.liveShare, 6),
    parlayShare: round(row.parlayShare, 6),
    topMarketShare: round(row.topMarketShare, 6),
    stakeHhi: round(row.stakeHhi, 6),
    longestWinStreak: row.longestWinStreak,
    maxLimitShare: row.maxLimitShare,
    toWinSizingShare: row.toWinSizingShare,
    altLineShare: row.altLineShare,
    positiveOddsMoveShare: row.positiveOddsMoveShare,
    maxEventStack: row.maxEventStack,
    patterns: row.patterns,
    futureTickets: row.futureTickets,
    futureRisk: round(row.futureRisk, 2),
    futureProfit: round(row.futureProfit, 3),
    futureRoi: round(row.futureRoi, 6),
    futurePositive: row.futurePositive,
    observable: row.observable,
  };
}

function roundedSnapshotPrediction(row: SnapshotPlayerPredictionRow): SnapshotPlayerPredictionRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    patterns: row.patterns,
    predictedPositiveProb: round(row.predictedPositiveProb, 8),
    expectedLift: round(row.expectedLift, 8),
    topDrivers: row.topDrivers,
    tickets: row.tickets,
    profit: round(row.profit, 3),
    roi: round(row.roi, 6),
  };
}

function roundedSnapshotBacktest(
  row: SnapshotPredictionBacktestRow,
): SnapshotPredictionBacktestRow {
  return {
    cutoffIso: row.cutoffIso,
    playerId: row.playerId,
    severity: row.severity,
    actualFuturePositive: row.actualFuturePositive,
    actualFutureRoi: round(row.actualFutureRoi, 6),
    predictedPositiveProb: round(row.predictedPositiveProb, 8),
    patterns: row.patterns,
  };
}

function roundedClv(row: ClvRow): ClvRow {
  return {
    ticketId: row.ticketId,
    betId: row.betId,
    playerId: row.playerId,
    eventId: row.eventId,
    marketId: row.marketId,
    period: row.period,
    selection: row.selection,
    offeredOdds: round(row.offeredOdds, 4),
    closingOdds: round(row.closingOdds, 4),
    fairProb: round(row.fairProb, 6),
    fairProbSource: row.fairProbSource,
    clv: round(row.clv, 6),
    expectedValue: round(row.expectedValue, 6),
    snapshotSource: row.snapshotSource,
  };
}

function roundedPriceMovement(row: PriceMovementRow): PriceMovementRow {
  return {
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    legs: row.legs,
    avgMovement: round(row.avgMovement, 6),
    medianMovement: round(row.medianMovement, 6),
    positiveMovementShare: round(row.positiveMovementShare, 6),
    avgImpliedProbMove: round(row.avgImpliedProbMove, 6),
    liveShare: round(row.liveShare, 6),
  };
}

function roundedRegistry(row: MarketRegistryRow): MarketRegistryRow {
  return {
    ruleKey: row.ruleKey,
    ruleFamily: row.ruleFamily,
    supported: row.supported,
    requires: row.requires,
    notes: row.notes,
    marketId: row.marketId,
    description: row.description,
    category: row.category,
    behavior: row.behavior,
    flags: row.flags,
    observedLegs: row.observedLegs,
    coveredLegs: row.coveredLegs,
    coverageRate: round(row.coverageRate, 6),
    mismatches: row.mismatches,
    pushes: row.pushes,
    skipped: row.skipped,
    skipReasons: row.skipReasons,
  };
}

const DICTIONARY_AUDIT_COLUMNS = [
  'term',
  'kind',
  'scope',
  'domains',
  'canonical',
  'variants',
  'definedIn',
  'status',
  'note',
] as const;

export async function writeAuditOutputs(outputs: AuditOutputs): Promise<void> {
  const {
    summary,
    issues,
    playerScores,
    marketScores,
    playerEvidence,
    agentSummary,
    reconciliation,
    reconciliationDiagnostics,
    playerForensics,
    oddsBuckets,
    accountLinkage,
    linkageReport,
    playerStatistics,
    summaryReconciliation,
    playerPatterns,
    patternCatalog,
    patternArchetypes = [],
    patternCooccurrence = [],
    replayEvents,
    replayAlerts,
    replaySnapshots,
    replaySummary,
    predictionModel,
    predictionBacktest,
    predictionBacktestSummary,
    playerPredictions,
    snapshotPredictionModel,
    snapshotPredictionBacktest,
    snapshotPredictionBacktestSummary,
    snapshotPlayerPredictions,
    settlementOracle,
    marketRegistry,
    clvReport,
    priceMovement,
    ppmReport = null,
    microstructureReport,
    betlogMetaReport,
  } = outputs;
  await mkdir(summary.outDir, { recursive: true });
  await assertFreshWriter(summary.outDir, 'audit-cli:writeAuditOutputs');
  await recordWriterGuard(summary.outDir, 'audit-cli:writeAuditOutputs');
  const dossiersDir = join(
    summary.outDir,
    getDomainAdapter('gslive')?.spec.dossierDir ?? 'dossiers',
  );
  await mkdir(dossiersDir, { recursive: true });

  const brandCandidateReport = buildBrandCandidateReport({
    playerScores,
    ppmReport,
    fantasy402Report: outputs.fantasy402Report ?? null,
    customerAuditReport: outputs.customerAuditReport ?? null,
    generatedAt: summary.generatedAt,
  });
  const dictionaryAudit =
    outputs.dictionaryAudit ??
    buildDictionaryAudit({
      generatedAt: summary.generatedAt,
      metadata: outputs.metadata,
      marketRegistry,
      ppmReport,
      marketScores,
      playerScores,
      winnerBreakdownReport: outputs.winnerBreakdownReport,
      fantasy402Report: outputs.fantasy402Report,
      profilingReport: outputs.profilingReport,
    });
  const dictionaryAuditCsvRows = dictionaryAudit.rows.map((row) => ({
    ...row,
    domains: row.domains.join('; '),
    variants: row.variants.join('; '),
  }));
  const playerRows = playerScores.map(roundedPlayer);
  const marketRows = marketScores.map(roundedMarket);
  const playerAlerts = playerRows.filter(
    (score) => score.severity === 'high' || score.severity === 'medium' || score.severity === 'low',
  );
  const marketAlerts = marketRows.filter((score) => score.severity !== 'none');
  const evidenceRows = playerEvidence.map(roundedEvidence);
  const agentRows = agentSummary.map(roundedAgent);
  const reconciliationRows = reconciliation ? reconciliation.rows.map(roundedReconciliation) : [];
  const diagnosticRows = reconciliationDiagnostics.map(roundedDiagnostic);
  const forensicRows = playerForensics.map(roundedForensic);
  const oddsBucketRows = oddsBuckets.map(roundedOddsBucket);
  const accountLinkageRows = accountLinkage;
  const statisticRows = playerStatistics.map(roundedStatistic);
  const summaryReconRows = summaryReconciliation
    ? summaryReconciliation.rows.map(roundedSummaryRecon)
    : [];
  const playerPatternRows = playerPatterns.map(roundedPlayerPattern);
  const patternCatalogRows = patternCatalog.map(roundedPatternCatalog);
  const replayEventRows = replayEvents.map(roundedReplayEvent);
  const replayAlertRows = replayAlerts.map(roundedReplayAlert);
  const replaySnapshotRows = replaySnapshots.map(roundedReplaySnapshot);
  const predictionRows = playerPredictions.map(roundedPlayerPrediction);
  const predictionBacktestRows = predictionBacktest.map(roundedPredictionBacktest);
  const snapshotPredictionRows = snapshotPlayerPredictions.map(roundedSnapshotPrediction);
  const snapshotBacktestRows = snapshotPredictionBacktest.map(roundedSnapshotBacktest);
  const settlementOracleRows = settlementOracle.rows;
  const settlementMarketRows: SettlementMarketRow[] = Object.entries(
    settlementOracle.summary.byMarket,
  ).map(([marketId, value]) => ({
    marketId,
    ...value,
    coverageRate: value.legs > 0 ? value.covered / value.legs : 0,
  }));
  const marketRegistryRows = marketRegistry.rows.map(roundedRegistry);
  const marketAuditRows = marketRegistryRows.filter((row) => row.observedLegs > 0);
  const marketRegistryFamilyRows: RegistryFamilyRow[] = Object.entries(
    marketRegistry.summary.byRuleFamily,
  ).map(([ruleFamily, value]) => ({ ruleFamily, ...value }));
  const clvRows = clvReport.rows.map(roundedClv);
  const priceMovementRows = priceMovement.map(roundedPriceMovement);

  const dossierPlayers = playerScores.filter((score) => score.severity !== 'none');
  const expectedDossierFiles = new Set([
    ...dossierPlayers.map((player) => safeFileName(player.playerId) + '.html'),
    'index.html',
  ]);
  const existingDossierFiles = await readdir(dossiersDir);
  await Promise.all(
    existingDossierFiles
      .filter((name) => name.endsWith('.html') && !expectedDossierFiles.has(name))
      .map((name) => unlink(join(dossiersDir, name))),
  );
  const dossierWrites = dossierPlayers.map((player) =>
    writeTextAtomic(
      join(dossiersDir, safeFileName(player.playerId) + '.html'),
      buildDossierHtml(player, outputs, dossierPlayers),
    ),
  );
  dossierWrites.push(
    writeTextAtomic(
      join(dossiersDir, 'index.html'),
      buildDossierIndexHtml(dossierPlayers, outputs),
    ),
  );

  const ppmDossierWrites: Promise<void>[] = [];
  if (ppmReport && ppmReport.sharpPlayers.length > 0) {
    // Canonical gsBuilder dossier directory comes from the adapter registry (single write target).
    const gsbuilderDossiersDir = join(
      summary.outDir,
      getDomainAdapter('gsbuilder')?.spec.dossierDir ?? 'gsbuilder-dossiers',
    );
    await mkdir(gsbuilderDossiersDir, { recursive: true });
    const expectedPpmFiles = new Set([
      ...ppmReport.sharpPlayers.map((player) => safeFileName(player.playerId) + '.html'),
      'index.html',
    ]);
    const existingGsBuilderFiles = await readdir(gsbuilderDossiersDir);
    await Promise.all(
      existingGsBuilderFiles
        .filter((name) => name.endsWith('.html') && !expectedPpmFiles.has(name))
        .map((name) => unlink(join(gsbuilderDossiersDir, name))),
    );
    const gsliveDossierSet = new Set(dossierPlayers.map((player) => player.playerId));
    for (const sharpPlayer of ppmReport.sharpPlayers) {
      const fileName = safeFileName(sharpPlayer.playerId) + '.html';
      const html = buildPpmDossierHtml(sharpPlayer, ppmReport, gsliveDossierSet);
      ppmDossierWrites.push(writeTextAtomic(join(gsbuilderDossiersDir, fileName), html));
    }
    const indexHtml = buildPpmDossierIndexHtml(ppmReport, gsliveDossierSet);
    ppmDossierWrites.push(writeTextAtomic(join(gsbuilderDossiersDir, 'index.html'), indexHtml));
  }

  await Promise.all([
    writeTextAtomic(join(summary.outDir, 'data_quality_issues.csv'), toCsv(ISSUE_COLUMNS, issues)),
    writeTextAtomic(join(summary.outDir, 'player_scores.csv'), toCsv(PLAYER_COLUMNS, playerRows)),
    writeTextAtomic(
      join(summary.outDir, 'winning_player_anomalies.csv'),
      toCsv(PLAYER_COLUMNS, playerAlerts),
    ),
    writeTextAtomic(
      join(summary.outDir, 'player_anomaly_evidence.csv'),
      toCsv(EVIDENCE_COLUMNS, evidenceRows),
    ),
    writeTextAtomic(join(summary.outDir, 'agent_summary.csv'), toCsv(AGENT_COLUMNS, agentRows)),
    writeTextAtomic(
      join(summary.outDir, 'report_reconciliation.csv'),
      toCsv(RECONCILIATION_COLUMNS, reconciliationRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'reconciliation_diagnostics.csv'),
      toCsv(DIAGNOSTIC_COLUMNS, diagnosticRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'player_forensics.csv'),
      toCsv(FORENSIC_COLUMNS, forensicRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'player_odds_buckets.csv'),
      toCsv(ODDS_BUCKET_COLUMNS, oddsBucketRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'account_linkage.csv'),
      toCsv(ACCOUNT_LINKAGE_COLUMNS, accountLinkageRows),
    ),
    ...(linkageReport
      ? [
          writeTextAtomic(
            join(summary.outDir, 'linkage_edges.csv'),
            toCsv(LINKAGE_EDGE_COLUMNS, linkageReport.edges),
          ),
          writeTextAtomic(
            join(summary.outDir, 'linkage_clusters.csv'),
            toCsv(LINKAGE_CLUSTER_COLUMNS, linkageReport.clusters),
          ),
          writeTextAtomic(
            join(summary.outDir, 'linkage_shadow_peers.csv'),
            toCsv(SHADOW_PEER_COLUMNS, linkageReport.shadowPeers),
          ),
          writeTextAtomic(
            join(summary.outDir, 'linkage_summary.json'),
            JSON.stringify(linkageReport.summary, null, 2) + '\n',
          ),
        ]
      : []),
    writeTextAtomic(
      join(summary.outDir, 'player_statistics.csv'),
      toCsv(STATISTICS_COLUMNS, statisticRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'summary_reconciliation.csv'),
      toCsv(SUMMARY_RECON_COLUMNS, summaryReconRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'player_patterns.csv'),
      toCsv(PLAYER_PATTERN_COLUMNS, playerPatternRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'pattern_catalog.csv'),
      toCsv(PATTERN_CATALOG_COLUMNS, patternCatalogRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'pattern_archetypes.csv'),
      toCsv(PATTERN_ARCHETYPE_COLUMNS, patternArchetypes),
    ),
    writeTextAtomic(
      join(summary.outDir, 'pattern_cooccurrence.csv'),
      toCsv(PATTERN_COOCCURRENCE_COLUMNS, patternCooccurrence),
    ),
    ...(microstructureReport
      ? [
          writeTextAtomic(
            join(summary.outDir, 'player_microstructure.csv'),
            toCsv(MICROSTRUCTURE_PLAYER_COLUMNS, microstructureReport.players),
          ),
          writeTextAtomic(
            join(summary.outDir, 'collar_evasion_diagnostics.csv'),
            toCsv(COLLAR_EVASION_COLUMNS, microstructureReport.collarGroups),
          ),
          writeTextAtomic(
            join(summary.outDir, 'microstructure_summary.json'),
            JSON.stringify(microstructureReport.summary, null, 2) + '\n',
          ),
        ]
      : []),
    ...(betlogMetaReport
      ? [
          writeTextAtomic(
            join(summary.outDir, 'player_betlog_meta.csv'),
            toCsv(PLAYER_BETLOG_META_COLUMNS, betlogMetaReport.players),
          ),
          writeTextAtomic(
            join(summary.outDir, 'profile_template_audit.csv'),
            toCsv(PROFILE_TEMPLATE_COLUMNS, betlogMetaReport.profiles),
          ),
          writeTextAtomic(
            join(summary.outDir, 'betlog_special_slices.csv'),
            toCsv(BETLOG_SPECIAL_SLICE_COLUMNS, betlogMetaReport.specialSlices),
          ),
          writeTextAtomic(
            join(summary.outDir, 'betlog_deep_events.csv'),
            toCsv(DEEP_AUDIT_EVENT_COLUMNS, betlogMetaReport.deepEvents),
          ),
          writeTextAtomic(
            join(summary.outDir, 'cross_platform_profile_asymmetry.csv'),
            toCsv(CROSS_PLATFORM_ASYMMETRY_COLUMNS, betlogMetaReport.asymmetries),
          ),
          writeTextAtomic(
            join(summary.outDir, 'trader_action_queue.csv'),
            toCsv(TRADER_ACTION_COLUMNS, betlogMetaReport.traderActions),
          ),
          writeTextAtomic(
            join(summary.outDir, 'betlog_meta_summary.json'),
            JSON.stringify(betlogMetaReport.summary, null, 2) + '\n',
          ),
          ...(betlogMetaReport.evReconciliation &&
          betlogMetaReport.evReconciliation.playerDeltas.length > 0
            ? [
                writeTextAtomic(
                  join(summary.outDir, 'ev_report_reconciliation.csv'),
                  toCsv(EV_PLAYER_DELTA_COLUMNS, betlogMetaReport.evReconciliation.playerDeltas),
                ),
              ]
            : []),
          ...(betlogMetaReport.bettorCrossCheck && betlogMetaReport.bettorCrossCheck.rows.length > 0
            ? [
                writeTextAtomic(
                  join(summary.outDir, 'bettor_pnl_crosscheck.csv'),
                  toCsv(BETTOR_PNL_CROSSCHECK_COLUMNS, betlogMetaReport.bettorCrossCheck.rows),
                ),
              ]
            : []),
        ]
      : []),
    writeTextAtomic(
      join(summary.outDir, 'replay_events.csv'),
      toCsv(REPLAY_EVENT_COLUMNS, replayEventRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'replay_alerts.csv'),
      toCsv(REPLAY_ALERT_COLUMNS, replayAlertRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'replay_snapshots.csv'),
      toCsv(REPLAY_SNAPSHOT_COLUMNS, replaySnapshotRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'replay_summary.json'),
      JSON.stringify(replaySummary ?? {}, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'prediction_model.json'),
      JSON.stringify(predictionModel ?? {}, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'prediction_backtest.csv'),
      toCsv(PREDICTION_BACKTEST_COLUMNS, predictionBacktestRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'prediction_backtest_summary.json'),
      JSON.stringify(predictionBacktestSummary ?? {}, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'player_predictions.csv'),
      toCsv(PLAYER_PREDICTION_COLUMNS, predictionRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'snapshot_prediction_model.json'),
      JSON.stringify(snapshotPredictionModel ?? {}, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'snapshot_prediction_backtest.csv'),
      toCsv(SNAPSHOT_BACKTEST_COLUMNS, snapshotBacktestRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'snapshot_prediction_backtest_summary.json'),
      JSON.stringify(snapshotPredictionBacktestSummary ?? {}, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'snapshot_player_predictions.csv'),
      toCsv(SNAPSHOT_PLAYER_PREDICTION_COLUMNS, snapshotPredictionRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'settlement_oracle.csv'),
      toCsv(SETTLEMENT_ORACLE_COLUMNS, settlementOracleRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'settlement_oracle_market_summary.csv'),
      toCsv(SETTLEMENT_MARKET_COLUMNS, settlementMarketRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'settlement_oracle_summary.json'),
      JSON.stringify(settlementOracle.summary, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'market_registry.csv'),
      toCsv(MARKET_REGISTRY_COLUMNS, marketRegistryRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'market_registry_families.csv'),
      toCsv(MARKET_REGISTRY_FAMILY_COLUMNS, marketRegistryFamilyRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'market_audit.csv'),
      toCsv(MARKET_AUDIT_COLUMNS, marketAuditRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'market_registry_summary.json'),
      JSON.stringify(marketRegistry.summary, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'dictionary_audit.json'),
      JSON.stringify(dictionaryAudit, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'dictionary_audit.csv'),
      toCsv(DICTIONARY_AUDIT_COLUMNS, dictionaryAuditCsvRows),
    ),
    writeTextAtomic(join(summary.outDir, 'clv_report.csv'), toCsv(CLV_COLUMNS, clvRows)),
    writeTextAtomic(
      join(summary.outDir, 'clv_summary.json'),
      JSON.stringify(clvReport.summary, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(summary.outDir, 'price_movement_proxy.csv'),
      toCsv(PRICE_MOVEMENT_COLUMNS, priceMovementRows),
    ),
    ...(ppmReport
      ? [
          writeTextAtomic(
            join(summary.outDir, 'ppm_player_scores.csv'),
            toCsv(PPM_PLAYER_COLUMNS, ppmReport.players),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_market_ev.csv'),
            toCsv(PPM_MARKET_COLUMNS, ppmReport.markets),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_event_ev.csv'),
            toCsv(PPM_EVENT_COLUMNS, ppmReport.events),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_issues.csv'),
            toCsv(PPM_ISSUE_COLUMNS, ppmReport.issues),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_dossier_legs.csv'),
            toCsv(PPM_DOSSIER_LEG_COLUMNS, ppmReport.dossierLegs),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_odds_buckets.csv'),
            toCsv(PPM_ODDS_BUCKET_COLUMNS, ppmReport.oddsBuckets),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_cobet_linkage.csv'),
            toCsv(PPM_COBET_LINKAGE_COLUMNS, ppmReport.coBetLinks ?? []),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_cobet_evidence.csv'),
            toCsv(PPM_COBET_EVIDENCE_COLUMNS, ppmReport.coBetEvidence ?? []),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_cobet_chains.csv'),
            toCsv(PPM_COBET_CHAIN_COLUMNS, ppmReport.coBetChains ?? []),
          ),
          writeTextAtomic(
            join(summary.outDir, 'ppm_summary.json'),
            JSON.stringify(ppmReport.summary, null, 2) + '\n',
          ),
        ]
      : []),
    writeTextAtomic(
      join(summary.outDir, 'market_pricing_scores.csv'),
      toCsv(MARKET_COLUMNS, marketRows),
    ),
    writeTextAtomic(
      join(summary.outDir, 'pricing_exceptions.csv'),
      toCsv(MARKET_COLUMNS, marketAlerts),
    ),
    ...(summary.domains
      ? [
          writeTextAtomic(
            join(summary.outDir, 'domains_summary.json'),
            JSON.stringify(summary.domains, null, 2) + '\n',
          ),
        ]
      : []),
    ...(outputs.dataCompleteness
      ? [
          writeTextAtomic(
            join(summary.outDir, 'data_completeness.json'),
            JSON.stringify(outputs.dataCompleteness, null, 2) + '\n',
          ),
        ]
      : []),
    writeTextAtomic(
      join(summary.outDir, 'index.html'),
      buildDashboardHtml({ ...outputs, dictionaryAudit }),
    ),
    ...(outputs.fantasy402Report
      ? [writeFantasy402Outputs(summary.outDir, outputs.fantasy402Report)]
      : []),
    ...(outputs.customerAuditReport
      ? [writeCustomerAuditOutputs(summary.outDir, outputs.customerAuditReport)]
      : []),
    writeBrandCoverageOutputs(summary.outDir, brandCandidateReport),
    ...(outputs.winnerBreakdownReport
      ? [writeWinnerBreakdownOutputs(summary.outDir, outputs.winnerBreakdownReport)]
      : []),
    ...(outputs.profilingReport
      ? [writeProfilingOutputs(summary.outDir, outputs.profilingReport)]
      : []),
    ...dossierWrites,
    ...ppmDossierWrites,
  ]);
  // Commit marker written last, only after all other batch artifacts have finished atomic rename.
  await writeTextAtomic(
    join(summary.outDir, 'run_summary.json'),
    JSON.stringify(summary, null, 2) + '\n',
  );
}
