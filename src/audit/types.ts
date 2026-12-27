import type { AuditDomainId } from './domains.ts';
import type { GroundingAccountingReport } from './grounding.ts';
import type { SourceCoverageReport } from './source-coverage.ts';

export interface RawBet {
  id: string;
  betGroupId: string;
  sequenceNumber?: string | null;
  partnerUserID: string;
  userID?: string | null;
  profile?: string | null;
  agent?: string | null;
  sID?: string | null;
  displaySportId?: string | null;
  lID?: string | null;
  eID?: string | null;
  team1?: string | null;
  team2?: string | null;
  period?: string | null;
  bet?: string | null;
  betDetails?: string | null;
  fVal?: string | null;
  fVal_new?: string | null;
  isWin?: string | null;
  logTime?: string | null;
  eventStartTime?: string | null;
  state?: string | null;
  resultTime?: string | null;
  calcTime?: string | null;
  partnerID?: string | null;
  currency?: string | null;
  ticketNumber?: string | null;
  result?: string | null;
  reversedCredit?: string | number | null;
  rrSizeMap?: string | null;
  betGroupFinalOdds?: string | null;
  betGroupToWin?: string | null;
  type?: string | null;
  betGroupResult?: string | null;
  marketTypeCategory?: string | null;
  freeBetDetails?: string | null;
  ifBet?: unknown;
  teaserName?: string | null;
  openParlay?: unknown;
  openSpots?: unknown;
  accept?: string | null;
  acceptTime?: string | null;
  gradeTime?: string | null;
  delay?: string | number | null;
  supplementalConfirmation?: string | Record<string, unknown> | null;
  betGroupPremiumAwarded?: string | number | null;
  manualLogExists?: string | number | null;
  reversedCreditTime?: string | number | null;
  timeUntilScore?: string | number | null;
  finalUncorrelatedOdds?: string | number | null;
  adminUser?: string | null;
  balanceId?: string | number | null;
  balanceName?: string | null;
  isFreePlay?: string | number | null;
  hasManualLine?: boolean | number | string | null;
  wagertype?: number | string | null;
  wagerType?: number | string | null;
  [key: string]: unknown;
}

export interface EventRecord {
  eventId: string;
  sport?: string;
  league?: string;
  isMajorLeague?: boolean;
  team1?: string;
  team2?: string;
}

export interface MarketTemplate {
  id?: number;
  description?: string;
  category?: string;
  behavior?: number | null;
  isTotal?: boolean | null;
  isSpread?: boolean | null;
  isMoneyLine?: boolean | null;
  isThreeWay?: boolean | null;
  isPlayerProp?: boolean | null;
  hasFigure?: boolean | null;
  marketStyleId?: number | null;
  statistic?: string | null;
  categoryId?: number | null;
  baalmId?: number | null;
  periodDescriptions?: Record<string, string>;
}

export interface MetadataCoverageSummary {
  loaded: boolean;
  sourceFile: string;
  sportsCount: number;
  syntheticSportsCount: number;
  leaguesCount: number;
  countriesCount: number;
  leagueDeclarationsCount: number;
  marketTemplatesCount: number;
  statIdsCount: number;
  marketCategoriesCount: number;
  leagueMarketOverridesCount: number;
  sportMarketOverridesCount: number;
  sportPeriodsCount: number;
  permittedReports: string[];
  deniedReports: string[];
}

export interface EventLogAuditSummary {
  tickets: number;
  entries: number;
  manualEntries: number;
  adminBlockedEntries: number;
  scoreUpdates: number;
  finishedEntries: number;
  calculatedEntries: number;
  priceTickEntries: number;
}

