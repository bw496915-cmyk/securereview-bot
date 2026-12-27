import { median } from '../core/format-math.ts';
import type { AuditDomainId } from './domains.ts';
import { getGanchrowFlavorForDomain, isGanchrowDomainId } from './ganchrow-flavors.ts';
import type { LinkageReport } from './linkage.ts';
import type { AgentSafeSupplement, LoadedInput } from './load.ts';
import { summarizeReportingMetadata } from './manager-tools-supplement.ts';
import { round, safeDivide } from './math.ts';
import type { MicrostructureReport, PlayerMicrostructureRow } from './microstructure.ts';
import {
  type BettorPnlCrossCheckReport,
  buildBettorPnlCrossCheck,
  buildEvReportReconciliation,
  type EvReconciliationReport,
  normalizeOpenBetRows,
  type OpenBetsExposureReport,
} from './mt-reports.ts';
import type { PpmBundleTelemetry, PpmPlayerScoreRow, PpmReport, PpmSourceMode } from './ppm.ts';
import { isScorableTicket } from './scoring.ts';
import { evaluateLocalBotSignals, type LocalBotDetectorBetRow } from './system-players.ts';
import type {
  MetadataCoverageSummary,
  NormalizedTicket,
  PlayerScore,
  PlayerSeverity,
} from './types.ts';

export type ThrottleStatus =
  'bot_flagged' | 'heavy_bot_delay' | 'elevated_delay' | 'unthrottled_sharp' | 'standard_5s';

export type ProfileKind =
  'custom_player_override' | 'agent_template' | 'mixed_switched' | 'unassigned';

export interface PlayerBetlogMetaRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: PlayerSeverity;
  ringClusterId: string;
  primaryProfile: string;
  profileKind: ProfileKind;
  profileCount: number;
  profileSwitched: boolean;
  allProfiles: string;
  minDelaySec: number;
  maxDelaySec: number;
  avgDelaySec: number;
  delayIncreased: boolean;
  throttleStatus: ThrottleStatus;
  medianAcceptLatencySec: number;
  maxAcceptLatencySec: number;
  acceptOverrunLegs: number;
  acceptAnyMovementShare: number;
  suppTriggeredLegs: number;
  suppTriggerShare: number;
  suppRejectedLegs: number;
  nonOmegaFeedLegs: number;
  correlatedSgpLegs: number;
  marketSetLegs: number;
  manualInterventionLegs: number;
  regradeClawbackLegs: number;
  freeBetLegs: number;
  betLogEventsCount: number;
  activityLogEventsCount: number;
  systemPlayerStatus: string;
  tickets: number;
  legs: number;
  profit: number;
  roi: number;
  ppmProfile: string;
  ppmSeverity: string;
  ppmProfit: number;
  ppmEvSum: number;
  combinedProfit: number;
  openRiskUsd?: number;
  openToWinUsd?: number;
  openWagerCount?: number;
  platformEvUsd?: number;
  evDeltaUsd?: number;
  bettorProfitDeltaUsd?: number;
}

export interface ProfileTemplateAuditRow {
  profile: string;
  profileKind: 'custom_player_override' | 'agent_template';
  players: number;
  flaggedPlayers: number;
  ringPlayers: number;
  tickets: number;
  legs: number;
  avgOfferedLimit: number;
  maxOfferedLimit: number;
  avgDelaySec: number;
  maxDelaySec: number;
  maxLimitShare: number;
  suppTriggerShare: number;
  risk: number;
  playerProfit: number;
  houseHold: number;
  topWinningPlayer: string;
  topWinningProfit: number;
}

export interface BetlogSpecialSliceRow {
  sliceKey: string;
  category: string;
  legs: number;
  tickets: number;
  players: number;
  flaggedPlayers: number;
  risk: number;
  playerProfit: number;
  roi: number;
  winShare: number;
  avgDelaySec: number;
  avgOfferedLimit: number;
  notes: string;
}

export interface DeepAuditLogEventRow {
  source: 'betLog' | 'eventLog' | 'activityLog' | 'systemPlayers' | 'betRowMeta';
  timestampIso: string;
  eventKind: string;
  playerId: string;
  agent: string;
  ticketId: string;
  betId: string;
  eventId: string;
  actor: string;
  detail: string;
}

export type AsymmetryKind =
  | 'ppm_override_gslive_open'
  | 'gslive_throttled_ppm_open'
  | 'dual_override_still_bleeding'
  | 'cross_platform_ring_member';

export interface CrossPlatformProfileAsymmetryRow {
  playerId: string;
  agent: string;
  asymmetryKind: AsymmetryKind;
  ringClusterId: string;
  gsliveSeverity: string;
  gsliveProfile: string;
  gsliveMaxDelaySec: number;
  gsliveAvgCollar: number;
  gsliveTickets: number;
  gsliveProfit: number;
  ppmSeverity: string;
  ppmProfile: string;
  ppmLegs: number;
  ppmPositiveEvLegs: number;
  ppmEvSum: number;
  ppmProfit: number;
  combinedProfit: number;
  remediationNote: string;
}

export interface TraderActionRow {
  priorityRank: number;
  urgency: 'immediate' | 'high' | 'review';
  targetType: 'syndicate_ring' | 'player';
  targetId: string;
  agent: string;
  linkedAccounts: string;
  vulnerability: string;
  gsliveProfile: string;
  ppmProfile: string;
  currentCollar: number;
  currentDelaySec: number;
  maxLimitShare: number;
  gsliveProfit: number;
  ppmProfit: number;
  ppmEvSum: number;
  combinedProfit: number;
  recommendedCollar: string;
  recommendedDelaySec: string;
  recommendedActionSpec: string;
}

export interface PullDiagnosticsSummary {
  collectorVersion: string;
  domain?: AuditDomainId;
  flavor: string;
  origin?: string;
  collectedAt?: string;
  agentOnlyRbac?: boolean;
  partnerId: string;
  reportsAreByRisk: boolean;
  canViewLineHistory: boolean;
  canViewLineHistoryKnown?: boolean;
  roundUsOddsDown: boolean;
  dateFilterBasesObserved: string;
  betFilesLoaded: number;
  bundlesLoaded: number;
  rawLegsLoaded: number;
  duplicateLegsSkipped: number;
  betLogTicketsLoaded: number;
  betLogEntriesLoaded: number;
  eventLogTicketsLoaded: number;
  eventLogEntriesLoaded: number;
  activityLogRowsLoaded: number;
  systemPlayersLoaded: number;
  openBetsLoaded: number;
  openBetRiskUsd?: number;
  openBetToWinUsd?: number;
  bettorReportRowsLoaded?: number;
  evReportRowsLoaded: number;
  evDeltaPlayers?: number;
  bettorMismatchPlayers?: number;
  groupSettingsLoaded?: number;
  groupSettingSchemasLoaded?: number;
  hasPartnerConfig?: boolean;
  reportPeriodsLoaded?: number;
  vigsCellsLoaded?: number;
  vigsBlockedCells?: number;
  supplementBlockedEndpoints?: string[];
  rbacBlockedReports?: string[];
  metadataCoverage?: MetadataCoverageSummary;
  ppmSourceMode?: PpmSourceMode;
  ppmBundlesLoaded?: number;
  ppmBetLogTicketsLoaded?: number;
  ppmEventLogTicketsLoaded?: number;
  ppmReportErrorsCount?: number;
  ppmRbacBlockedReports?: string[];
  distinctProfiles: number;
  customPlayerProfiles: number;
  profileSwitchPlayers: number;
  elevatedBotDelayPlayers: number;
  heavyBotDelayPlayers: number;
  unthrottledSharpWinners: number;
  supplementalConfirmLegs: number;
  supplementalRejectedLegs: number;
  correlatedSgpLegs: number;
  marketSetLegs: number;
  nonOmegaFeedLegs: number;
  freeBetLegs: number;
  crossPlatformAsymmetries: number;
  traderActionCount: number;
  immediateActionCount: number;
  recommendedFocusPlayers: string[];
}