export interface ReportingMetadata {
  FLAVOR?: string;
  partner?: number | string;
  agentName?: string;
  adminUserName?: string;
  currency?: string;
  currencySymbol?: string;
  reportsAreByRisk?: boolean;
  canViewLineHistory?: boolean;
  canEditLiveEvents?: boolean;
  canGradeBets?: boolean;
  canEditShades?: boolean;
  requiresFinishedEvents?: boolean;
  hidePartnerNames?: boolean;
  showPendingWagers?: boolean;
  showFreeBetBoostControls?: boolean;
  permissions?: {
    users?: Record<string, unknown>;
    events?: Record<string, unknown>;
    reports?: Record<string, boolean>;
    tools?: boolean | Record<string, unknown>;
  };
  reports?: Record<string, boolean>;
  roundUSOddsDownPartnerIds?: Array<number | string>;
  circleTemplates?: Record<string, unknown>;
  groupClipboard?: Record<string, unknown>;
  BET_STATE_REJECTED?: number;
  BET_STATE_PROCESSING?: number;
  BET_STATE_PENDING?: number;
  BET_STATE_COMPLETE?: number;
  BET_STATE_ECO?: number;
  leagueMarkets?: { markets?: Record<string, Record<string, string>> };
  sportOverrideMarkets?: { markets?: Record<string, Record<string, string>> };
  marketTemplatesById?: Record<string, MarketTemplate>;
  priceDisplay?: { simpleMarketNames?: Record<string, string> };
  eventsMetadata?: {
    sports?: Record<
      string,
      { n?: string; pn?: Record<string, string>; mn?: Record<string, string> }
    >;
    syntheticSports?: Record<
      string,
      { n?: string; pn?: Record<string, string>; mn?: Record<string, string>; in?: string }
    >;
    leagues?: Record<
      string,
      { n?: string; sn?: string; s?: number | string; c?: number | string; platformSport?: string }
    >;
    countries?: Record<string, { n?: string; c?: string; code?: string }>;
  };
  leagueDeclarations?: ReadonlyArray<{ countryId?: string | number; leagueId?: string | number }>;
  statIds?: Record<string, { id?: number | string; name?: string }>;
  sportPeriods?: {
    periods?: Record<string, Record<string, string>>;
    abbreviations?: Record<string, Record<string, string>>;
    periodNames?: Record<string, string>;
  };
  sportOverridePeriods?: { periods?: Record<string, Record<string, string>> };
  leaguePeriods?: { periods?: Record<string, Record<string, string>> };
  marketIdsByCategory?: Record<string, Array<number | string>>;
}

export type TicketSettlement =
  'win' | 'loss' | 'push' | 'cashout' | 'pending' | 'partial' | 'invalid';

export type SettledTicketSettlement = Exclude<TicketSettlement, 'pending' | 'invalid'>;

export type BetTypeName = 'straight' | 'parlay' | 'teaser';

export interface NormalizedLeg {
  betId: string;
  eventId: string;
  sportGroup: string;
  sportName: string;
  leagueName: string;
  sportId: string;
  displaySportId: string;
  leagueId: string;
  marketId: string;
  marketKind: string;
  marketName: string;
  marketTypeCategory: string;
  marketBehavior: string;
  marketIsTotal: boolean;
  marketIsSpread: boolean;
  marketIsMoneyLine: boolean;
  marketIsThreeWay: boolean;
  marketIsPlayerProp: boolean;
  marketHasFigure: boolean;
  /** Resolved betDetails.ms, falling back to marketTemplatesById[marketId].marketStyleId. */
  marketStyleId?: string;
  period: string;
  periodGroup: string;
  odds: number;
  openingOdds: number;
  line: number;
  isWin: string;
  result: number;
  free: boolean;
  reversed: boolean;
  reversedCreditAmount: number;
  reversedCreditTime: number | null;
  manualLogExists: boolean;
  state: string;
  logTime: number | null;
  eventStartTime: number | null;
  calcTime: number | null;
  resultTime: number | null;
  team1: string;
  team2: string;
  eventResult: string;
  selectionKey: string;
  descriptor: string;
  wagerLimit: number | null;
  isAltLine: boolean;
  feedSource: string;
  ipAddress: string;
  userGroupId: string;
  isSuspectedBot: boolean;
  live: boolean;
  delay: number;
  accept: string;
  acceptTimeIso: string;
  acceptLatencySeconds: number | null;
  gradeTime: string;
  gradeLatencySeconds: number | null;
  regradeGapSeconds: number | null;
  supplementalConfirmationState: string;
  supplementalWindowEndMs: number | null;
  supplementalMarginSeconds: number | null;
  hasCorrelatedLegGroup: boolean;
  correlatedLegPairs: number;
  isMarketSet: boolean;
  freeBetId: string;
  freeBetName: string;
  timeUntilScore: number | null;
  finalUncorrelatedOdds: number;
  adminUser: string;
  hasManualLine?: boolean;
  wagerTypeCode?: number | null;
}

export interface NormalizedTicket {
  ticketId: string;
  playerId: string;
  userId: string;
  agent: string;
  profile: string;
  profiles: string[];
  currency: string;
  ticketNumber: string;
  legs: NormalizedLeg[];
  legCount: number;
  bet: number;
  toWin: number;
  finalOdds: number;
  groupResult: number;
  oddsProduct: number;
  expectedToWin: number;
  payoutDelta: number;
  payoutRelDelta: number;
  oddsProductRelDelta: number;
  state: string;
  type: string;
  /** shared.getBetTypeName(type): straight/parlay/teaser. */
  betType?: BetTypeName;
  /** SGP/BetBuilder classification: same-event multi-leg or betDetails.lg correlated group. */
  isSameGameParlay?: boolean;
  /** Evidence labels: same_event_multi_leg, correlated_leg_group_lg. */
  sgpEvidence?: string[];
  isFree: boolean;
  hasReversal: boolean;
  rrSizeMap: string;
  hasIfBet: boolean;
  hasTeaser: boolean;
  hasOpenParlay: boolean;
  logTime: number | null;
  eventStartTime: number | null;
  calcTime: number | null;
  ipAddresses: string[];
  userGroupIds: string[];
  isSuspectedBot: boolean;
  offeredLimit: number | null;
  isMaxLimit: boolean;
  isToWinSized: boolean;
  hasAltLine: boolean;
  configuredDelay: number;
  maxAcceptLatencySeconds: number | null;
  hasSupplementalTrigger: boolean;
  supplementalState: string;
  feedSources: string[];
  hasCorrelatedSgp: boolean;
  hasMarketSet: boolean;
  premiumAwarded: number;
  freeBetCampaign: string;
  fieldInconsistencies: string[];
  settlement: TicketSettlement;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export type PlayerSeverity = Severity | 'none' | 'watch';
export type MarketSeverity = Severity | 'none';

export interface AuditIssue {
  ticketId: string;
  betId: string;
  playerId: string;
  eventId: string;
  sport: string;
  marketId: string;
  marketKind: string;
  market: string;
  severity: Severity;
  code: string;
  message: string;
  evidence: string;
}

export interface PlayerScore {
  playerId: string;
  userId: string;
  agent: string;
  /** Canonical sibling stem (e.g. `FOO` for `FOO_0` + `FOO_1`). */
  baseStem?: string;
  /** Distinct raw handles consolidated into this stem score (sorted). */
  handles?: string[];
  /** Number of independent event clusters used as effective sample size n under 1c clustered variance. */
  eventClusters?: number;
  tickets: number;
  wins: number;
  losses: number;
  risk: number;
  profit: number;
  roi: number;
  expectedWins: number;
  winVariance?: number;
  profitVariance?: number;
  winZ: number;
  winP: number;
  winQ: number;
  profitZ: number;
  profitP: number;
  profitQ: number;
  cusumWinPeak: number;
  cusumWinRatio: number;
  cusumProfitPeak: number;
  cusumProfitRatio: number;
  avgOdds: number;
  maxWin: number;
  topSport: string;
  topLeague: string;
  topMarketId: string;
  topMarket: string;
  flags: string;
  severity: PlayerSeverity;
  score: number;
}

export interface MarketScore {
  sport: string;
  sportGroup?: string;
  marketTypeCategory: string;
  market: string;
  periodGroup: string;
  tickets: number;
  wins: number;
  losses: number;
  risk: number;
  playerProfit: number;
  houseProfit: number;
  roi: number;
  hold: number;
  expectedWins: number;
  winZ: number;
  winP: number;
  winQ: number;
  profitZ: number;
  profitP: number;
  profitQ: number;
  avgOdds: number;
  flags: string;
  severity: MarketSeverity;
  score: number;
}

export interface UserReportRow {
  partnerUserId?: string;
  userId?: string;
  groupId?: string;
  kind?: string;
  partnerId?: number | string;
  groupName?: string;
  agent?: string;
  bet?: number | string;
  risk?: number | string;
  toWin?: number | string;
  profit?: number | string;
  wagerCount?: number | string;
  legCount?: number | string;
  [key: string]: unknown;
}

export interface SummaryReportRow {
  groupName?: string;
  sport?: string;
  wagerType?: string;
  marketTypeCategory?: string;
  periodType?: string;
  bet?: number | string;
  risk?: number | string;
  toWin?: number | string;
  profit?: number | string;
  wagerCount?: number | string;
  legCount?: number | string;
  [key: string]: unknown;
}

export interface CollectorSource {
  collectorVersion?: string;
  domain?: AuditDomainId;
  flavor?: string;
  origin?: string;
  partnerId?: number;
  fromUnix?: number;
  toUnix?: number;
  from?: string;
  to?: string;
  dateFilterBy?: string;
  basisCounts?: Record<string, number>;
  chunks?: number;
  activityPagesFetched?: number;
  collectedAt?: string;
  agentOnlyRbac?: boolean;
  [key: string]: unknown;
}

export interface BetLogEntry {
  time?: number | string;
  timestamp?: number | string;
  action?: string;
  message?: string;
  text?: string;
  description?: string;
  admin?: string;
  user?: string;
  state?: string | number;
  [key: string]: unknown;
}

export interface EventLogEntry {
  time?: number | string;
  timestamp?: number | string;
  logTime?: number | string;
  action?: string;
  message?: string;
  text?: string;
  score?: string;
  odds?: number | string;
  [key: string]: unknown;
}

export interface ActivityLogEntry {
  id?: string | number;
  time?: number | string;
  admin?: string;
  playerId?: string | number;
  playerName?: string;
  entityType?: string;
  entityId?: string | number;
  actionLabel?: string;
  summary?: string;
  changeCount?: number;
  changes?: Array<{
    field?: string;
    oldValue?: unknown;
    newValue?: unknown;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface SystemPlayerRow {
  userId?: string | number;
  playerName?: string;
  partnerId?: number | string;
  status?: string;
  score?: number;
  timingLabel?: string;
  reasons?: string[];
  [key: string]: unknown;
}

export interface ReportReconciliationRow {
  playerId: string;
  userId: string;
  agent: string;
  rawRisk: number;
  rawBet: number;
  rawToWin: number;
  rawProfit: number;
  rawWagerCount: number;
  rawLegCount: number;
  reportRisk: number;
  reportBet: number;
  reportToWin: number;
  reportProfit: number;
  reportWagerCount: number;
  reportLegCount: number;
  riskDiff: number;
  betDiff: number;
  toWinDiff: number;
  profitDiff: number;
  wagerCountDiff: number;
  legCountDiff: number;
  match: boolean;
  note: string;
}

export interface ReportReconciliationSummary {
  from: string;
  to: string;
  players: number;
  mismatches: number;
  rawRisk: number;
  reportRisk: number;
  riskDiff: number;
  rawBet: number;
  reportBet: number;
  betDiff: number;
  rawToWin: number;
  reportToWin: number;
  toWinDiff: number;
  rawProfit: number;
  reportProfit: number;
  profitDiff: number;
  rawWagerCount: number;
  reportWagerCount: number;
  wagerCountDiff: number;
  rawLegCount: number;
  reportLegCount: number;
  legCountDiff: number;
}

export interface AuditOptions {
  dataDir: string;
  outDir: string;
  /** gsBuilder (Props & Parlays / PPM) export directory. */
  gsBuilderDir?: string;
  /** Backward-compatible alias for gsBuilderDir. */
  ppmDir?: string;
  /** Optional directory containing fantasy402 live bundles/snapshots. */
  fantasy402Dir?: string;
  /** Optional directory containing R2 sidecar snapshots (customer-patterns, wagers-by-state, customer-profiles-harvest). */
  r2Dir?: string;
  from?: number;
  to?: number;
  reportFrom?: number;
  reportTo?: number;
  minTicketsForPlayer: number;
  minTicketsForMarket: number;
}

export interface AuditDomainRollupEntry {
  id: string;
  label: string;
  managerToolsOrigin: string;
  upstreamProduct?: string;
  [metric: string]: string | number | undefined;
}

export type GsliveRollupMetrics = {
  tickets: number;
  legs: number;
  settledTickets: number;
  scoredTickets: number;
  scoredPlayers: number;
  playerAlerts: number;
  dossierCount: number;
  deterministicIssues: number;
  pricingExceptions: number;
  linkageClusters: number;
  settlementCoverageRate: number;
  settlementMismatches: number;
};

export type GsbuilderRollupMetrics = {
  legs: number;
  tickets: number;
  players: number;
  overlapPlayers: number;
  gsliveFlaggedOverlap: number;
  positiveEvLegs: number;
  sharpCandidates: number;
  coBetLinks: number;
  dedicatedIpLinks: number;
  issues: number;
};

export type Fantasy402RollupMetrics = {
  wagers: number;
  legs: number;
  countedWagers: number;
  openRisk: number;
  customers: number;
  agents: number;
  flagsCount: number;
  flaggedCustomers: number;
  crossWriterWagers: number;
  overlapGsLive: number;
  overlapGsBuilder: number;
  overlapPlayers: number;
  crossDomainFlaggedPlayers: number;
  pendingRisk: number;
  pendingWagers: number;
  bridgeJobsOk: number;
  bridgeJobsTotal: number;
  gatesPass: number;
  gatesFail: number;
  r2Fresh: number;
  r2Total: number;
  siblingLinkCustomers: number;
};

export interface GsliveDomainRollup extends AuditDomainRollupEntry, GsliveRollupMetrics {
  id: 'gslive';
}

export interface GsbuilderDomainRollup extends AuditDomainRollupEntry, GsbuilderRollupMetrics {
  id: 'gsbuilder';
}

export interface Fantasy402DomainRollup extends AuditDomainRollupEntry, Fantasy402RollupMetrics {
  id: 'fantasy402';
}

export interface AuditDomainRollup {
  gslive: GsliveDomainRollup;
  gsbuilder: GsbuilderDomainRollup;
  fantasy402: Fantasy402DomainRollup;
  [domain: string]: AuditDomainRollupEntry;
}

export interface AuditRunSummary {
  generatedAt: string;
  dataDir: string;
  ppmDir?: string;
  outDir: string;
  inputFiles: {
    bets: string[];
    events: string;
    metadata: string;
    bundles: string[];
    users: string;
    summary: string;
  };
  rawLegs: number;
  duplicateLegsSkipped: number;
  tickets: number;
  betTypeStraightTickets?: number;
  betTypeParlayTickets?: number;
  betTypeTeaserTickets?: number;
  sameGameParlayTickets?: number;
  multiEventParlayTickets?: number;
  freeTickets: number;
  settledTickets: number;
  scoredTickets: number;
  scoredPlayers: number;
  playerEvidenceRows: number;
  forensicRows: number;
  oddsBucketRows: number;
  accountLinkageRows: number;
  linkageClusters?: number;
  linkageEdges?: number;
  linkageHighConfidenceEdges?: number;
  linkageShadowPeers?: number;
  linkageProfitableShadowPeers?: number;
  reconciliationDiagnosticRows: number;
  statisticsRows: number;
  summaryReconciliationSegments: number;
  summaryReconciliationMismatches: number;
  summaryReconciliationProfitDiff: number;
  summaryReconciliationLegDiff: number;
  patternRows: number;
  patternCatalogRows: number;
  replayCutoffs: number;
  replayAlertInstances: number;
  replayObservableAlertInstances: number;
  replaySnapshotRows: number;
  predictionRows: number;
  predictionBacktestInstances: number;
  predictionBacktestAuc: number;
  snapshotPredictionRows: number;
  snapshotPredictionBacktestInstances: number;
  snapshotPredictionBacktestAuc: number;
  dossierCount: number;
  agentCount: number;
  deterministicIssues: number;
  playerAlerts: number;
  pricingExceptions: number;
  analysisFrom: string | null;
  analysisTo: string | null;
  reportReconciliation: ReportReconciliationSummary | null;
  reconciliationGatePassed: boolean;
  reconciliationGateReason?: string;
  droppedBetRows?: number;
  reportErrors?: Record<string, string>;
  rbacBlockedReports?: Record<string, string>;
  metadataCoverage?: MetadataCoverageSummary;
  settlementLegs: number;
  settlementCovered: number;
  settlementMismatches: number;
  settlementCoverageRate: number;
  settlementDirectSettledLegs?: number;
  settlementScoreVerifiableLegs?: number;
  settlementScoreVerifiableCoverageRate?: number;
  clvSnapshots: number;
  clvMatchedLegs: number;
  clvCoverageRate: number;
  clvAverage: number;
  eventLogTelemetry?: EventLogAuditSummary;
  priceMovementRows: number;
  registryTemplates: number;
  registryObservedMarkets: number;
  registrySupportedObservedMarkets: number;
  registryUnsupportedObservedMarkets: number;
  ppmLegs?: number;
  ppmTickets?: number;
  ppmPlayers?: number;
  ppmOverlapPlayers?: number;
  ppmPositiveEvLegs?: number;
  ppmSharpCandidates?: number;
  ppmIssues?: number;
  ppmSourceMode?: 'json' | 'csv' | 'none';
  ppmBundlesLoaded?: number;
  ppmBetLogTicketsLoaded?: number;
  ppmEventLogTicketsLoaded?: number;
  ppmDroppedBetRows?: number;
  ppmReportErrors?: Record<string, string>;
  betLogTicketsLoaded?: number;
  eventLogTicketsLoaded?: number;
  activityLogRowsLoaded?: number;
  systemPlayersLoaded?: number;
  elevatedBotDelayPlayers?: number;
  customPlayerProfiles?: number;
  profileSwitchPlayers?: number;
  supplementalConfirmLegs?: number;
  supplementalRejectedLegs?: number;
  correlatedSgpLegs?: number;
  nonOmegaFeedLegs?: number;
  ppmCoBetLinks?: number;
  ppmDedicatedIpLinks?: number;
  crossPlatformAsymmetries?: number;
  traderActionCount?: number;
  immediateActionCount?: number;
  fantasy402Wagers?: number;
  fantasy402Customers?: number;
  fantasy402Flags?: number;
  crossDomainMultiDomainPlayers?: number;
  gsLiveAndGsBuilderFlaggedOverlap?: number;
  crossDomainUniqueFlaggedPlayers?: number;
  dataCompletenessScorePct?: number;
  dataCompletenessCritical?: number;
  dataCompletenessWarn?: number;
  dictionaryAuditSummary?: {
    totalRows: number;
    canonical: number;
    domainSpecific: number;
    conflict: number;
    misdefined: number;
    missing: number;
    unsupported: number;
  };
  customerAuditCustomers?: number;
  customerAuditHighCount?: number;
  profilingLegs?: number;
  profilingPlayers?: number;
  profilingSliceRows?: number;
  profilingFingerprint?: string;
  profilingClvMatchedLegs?: number;
  profilingHarvestProfiles?: number;
  domains?: AuditDomainRollup;
  issueCounts: Record<string, number>;
  /** Source-record coverage (actual latest records), separate from artifact rebuild mtimes. */
  sourceCoverage?: SourceCoverageReport;
  /** Grounding & D/C/M verification accounting derived from sourceCoverage, gates, and RBAC. */
  groundingAccounting?: GroundingAccountingReport;
  stageTimingsMs?: Record<string, number>;
  totalDurationMs?: number;
}