export interface BetlogMetaReport {
  players: PlayerBetlogMetaRow[];
  profiles: ProfileTemplateAuditRow[];
  specialSlices: BetlogSpecialSliceRow[];
  deepEvents: DeepAuditLogEventRow[];
  asymmetries: CrossPlatformProfileAsymmetryRow[];
  traderActions: TraderActionRow[];
  openBetsExposure?: OpenBetsExposureReport;
  evReconciliation?: EvReconciliationReport;
  bettorCrossCheck?: BettorPnlCrossCheckReport;
  agentSupplement?: AgentSafeSupplement;
  summary: PullDiagnosticsSummary;
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function toIsoFromUnknown(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 10_000_000_000 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  const str = textOf(value).trim();
  if (!str) return '';
  if (/^\d+(\.\d+)?$/.test(str)) {
    const num = Number(str);
    if (Number.isFinite(num) && num > 0) {
      const ms = num > 10_000_000_000 ? num : num * 1000;
      return new Date(ms).toISOString();
    }
  }
  const candidate = str.includes('T') ? str : str.replace(' ', 'T') + 'Z';
  const parsed = Date.parse(candidate);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : str;
}

function classifyProfileKind(profiles: readonly string[]): ProfileKind {
  if (profiles.length === 0) return 'unassigned';
  if (profiles.length > 1) return 'mixed_switched';
  return (profiles[0] ?? '').startsWith('PLAYER_') ? 'custom_player_override' : 'agent_template';
}

export function buildBetlogMetaReport(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
  loaded: LoadedInput,
  linkageReport?: LinkageReport,
  ppmReport?: PpmReport | null,
  microstructureReport?: MicrostructureReport,
  ppmBundleTelemetry?: PpmBundleTelemetry | null,
): BetlogMetaReport {
  const ppmByPlayer = new Map<string, PpmPlayerScoreRow>(
    (ppmReport?.players ?? []).map((p) => [p.playerId, p]),
  );
  const ppmByUpper = new Map<string, PpmPlayerScoreRow>(
    (ppmReport?.players ?? []).map((p) => [p.playerId.trim().toUpperCase(), p]),
  );
  const microByPlayer = new Map<string, PlayerMicrostructureRow>(
    (microstructureReport?.players ?? []).map((m) => [m.playerId, m]),
  );
  const scoreByPlayer = new Map<string, PlayerScore>(
    playerScores.map((score) => [score.playerId, score]),
  );
  const flaggedSet = new Set<string>(
    playerScores.filter((s) => s.severity !== 'none').map((s) => s.playerId),
  );
  const ringByPlayer = new Map<string, string>();
  for (const cluster of linkageReport?.clusters ?? []) {
    for (const member of cluster.members.split(';').filter(Boolean)) {
      if (!ringByPlayer.has(member)) ringByPlayer.set(member, cluster.clusterId);
    }
  }

  const systemStatusByPlayer = new Map<string, string>();
  for (const sp of loaded.systemPlayers) {
    const name = String(sp.playerName ?? '')
      .trim()
      .toUpperCase();
    if (!name) continue;
    const status = String(sp.status ?? 'listed');
    const score = sp.score !== undefined ? ':' + String(sp.score) : '';
    const reasons =
      Array.isArray(sp.reasons) && sp.reasons.length > 0 ? '[' + sp.reasons.join(',') + ']' : '';
    systemStatusByPlayer.set(name, status + score + reasons);
  }

  const localBotRows: LocalBotDetectorBetRow[] = [];
  for (const ticket of tickets) {
    for (const leg of ticket.legs) {
      localBotRows.push({
        playerId: ticket.playerId,
        ticketId: ticket.ticketId,
        betTimeSec: leg.logTime,
        selectionKey: [
          leg.eventId,
          leg.marketId,
          leg.period,
          leg.selectionKey,
          Number.isFinite(leg.line) ? String(leg.line) : '',
        ].join('|'),
        isRejected: leg.state === '-1',
        isAccepted:
          leg.state === '1' || leg.state === '3' || (leg.state === '2' && leg.isWin !== '-2'),
        timeUntilScoreSec: leg.timeUntilScore,
      });
    }
  }
  const localBotByPlayer = evaluateLocalBotSignals(localBotRows);

  const activityCountByPlayer = new Map<string, number>();
  for (const act of loaded.activityLog) {
    const pName = String(act.playerName ?? '')
      .trim()
      .toUpperCase();
    if (pName) activityCountByPlayer.set(pName, (activityCountByPlayer.get(pName) ?? 0) + 1);
  }

  interface PlayerAcc {
    playerId: string;
    userId: string;
    agent: string;
    tickets: number;
    scorableTickets: number;
    legs: number;
    liveLegs: number;
    risk: number;
    profit: number;
    profileCounts: Map<string, number>;
    profileTimeline: Array<{ order: number; profile: string; ticketId: string }>;
    delays: Array<{ order: number; delay: number; ticketId: string }>;
    acceptLatencies: number[];
    acceptOverrunLegs: number;
    acceptAnyLegs: number;
    suppTriggeredLegs: number;
    suppRejectedLegs: number;
    nonOmegaFeedLegs: number;
    correlatedSgpLegs: number;
    marketSetLegs: number;
    manualInterventionLegs: number;
    regradeClawbackLegs: number;
    freeBetLegs: number;
    betLogEventsCount: number;
    isBotFlagged: boolean;
  }

  interface ProfileAcc {
    profile: string;
    players: Set<string>;
    flaggedPlayers: Set<string>;
    ringPlayers: Set<string>;
    tickets: number;
    maxLimitTickets: number;
    legs: number;
    liveLegs: number;
    suppTriggeredLegs: number;
    limits: number[];
    delays: number[];
    risk: number;
    playerProfit: number;
    profitByPlayer: Map<string, number>;
  }

  interface SliceAcc {
    sliceKey: string;
    category: string;
    notes: string;
    legs: number;
    tickets: Set<string>;
    players: Set<string>;
    flaggedPlayers: Set<string>;
    wins: number;
    binaryLegs: number;
    risk: number;
    playerProfit: number;
    delaySum: number;
    delayCount: number;
    limitSum: number;
    limitCount: number;
  }

  const byPlayer = new Map<string, PlayerAcc>();
  const byProfile = new Map<string, ProfileAcc>();
  const slices = new Map<string, SliceAcc>();

  const touchSlice = (
    sliceKey: string,
    category: string,
    notes: string,
    ticket: NormalizedTicket,
    legShareRisk: number,
    legShareProfit: number,
    isWinFlag: string,
    delay: number,
    limit: number | null,
  ): void => {
    const cur = slices.get(sliceKey) ?? {
      sliceKey,
      category,
      notes,
      legs: 0,
      tickets: new Set<string>(),
      players: new Set<string>(),
      flaggedPlayers: new Set<string>(),
      wins: 0,
      binaryLegs: 0,
      risk: 0,
      playerProfit: 0,
      delaySum: 0,
      delayCount: 0,
      limitSum: 0,
      limitCount: 0,
    };
    slices.set(sliceKey, cur);
    cur.legs += 1;
    cur.tickets.add(ticket.ticketId);
    cur.players.add(ticket.playerId);
    if (flaggedSet.has(ticket.playerId)) cur.flaggedPlayers.add(ticket.playerId);
    if (isWinFlag === '1' || isWinFlag === '0') {
      cur.binaryLegs += 1;
      if (isWinFlag === '1') cur.wins += 1;
    }
    if (Number.isFinite(legShareRisk)) cur.risk += legShareRisk;
    if (Number.isFinite(legShareProfit)) cur.playerProfit += legShareProfit;
    if (delay > 0) {
      cur.delaySum += delay;
      cur.delayCount += 1;
    }
    if (limit !== null && limit > 0) {
      cur.limitSum += limit;
      cur.limitCount += 1;
    }
  };

  let totalSuppLegs = 0;
  let totalSuppRejected = 0;
  let totalSgpLegs = 0;
  let totalMarketSetLegs = 0;
  let totalNonOmegaLegs = 0;
  let totalFreeBetLegs = 0;

  const syntheticDeepEvents: DeepAuditLogEventRow[] = [];

  for (const ticket of tickets) {
    const scorable = isScorableTicket(ticket);
    const order = ticket.logTime ?? ticket.eventStartTime ?? ticket.calcTime ?? 0;
    const pAcc = byPlayer.get(ticket.playerId) ?? {
      playerId: ticket.playerId,
      userId: ticket.userId,
      agent: ticket.agent,
      tickets: 0,
      scorableTickets: 0,
      legs: 0,
      liveLegs: 0,
      risk: 0,
      profit: 0,
      profileCounts: new Map<string, number>(),
      profileTimeline: [],
      delays: [],
      acceptLatencies: [],
      acceptOverrunLegs: 0,
      acceptAnyLegs: 0,
      suppTriggeredLegs: 0,
      suppRejectedLegs: 0,
      nonOmegaFeedLegs: 0,
      correlatedSgpLegs: 0,
      marketSetLegs: 0,
      manualInterventionLegs: 0,
      regradeClawbackLegs: 0,
      freeBetLegs: 0,
      betLogEventsCount: 0,
      isBotFlagged: false,
    };
    byPlayer.set(ticket.playerId, pAcc);
    pAcc.tickets += 1;
    if (ticket.isSuspectedBot) pAcc.isBotFlagged = true;
    if (scorable) {
      pAcc.scorableTickets += 1;
      pAcc.risk += ticket.bet;
      pAcc.profit += ticket.groupResult;
    }
    const prof = ticket.profile.trim() || 'UNASSIGNED';
    pAcc.profileCounts.set(prof, (pAcc.profileCounts.get(prof) ?? 0) + 1);
    pAcc.profileTimeline.push({ order, profile: prof, ticketId: ticket.ticketId });

    // Profile rollup
    const profAcc = byProfile.get(prof) ?? {
      profile: prof,
      players: new Set<string>(),
      flaggedPlayers: new Set<string>(),
      ringPlayers: new Set<string>(),
      tickets: 0,
      maxLimitTickets: 0,
      legs: 0,
      liveLegs: 0,
      suppTriggeredLegs: 0,
      limits: [],
      delays: [],
      risk: 0,
      playerProfit: 0,
      profitByPlayer: new Map<string, number>(),
    };
    byProfile.set(prof, profAcc);
    profAcc.players.add(ticket.playerId);
    if (flaggedSet.has(ticket.playerId)) profAcc.flaggedPlayers.add(ticket.playerId);
    if (ringByPlayer.has(ticket.playerId)) profAcc.ringPlayers.add(ticket.playerId);
    if (scorable) {
      profAcc.tickets += 1;
      if (ticket.isMaxLimit) profAcc.maxLimitTickets += 1;
      profAcc.risk += ticket.bet;
      profAcc.playerProfit += ticket.groupResult;
      profAcc.profitByPlayer.set(
        ticket.playerId,
        (profAcc.profitByPlayer.get(ticket.playerId) ?? 0) + ticket.groupResult,
      );
    }
    if (ticket.offeredLimit !== null && ticket.offeredLimit > 0) {
      profAcc.limits.push(ticket.offeredLimit);
    }

    const legCount = Math.max(1, ticket.legs.length);
    const legShareRisk = scorable && Number.isFinite(ticket.bet) ? ticket.bet / legCount : 0;
    const legShareProfit =
      scorable && Number.isFinite(ticket.groupResult) ? ticket.groupResult / legCount : 0;

    for (const leg of ticket.legs) {
      pAcc.legs += 1;
      profAcc.legs += 1;
      if (leg.live) {
        pAcc.liveLegs += 1;
        profAcc.liveLegs += 1;
      }
      if (leg.delay > 0) {
        pAcc.delays.push({
          order: leg.logTime ?? order,
          delay: leg.delay,
          ticketId: ticket.ticketId,
        });
        profAcc.delays.push(leg.delay);
      }
      if (leg.acceptLatencySeconds !== null) {
        pAcc.acceptLatencies.push(leg.acceptLatencySeconds);
        if (leg.delay > 0 && leg.acceptLatencySeconds > leg.delay + 5) {
          pAcc.acceptOverrunLegs += 1;
        }
      }
      if (leg.accept === '2') pAcc.acceptAnyLegs += 1;

      const betLogEntries = loaded.betLogs[leg.betId];
      if (betLogEntries && betLogEntries.length > 0) {
        pAcc.betLogEventsCount += betLogEntries.length;
      }

      // Feed source slices
      const rawFeed = leg.feedSource.trim();
      const feed = rawFeed || 'unspecified';
      if (rawFeed !== '' && rawFeed !== 'omega') {
        pAcc.nonOmegaFeedLegs += 1;
        totalNonOmegaLegs += 1;
        syntheticDeepEvents.push({
          source: 'betRowMeta',
          timestampIso: toIsoFromUnknown(leg.logTime ?? ticket.eventStartTime),
          eventKind: 'NON_OMEGA_FEED_EXECUTION',
          playerId: ticket.playerId,
          agent: ticket.agent,
          ticketId: ticket.ticketId,
          betId: leg.betId,
          eventId: leg.eventId,
          actor: 'feed:' + rawFeed,
          detail:
            'feed=' +
            rawFeed +
            ' · market=[' +
            leg.marketId +
            '] ' +
            leg.marketName +
            ' · stake=$' +
            round(ticket.bet, 2) +
            ' · lim=$' +
            (leg.wagerLimit ?? 0) +
            ' · result=' +
            (Number.isFinite(ticket.groupResult) ? round(ticket.groupResult, 2) : 0),
        });
      }
      if (rawFeed !== '') {
        touchSlice(
          'feed:' + feed,
          'Pricing Feed',
          rawFeed === 'omega'
            ? 'Primary automated in-play pricing feed'
            : 'Secondary / main board feed source',
          ticket,
          legShareRisk,
          legShareProfit,
          leg.isWin,
          leg.delay,
          leg.wagerLimit,
        );
      }

      // Accept mode slices
      const acceptLabel =
        leg.accept === '2'
          ? 'accept:2 (any-odds-move)'
          : leg.accept === '0'
            ? 'accept:0 (strict-exact-price)'
            : 'accept:1 (standard-or-better)';
      touchSlice(
        acceptLabel,
        'Order Accept Policy',
        leg.accept === '2'
          ? 'Player accepted any line/price movement during live hold'
          : leg.accept === '0'
            ? 'Strict price lock (no movement permitted during delay)'
            : 'Standard price policy',
        ticket,
        legShareRisk,
        legShareProfit,
        leg.isWin,
        leg.delay,
        leg.wagerLimit,
      );

      // Delay tier slices
      const delayTier =
        leg.delay >= 20
          ? 'delay:20-60s (heavy-bot-throttle)'
          : leg.delay >= 10
            ? 'delay:10-19s (elevated-throttle)'
            : leg.delay >= 6
              ? 'delay:6-9s (moderate-delay)'
              : 'delay:5s (default-hold)';
      touchSlice(
        delayTier,
        'Live Hold Delay Tier',
        leg.delay >= 10
          ? 'Elevated live bot/sharp delay assigned on account or user-group'
          : 'Standard live acceptance hold',
        ticket,
        legShareRisk,
        legShareProfit,
        leg.isWin,
        leg.delay,
        leg.wagerLimit,
      );

      // Supplemental confirmation slices
      if (leg.supplementalConfirmationState) {
        totalSuppLegs += 1;
        pAcc.suppTriggeredLegs += 1;
        profAcc.suppTriggeredLegs += 1;
        if (leg.supplementalConfirmationState === 'REJECTED') {
          totalSuppRejected += 1;
          pAcc.suppRejectedLegs += 1;
          syntheticDeepEvents.push({
            source: 'betRowMeta',
            timestampIso: toIsoFromUnknown(leg.logTime ?? ticket.calcTime),
            eventKind: 'SUPPLEMENTAL_DANGER_ZONE_REJECTED',
            playerId: ticket.playerId,
            agent: ticket.agent,
            ticketId: ticket.ticketId,
            betId: leg.betId,
            eventId: leg.eventId,
            actor: 'live-confirm-engine',
            detail:
              'Supplemental live confirmation REJECTED (danger-zone / scoring event during window) · stake=$' +
              round(ticket.bet, 2) +
              ' · delay=' +
              leg.delay +
              's',
          });
        }
        touchSlice(
          'supplemental:' + leg.supplementalConfirmationState,
          'Supplemental Live Confirmation',
          leg.supplementalConfirmationState === 'REJECTED'
            ? 'Danger-zone secondary confirmation failed and voided leg (isWin=-2)'
            : 'Danger-zone secondary confirmation cleared windowEndTime and settled',
          ticket,
          legShareRisk,
          legShareProfit,
          leg.isWin,
          leg.delay,
          leg.wagerLimit,
        );
      }

      if (leg.hasCorrelatedLegGroup) {
        totalSgpLegs += 1;
        pAcc.correlatedSgpLegs += 1;
        touchSlice(
          'betDetails:lg (Correlated / SGP)',
          'BetDetails Sub-Structure',
          'Correlated multi-selection / Same-Game Parlay leg-group matrix (lg.s)',
          ticket,
          legShareRisk,
          legShareProfit,
          leg.isWin,
          leg.delay,
          leg.wagerLimit,
        );
      }
      if (leg.isMarketSet) {
        totalMarketSetLegs += 1;
        pAcc.marketSetLegs += 1;
        touchSlice(
          'betDetails:ms (Market-Set Flag)',
          'BetDetails Sub-Structure',
          'Derivative / specialized market-set flag (betDetails.ms=1)',
          ticket,
          legShareRisk,
          legShareProfit,
          leg.isWin,
          leg.delay,
          leg.wagerLimit,
        );
      }
      if (leg.manualLogExists || leg.adminUser !== '') {
        pAcc.manualInterventionLegs += 1;
        syntheticDeepEvents.push({
          source: 'betRowMeta',
          timestampIso: toIsoFromUnknown(leg.calcTime ?? leg.logTime),
          eventKind: 'MANUAL_TRADER_LOG_FLAG',
          playerId: ticket.playerId,
          agent: ticket.agent,
          ticketId: ticket.ticketId,
          betId: leg.betId,
          eventId: leg.eventId,
          actor: leg.adminUser || 'manualLogExists=1',
          detail:
            'Manual intervention recorded on [' +
            leg.marketId +
            '] ' +
            leg.marketName +
            ' · stake=$' +
            round(ticket.bet, 2) +
            ' · eventResult="' +
            (leg.eventResult || 'n/a') +
            '"',
        });
      }
      if (leg.reversed && leg.reversedCreditAmount > 0) {
        pAcc.regradeClawbackLegs += 1;
        touchSlice(
          'regrade:reversedCredit>0',
          'Settlement Regrades',
          'Previously paid/pushed leg regraded with reversedCredit clawback',
          ticket,
          legShareRisk,
          legShareProfit,
          leg.isWin,
          leg.delay,
          leg.wagerLimit,
        );
      }
      if (leg.free) {
        totalFreeBetLegs += 1;
        pAcc.freeBetLegs += 1;
        const camp =
          leg.freeBetName || (leg.freeBetId ? 'Campaign #' + leg.freeBetId : 'Free Play');
        touchSlice(
          'promo:' + camp,
          'Free Play / Promo',
          'Promotional / free-play balance wager (freeBetDetails)',
          ticket,
          0,
          Number.isFinite(ticket.groupResult) ? ticket.groupResult / legCount : 0,
          leg.isWin,
          leg.delay,
          leg.wagerLimit,
        );
      }
    }
  }

  // Build PlayerBetlogMetaRow list + detect mid-window profile switches & bot-delay increases
  const openBetsExposure = normalizeOpenBetRows(loaded.openBets);
  const evReconciliation = buildEvReportReconciliation({
    usersEv: loaded.usersEvReport,
    eventsEv: loaded.eventsEvReport,
    summaryEv: loaded.summaryEvReport,
    rawBets: loaded.rawBets,
    ppmPlayers: ppmReport?.players ?? [],
    gsLivePlayers: playerScores,
  });
  const bettorCrossCheck = buildBettorPnlCrossCheck(loaded.bettorReport, byPlayer);

  const players: PlayerBetlogMetaRow[] = [];
  let customPlayerProfilesCount = 0;
  let profileSwitchPlayersCount = 0;
  let elevatedBotDelayPlayersCount = 0;
  let heavyBotDelayPlayersCount = 0;
  let unthrottledSharpWinnersCount = 0;

  for (const acc of byPlayer.values()) {
    const score = scoreByPlayer.get(acc.playerId);
    const severity: PlayerSeverity = score?.severity ?? 'none';
    const ringClusterId = ringByPlayer.get(acc.playerId) ?? '';
    const sortedProfiles = [...acc.profileCounts.entries()].sort((a, b) => b[1] - a[1]);
    const primaryProfile = sortedProfiles[0]?.[0] ?? 'UNASSIGNED';
    const distinctProfiles = sortedProfiles.map(([p]) => p);
    const profileSwitched = distinctProfiles.length > 1;
    const profileKind: ProfileKind = profileSwitched
      ? 'mixed_switched'
      : classifyProfileKind(distinctProfiles);

    if (distinctProfiles.some((p) => p.startsWith('PLAYER_'))) customPlayerProfilesCount += 1;
    if (profileSwitched) {
      profileSwitchPlayersCount += 1;
      const orderedProf = [...acc.profileTimeline].sort((a, b) => a.order - b.order);
      const firstProf = orderedProf[0]?.profile ?? '';
      const lastEntry = orderedProf[orderedProf.length - 1];
      const lastProf = lastEntry?.profile ?? '';
      syntheticDeepEvents.push({
        source: 'betRowMeta',
        timestampIso: toIsoFromUnknown(lastEntry?.order),
        eventKind: 'TRADER_PROFILE_SWITCH',
        playerId: acc.playerId,
        agent: acc.agent,
        ticketId: lastEntry?.ticketId ?? '',
        betId: '',
        eventId: '',
        actor: 'risk-profile',
        detail:
          'Account switched risk profile mid-window: ' +
          (firstProf && lastProf && firstProf !== lastProf
            ? firstProf + ' → ' + lastProf
            : distinctProfiles.join(' ↔ ')) +
          ' (' +
          acc.tickets +
          ' tickets, P&L $' +
          round(acc.profit, 2) +
          ')',
      });
    }

    const orderedDelays = [...acc.delays].sort((a, b) => a.order - b.order);
    const delayVals = orderedDelays.map((d) => d.delay);
    const minDelaySec = delayVals.length > 0 ? Math.min(...delayVals) : 0;
    const maxDelaySec = delayVals.length > 0 ? Math.max(...delayVals) : 0;
    const avgDelaySec =
      delayVals.length > 0 ? delayVals.reduce((s, x) => s + x, 0) / delayVals.length : 0;
    const firstDelay = orderedDelays[0]?.delay ?? 0;
    const lastDelayEntry = orderedDelays[orderedDelays.length - 1];
    const lastDelay = lastDelayEntry?.delay ?? 0;
    const delayIncreased =
      orderedDelays.length >= 2 && lastDelay >= firstDelay + 3 && maxDelaySec >= 8;

    if (maxDelaySec >= 10) elevatedBotDelayPlayersCount += 1;
    if (maxDelaySec >= 15) heavyBotDelayPlayersCount += 1;

    if (delayIncreased) {
      syntheticDeepEvents.push({
        source: 'betRowMeta',
        timestampIso: toIsoFromUnknown(lastDelayEntry?.order),
        eventKind: 'BOT_DELAY_ELEVATION',
        playerId: acc.playerId,
        agent: acc.agent,
        ticketId: lastDelayEntry?.ticketId ?? '',
        betId: '',
        eventId: '',
        actor: 'bot-delay-throttle',
        detail:
          'Live acceptance delay raised mid-window: ' +
          firstDelay +
          's → ' +
          lastDelay +
          's (max ' +
          maxDelaySec +
          's · P&L $' +
          round(acc.profit, 2) +
          ')',
      });
    }

    const isBotFlagged = acc.isBotFlagged;
    let throttleStatus: ThrottleStatus = 'standard_5s';
    if (isBotFlagged) {
      throttleStatus = 'bot_flagged';
    } else if (maxDelaySec >= 15) {
      throttleStatus = 'heavy_bot_delay';
    } else if (maxDelaySec >= 7) {
      throttleStatus = 'elevated_delay';
    } else if (
      (severity === 'low' || severity === 'medium' || severity === 'high') &&
      acc.profit > 0 &&
      acc.liveLegs >= 5
    ) {
      throttleStatus = 'unthrottled_sharp';
      unthrottledSharpWinnersCount += 1;
    }

    const medianAcceptLatencySec = median(acc.acceptLatencies);
    const maxAcceptLatencySec =
      acc.acceptLatencies.length > 0 ? Math.max(...acc.acceptLatencies) : 0;

    const ppmRow = ppmByPlayer.get(acc.playerId);
    const ppmProfile = ppmRow?.primaryProfile ?? '';
    const ppmSeverity = ppmRow?.severity ?? 'not_in_ppm';
    const ppmProfit = ppmRow?.profit ?? 0;
    const ppmEvSum = ppmRow?.evSum ?? 0;
    const combinedProfit = acc.profit + ppmProfit;
    const upperPid = acc.playerId.toUpperCase();
    const openExp = openBetsExposure.byPlayer.get(upperPid);
    const evRow = evReconciliation.byPlayer.get(upperPid);
    const bettorRow = bettorCrossCheck.byPlayer.get(upperPid);
    const isFlaggedOrSharp =
      severity !== 'none' ||
      ringClusterId !== '' ||
      (ppmRow !== undefined && ppmRow.severity !== 'none');
    const isUnthrottled =
      throttleStatus === 'standard_5s' || throttleStatus === 'unthrottled_sharp';
    if (
      openExp &&
      (openExp.openRiskUsd >= 500 || openExp.openToWinUsd >= 1000) &&
      isFlaggedOrSharp &&
      isUnthrottled
    ) {
      syntheticDeepEvents.push({
        source: 'betRowMeta',
        timestampIso: '',
        eventKind: 'UNTHROTTLED_OPEN_LIABILITY',
        playerId: acc.playerId,
        agent: acc.agent || openExp.agent,
        ticketId: '',
        betId: '',
        eventId: '',
        actor: 'open-bets-exposure',
        detail:
          `openRisk=$${round(openExp.openRiskUsd, 2)}` +
          ` · openToWin=$${round(openExp.openToWinUsd, 2)}` +
          ` · wagers=${openExp.wagerCount}` +
          ` · throttle=${throttleStatus}` +
          ` · gsLive=${severity}` +
          ` · ppm=${ppmSeverity}` +
          (ringClusterId ? ` · ring=${ringClusterId}` : ''),
      });
    }
    const localBot = localBotByPlayer.get(upperPid);
    if (!systemStatusByPlayer.has(upperPid) && localBot?.isLocalBotCandidate) {
      systemStatusByPlayer.set(
        upperPid,
        `local_bot:${localBot.computedPoints}[${localBot.signs.join(',')}]`,
      );
      const latestTicketOrder = acc.profileTimeline.reduce(
        (max, entry) => (entry.order > max ? entry.order : max),
        0,
      );
      syntheticDeepEvents.push({
        source: 'betRowMeta',
        timestampIso: toIsoFromUnknown(
          latestTicketOrder > 0 ? latestTicketOrder : acc.delays[acc.delays.length - 1]?.order,
        ),
        eventKind: 'LOCAL_BOT_AUTOMATION_SIGNAL',
        playerId: acc.playerId,
        agent: acc.agent,
        ticketId: '',
        betId: '',
        eventId: '',
        actor: 'local-bot-detector',
        detail:
          `signs=${localBot.signs.join(', ')} · points=${localBot.computedPoints}` +
          ` · wagers=${localBot.metrics.wagers}` +
          ` · bursts=${localBot.metrics.burstOccasions}` +
          ` · longDays=${localBot.metrics.longDays}` +
          (localBot.metrics.shareGapUnder1s !== null
            ? ` · subSec=${round(localBot.metrics.shareGapUnder1s * 100, 1)}%`
            : '') +
          (localBot.metrics.fastRetryShare !== null
            ? ` · fastRetry=${round(localBot.metrics.fastRetryShare * 100, 1)}%`
            : '') +
          (localBot.metrics.reactionIqrSec !== null
            ? ` · reactionIqr=${round(localBot.metrics.reactionIqrSec, 2)}s`
            : ''),
      });
    }

    players.push({
      playerId: acc.playerId,
      userId: acc.userId,
      agent: acc.agent,
      severity,
      ringClusterId,
      primaryProfile,
      profileKind,
      profileCount: distinctProfiles.length,
      profileSwitched,
      allProfiles: distinctProfiles.join(';'),
      minDelaySec,
      maxDelaySec,
      avgDelaySec: round(avgDelaySec, 2),
      delayIncreased,
      throttleStatus,
      medianAcceptLatencySec: round(medianAcceptLatencySec, 3),
      maxAcceptLatencySec: round(maxAcceptLatencySec, 3),
      acceptOverrunLegs: acc.acceptOverrunLegs,
      acceptAnyMovementShare: round(safeDivide(acc.acceptAnyLegs, acc.legs), 6),
      suppTriggeredLegs: acc.suppTriggeredLegs,
      suppTriggerShare: round(safeDivide(acc.suppTriggeredLegs, Math.max(1, acc.liveLegs)), 6),
      suppRejectedLegs: acc.suppRejectedLegs,
      nonOmegaFeedLegs: acc.nonOmegaFeedLegs,
      correlatedSgpLegs: acc.correlatedSgpLegs,
      marketSetLegs: acc.marketSetLegs,
      manualInterventionLegs: acc.manualInterventionLegs,
      regradeClawbackLegs: acc.regradeClawbackLegs,
      freeBetLegs: acc.freeBetLegs,
      betLogEventsCount: acc.betLogEventsCount,
      activityLogEventsCount: activityCountByPlayer.get(acc.playerId.toUpperCase()) ?? 0,
      systemPlayerStatus: systemStatusByPlayer.get(acc.playerId.toUpperCase()) ?? '',
      tickets: acc.scorableTickets > 0 ? acc.scorableTickets : acc.tickets,
      legs: acc.legs,
      profit: round(acc.profit, 2),
      roi: round(safeDivide(acc.profit, acc.risk), 6),
      ppmProfile,
      ppmSeverity,
      ppmProfit: round(ppmProfit, 2),
      ppmEvSum: round(ppmEvSum, 2),
      combinedProfit: round(combinedProfit, 2),
      ...(openExp
        ? {
            openRiskUsd: openExp.openRiskUsd,
            openToWinUsd: openExp.openToWinUsd,
            openWagerCount: openExp.wagerCount,
          }
        : {}),
      ...(evRow
        ? {
            platformEvUsd: evRow.platformEvUsd,
            evDeltaUsd: evRow.evDeltaUsd,
          }
        : {}),
      ...(bettorRow && bettorRow.profitDeltaUsd !== null
        ? { bettorProfitDeltaUsd: bettorRow.profitDeltaUsd }
        : {}),
    });
  }

  // Emit UNTHROTTLED_OPEN_LIABILITY for openBets-only players flagged low|medium|high in gsBuilder.
  const gsLiveUpperIds = new Set([...byPlayer.keys()].map((id) => id.toUpperCase()));
  for (const [upperPid, openExp] of openBetsExposure.byPlayer) {
    if (gsLiveUpperIds.has(upperPid)) continue;
    if (openExp.openRiskUsd < 500 && openExp.openToWinUsd < 1000) continue;
    const ppmRow = ppmByUpper.get(upperPid);
    if (
      !ppmRow ||
      (ppmRow.severity !== 'low' && ppmRow.severity !== 'medium' && ppmRow.severity !== 'high')
    ) {
      continue;
    }
    syntheticDeepEvents.push({
      source: 'betRowMeta',
      timestampIso: '',
      eventKind: 'UNTHROTTLED_OPEN_LIABILITY',
      playerId: openExp.playerId || ppmRow.playerId,
      agent: openExp.agent || ppmRow.agent,
      ticketId: '',
      betId: '',
      eventId: '',
      actor: 'open-bets-exposure',
      detail:
        `openRisk=$${round(openExp.openRiskUsd, 2)}` +
        ` · openToWin=$${round(openExp.openToWinUsd, 2)}` +
        ` · wagers=${openExp.wagerCount}` +
        ` · throttle=not_in_gslive` +
        ` · ppm=${ppmRow.severity}`,
    });
  }

  players.sort((a, b) => {
    const priority = (r: PlayerBetlogMetaRow): number => {
      let s = 0;
      if (r.severity !== 'none') s += 1000;
      if (r.ringClusterId !== '') s += 700;
      if (r.profileSwitched) s += 500;
      if (r.delayIncreased || r.maxDelaySec >= 15) s += 450;
      if (r.systemPlayerStatus !== '') s += 400;
      if (r.primaryProfile.startsWith('PLAYER_')) s += 250;
      if (r.suppRejectedLegs > 0 || r.manualInterventionLegs > 0) s += 200;
      return s;
    };
    return (
      priority(b) - priority(a) ||
      b.profit - a.profit ||
      b.maxDelaySec - a.maxDelaySec ||
      a.playerId.localeCompare(b.playerId)
    );
  });

  // Profile templates table
  const profiles: ProfileTemplateAuditRow[] = [];
  for (const p of byProfile.values()) {
    const avgLim = p.limits.length > 0 ? p.limits.reduce((s, x) => s + x, 0) / p.limits.length : 0;
    const maxLim = p.limits.length > 0 ? Math.max(...p.limits) : 0;
    const avgDel = p.delays.length > 0 ? p.delays.reduce((s, x) => s + x, 0) / p.delays.length : 0;
    const maxDel = p.delays.length > 0 ? Math.max(...p.delays) : 0;
    const topWinner = [...p.profitByPlayer.entries()].sort((a, b) => b[1] - a[1])[0];
    profiles.push({
      profile: p.profile,
      profileKind: p.profile.startsWith('PLAYER_') ? 'custom_player_override' : 'agent_template',
      players: p.players.size,
      flaggedPlayers: p.flaggedPlayers.size,
      ringPlayers: p.ringPlayers.size,
      tickets: p.tickets,
      legs: p.legs,
      avgOfferedLimit: round(avgLim, 2),
      maxOfferedLimit: round(maxLim, 2),
      avgDelaySec: round(avgDel, 2),
      maxDelaySec: maxDel,
      maxLimitShare: round(safeDivide(p.maxLimitTickets, p.tickets), 6),
      suppTriggerShare: round(safeDivide(p.suppTriggeredLegs, Math.max(1, p.liveLegs)), 6),
      risk: round(p.risk, 2),
      playerProfit: round(p.playerProfit, 2),
      houseHold: round(safeDivide(-p.playerProfit, p.risk), 6),
      topWinningPlayer: topWinner?.[0] ?? '',
      topWinningProfit: round(topWinner?.[1] ?? 0, 2),
    });
  }
  profiles.sort(
    (a, b) =>
      b.flaggedPlayers - a.flaggedPlayers || b.playerProfit - a.playerProfit || b.risk - a.risk,
  );

  // Special slices table
  const specialSlices: BetlogSpecialSliceRow[] = [...slices.values()]
    .map((s) => ({
      sliceKey: s.sliceKey,
      category: s.category,
      legs: s.legs,
      tickets: s.tickets.size,
      players: s.players.size,
      flaggedPlayers: s.flaggedPlayers.size,
      risk: round(s.risk, 2),
      playerProfit: round(s.playerProfit, 2),
      roi: round(safeDivide(s.playerProfit, s.risk), 6),
      winShare: round(safeDivide(s.wins, s.binaryLegs), 6),
      avgDelaySec: round(safeDivide(s.delaySum, s.delayCount), 2),
      avgOfferedLimit: round(safeDivide(s.limitSum, s.limitCount), 2),
      notes: s.notes,
    }))
    .sort((a, b) => a.category.localeCompare(b.category) || b.legs - a.legs);

  // Deep audit log events: pulled betLogs + eventLogs + activityLog + systemPlayers + high-signal synthetic row events
  const betMetaLookup = new Map<
    string,
    { ticketId: string; playerId: string; agent: string; eventId: string }
  >();
  for (const ticket of tickets) {
    for (const leg of ticket.legs) {
      betMetaLookup.set(leg.betId, {
        ticketId: ticket.ticketId,
        playerId: ticket.playerId,
        agent: ticket.agent,
        eventId: leg.eventId,
      });
    }
  }

  const pulledEvents: DeepAuditLogEventRow[] = [];
  let betLogEntriesLoaded = 0;
  for (const [betId, entries] of Object.entries(loaded.betLogs)) {
    const info = betMetaLookup.get(betId);
    for (const entry of entries) {
      betLogEntriesLoaded += 1;
      pulledEvents.push({
        source: 'betLog',
        timestampIso: toIsoFromUnknown(entry.time ?? entry.timestamp),
        eventKind: String(entry.action ?? entry.state ?? 'BET_LOG_ENTRY'),
        playerId: info?.playerId ?? '',
        agent: info?.agent ?? '',
        ticketId: info?.ticketId ?? '',
        betId,
        eventId: info?.eventId ?? '',
        actor: String(entry.admin ?? entry.user ?? 'system'),
        detail: String(
          entry.message ?? entry.text ?? entry.description ?? JSON.stringify(entry).slice(0, 220),
        ),
      });
    }
  }

  let eventLogEntriesLoaded = 0;
  for (const [betId, entries] of Object.entries(loaded.eventLogs)) {
    const info = betMetaLookup.get(betId);
    for (const entry of entries) {
      eventLogEntriesLoaded += 1;
      pulledEvents.push({
        source: 'eventLog',
        timestampIso: toIsoFromUnknown(entry.time ?? entry.timestamp ?? entry.logTime),
        eventKind: String(entry.action ?? 'EVENT_LOG_TICK'),
        playerId: info?.playerId ?? '',
        agent: info?.agent ?? '',
        ticketId: info?.ticketId ?? '',
        betId,
        eventId: info?.eventId ?? '',
        actor: 'feed',
        detail: String(
          entry.message ?? entry.text ?? entry.score ?? JSON.stringify(entry).slice(0, 220),
        ),
      });
    }
  }

  for (const act of loaded.activityLog) {
    const firstChange = Array.isArray(act.changes) ? act.changes[0] : undefined;
    const changeSummary = firstChange
      ? textOf(firstChange.field || 'field') +
        ': ' +
        (textOf(firstChange.oldValue) || '∅') +
        ' → ' +
        (textOf(firstChange.newValue) || '∅')
      : '';
    pulledEvents.push({
      source: 'activityLog',
      timestampIso: toIsoFromUnknown(act.time),
      eventKind: textOf(act.actionLabel ?? act.entityType) || 'ADMIN_ACTIVITY',
      playerId: textOf(act.playerName ?? act.playerId),
      agent: '',
      ticketId: '',
      betId: '',
      eventId: act.entityType === 'event' ? textOf(act.entityId) : '',
      actor: textOf(act.admin) || 'admin',
      detail:
        [act.summary, changeSummary].filter(Boolean).join(' · ') ||
        JSON.stringify(act).slice(0, 220),
    });
  }

  for (const sp of loaded.systemPlayers) {
    pulledEvents.push({
      source: 'systemPlayers',
      timestampIso: '',
      eventKind: 'SYSTEM_PLAYER_' + String(sp.status ?? 'LISTED').toUpperCase(),
      playerId: String(sp.playerName ?? sp.userId ?? ''),
      agent: '',
      ticketId: '',
      betId: '',
      eventId: '',
      actor: 'mt-bot-detector',
      detail:
        'score=' +
        String(sp.score ?? 'n/a') +
        (sp.timingLabel ? ' · timing=' + sp.timingLabel : '') +
        (Array.isArray(sp.reasons) && sp.reasons.length > 0
          ? ' · reasons=' + sp.reasons.join(', ')
          : ''),
    });
  }

  const deepEvents = [...pulledEvents, ...syntheticDeepEvents]
    .sort((a, b) => {
      const sourceRank = (s: DeepAuditLogEventRow['source']): number =>
        s === 'betLog'
          ? 5
          : s === 'activityLog'
            ? 4
            : s === 'systemPlayers'
              ? 3
              : s === 'eventLog'
                ? 2
                : 1;
      return (
        sourceRank(b.source) - sourceRank(a.source) || b.timestampIso.localeCompare(a.timestampIso)
      );
    })
    .slice(0, 600);

  // Cross-platform gsLive <-> PPM risk profile & throttle asymmetry detector
  const ppmDedIpPeers = new Map<string, Set<string>>();
  for (const link of ppmReport?.coBetLinks ?? []) {
    if (link.ipCrossRefStatus === 'dedicated_ip_match') {
      const a = ppmDedIpPeers.get(link.sharpPlayerId) ?? new Set<string>();
      a.add(link.peerPlayerId);
      ppmDedIpPeers.set(link.sharpPlayerId, a);
      const b = ppmDedIpPeers.get(link.peerPlayerId) ?? new Set<string>();
      b.add(link.sharpPlayerId);
      ppmDedIpPeers.set(link.peerPlayerId, b);
    }
  }

  const asymmetries: CrossPlatformProfileAsymmetryRow[] = [];
  for (const row of players) {
    const ppm = ppmByPlayer.get(row.playerId);
    if (!ppm) continue;
    const micro = microByPlayer.get(row.playerId);
    const gsAvgCollar = micro?.avgOfferedLimit ?? 0;
    const gsIsCustom = row.primaryProfile.startsWith('PLAYER_') || row.profileSwitched;
    const gsIsThrottled = gsIsCustom || row.maxDelaySec >= 8 || row.severity !== 'none';
    const ppmIsCustom =
      (ppm.primaryProfile ?? '').startsWith('PLAYER_') || ppm.profileSwitched === true;
    const ppmIsSharp =
      ppm.severity !== 'none' || (ppm.positiveEvLegs >= 3 && ppm.evSum > 5) || ppm.profit >= 400;
    const hasCrossRing = row.ringClusterId !== '' || ppmDedIpPeers.has(row.playerId);

    let kind: AsymmetryKind | null = null;
    let note = '';

    if (
      hasCrossRing &&
      (row.profit + ppm.profit > 0 || row.severity !== 'none' || ppm.severity !== 'none')
    ) {
      kind = 'cross_platform_ring_member';
      const dedPeers = [...(ppmDedIpPeers.get(row.playerId) ?? [])];
      note =
        'Active across gsLive & PPM inside ' +
        (row.ringClusterId || 'dedicated-IP pair (' + dedPeers.join(', ') + ')') +
        '; unify shared limit & hold delay across both platforms.';
    } else if (
      (ppmIsCustom || ppm.severity !== 'none') &&
      !gsIsCustom &&
      row.maxDelaySec <= 6 &&
      (row.profit > 0 || ppm.profit > 200)
    ) {
      kind = 'ppm_override_gslive_open';
      note =
        'Flagged/custom-profiled on PPM (' +
        (ppm.primaryProfile || ppm.severity) +
        '), but still on generic ' +
        row.primaryProfile +
        ' with ' +
        row.maxDelaySec +
        's default hold on gsLive.';
    } else if (gsIsThrottled && !ppmIsCustom && ppmIsSharp && (ppm.profit > 100 || ppm.evSum > 5)) {
      kind = 'gslive_throttled_ppm_open';
      note =
        'Throttled/flagged on gsLive (' +
        row.primaryProfile +
        ', ' +
        row.maxDelaySec +
        's delay), rotated to PPM under ' +
        (ppm.primaryProfile || 'agent template') +
        ' (' +
        ppm.positiveEvLegs +
        ' +EV legs, EV $' +
        round(ppm.evSum, 0) +
        ').';
    } else if (gsIsCustom && ppmIsCustom && row.profit + ppm.profit >= 1500) {
      kind = 'dual_override_still_bleeding';
      note =
        'Custom PLAYER_* override on both platforms, yet still extracting +$' +
        Math.round(row.profit + ppm.profit).toLocaleString('en-US') +
        ' combined profit (collar $' +
        round(gsAvgCollar, 0) +
        ' too high).';
    }

    if (kind !== null) {
      asymmetries.push({
        playerId: row.playerId,
        agent: row.agent || ppm.agent,
        asymmetryKind: kind,
        ringClusterId: row.ringClusterId,
        gsliveSeverity: row.severity,
        gsliveProfile: row.primaryProfile,
        gsliveMaxDelaySec: row.maxDelaySec,
        gsliveAvgCollar: round(gsAvgCollar, 2),
        gsliveTickets: row.tickets,
        gsliveProfit: row.profit,
        ppmSeverity: ppm.severity,
        ppmProfile: ppm.primaryProfile ?? '',
        ppmLegs: ppm.legs,
        ppmPositiveEvLegs: ppm.positiveEvLegs,
        ppmEvSum: round(ppm.evSum, 2),
        ppmProfit: round(ppm.profit, 2),
        combinedProfit: round(row.profit + ppm.profit, 2),
        remediationNote: note,
      });
    }
  }
  asymmetries.sort(
    (a, b) =>
      b.combinedProfit - a.combinedProfit ||
      b.ppmEvSum - a.ppmEvSum ||
      a.playerId.localeCompare(b.playerId),
  );

  // Prioritized Trader Remediation & Collar/Delay Action Queue
  const rawActions: Array<Omit<TraderActionRow, 'priorityRank'> & { sortScore: number }> = [];
  const handledRingMembers = new Set<string>();
  const playerMetaMap = new Map(players.map((p) => [p.playerId, p]));

  // 1. Syndicate Rings (group-level linked collar + hold delay remediation)
  for (const cluster of linkageReport?.clusters ?? []) {
    const memberIds = cluster.members.split(';').filter(Boolean);
    const memberMetas = memberIds
      .map((id) => playerMetaMap.get(id))
      .filter((m): m is PlayerBetlogMetaRow => m !== undefined);
    const memberMicros = memberIds
      .map((id) => microByPlayer.get(id))
      .filter((m): m is PlayerMicrostructureRow => m !== undefined);
    for (const m of memberIds) handledRingMembers.add(m);

    const avgCollar =
      memberMicros.length > 0
        ? memberMicros.reduce((s, m) => s + m.avgOfferedLimit, 0) / memberMicros.length
        : 0;
    const avgMaxLim =
      memberMicros.length > 0
        ? memberMicros.reduce((s, m) => s + m.maxLimitShare, 0) / memberMicros.length
        : 0;
    const minRingDelay =
      memberMetas.length > 0 ? Math.min(...memberMetas.map((m) => m.maxDelaySec)) : 5;
    const gsProfiles = [...new Set(memberMetas.map((m) => m.primaryProfile).filter(Boolean))].join(
      ';',
    );
    const ppmProfiles = [...new Set(memberMetas.map((m) => m.ppmProfile).filter(Boolean))].join(
      ';',
    );
    const ppmProfit = memberIds.reduce((s, id) => s + (ppmByPlayer.get(id)?.profit ?? 0), 0);
    const ppmEvSum = memberIds.reduce((s, id) => s + (ppmByPlayer.get(id)?.evSum ?? 0), 0);
    const combined = cluster.combinedProfit + ppmProfit;

    rawActions.push({
      urgency: combined >= 2000 || avgMaxLim >= 0.5 ? 'immediate' : 'high',
      targetType: 'syndicate_ring',
      targetId: cluster.clusterId,
      agent: cluster.agents,
      linkedAccounts: memberIds.join(';'),
      vulnerability: 'collar_splitting_syndicate_ring',
      gsliveProfile: gsProfiles || 'AGENT_*',
      ppmProfile: ppmProfiles || '—',
      currentCollar: round(avgCollar * Math.max(1, memberMicros.length), 2),
      currentDelaySec: minRingDelay,
      maxLimitShare: round(avgMaxLim, 4),
      gsliveProfit: round(cluster.combinedProfit, 2),
      ppmProfit: round(ppmProfit, 2),
      ppmEvSum: round(ppmEvSum, 2),
      combinedProfit: round(combined, 2),
      recommendedCollar:
        '$50–$100 shared group cap (currently $' +
        round(avgCollar, 0) +
        ' × ' +
        memberIds.length +
        ')',
      recommendedDelaySec: '15s across all ' + memberIds.length + ' linked accounts',
      recommendedActionSpec:
        'Assign shared PLAYER_* group collar across ' +
        memberIds.join(', ') +
        ' (shared IPs ' +
        (cluster.dedicatedIps || 'group ' + cluster.userGroups) +
        '), raise live hold ' +
        minRingDelay +
        's → 15s, and mirror prop limits on PPM.',
      sortScore: 5000 + combined,
    });
  }

  // 2. Individual gsLive & Cross-Platform Sharps / High-Collar Bleeders
  const asymmetryByPlayer = new Map<string, CrossPlatformProfileAsymmetryRow>();
  for (const a of asymmetries) {
    if (!asymmetryByPlayer.has(a.playerId)) asymmetryByPlayer.set(a.playerId, a);
  }
  for (const row of players) {
    if (handledRingMembers.has(row.playerId)) continue;
    const micro = microByPlayer.get(row.playerId);
    const ppm = ppmByPlayer.get(row.playerId);
    const asym = asymmetryByPlayer.get(row.playerId);
    const collar = micro?.lastOfferedLimit || micro?.avgOfferedLimit || 0;
    const maxLim = micro?.maxLimitShare ?? 0;

    const isAlertWinner = row.severity !== 'none' && row.profit > 0;
    const isBleedingHighCollar =
      row.primaryProfile.startsWith('PLAYER_') &&
      collar >= 500 &&
      row.tickets >= 10 &&
      row.profit >= 5000 &&
      maxLim >= 0.25;
    const isAsymmetricWinner =
      asym !== undefined &&
      row.combinedProfit >= 750 &&
      (row.severity !== 'none' || (ppm?.severity ?? 'none') !== 'none');

    if (!isAlertWinner && !isBleedingHighCollar && !isAsymmetricWinner) continue;

    const urgency: TraderActionRow['urgency'] =
      (row.severity === 'high' && (row.maxDelaySec <= 6 || collar >= 200)) ||
      row.combinedProfit >= 10000 ||
      (isAlertWinner && collar >= 1000)
        ? 'immediate'
        : row.severity === 'high' || row.severity === 'medium' || row.combinedProfit >= 2000
          ? 'high'
          : 'review';

    const vulnerability =
      isBleedingHighCollar && row.severity === 'none'
        ? 'high_collar_custom_override_bleed'
        : asym
          ? asym.asymmetryKind
          : row.throttleStatus === 'unthrottled_sharp'
            ? 'unthrottled_5s_live_sharp'
            : 'persistent_statistical_edge';

    const targetCollar = collar >= 1000 ? '$200–$250' : collar >= 200 ? '$50–$100' : '$25–$50';
    const targetDelay =
      row.maxDelaySec < 12
        ? '12–15s'
        : row.maxDelaySec < 20
          ? '20s'
          : row.maxDelaySec + 's (maintain)';
    const needCustomProfile = !row.primaryProfile.startsWith('PLAYER_');

    rawActions.push({
      urgency,
      targetType: 'player',
      targetId: row.playerId,
      agent: row.agent,
      linkedAccounts: [...(ppmDedIpPeers.get(row.playerId) ?? [])].join(';'),
      vulnerability,
      gsliveProfile: row.primaryProfile,
      ppmProfile: row.ppmProfile || '—',
      currentCollar: round(collar, 2),
      currentDelaySec: row.maxDelaySec,
      maxLimitShare: round(maxLim, 4),
      gsliveProfit: row.profit,
      ppmProfit: row.ppmProfit,
      ppmEvSum: row.ppmEvSum,
      combinedProfit: row.combinedProfit,
      recommendedCollar: targetCollar,
      recommendedDelaySec: targetDelay,
      recommendedActionSpec:
        (needCustomProfile
          ? 'Move ' + row.primaryProfile + ' → PLAYER_' + row.playerId + '; '
          : 'Tighten PLAYER_' + row.playerId + ' override; ') +
        'cut collar $' +
        round(collar, 0) +
        ' → ' +
        targetCollar +
        ', set live hold ' +
        row.maxDelaySec +
        's → ' +
        targetDelay +
        (row.marketSetLegs > 0 ? ', audit market-set (ms=1) shades' : '') +
        (row.suppTriggerShare >= 0.4 ? ', enforce strict danger-zone hold' : '') +
        (ppm && (ppm.positiveEvLegs >= 3 || ppm.profit >= 300)
          ? ppm.evSum > 0
            ? ', and cap PPM props (+EV +$' + round(ppm.evSum, 0) + ').'
            : ', and cap PPM props (' +
              ppm.positiveEvLegs +
              ' +EV legs, net EV ' +
              (ppm.evSum < 0 ? '-$' + Math.abs(round(ppm.evSum, 0)) : '$0') +
              ').'
          : '.'),
      sortScore:
        (urgency === 'immediate' ? 3500 : urgency === 'high' ? 2000 : 800) +
        Math.min(2500, Math.max(0, row.combinedProfit / 10)),
    });
  }

  // 3. Top PPM-only +EV / High-Severity Prop Sharps not already in gsLive queue
  const queuedIds = new Set(rawActions.map((a) => a.targetId));
  for (const ppm of ppmReport?.sharpPlayers ?? []) {
    if (queuedIds.has(ppm.playerId) || handledRingMembers.has(ppm.playerId)) continue;
    if (
      ppm.severity !== 'high' &&
      ppm.severity !== 'medium' &&
      !(ppm.evSum >= 35 && ppm.profit >= 1000)
    ) {
      continue;
    }
    const dedPeers = [...(ppmDedIpPeers.get(ppm.playerId) ?? [])];
    const gsMeta = playerMetaMap.get(ppm.playerId);
    const gsMicro = microByPlayer.get(ppm.playerId);
    const gsCollar = gsMicro?.lastOfferedLimit || gsMicro?.avgOfferedLimit || 0;
    const ppmAlreadyCustom = (ppm.primaryProfile ?? '').startsWith('PLAYER_');
    const urgency: TraderActionRow['urgency'] =
      ppm.severity === 'high' || (ppm.evSum >= 50 && ppm.profit >= 2000) ? 'high' : 'review';
    rawActions.push({
      urgency,
      targetType: 'player',
      targetId: ppm.playerId,
      agent: ppm.agent,
      linkedAccounts: dedPeers.length > 0 ? dedPeers.join(';') : ppm.sameAgentPeers,
      vulnerability:
        ppm.positiveEvLegs >= 5 ? 'ppm_positive_ev_prop_hunter' : 'ppm_statistical_sharp',
      gsliveProfile: gsMeta?.primaryProfile ?? 'not_in_gslive',
      ppmProfile: ppm.primaryProfile || 'AGENT_*',
      currentCollar: gsCollar > 0 ? round(gsCollar, 2) : round(ppm.avgStake * 1.5, 2),
      currentDelaySec: (ppm.maxDelaySec ?? 0) > 0 ? ppm.maxDelaySec! : (gsMeta?.maxDelaySec ?? 0),
      maxLimitShare: gsMicro ? round(gsMicro.maxLimitShare, 4) : 0,
      gsliveProfit: round(ppm.gsliveProfit, 2),
      ppmProfit: round(ppm.profit, 2),
      ppmEvSum: round(ppm.evSum, 2),
      combinedProfit: round(ppm.combinedProfit, 2),
      recommendedCollar: '$25–$50 prop cap',
      recommendedDelaySec: '12s pre-match / live',
      recommendedActionSpec:
        (ppmAlreadyCustom
          ? 'Tighten ' + ppm.primaryProfile + ' override on PPM, cap ['
          : 'Assign PLAYER_' +
            ppm.playerId +
            ' on PPM (currently ' +
            (ppm.primaryProfile || 'agent sheet') +
            '), cap [') +
        ppm.topMarketId +
        '] ' +
        ppm.topMarket +
        ' to $25–$50 (' +
        ppm.positiveEvLegs +
        ' +EV legs), and pre-emptively apply 12s live delay on gsLive.',
      sortScore:
        (urgency === 'high' ? 1800 : 700) + Math.min(1500, Math.max(0, ppm.combinedProfit / 10)),
    });
  }

  rawActions.sort((a, b) => b.sortScore - a.sortScore || b.combinedProfit - a.combinedProfit);
  const traderActions: TraderActionRow[] = rawActions.map(({ sortScore: _s, ...rest }, idx) => ({
    priorityRank: idx + 1,
    ...rest,
  }));

  // Recommended focus players for gsliveCollectPlayerDeep
  const recommendedFocusPlayers = [
    ...new Set([
      ...playerScores
        .filter((s) => s.severity === 'high' || s.severity === 'medium' || s.severity === 'low')
        .slice(0, 8)
        .map((s) => s.playerId),
      ...players
        .filter((p) => p.ringClusterId !== '' || p.profileSwitched || p.delayIncreased)
        .slice(0, 6)
        .map((p) => p.playerId),
    ]),
  ].slice(0, 12);

  const partnerIdStr = String(loaded.source?.partnerId ?? loaded.metadata.partner ?? '118');
  const roundDownPartners = (loaded.metadata.roundUSOddsDownPartnerIds ?? []).map(String);

  const agentSup = loaded.agentSupplement;
  const supplementBlockedKeys = agentSup ? Object.keys(agentSup.blockedEndpoints).sort() : [];
  const rbacBlockedKeys = Object.keys(loaded.rbacBlockedReports ?? {}).sort();
  const metadataCoverage = summarizeReportingMetadata(loaded.metadata, loaded.files.metadata);
  const rawDomain = loaded.source?.domain;
  const domain: AuditDomainId | undefined = rawDomain;
  const rawFlavor = String(loaded.source?.flavor ?? loaded.metadata.FLAVOR ?? 'live')
    .trim()
    .toLowerCase();
  const normalizedFlavor = isGanchrowDomainId(rawFlavor)
    ? getGanchrowFlavorForDomain(rawFlavor)
    : rawFlavor === 'ppm'
      ? 'prematch'
      : rawFlavor || 'live';
  const canViewLineHistoryKnown =
    typeof loaded.metadata.canViewLineHistory === 'boolean' ||
    loaded.source?.agentOnlyRbac === true;
  const ppmRbacBlockedKeys = ppmBundleTelemetry
    ? Object.keys(ppmBundleTelemetry.rbacBlockedReports).sort()
    : [];

  const summary: PullDiagnosticsSummary = {
    collectorVersion:
      loaded.source?.collectorVersion ??
      (loaded.files.bundles.length > 0 ? '1.0-bundle' : 'standalone-json'),
    ...(domain ? { domain } : {}),
    flavor: normalizedFlavor,
    ...(loaded.source?.origin ? { origin: loaded.source.origin } : {}),
    ...(loaded.source?.collectedAt ? { collectedAt: loaded.source.collectedAt } : {}),
    ...(loaded.source?.agentOnlyRbac !== undefined
      ? { agentOnlyRbac: loaded.source.agentOnlyRbac }
      : {}),
    partnerId: partnerIdStr,
    reportsAreByRisk: loaded.metadata.reportsAreByRisk === true,
    canViewLineHistory: loaded.metadata.canViewLineHistory === true,
    canViewLineHistoryKnown,
    roundUsOddsDown: roundDownPartners.includes(partnerIdStr),
    dateFilterBasesObserved:
      loaded.source?.dateFilterBy ??
      (loaded.files.bets.some((f) => /event/i.test(f))
        ? 'logTime,eventStartTime (standalone)'
        : 'logTime (standalone)'),
    betFilesLoaded: loaded.files.bets.length,
    bundlesLoaded: loaded.files.bundles.length,
    rawLegsLoaded: loaded.rawBets.length,
    duplicateLegsSkipped: loaded.duplicateLegsSkipped,
    betLogTicketsLoaded: Object.keys(loaded.betLogs).length,
    betLogEntriesLoaded,
    eventLogTicketsLoaded: Object.keys(loaded.eventLogs).length,
    eventLogEntriesLoaded,
    activityLogRowsLoaded: loaded.activityLog.length,
    systemPlayersLoaded: loaded.systemPlayers.length,
    openBetsLoaded: loaded.openBets.length,
    openBetRiskUsd: openBetsExposure.totals.totalOpenRiskUsd,
    openBetToWinUsd: openBetsExposure.totals.totalOpenToWinUsd,
    bettorReportRowsLoaded: loaded.bettorReport.length,
    evReportRowsLoaded:
      loaded.usersEvReport.length + loaded.eventsEvReport.length + loaded.summaryEvReport.length,
    evDeltaPlayers: evReconciliation.totals.deltaPlayers,
    bettorMismatchPlayers: bettorCrossCheck.totals.mismatchPlayers,
    groupSettingsLoaded: agentSup?.groupSettings.length ?? 0,
    groupSettingSchemasLoaded: agentSup?.groupSettingSchemas.length ?? 0,
    hasPartnerConfig:
      agentSup?.partnerConfig !== null &&
      agentSup?.partnerConfig !== undefined &&
      Object.keys(agentSup.partnerConfig).length > 0,
    reportPeriodsLoaded: agentSup?.reportPeriods.length ?? 0,
    vigsCellsLoaded: agentSup?.vigs.totalCells ?? 0,
    vigsBlockedCells: agentSup?.vigs.blockedCells ?? 0,
    supplementBlockedEndpoints: supplementBlockedKeys,
    rbacBlockedReports: rbacBlockedKeys,
    metadataCoverage,
    ...(ppmBundleTelemetry
      ? {
          ppmSourceMode: 'json' as const,
          ppmBundlesLoaded: ppmBundleTelemetry.bundlesLoaded,
          ppmBetLogTicketsLoaded: ppmBundleTelemetry.betLogTicketsLoaded,
          ppmEventLogTicketsLoaded: ppmBundleTelemetry.eventLogTicketsLoaded,
          ppmReportErrorsCount: Object.keys(ppmBundleTelemetry.reportErrors).length,
          ppmRbacBlockedReports: ppmRbacBlockedKeys,
        }
      : {}),
    distinctProfiles: profiles.length,
    customPlayerProfiles: customPlayerProfilesCount,
    profileSwitchPlayers: profileSwitchPlayersCount,
    elevatedBotDelayPlayers: elevatedBotDelayPlayersCount,
    heavyBotDelayPlayers: heavyBotDelayPlayersCount,
    unthrottledSharpWinners: unthrottledSharpWinnersCount,
    supplementalConfirmLegs: totalSuppLegs,
    supplementalRejectedLegs: totalSuppRejected,
    correlatedSgpLegs: totalSgpLegs,
    marketSetLegs: totalMarketSetLegs,
    nonOmegaFeedLegs: totalNonOmegaLegs,
    freeBetLegs: totalFreeBetLegs,
    crossPlatformAsymmetries: asymmetries.length,
    traderActionCount: traderActions.length,
    immediateActionCount: traderActions.filter((a) => a.urgency === 'immediate').length,
    recommendedFocusPlayers,
  };

  return {
    players,
    profiles,
    specialSlices,
    deepEvents,
    asymmetries,
    traderActions,
    openBetsExposure,
    evReconciliation,
    bettorCrossCheck,
    ...(agentSup ? { agentSupplement: agentSup } : {}),
    summary,
  };
}
