import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { coerceText, isPlainRecord } from '../core/coerce.ts';
import { median } from '../core/format-math.ts';
import { emptyVigsReport, normalizeVigsReport } from './activity-log-vigs.ts';
import { assignPpmChainIds } from './cluster-id.ts';
import { gsbuilderAdapter } from './domain-adapters/gsbuilder.ts';
import { buildPrefixBundleRegex, compareBundleFiles } from './domain-adapters/types.ts';
import { classifySharedIp, extractHandleStem } from './linkage.ts';
import type { AgentSafeSupplement } from './load.ts';
import { getManagerToolsBetTypeName } from './manager-tools-contract.ts';
import {
  normalizeManagerToolsSupplement,
  splitRbacReportErrors,
} from './manager-tools-supplement.ts';
import { resolveMarketKind } from './market-registry.ts';
import { benjaminiHochberg, round, safeDivide, upperTailP } from './math.ts';
import {
  buildMarketContext,
  parseBetDetails,
  resolveMetadataPeriodName,
  toNumber,
  toUnixSeconds,
} from './normalize.ts';
import { canonicalSportOf } from './sport-league.ts';
import {
  evaluateLocalBotSignals,
  type LocalBotDetectorBetRow,
  type LocalBotDetectorPlayerResult,
  parseUpstreamBetState,
} from './system-players.ts';
import type {
  BetLogEntry,
  CollectorSource,
  EventLogEntry,
  EventRecord,
  MarketTemplate,
  NormalizedTicket,
  PlayerScore,
  PlayerSeverity,
  RawBet,
  ReportingMetadata,
} from './types.ts';

export type PpmSourceMode = 'json' | 'csv' | 'none';
export type PpmLegState =
  'win' | 'lose' | 'push' | 'cancel' | 'reject' | 'cashout' | 'pending' | 'processing';

export interface PpmBundleTelemetry {
  readonly bundlesLoaded: number;
  readonly betLogTicketsLoaded: number;
  readonly eventLogTicketsLoaded: number;
  readonly droppedBetRows: number;
  readonly reportErrors: Readonly<Record<string, string>>;
  readonly rbacBlockedReports: Readonly<Record<string, string>>;
  readonly source: CollectorSource | null;
  readonly agentSupplement: AgentSafeSupplement | null;
}

export interface ParsePpmBundleResult {
  legs: PpmLeg[];
  droppedBetRows: number;
  metadata: ReportingMetadata | null;
  officialReport: PpmOfficialReportSnapshot | null;
  betLogs: Record<string, BetLogEntry[]>;
  eventLogs: Record<string, EventLogEntry[]>;
  reportErrors: Record<string, string>;
  rbacBlockedReports: Record<string, string>;
  source: CollectorSource | null;
  agentSupplement: AgentSafeSupplement | null;
}

export interface PpmLeg {
  id: string;
  betGroup: string;
  ticket: string;
  partner: string;
  playerId: string;
  agent: string;
  profile: string;
  eventId: string;
  sportId?: string;
  leagueId?: string;
  sport: string;
  league: string;
  eventDetails: string;
  type: string;
  market: string;
  marketId: string;
  period: string;
  side: string;
  figure: string;
  risk: number;
  toWin: number;
  result: number;
  ev: number;
  decimalOdds: number;
  betTime: number | null;
  gradeTime: number | null;
  state: string;
  acceptType: string;
  uncorrelatedOdds?: number;
  ipAddress?: string;
  userGroupId?: string;
  delay?: number;
  premium?: number;
  freeBet?: string;
  wagerTypeCategory?: string;
  propFigure?: string;
  contestant?: string;
  featuredBetId?: string;
  featuredBetPrice?: string;
  adminUser?: string;
  disclaimer?: string;
  teaserName?: string;
  ifBet?: string;
  openSpots?: number;
  isReversedCredit?: boolean;
  timeUntilScore?: number | null;
  enriched50Col?: boolean;
}

export interface PpmOpenBetRow {
  group: string;
  bet: number;
  wagerCount: number;
  toWin: number;
  evPct: number;
  lifetimeEvPct: number;
}

export interface PpmOfficialReportSnapshot {
  playersCount: number;
  eventsCount: number;
  summarySportsCount: number;
  houseProfit: number;
  bet: number;
  toWin: number;
  wagerCount: number;
  holdPct: number;
  openBetRisk: number;
  openBetToWin: number;
  openBetWagers: number;
  openBetEvPct: number;
  openBetLifetimeEvPct: number;
  openBetGroups: PpmOpenBetRow[];
}

export const PPM_QUALIFICATION_CHANNEL_KEYS = [
  'stat_edge',
  'near_threshold_z',
  'low_leg_high_z',
  'high_persistent_profit',
  'ev_hunter',
  'gslive_flagged_overlap',
  'syndicate_linked_peer',
] as const;

export type PpmQualificationChannel = (typeof PPM_QUALIFICATION_CHANNEL_KEYS)[number];

export interface PpmQualificationChannelMeta {
  readonly label: string;
  readonly maxSeverity: 'high' | 'medium' | 'low' | 'watch';
  readonly rule: string;
}

/** Single source of truth for gsBuilder (PPM) player qualification trigger tags. */
export const PPM_QUALIFICATION_CHANNELS: Record<
  PpmQualificationChannel,
  PpmQualificationChannelMeta
> = {
  stat_edge: {
    label: 'Stat Edge',
    maxSeverity: 'high',
    rule: 'legs >= 10, profitable, and win/profit Z >= 2.2 (or CUSUM >= 2.2 with ex-top > 0)',
  },
  near_threshold_z: {
    label: 'Near Z',
    maxSeverity: 'watch',
    rule: 'legs >= 10, profitable, maxZ >= 2.0, and ex-top leg > 0 (below stat_edge cutoff)',
  },
  low_leg_high_z: {
    label: 'Low-Leg Z',
    maxSeverity: 'watch',
    rule: '5–9 legs, profitable, ex-top leg > 0, and maxZ >= 2.5 (small-sample triage)',
  },
  high_persistent_profit: {
    label: 'High Profit',
    maxSeverity: 'low',
    rule: 'legs >= 10, profit >= $1,000, ex-top >= $750, and ROI >= 15%',
  },
  ev_hunter: {
    label: '+EV Hunter',
    maxSeverity: 'low',
    rule: 'Net positive book EV (evSum > 0) with >= 3 book-tagged +EV legs (low at >= 8)',
  },
  gslive_flagged_overlap: {
    label: 'gsLive Overlap',
    maxSeverity: 'watch',
    rule: 'Already flagged low, medium, or high on gsLive (excludes watch)',
  },
  syndicate_linked_peer: {
    label: 'Linked Peer',
    maxSeverity: 'watch',
    rule: 'Promoted post-linkage via dedicated IP match or tight co-bet sync to a sharp',
  },
};

export function parsePpmQualificationChannels(raw: string): string[] {
  if (!raw.trim()) return [];
  return raw
    .split(/[,;|]+/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function isPpmQualificationChannel(tag: string): tag is PpmQualificationChannel {
  return Object.hasOwn(PPM_QUALIFICATION_CHANNELS, tag);
}

/** Counts how many players matched each known PPM qualification trigger (per-player deduped). */
export function countPpmQualificationChannels(
  players: readonly { qualificationChannels: string }[],
): Record<PpmQualificationChannel, number> {
  const counts: Record<PpmQualificationChannel, number> = {
    stat_edge: 0,
    near_threshold_z: 0,
    low_leg_high_z: 0,
    high_persistent_profit: 0,
    ev_hunter: 0,
    gslive_flagged_overlap: 0,
    syndicate_linked_peer: 0,
  };
  for (const player of players) {
    const seen = new Set(parsePpmQualificationChannels(player.qualificationChannels));
    for (const tag of seen) {
      if (isPpmQualificationChannel(tag)) counts[tag] += 1;
    }
  }
  return counts;
}

export interface PpmPlayerScoreRow {
  playerId: string;
  agent: string;
  severity: Exclude<PlayerSeverity, 'critical'>;
  qualificationChannels: string;
  legs: number;
  tickets: number;
  distinctEvents: number;
  activeDays: number;
  wins: number;
  losses: number;
  risk: number;
  profit: number;
  profitExTopLeg: number;
  maxWin: number;
  topWinShare: number;
  roi: number;
  expectedWins: number;
  winZ: number;
  winQ: number;
  profitZ: number;
  evAlphaZ: number;
  cusumWinRatio: number;
  evSum: number;
  alphaOverEv: number;
  positiveEvLegs: number;
  positiveEvShare: number;
  avgStake: number;
  avgOdds: number;
  medianOdds: number;
  parlayShare: number;
  longestWinStreak: number;
  currentWinStreak: number;
  firstBetAt: string;
  lastBetAt: string;
  topEventId: string;
  topSport: string;
  topLeague: string;
  topMarketId: string;
  topMarketKind: string;
  topMarket: string;
  gsliveSeverity: string;
  gsliveProfit: number;
  combinedProfit: number;
  primaryProfile?: string;
  allProfiles?: string;
  profileSwitched?: boolean;
  maxDelaySec?: number;
  ipCount?: number;
  userGroups?: string;
  sameAgentPeers: string;
  localBotSigns?: string;
  localBotPoints?: number;
  flags: string;
}

export interface PpmLegEvidenceRow {
  playerId: string;
  agent: string;
  legId: string;
  betGroup: string;
  ticket: string;
  eventId: string;
  sport: string;
  league: string;
  matchup: string;
  eventDetails: string;
  type: string;
  marketId: string;
  marketKind: string;
  market: string;
  period: string;
  side: string;
  figure: string;
  risk: number;
  decimalOdds: number;
  toWin: number;
  result: number;
  ev: number;
  won: number;
  expectedWinProb: number;
  winZContribution: number;
  betTimeIso: string;
  gradeTimeIso: string;
  state: string;
  acceptType: string;
}

export interface PpmOddsBucketRow {
  playerId: string;
  bucket: string;
  legs: number;
  wins: number;
  risk: number;
  profit: number;
  roi: number;
  expectedWins: number;
  winZ: number;
  evSum: number;
}

export interface PpmMarketEvRow {
  sport: string;
  league: string;
  marketId: string;
  marketKind: string;
  market: string;
  legs: number;
  wins: number;
  losses: number;
  risk: number;
  playerProfit: number;
  roi: number;
  evSum: number;
  positiveEvLegs: number;
  positiveEvShare: number;
  avgOdds: number;
}

export interface PpmEventEvRow {
  eventId: string;
  sport: string;
  league: string;
  matchup: string;
  topMarketId: string;
  topMarketKind: string;
  topMarket: string;
  legs: number;
  players: number;
  wins: number;
  losses: number;
  risk: number;
  playerProfit: number;
  roi: number;
  evSum: number;
  positiveEvLegs: number;
  positiveEvShare: number;
}

export interface PpmIssueRow {
  severity: 'high' | 'medium' | 'low';
  code: string;
  legId: string;
  betGroup: string;
  ticket: string;
  playerId: string;
  eventId: string;
  sport: string;
  league: string;
  marketId: string;
  marketKind: string;
  market: string;
  risk: number;
  toWin: number;
  result: number;
  ev: number;
  message: string;
}

export interface PpmCoBetLinkRow {
  sharpPlayerId: string;
  sharpSeverity: string;
  sharpAgent: string;
  peerPlayerId: string;
  peerIsSharp: boolean;
  peerSeverity: string;
  peerAgent: string;
  peerLegs: number;
  peerProfit: number;
  peerEvSum: number;
  matchingPlays: number;
  distinctEvents: number;
  syncWithin60s: number;
  syncWithin300s: number;
  peerBeforeCount: number;
  peerAfterCount: number;
  sameSecondCount: number;
  medianDeltaSec: number | null;
  minAbsDeltaSec: number | null;
  timingRole: 'peer_before_leader' | 'peer_after_follower' | 'simultaneous' | 'mixed' | 'ip_only';
  sameAgent: boolean;
  sameHandleStem: boolean;
  sharedUserGroups: string;
  dedicatedSharedIps: string;
  relaySharedIps: string;
  sharpIpCount: number;
  peerIpCount: number;
  ipCrossRefStatus:
    'dedicated_ip_match' | 'relay_ip_match' | 'both_have_ips_no_overlap' | 'missing_ip_data';
  confidenceScore: number;
  samePriceCount: number;
  worseForFollowerCount: number;
  betterForFollowerCount: number;
  sharedWinRate: number;
  sharedCombinedRisk: number;
  sharedCombinedProfit: number;
  bothPositiveEvCount: number;
  mechanism:
    | 'same_price_collar_split'
    | 'line_moving_steam'
    | 'dedicated_ip_cluster'
    | 'delayed_copycat'
    | 'mixed_overlap';
  signals: string;
  sampleMatches: string;
}

export interface PpmCoBetPlayRow {
  pairKey: string;
  sharpPlayerId: string;
  peerPlayerId: string;
  eventId: string;
  sport: string;
  league: string;
  marketId: string;
  marketKind: string;
  market: string;
  eventDetails: string;
  leaderId: string;
  leaderAgent: string;
  leaderBetTimeIso: string;
  leaderOdds: number;
  leaderRisk: number;
  leaderResult: number;
  leaderEv: number;
  leaderState: string;
  followerId: string;
  followerAgent: string;
  followerBetTimeIso: string;
  followerOdds: number;
  followerRisk: number;
  followerResult: number;
  followerEv: number;
  followerState: string;
  deltaSec: number;
  oddsMove: number;
  priceImpact: 'same_price' | 'worse_for_follower' | 'better_for_follower';
  sameAgent: boolean;
  sharedIp: string;
}

export interface PpmCoBetChainRow {
  chainId: string;
  label: string;
  membersOrdered: string;
  memberCount: number;
  sharpCount: number;
  shadowCount: number;
  agents: string;
  dedicatedIps: string;
  relayIps: string;
  sharedGroups: string;
  totalEdgeMatches: number;
  tightSync60s: number;
  samePriceShare: number;
  combinedRisk: number;
  combinedProfit: number;
  firingSummary: string;
}

export interface PpmCoBetSummary {
  totalLinks: number;
  sharpsWithCoBetOrIpLinks: number;
  sharpsWithIpCoverage: number;
  peerBeforeLeaders: number;
  peerAfterFollowers: number;
  simultaneousPairs: number;
  dedicatedIpMatches: number;
  relayIpMatches: number;
  tightSync60sPairs: number;
  chainsCount: number;
  promotedShadowPeers: number;
  evidencePlays: number;
}

export interface PpmSummary {
  files: number;
  legs: number;
  tickets: number;
  events: number;
  players: number;
  gsliveOverlapPlayers: number;
  gsliveFlaggedOverlap?: number;
  risk: number;
  playerProfit: number;
  positiveEvLegs: number;
  positiveEvSum: number;
  sharpCandidates: number;
  dossierCount: number;
  issues: number;
  coBetLinks?: number;
  dedicatedIpLinks?: number;
  enriched50ColLegs?: number;
  canceledLegs?: number;
  rejectedLegs?: number;
  reversedCreditLegs?: number;
  cashoutLegs?: number;
  uncorrelatedOddsLegs?: number;
  sourceMode?: PpmSourceMode;
  bundlesLoaded?: number;
  betLogTicketsLoaded?: number;
  eventLogTicketsLoaded?: number;
  droppedBetRows?: number;
  reportErrors?: Record<string, string>;
  collectorVersion?: string;
  localBotCandidates?: number;
  officialReport?: PpmOfficialReportSnapshot | null;
}

export interface PpmReport {
  summary: PpmSummary;
  players: PpmPlayerScoreRow[];
  sharpPlayers: PpmPlayerScoreRow[];
  dossierLegs: PpmLegEvidenceRow[];
  oddsBuckets: PpmOddsBucketRow[];
  markets: PpmMarketEvRow[];
  events: PpmEventEvRow[];
  issues: PpmIssueRow[];
  coBetLinks?: PpmCoBetLinkRow[];
  coBetEvidence?: PpmCoBetPlayRow[];
  coBetChains?: PpmCoBetChainRow[];
  coBetSummary?: PpmCoBetSummary;
  localBotSignals?: LocalBotDetectorPlayerResult[];
  officialReport?: PpmOfficialReportSnapshot | null;
  bundleTelemetry?: PpmBundleTelemetry | null;
}

const BUCKET_ORDER = ['<=1.5', '1.5-2', '2-3', '3-5', '>5'] as const;

function oddsBucketOf(odds: number): string {
  if (odds <= 1.5) return '<=1.5';
  if (odds <= 2) return '1.5-2';
  if (odds <= 3) return '2-3';
  if (odds <= 5) return '3-5';
  return '>5';
}

function isoOf(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  return new Date(seconds * 1000).toISOString();
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function cleanPlayer(raw: string): string {
  return raw.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function parseMoney(raw: string): number {
  if (!raw) return Number.NaN;
  const cleaned =
    raw.includes('$') || raw.includes(',') || /\s/.test(raw) ? raw.replace(/[$,\s]/g, '') : raw;
  if (!cleaned) return Number.NaN;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function americanToDecimal(raw: string): number {
  const cleaned = raw.replace(/[+,$\s]/g, '');
  if (!cleaned) return Number.NaN;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n === 0) return Number.NaN;
  if (n > 0) return 1 + n / 100;
  return 1 + 100 / Math.abs(n);
}

function parsePpmTimestamp(raw: string): number | null {
  if (!raw) return null;
  const t = raw.trim();
  if (
    t.length === 19 &&
    t[2] === ':' &&
    t[5] === ':' &&
    t[8] === ' ' &&
    t[11] === '/' &&
    t[14] === '/'
  ) {
    const hh = Number(t.slice(0, 2));
    const mm = Number(t.slice(3, 5));
    const ss = Number(t.slice(6, 8));
    const mo = Number(t.slice(9, 11));
    const dd = Number(t.slice(12, 14));
    const yyyy = Number(t.slice(15, 19));
    if (
      Number.isInteger(hh) &&
      Number.isInteger(mm) &&
      Number.isInteger(ss) &&
      Number.isInteger(mo) &&
      Number.isInteger(dd) &&
      Number.isInteger(yyyy)
    ) {
      return Date.UTC(yyyy, mo - 1, dd, hh, mm, ss) / 1000;
    }
  }
  const match = t.match(/^(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const [, hh, mm, ss, mo, dd, yyyy] = match;
  return (
    Date.UTC(Number(yyyy), Number(mo) - 1, Number(dd), Number(hh), Number(mm), Number(ss)) / 1000
  );
}

function splitSportLeague(raw: string): { sport: string; league: string } {
  const idx = raw.indexOf('/');
  if (idx < 0) {
    const val = raw.trim().toUpperCase() || 'UNKNOWN';
    return { sport: canonicalSportOf(val), league: val };
  }
  return {
    sport: canonicalSportOf(raw.slice(0, idx).trim() || 'UNKNOWN'),
    league:
      raw
        .slice(idx + 1)
        .trim()
        .toUpperCase() || 'UNKNOWN',
  };
}

function matchupOf(eventDetails: string): string {
  const idx = eventDetails.indexOf(' - ');
  return (idx > 0 ? eventDetails.slice(0, idx) : eventDetails).trim() || 'UNKNOWN';
}

export function parsePpmCsvText(text: string): PpmLeg[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0] ?? '');
  const colIndex = new Map(headers.map((name, i) => [name.trim(), i]));
  const hasExtendedCols =
    colIndex.has('Uncorrelated Odds') ||
    colIndex.has('IP Address') ||
    colIndex.has('User Group Id') ||
    colIndex.has('Delay');
  const colIdx = (name: string): number => colIndex.get(name) ?? -1;
  const iId = colIdx('Id');
  const iSportLeague = colIdx('Sport / League');
  const iRisk = colIdx('Risk');
  const iToWin = colIdx('To Win');
  const iBetPrice = colIdx('Bet price');
  const iUncorr = colIdx('Uncorrelated Odds');
  const iDelay = colIdx('Delay');
  const iPremium = colIdx('Premium');
  const iOpenSpots = colIdx('Open Spots');
  const iBetGroup = colIdx('Bet Group');
  const iTicket = colIdx('Ticket');
  const iPartner = colIdx('Partner');
  const iPlayer = colIdx('Player');
  const iAgent = colIdx('Agent');
  const iProfile = colIdx('Profile');
  const iEventId = colIdx('Event Id');
  const iEventDetails = colIdx('Event Details');
  const iType = colIdx('Type');
  const iMarket = colIdx('Market');
  const iMarketId = colIdx('Market Id');
  const iPeriod = colIdx('Period');
  const iSide = colIdx('Side');
  const iFigure = colIdx('Figure');
  const iResult = colIdx('Result');
  const iEv = colIdx('EV');
  const iBetTime = colIdx('Bet Time');
  const iGradeTime = colIdx('Grade Time');
  const iState = colIdx('State');
  const iAcceptType = colIdx('Accept Type');
  const iIpAddress = colIdx('IP Address');
  const iUserGroupId = colIdx('User Group Id');
  const iFreeBet = colIdx('Free bet');
  const iWagerTypeCat = colIdx('Wager Type Category');
  const iPropFigure = colIdx('Prop figure');
  const iContestant = colIdx('Contestant');
  const iFeaturedBetId = colIdx('Featured Bet Id');
  const iFeaturedBetPrice = colIdx('Featured Bet Price');
  const iAdminUser = colIdx('Admin User');
  const iDisclaimer = colIdx('Disclaimer');
  const iTeaserName = colIdx('Teaser Name');
  const iIfBet = colIdx('If bet');
  const cell = (cols: readonly string[], idx: number): string =>
    idx >= 0 ? (cols[idx] ?? '').trim() : '';

  const legs: PpmLeg[] = [];

  for (let i = 1; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    const cols = rawLine.includes('"') ? parseCsvLine(rawLine) : rawLine.split(',');
    const id = cell(cols, iId);
    if (!id) continue;
    const { sport, league } = splitSportLeague(cell(cols, iSportLeague));
    const risk = parseMoney(cell(cols, iRisk));
    const toWin = parseMoney(cell(cols, iToWin));
    const oddsFromPrice = americanToDecimal(cell(cols, iBetPrice));
    const decimalOdds =
      Number.isFinite(oddsFromPrice) && oddsFromPrice > 1
        ? oddsFromPrice
        : risk > 0 && toWin > 0
          ? 1 + toWin / risk
          : Number.NaN;
    const uncorrRaw = cell(cols, iUncorr);
    const uncorrelatedOdds = uncorrRaw ? americanToDecimal(uncorrRaw) : Number.NaN;
    const delayParsed = parseMoney(cell(cols, iDelay));
    const premiumParsed = parseMoney(cell(cols, iPremium));
    const openSpotsParsed = parseMoney(cell(cols, iOpenSpots));

    legs.push({
      id,
      betGroup: cell(cols, iBetGroup),
      ticket: cell(cols, iTicket),
      partner: cell(cols, iPartner),
      playerId: cleanPlayer(cell(cols, iPlayer)),
      agent: cell(cols, iAgent),
      profile: cell(cols, iProfile),
      eventId: cell(cols, iEventId),
      sport,
      league,
      eventDetails: cell(cols, iEventDetails),
      type: cell(cols, iType).toLowerCase(),
      market: cell(cols, iMarket).toUpperCase() || 'UNKNOWN',
      marketId: cell(cols, iMarketId) || 'UNKNOWN',
      period: cell(cols, iPeriod),
      side: cell(cols, iSide),
      figure: cell(cols, iFigure),
      risk,
      toWin,
      result: parseMoney(cell(cols, iResult)),
      ev: parseMoney(cell(cols, iEv)),
      decimalOdds,
      betTime: parsePpmTimestamp(cell(cols, iBetTime)),
      gradeTime: parsePpmTimestamp(cell(cols, iGradeTime)),
      state: cell(cols, iState).toLowerCase(),
      acceptType: cell(cols, iAcceptType),
      uncorrelatedOdds:
        Number.isFinite(uncorrelatedOdds) && uncorrelatedOdds > 1 ? uncorrelatedOdds : undefined,
      ipAddress: cell(cols, iIpAddress) || undefined,
      userGroupId: cell(cols, iUserGroupId) || undefined,
      delay: Number.isFinite(delayParsed) ? delayParsed : undefined,
      premium: Number.isFinite(premiumParsed) ? premiumParsed : undefined,
      freeBet: cell(cols, iFreeBet) || undefined,
      wagerTypeCategory: cell(cols, iWagerTypeCat) || undefined,
      propFigure: cell(cols, iPropFigure) || undefined,
      contestant: cell(cols, iContestant) || undefined,
      featuredBetId: cell(cols, iFeaturedBetId) || undefined,
      featuredBetPrice: cell(cols, iFeaturedBetPrice) || undefined,
      adminUser: cell(cols, iAdminUser) || undefined,
      disclaimer: cell(cols, iDisclaimer) || undefined,
      teaserName: cell(cols, iTeaserName) || undefined,
      ifBet: cell(cols, iIfBet) || undefined,
      openSpots: Number.isFinite(openSpotsParsed) ? openSpotsParsed : undefined,
      enriched50Col: hasExtendedCols,
    });
  }
  return legs;
}

function parseRatioPair(raw: string): number {
  const first = raw.split(',')[0]?.trim() ?? '';
  const n = Number(first);
  return Number.isFinite(n) ? n : 0;
}

function mergePpmLeg(base: PpmLeg, next: PpmLeg, preferNextCore = false): PpmLeg {
  const enrich = Boolean(next.enriched50Col);
  const core = preferNextCore
    ? {
        betGroup: next.betGroup || base.betGroup,
        ticket: next.ticket || base.ticket,
        partner: next.partner || base.partner,
        playerId: next.playerId || base.playerId,
        agent: next.agent || base.agent,
        profile: next.profile || base.profile,
        eventId: next.eventId || base.eventId,
        sport: next.sport || base.sport,
        league: next.league || base.league,
        eventDetails: next.eventDetails || base.eventDetails,
        type: next.type || base.type,
        market: next.market !== 'UNKNOWN' ? next.market : base.market,
        marketId: next.marketId !== 'UNKNOWN' ? next.marketId : base.marketId,
        period: next.period || base.period,
        side: next.side || base.side,
        figure: next.figure || base.figure,
        risk: next.risk,
        toWin: next.toWin,
        result: next.result,
        ev: next.ev,
        decimalOdds: next.decimalOdds > 1 ? next.decimalOdds : base.decimalOdds,
        betTime: next.betTime ?? base.betTime,
        gradeTime: next.gradeTime ?? base.gradeTime,
        state: next.state || base.state,
        acceptType: next.acceptType || base.acceptType,
      }
    : {
        betGroup: base.betGroup,
        ticket: base.ticket,
        partner: base.partner,
        playerId: base.playerId,
        agent: base.agent,
        profile: base.profile,
        eventId: base.eventId,
        sport: base.sport,
        league: base.league,
        eventDetails: base.eventDetails,
        type: base.type,
        market: base.market,
        marketId: base.marketId,
        period: base.period,
        side: base.side,
        figure: base.figure,
        risk: base.risk,
        toWin: base.toWin,
        result: base.result,
        ev: base.ev,
        decimalOdds: base.decimalOdds,
        betTime: base.betTime,
        gradeTime: base.gradeTime,
        state: base.state,
        acceptType: base.acceptType,
      };
  return {
    id: base.id,
    ...core,
    uncorrelatedOdds:
      enrich && next.uncorrelatedOdds !== undefined ? next.uncorrelatedOdds : base.uncorrelatedOdds,
    ipAddress: enrich && next.ipAddress ? next.ipAddress : base.ipAddress,
    userGroupId: enrich && next.userGroupId ? next.userGroupId : base.userGroupId,
    delay: enrich && next.delay !== undefined ? next.delay : base.delay,
    premium: enrich && next.premium !== undefined ? next.premium : base.premium,
    freeBet: enrich && next.freeBet ? next.freeBet : base.freeBet,
    wagerTypeCategory:
      enrich && next.wagerTypeCategory ? next.wagerTypeCategory : base.wagerTypeCategory,
    propFigure: enrich && next.propFigure ? next.propFigure : base.propFigure,
    contestant: enrich && next.contestant ? next.contestant : base.contestant,
    featuredBetId: enrich && next.featuredBetId ? next.featuredBetId : base.featuredBetId,
    featuredBetPrice:
      enrich && next.featuredBetPrice ? next.featuredBetPrice : base.featuredBetPrice,
    adminUser: enrich && next.adminUser ? next.adminUser : base.adminUser,
    disclaimer: enrich && next.disclaimer ? next.disclaimer : base.disclaimer,
    teaserName: enrich && next.teaserName ? next.teaserName : base.teaserName,
    ifBet: enrich && next.ifBet ? next.ifBet : base.ifBet,
    openSpots: enrich && next.openSpots !== undefined ? next.openSpots : base.openSpots,
    isReversedCredit: next.isReversedCredit ? true : base.isReversedCredit,
    timeUntilScore:
      next.timeUntilScore !== undefined && next.timeUntilScore !== null
        ? next.timeUntilScore
        : base.timeUntilScore,
    enriched50Col: enrich ? true : base.enriched50Col,
  };
}

function parseOfficialReports(
  playersCsv: string | null,
  eventsCsv: string | null,
  summaryCsv: string | null,
  openBetsCsv: string | null,
): PpmOfficialReportSnapshot | null {
  if (!playersCsv && !eventsCsv && !summaryCsv && !openBetsCsv) return null;
  let playersCount = 0;
  let houseProfit = 0;
  let bet = 0;
  let toWin = 0;
  let wagerCount = 0;
  if (playersCsv) {
    const lines = playersCsv.split(/\r?\n/).filter((l) => l.trim() !== '');
    const seenPlayers = new Set<string>();
    for (let i = 1; i < lines.length; i += 1) {
      const cols = parseCsvLine(lines[i] ?? '');
      const player = (cols[0] ?? '').trim();
      if (!player) continue;
      seenPlayers.add(player);
      const p = parseMoney(cols[1] ?? '');
      const b = parseMoney(cols[2] ?? '');
      const w = parseMoney(cols[4] ?? '');
      const tw = parseMoney(cols[5] ?? '');
      if (Number.isFinite(p)) houseProfit += p;
      if (Number.isFinite(b)) bet += b;
      if (Number.isFinite(w)) wagerCount += w;
      if (Number.isFinite(tw)) toWin += tw;
    }
    playersCount = seenPlayers.size;
  }
  let eventsCount = 0;
  if (eventsCsv) {
    const lines = eventsCsv.split(/\r?\n/).filter((l) => l.trim() !== '');
    const seenEvents = new Set<string>();
    for (let i = 1; i < lines.length; i += 1) {
      const cols = parseCsvLine(lines[i] ?? '');
      const grp = (cols[0] ?? '').trim();
      const parts = grp
        .split('->')
        .map((s) => s.trim())
        .filter(Boolean);
      const last = parts[parts.length - 1] ?? '';
      if (parts.length >= 4 && /^\d+$/.test(last)) seenEvents.add(last);
    }
    eventsCount = seenEvents.size;
  }
  let summarySportsCount = 0;
  if (summaryCsv) {
    const lines = summaryCsv.split(/\r?\n/).filter((l) => l.trim() !== '');
    for (let i = 1; i < lines.length; i += 1) {
      const cols = parseCsvLine(lines[i] ?? '');
      const grp = (cols[0] ?? '').trim();
      const parts = grp
        .split('->')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 1) summarySportsCount += 1;
    }
  }
  let openBetRisk = 0;
  let openBetToWin = 0;
  let openBetWagers = 0;
  let openBetEvPct = 0;
  let openBetLifetimeEvPct = 0;
  const openBetGroups: PpmOpenBetRow[] = [];
  if (openBetsCsv) {
    const lines = openBetsCsv.split(/\r?\n/).filter((l) => l.trim() !== '');
    for (let i = 1; i < lines.length; i += 1) {
      const cols = parseCsvLine(lines[i] ?? '');
      const grp = (cols[0] ?? '').trim();
      const parts = grp
        .split('->')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 1) {
        const b = parseMoney(cols[2] ?? '') || 0;
        const wc = parseMoney(cols[3] ?? '') || 0;
        const tw = parseMoney(cols[4] ?? '') || 0;
        const evPct = parseRatioPair(cols[6] ?? '');
        const lifeEvPct = parseRatioPair(cols[7] ?? '');
        openBetRisk += b;
        openBetWagers += wc;
        openBetToWin += tw;
        openBetEvPct = evPct;
        openBetLifetimeEvPct = lifeEvPct;
      } else if (parts.length === 3) {
        openBetGroups.push({
          group: parts.join(' / '),
          bet: round(parseMoney(cols[2] ?? '') || 0, 2),
          wagerCount: Math.round(parseMoney(cols[3] ?? '') || 0),
          toWin: round(parseMoney(cols[4] ?? '') || 0, 2),
          evPct: round(parseRatioPair(cols[6] ?? ''), 4),
          lifetimeEvPct: round(parseRatioPair(cols[7] ?? ''), 4),
        });
      }
    }
    openBetGroups.sort((a, b) => b.bet - a.bet || b.toWin - a.toWin);
  }
  return {
    playersCount,
    eventsCount,
    summarySportsCount,
    houseProfit: round(houseProfit, 2),
    bet: round(bet, 2),
    toWin: round(toWin, 2),
    wagerCount: Math.round(wagerCount),
    holdPct: round(safeDivide(houseProfit, bet), 6),
    openBetRisk: round(openBetRisk, 2),
    openBetToWin: round(openBetToWin, 2),
    openBetWagers: Math.round(openBetWagers),
    openBetEvPct: round(openBetEvPct, 4),
    openBetLifetimeEvPct: round(openBetLifetimeEvPct, 4),
    openBetGroups: openBetGroups.slice(0, 15),
  };
}

// Collector only emits `gsbuilder-audit-bundle-*` (and legacy `ppm-audit-bundle-*`);
// filter out speculative `gsbuilder-player-deep-` which no collector writes.
const GSBUILDER_BUNDLE_PREFIXES: readonly string[] = [
  gsbuilderAdapter.spec.bundlePrefix,
  ...gsbuilderAdapter.spec.legacyBundlePrefixes.filter((p) => p.endsWith('audit-bundle-')),
];

const GSBUILDER_BUNDLE_FILE_RE = buildPrefixBundleRegex(GSBUILDER_BUNDLE_PREFIXES);

export function isGsBuilderBundleFile(fileName: string): boolean {
  return GSBUILDER_BUNDLE_FILE_RE.test(fileName);
}

const KNOWN_PPM_STATES = new Set<string>([
  'win',
  'lose',
  'push',
  'cancel',
  'reject',
  'cashout',
  'pending',
  'processing',
] satisfies readonly PpmLegState[]);

function assertGsBuilderBundlePayload(
  bundleRec: Record<string, unknown>,
  fileLabel = 'bundle',
): void {
  const src = isPlainRecord(bundleRec.source) ? bundleRec.source : null;
  const rawDomain =
    typeof bundleRec.domain === 'string' && bundleRec.domain.trim()
      ? bundleRec.domain.trim()
      : src && typeof src.domain === 'string' && src.domain.trim()
        ? src.domain.trim()
        : null;
  const rawFlavor =
    typeof bundleRec.flavor === 'string' && bundleRec.flavor.trim()
      ? bundleRec.flavor.trim()
      : src && typeof src.flavor === 'string' && src.flavor.trim()
        ? src.flavor.trim()
        : null;
  const normDomain = rawDomain ? rawDomain.toLowerCase() : null;
  const normFlavor = rawFlavor ? rawFlavor.toLowerCase() : null;
  if (normDomain && normDomain !== 'gsbuilder') {
    const dest =
      normDomain.includes('fantasy') || normDomain.includes('f402')
        ? 'AUDIT_FANTASY402_DIR / data/fantasy402'
        : 'AUDIT_GSLIVE_DIR / data/gslive';
    throw new Error(
      `Misplaced bundle "${fileLabel}" tagged domain="${rawDomain}" inside gsBuilder/PPM intake; move it to ${dest}.`,
    );
  }
  if (normFlavor === 'live' && normDomain !== 'gsbuilder') {
    throw new Error(
      `Misplaced bundle "${fileLabel}" tagged flavor="${rawFlavor}" inside gsBuilder/PPM intake; move it to AUDIT_GSLIVE_DIR / data/gslive.`,
    );
  }
}

function extractBundleLogMap<T extends Record<string, unknown>>(
  payload: unknown,
): Record<string, T[]> {
  if (!isPlainRecord(payload)) return {};
  const result: Record<string, T[]> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (Array.isArray(value)) {
      const entries = value.filter(isPlainRecord) as T[];
      if (entries.length > 0) result[key] = entries;
    } else if (isPlainRecord(value) && Array.isArray(value.r)) {
      const entries = value.r.filter(isPlainRecord) as T[];
      if (entries.length > 0) result[key] = entries;
    }
  }
  return result;
}

function extractBundleReportErrors(payload: unknown): Record<string, string> {
  if (!isPlainRecord(payload)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === 'string' && v.trim() !== '') out[k] = v;
  }
  return out;
}

function extractBundleSource(bundleRec: Record<string, unknown>): CollectorSource | null {
  const record = isPlainRecord(bundleRec.source) ? bundleRec.source : null;
  const source: CollectorSource = {};
  if (record && typeof record.collectorVersion === 'string') {
    source.collectorVersion = record.collectorVersion;
  }
  const rawFlavor =
    record && typeof record.flavor === 'string'
      ? record.flavor
      : typeof bundleRec.flavor === 'string'
        ? bundleRec.flavor
        : undefined;
  if (rawFlavor !== undefined) source.flavor = rawFlavor;
  if (record && typeof record.origin === 'string') source.origin = record.origin;
  const rawDomain =
    record && typeof record.domain === 'string'
      ? record.domain.trim().toLowerCase()
      : typeof bundleRec.domain === 'string'
        ? bundleRec.domain.trim().toLowerCase()
        : undefined;
  if (rawDomain === 'gsbuilder' || rawDomain === 'gslive' || rawDomain === 'fantasy402') {
    source.domain = rawDomain;
  } else if (rawFlavor?.trim().toLowerCase() === 'prematch') {
    source.domain = 'gsbuilder';
  }
  if (record && record.partnerId !== undefined && Number.isFinite(Number(record.partnerId))) {
    source.partnerId = Number(record.partnerId);
  }
  if (record && record.fromUnix !== undefined && Number.isFinite(Number(record.fromUnix))) {
    source.fromUnix = Number(record.fromUnix);
  }
  if (record && record.toUnix !== undefined && Number.isFinite(Number(record.toUnix))) {
    source.toUnix = Number(record.toUnix);
  }
  if (record && typeof record.from === 'string') source.from = record.from;
  if (record && typeof record.to === 'string') source.to = record.to;
  if (record && typeof record.dateFilterBy === 'string') source.dateFilterBy = record.dateFilterBy;
  if (record && isPlainRecord(record.basisCounts)) {
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(record.basisCounts)) {
      if (Number.isFinite(Number(v))) counts[k] = Number(v);
    }
    source.basisCounts = counts;
  }
  if (record && record.chunks !== undefined && Number.isFinite(Number(record.chunks))) {
    source.chunks = Number(record.chunks);
  }
  if (record && typeof record.collectedAt === 'string') source.collectedAt = record.collectedAt;
  if (record && typeof record.agentOnlyRbac === 'boolean') {
    source.agentOnlyRbac = record.agentOnlyRbac;
  }
  return Object.keys(source).length > 0 ? source : null;
}

function extractBundleAgentSupplement(
  bundleRec: Record<string, unknown>,
): AgentSafeSupplement | null {
  const hasAny =
    bundleRec.groupSettings !== undefined ||
    bundleRec.partnerConfig !== undefined ||
    bundleRec.reportPeriods !== undefined ||
    bundleRec.vigsReport !== undefined ||
    bundleRec.vigs !== undefined;
  if (!hasAny) return null;
  const agentRaw = normalizeManagerToolsSupplement({
    groupSettings: bundleRec.groupSettings,
    partnerConfig: bundleRec.partnerConfig,
    reportPeriods: bundleRec.reportPeriods,
  });
  const vigs = normalizeVigsReport(bundleRec.vigsReport ?? bundleRec.vigs);
  const blockedEndpoints: Record<string, string> = { ...agentRaw.blockedEndpoints };
  if (vigs.blockedReason) blockedEndpoints.vigs = vigs.blockedReason;
  return {
    groupSettings: agentRaw.groupSettings,
    groupSettingSchemas: agentRaw.groupSettingSchemas,
    partnerConfig: agentRaw.partnerConfig,
    reportPeriods: agentRaw.reportPeriods,
    vigs,
    blockedEndpoints,
  };
}

function isMeaningfulBundleValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const text = coerceText(value).trim().toLowerCase();
  return text !== '' && text !== '0' && text !== 'null' && text !== 'false';
}

function unwrapBundleArray(payload: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isPlainRecord(payload)) return [];
  if (isPlainRecord(payload.r) && Array.isArray(payload.r.bets) && keys.includes('bets')) {
    return payload.r.bets;
  }
  for (const key of keys) {
    const val = payload[key];
    if (Array.isArray(val)) return val;
  }
  if (Array.isArray(payload.r)) return payload.r;
  if (isPlainRecord(payload.r)) return unwrapBundleArray(payload.r, keys);
  return [];
}

function extractBundleEventMap(payload: unknown): Map<string, EventRecord> {
  const map = new Map<string, EventRecord>();
  for (const item of unwrapBundleArray(payload, ['events'])) {
    if (!isPlainRecord(item)) continue;
    const eventId = coerceText(item.eventId ?? item.id).trim();
    if (!eventId) continue;
    map.set(eventId, {
      eventId,
      sport: typeof item.sport === 'string' ? item.sport : undefined,
      league: typeof item.league === 'string' ? item.league : undefined,
      isMajorLeague: item.isMajorLeague === true,
      team1: typeof item.team1 === 'string' ? item.team1 : undefined,
      team2: typeof item.team2 === 'string' ? item.team2 : undefined,
    });
  }
  return map;
}

function resolveBundleState(row: Record<string, unknown>, result: number): string {
  const rawState = row.state;
  if (typeof rawState === 'string') {
    const lower = rawState.trim().toLowerCase();
    if (KNOWN_PPM_STATES.has(lower)) return lower;
  }
  const parsed = parseUpstreamBetState(rawState);
  if (parsed.code === -1) return 'reject';
  if (parsed.code === 0) return 'processing';
  if (parsed.code === 1) return 'pending';
  if (parsed.code === 3) return 'cashout';
  if (parsed.code === 2) {
    const isWinRaw = coerceText(row.isWin).trim();
    if (isWinRaw === '1') return 'win';
    if (isWinRaw === '0') return 'lose';
    if (isWinRaw === '-1') return 'push';
    if (isWinRaw === '-2') return 'cancel';
    if (Number.isFinite(result)) {
      if (result > 0) return 'win';
      if (result < 0) return 'lose';
      return 'push';
    }
    return 'settled';
  }
  return coerceText(rawState).trim().toLowerCase();
}

function resolveBundleAcceptType(raw: unknown): string {
  const text = coerceText(raw).trim();
  if (text === '0') return 'Never';
  if (text === '1') return 'Accept if increase';
  if (text === '2') return 'Accept any';
  return text;
}

function resolveBundleFreeBet(rawFreeBetDetails: unknown, rawFreeBet: unknown): string | undefined {
  if (rawFreeBetDetails !== null && rawFreeBetDetails !== undefined) {
    let rec: Record<string, unknown> | null = null;
    if (isPlainRecord(rawFreeBetDetails)) {
      rec = rawFreeBetDetails;
    } else if (typeof rawFreeBetDetails === 'string' && rawFreeBetDetails.trim()) {
      try {
        const parsed: unknown = JSON.parse(rawFreeBetDetails);
        if (isPlainRecord(parsed)) rec = parsed;
      } catch {
        rec = null;
      }
    }
    if (rec) {
      const label = coerceText(rec.freeBetName || rec.freeBetDisplayName || rec.freeBetId).trim();
      if (label) return label;
    }
  }
  const direct = coerceText(rawFreeBet).trim();
  return direct || undefined;
}

function parseOfficialReportsFromBundle(payload: unknown): PpmOfficialReportSnapshot | null {
  if (!isPlainRecord(payload)) return null;
  const users = unwrapBundleArray(payload.users, ['users', 'rows']);
  const events = unwrapBundleArray(payload.events, ['events', 'rows']);
  const summary = unwrapBundleArray(payload.summary, ['summary', 'rows']);
  const openBets = unwrapBundleArray(payload.openBets, ['openBets', 'rows']);
  if (users.length === 0 && events.length === 0 && summary.length === 0 && openBets.length === 0) {
    return null;
  }

  let houseProfit = 0;
  let bet = 0;
  let toWin = 0;
  let wagerCount = 0;
  const seenPlayers = new Set<string>();
  for (const row of users) {
    if (!isPlainRecord(row)) continue;
    const pid = coerceText(row.partnerUserId ?? row.userId ?? row.player).trim();
    if (pid) seenPlayers.add(pid);
    const p = toNumber(row.houseProfit ?? row.profit);
    const b = toNumber(row.bet ?? row.risk);
    const w = toNumber(row.wagerCount ?? row.wagers);
    const tw = toNumber(row.toWin);
    if (Number.isFinite(p)) houseProfit += p;
    if (Number.isFinite(b)) bet += b;
    if (Number.isFinite(w)) wagerCount += w;
    if (Number.isFinite(tw)) toWin += tw;
  }

  const seenEvents = new Set<string>();
  for (const row of events) {
    if (!isPlainRecord(row)) continue;
    const eid = coerceText(row.eventId ?? row.id).trim();
    if (eid) seenEvents.add(eid);
  }

  const seenSports = new Set<string>();
  for (const row of summary) {
    if (!isPlainRecord(row)) continue;
    const sport = coerceText(row.sport).trim().toUpperCase();
    if (sport) seenSports.add(sport);
  }

  let openBetRisk = 0;
  let openBetToWin = 0;
  let openBetWagers = 0;
  let openBetEvPct = 0;
  let openBetLifetimeEvPct = 0;
  const openBetGroups: PpmOpenBetRow[] = [];
  for (const row of openBets) {
    if (!isPlainRecord(row)) continue;
    const b = toNumber(row.bet ?? row.risk);
    const tw = toNumber(row.toWin);
    const wc = toNumber(row.wagerCount ?? row.wagers);
    const evPct = toNumber(row.evPct ?? row.ev);
    const lifeEvPct = toNumber(row.lifetimeEvPct ?? row.lifetimeEv);
    if (Number.isFinite(b)) openBetRisk += b;
    if (Number.isFinite(tw)) openBetToWin += tw;
    if (Number.isFinite(wc)) openBetWagers += wc;
    if (Number.isFinite(evPct)) openBetEvPct = evPct;
    if (Number.isFinite(lifeEvPct)) openBetLifetimeEvPct = lifeEvPct;
    const grp = coerceText(row.group ?? row.groupName ?? row.sport).trim();
    if (grp) {
      openBetGroups.push({
        group: grp,
        bet: round(Number.isFinite(b) ? b : 0, 2),
        wagerCount: Math.round(Number.isFinite(wc) ? wc : 0),
        toWin: round(Number.isFinite(tw) ? tw : 0, 2),
        evPct: round(Number.isFinite(evPct) ? evPct : 0, 4),
        lifetimeEvPct: round(Number.isFinite(lifeEvPct) ? lifeEvPct : 0, 4),
      });
    }
  }
  openBetGroups.sort((a, b) => b.bet - a.bet || b.toWin - a.toWin);

  return {
    playersCount: seenPlayers.size,
    eventsCount: seenEvents.size,
    summarySportsCount: seenSports.size,
    houseProfit: round(houseProfit, 2),
    bet: round(bet, 2),
    toWin: round(toWin, 2),
    wagerCount: Math.round(wagerCount),
    holdPct: round(safeDivide(houseProfit, bet), 6),
    openBetRisk: round(openBetRisk, 2),
    openBetToWin: round(openBetToWin, 2),
    openBetWagers: Math.round(openBetWagers),
    openBetEvPct: round(openBetEvPct, 4),
    openBetLifetimeEvPct: round(openBetLifetimeEvPct, 4),
    openBetGroups: openBetGroups.slice(0, 15),
  };
}

/**
 * Parses a gsBuilder JSON collector bundle (`gsbuilder-audit-bundle-*.json`,
 * legacy `ppm-audit-bundle-*.json`) into `PpmLeg[]`,
 * optional `ReportingMetadata`, and optional `PpmOfficialReportSnapshot`.
 *
 * Explicitly ignores `warehouseLines` and `fixedOddsParlays` (out of scope for PR 1).
 */
export function parsePpmBundlePayload(
  payload: unknown,
  fallbackTemplates?: Record<string, MarketTemplate>,
  fileLabel?: string,
): ParsePpmBundleResult {
  const bundleRec = isPlainRecord(payload) ? payload : null;
  if (bundleRec) {
    assertGsBuilderBundlePayload(bundleRec, fileLabel);
  }
  const rawMetadata =
    bundleRec && isPlainRecord(bundleRec.metadata)
      ? (bundleRec.metadata as ReportingMetadata)
      : null;
  const mergedTemplates: Record<string, MarketTemplate> = {
    ...fallbackTemplates,
    ...rawMetadata?.marketTemplatesById,
  };
  const mergedMetadata: ReportingMetadata = {
    ...rawMetadata,
    marketTemplatesById: mergedTemplates,
  };
  const eventMap = bundleRec
    ? extractBundleEventMap(bundleRec.events)
    : new Map<string, EventRecord>();
  const context = buildMarketContext(mergedMetadata, eventMap);
  const rawBets = unwrapBundleArray(payload, ['bets']);
  const legs: PpmLeg[] = [];
  let droppedBetRows = 0;

  for (const item of rawBets) {
    if (!isPlainRecord(item)) {
      droppedBetRows += 1;
      continue;
    }
    const id = coerceText(item.id).trim();
    if (!id) {
      droppedBetRows += 1;
      continue;
    }

    const rawBet = item as unknown as RawBet;
    const details = parseBetDetails(rawBet);
    const eventId = coerceText(item.eID ?? item.eventId).trim();
    const eventRec = eventId ? eventMap.get(eventId) : undefined;

    const explicitSport = coerceText(item.sport).trim();
    const ctxSport = context.sportName(rawBet);
    const sport = canonicalSportOf(
      eventRec?.sport || explicitSport || (ctxSport === 'SPORT_UNKNOWN' ? 'UNKNOWN' : ctxSport),
    );

    const explicitLeague = coerceText(item.league).trim();
    const ctxLeague = context.leagueName(rawBet);
    const league = (
      eventRec?.league ||
      explicitLeague ||
      (ctxLeague === 'LEAGUE_UNKNOWN' ? 'UNKNOWN' : ctxLeague)
    ).toUpperCase();

    const explicitEventDetails = coerceText(item.eventDetails).trim();
    let eventDetails = explicitEventDetails;
    if (!eventDetails) {
      const team1 = coerceText(item.team1 ?? eventRec?.team1).trim();
      const team2 = coerceText(item.team2 ?? eventRec?.team2).trim();
      const matchup = team1 && team2 ? `${team1} vs ${team2}` : team1 || team2;
      const desc = coerceText(details.raw.d).trim();
      eventDetails = matchup && desc ? `${matchup} - ${desc}` : matchup || desc;
    }

    const rawType = item.type;
    let type: string;
    if (typeof rawType === 'string') {
      const lowerType = rawType.trim().toLowerCase();
      if (lowerType === 'straight' || lowerType === 'parlay' || lowerType === 'teaser') {
        type = lowerType;
      } else if (/^\d+$/.test(lowerType)) {
        type = getManagerToolsBetTypeName(Number(lowerType));
      } else {
        type = lowerType;
      }
    } else if (typeof rawType === 'number' && Number.isFinite(rawType)) {
      type = getManagerToolsBetTypeName(rawType);
    } else {
      type = '';
    }

    const marketId = details.m || coerceText(item.marketId).trim() || 'UNKNOWN';
    const explicitMarket = coerceText(item.market).trim();
    let market: string;
    if (details.m) {
      const ctxMarket = context.marketName(rawBet, details);
      if (ctxMarket === `MARKET_${details.m}` && explicitMarket) {
        market = explicitMarket.toUpperCase();
      } else {
        market = ctxMarket;
      }
    } else {
      market = explicitMarket ? explicitMarket.toUpperCase() : 'UNKNOWN';
    }

    const rawPeriod = coerceText(item.period).trim();
    const sportId = coerceText(item.sID ?? item.sportId).trim();
    const displaySportId = coerceText(item.displaySportId).trim();
    const leagueId = coerceText(item.lID ?? item.leagueId).trim() || undefined;
    const resolvedPeriod = resolveMetadataPeriodName(
      mergedMetadata,
      rawPeriod,
      sportId,
      leagueId ?? '',
      displaySportId,
    );
    const period = resolvedPeriod || (rawPeriod.toLowerCase() === 'm' ? 'Game' : rawPeriod);

    const risk = toNumber(item.bet ?? item.risk);
    const rawToWin = toNumber(item.betGroupToWin ?? item.toWin);
    const rawDecimalOdds = toNumber(
      item.fVal_new ?? item.betGroupFinalOdds ?? item.fVal ?? item.decimalOdds,
    );
    const priceAmerican =
      item.betPrice !== undefined && item.betPrice !== null
        ? americanToDecimal(coerceText(item.betPrice))
        : Number.NaN;
    const decimalOdds =
      Number.isFinite(rawDecimalOdds) && rawDecimalOdds > 1
        ? rawDecimalOdds
        : Number.isFinite(priceAmerican) && priceAmerican > 1
          ? priceAmerican
          : risk > 0 && rawToWin > 0
            ? 1 + rawToWin / risk
            : Number.NaN;
    const toWin = Number.isFinite(rawToWin)
      ? rawToWin
      : risk > 0 && decimalOdds > 1
        ? risk * (decimalOdds - 1)
        : Number.NaN;

    const result = toNumber(item.result ?? item.betGroupResult);
    let ev = toNumber(item.ev);
    const exchangeRate = toNumber(item.exchangeRate);
    if (
      Number.isFinite(ev) &&
      Number.isFinite(exchangeRate) &&
      exchangeRate > 0 &&
      exchangeRate !== 1
    ) {
      ev = ev / exchangeRate;
    }

    const betTime =
      toUnixSeconds(item.logTime ?? item.betTime) ?? parsePpmTimestamp(coerceText(item.betTime));
    const gradeTime =
      toUnixSeconds(item.calcTime ?? item.resultTime) ??
      parsePpmTimestamp(coerceText(item.gradeTime)) ??
      toUnixSeconds(item.gradeTime);

    const rawUncorr = toNumber(item.finalUncorrelatedOdds ?? item.uncorrelatedOdds);
    const uncorrelatedOdds = Number.isFinite(rawUncorr) && rawUncorr > 1 ? rawUncorr : undefined;
    const ipAddress = coerceText(item.ipAddress).trim() || undefined;
    const userGroupId = coerceText(item.userGroupId).trim() || undefined;
    const rawDelay = toNumber(item.delay);
    const delay = Number.isFinite(rawDelay) ? rawDelay : undefined;
    const rawPremium = toNumber(item.betGroupPremiumAwarded ?? item.premium);
    const premium = Number.isFinite(rawPremium) ? rawPremium : undefined;
    const freeBet = resolveBundleFreeBet(item.freeBetDetails, item.freeBet);
    const wagerTypeCategory =
      coerceText(item.marketTypeCategory ?? item.wagerTypeCategory).trim() || undefined;
    const propFigure = coerceText(item.propFigure ?? details.raw.pf).trim() || undefined;
    const contestant =
      coerceText(item.contestant ?? details.raw.c ?? details.raw.contestant).trim() || undefined;
    const featuredBetId =
      coerceText(item.featuredBetId ?? details.raw.featuredBetId).trim() || undefined;
    const featuredBetPrice =
      coerceText(item.featuredBetPrice ?? details.raw.featuredBetPrice).trim() || undefined;
    const adminUser = coerceText(item.adminUser).trim() || undefined;
    const disclaimer = coerceText(item.disclaimer).trim() || undefined;
    const teaserName = coerceText(item.teaserName).trim() || undefined;
    const ifBet = isMeaningfulBundleValue(item.ifBet) ? coerceText(item.ifBet).trim() : undefined;
    const rawOpenSpots = toNumber(item.openSpots);
    const openSpots = Number.isFinite(rawOpenSpots) ? rawOpenSpots : undefined;
    const isReversedCredit = isMeaningfulBundleValue(item.reversedCredit) ? true : undefined;
    const rawTus = toNumber(item.timeUntilScore);
    const timeUntilScore = Number.isFinite(rawTus) ? rawTus : undefined;
    const enriched50Col =
      item.enriched50Col === true ||
      ipAddress !== undefined ||
      userGroupId !== undefined ||
      delay !== undefined ||
      uncorrelatedOdds !== undefined ||
      adminUser !== undefined ||
      wagerTypeCategory !== undefined;

    legs.push({
      id,
      betGroup: coerceText(item.betGroupId ?? item.betGroup).trim(),
      ticket: coerceText(item.ticketNumber ?? item.ticket).trim(),
      partner: coerceText(
        item.partnerName ?? item.partner ?? item.partnerID ?? item.partnerId,
      ).trim(),
      playerId: cleanPlayer(coerceText(item.partnerUserID ?? item.partnerUserId ?? item.player)),
      agent: coerceText(item.agent).trim(),
      profile: coerceText(item.profile).trim(),
      eventId,
      ...(sportId ? { sportId } : {}),
      ...(leagueId ? { leagueId } : {}),
      sport,
      league,
      eventDetails,
      type,
      market,
      marketId,
      period,
      side: coerceText(item.side ?? details.raw.sk ?? details.raw.s).trim(),
      figure: coerceText(
        item.figure ?? (Number.isFinite(details.k) ? String(details.k) : ''),
      ).trim(),
      risk,
      toWin,
      result,
      ev,
      decimalOdds,
      betTime,
      gradeTime,
      state: resolveBundleState(item, result),
      acceptType: resolveBundleAcceptType(item.acceptType ?? item.accept),
      uncorrelatedOdds,
      ipAddress,
      userGroupId,
      delay,
      premium,
      freeBet,
      wagerTypeCategory,
      propFigure,
      contestant,
      featuredBetId,
      featuredBetPrice,
      adminUser,
      disclaimer,
      teaserName,
      ifBet,
      openSpots,
      ...(isReversedCredit ? { isReversedCredit } : {}),
      ...(timeUntilScore !== undefined ? { timeUntilScore } : {}),
      enriched50Col,
    });
  }

  const { reportErrors, rbacBlockedReports } = splitRbacReportErrors(
    bundleRec ? extractBundleReportErrors(bundleRec.reportErrors) : {},
  );
  return {
    legs,
    droppedBetRows,
    metadata: rawMetadata,
    officialReport: bundleRec ? parseOfficialReportsFromBundle(bundleRec) : null,
    betLogs: bundleRec ? extractBundleLogMap<BetLogEntry>(bundleRec.betLogs) : {},
    eventLogs: bundleRec ? extractBundleLogMap<EventLogEntry>(bundleRec.eventLogs) : {},
    reportErrors,
    rbacBlockedReports,
    source: bundleRec ? extractBundleSource(bundleRec) : null,
    agentSupplement: bundleRec ? extractBundleAgentSupplement(bundleRec) : null,
  };
}

export interface LoadPpmLegsOptions {
  logger?: (message: string) => void;
  fallbackTemplates?: Record<string, MarketTemplate>;
}

export interface LoadPpmLegsResult {
  legs: PpmLeg[];
  files: number;
  officialReport: PpmOfficialReportSnapshot | null;
  artifactMtime: string | null;
  sourceMode: PpmSourceMode;
  sourceFiles: string[];
  metadata: ReportingMetadata | null;
  bundleTelemetry: PpmBundleTelemetry | null;
}

async function loadOfficialReportsFromCsvFiles(
  ppmDir: string,
  fileNames: readonly string[],
): Promise<PpmOfficialReportSnapshot | null> {
  const pickFile = (re: RegExp) =>
    fileNames.filter((n) => re.test(n)).sort((a, b) => b.localeCompare(a))[0];
  const playersFile = pickFile(/^ppm-players-.*\.csv$/i);
  const eventsFile = pickFile(/^ppm-events-.*\.csv$/i);
  const summaryFile = pickFile(/^ppm-summary-.*\.csv$/i);
  const openBetsFile = pickFile(/^ppm-open-bets-.*\.csv$/i);
  const { playersCsv, eventsCsv, summaryCsv, openBetsCsv } = await Promise.allKeyed({
    playersCsv: playersFile ? Bun.file(join(ppmDir, playersFile)).text() : Promise.resolve(null),
    eventsCsv: eventsFile ? Bun.file(join(ppmDir, eventsFile)).text() : Promise.resolve(null),
    summaryCsv: summaryFile ? Bun.file(join(ppmDir, summaryFile)).text() : Promise.resolve(null),
    openBetsCsv: openBetsFile ? Bun.file(join(ppmDir, openBetsFile)).text() : Promise.resolve(null),
  });
  return parseOfficialReports(playersCsv, eventsCsv, summaryCsv, openBetsCsv);
}

export async function loadPpmLegs(
  ppmDir: string | undefined,
  options?: LoadPpmLegsOptions,
): Promise<LoadPpmLegsResult> {
  const empty: LoadPpmLegsResult = {
    legs: [],
    files: 0,
    officialReport: null,
    artifactMtime: null,
    sourceMode: 'none',
    sourceFiles: [],
    metadata: null,
    bundleTelemetry: null,
  };
  if (!ppmDir) return empty;
  try {
    const info = await stat(ppmDir);
    if (!info.isDirectory()) return empty;
  } catch {
    return empty;
  }

  const log = options?.logger ?? ((msg: string) => console.info(msg));
  const entries = await readdir(ppmDir, { withFileTypes: true });
  const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);

  // Prefer gsBuilder JSON collector bundles when present.
  // Order chronologically across hyphenated ISO and compact `mt-collector` stamps,
  // falling back to mtimeMs (local tie-break only) then filename.
  const jsonBundlesRaw = fileNames.filter((name) => isGsBuilderBundleFile(name));
  if (jsonBundlesRaw.length > 0) {
    const bundleStatsRaw = await Promise.all(
      jsonBundlesRaw.map(async (file) => ({
        file,
        info: await stat(join(ppmDir, file)).catch(() => null),
      })),
    );
    bundleStatsRaw.sort((a, b) =>
      compareBundleFiles(
        { file: a.file, mtimeMs: a.info?.mtimeMs ?? 0 },
        { file: b.file, mtimeMs: b.info?.mtimeMs ?? 0 },
      ),
    );
    const jsonBundles = bundleStatsRaw.map((entry) => entry.file);
    const bundleStats = bundleStatsRaw.map((entry) => entry.info);
    const bundlePayloads = await Promise.all(
      jsonBundles.map((file) => Bun.file(join(ppmDir, file)).json() as Promise<unknown>),
    );
    const artifactMtime =
      bundleStats
        .filter((info): info is NonNullable<typeof info> => info !== null)
        .reduce<string | null>(
          (latest, info) =>
            latest === null || info.mtime.toISOString() > latest
              ? info.mtime.toISOString()
              : latest,
          null,
        ) ?? null;

    const byId = new Map<string, PpmLeg>();
    const betLogs: Record<string, BetLogEntry[]> = {};
    const eventLogs: Record<string, EventLogEntry[]> = {};
    const reportErrors: Record<string, string> = {};
    const rbacBlockedReports: Record<string, string> = {};
    const supplements: AgentSafeSupplement[] = [];
    let droppedBetRows = 0;
    let latestMetadata: ReportingMetadata | null = null;
    let latestOfficialReport: PpmOfficialReportSnapshot | null = null;
    let latestSource: CollectorSource | null = null;
    for (let i = 0; i < bundlePayloads.length; i += 1) {
      const payload = bundlePayloads[i];
      const fileName = jsonBundles[i]!;
      const parsed = parsePpmBundlePayload(payload, options?.fallbackTemplates, fileName);
      if (parsed.metadata !== null) latestMetadata = parsed.metadata;
      if (parsed.officialReport !== null) latestOfficialReport = parsed.officialReport;
      if (parsed.source !== null) latestSource = parsed.source;
      if (parsed.agentSupplement !== null) supplements.push(parsed.agentSupplement);
      droppedBetRows += parsed.droppedBetRows;
      Object.assign(betLogs, parsed.betLogs);
      Object.assign(eventLogs, parsed.eventLogs);
      Object.assign(reportErrors, parsed.reportErrors);
      Object.assign(rbacBlockedReports, parsed.rbacBlockedReports);
      for (const leg of parsed.legs) {
        const existing = byId.get(leg.id);
        byId.set(leg.id, existing ? mergePpmLeg(existing, leg, true) : leg);
      }
    }

    const reversedSupplements = [...supplements].reverse();
    const mergedBlockedEndpoints: Record<string, string> = {};
    for (const sup of supplements) Object.assign(mergedBlockedEndpoints, sup.blockedEndpoints);
    const mergedSupplement: AgentSafeSupplement | null =
      supplements.length > 0
        ? {
            groupSettings:
              reversedSupplements.find((s) => s.groupSettings.length > 0)?.groupSettings ?? [],
            groupSettingSchemas:
              reversedSupplements.find((s) => s.groupSettingSchemas.length > 0)
                ?.groupSettingSchemas ?? [],
            partnerConfig:
              reversedSupplements.find((s) => s.partnerConfig !== null)?.partnerConfig ?? null,
            reportPeriods:
              reversedSupplements.find((s) => s.reportPeriods.length > 0)?.reportPeriods ?? [],
            vigs:
              reversedSupplements.find(
                (s) => s.vigs.totalCells > 0 || s.vigs.blockedReason !== null,
              )?.vigs ?? emptyVigsReport(),
            blockedEndpoints: mergedBlockedEndpoints,
          }
        : null;

    const bundleTelemetry: PpmBundleTelemetry = {
      bundlesLoaded: jsonBundles.length,
      betLogTicketsLoaded: Object.keys(betLogs).length,
      eventLogTicketsLoaded: Object.keys(eventLogs).length,
      droppedBetRows,
      reportErrors,
      rbacBlockedReports,
      source: latestSource,
      agentSupplement: mergedSupplement,
    };

    const officialReport =
      latestOfficialReport ?? (await loadOfficialReportsFromCsvFiles(ppmDir, fileNames));
    log(
      `[ppm] loaded ${byId.size} legs from ${jsonBundles.length} gsBuilder JSON bundle(s): ${jsonBundles.map((f) => join(ppmDir, f)).join(', ')}`,
    );
    return {
      legs: [...byId.values()],
      files: jsonBundles.length,
      officialReport,
      artifactMtime,
      sourceMode: 'json',
      sourceFiles: jsonBundles,
      metadata: latestMetadata,
      bundleTelemetry,
    };
  }

  // Fallback to CSV exports (`bet-report*.csv` / `ppm-bets-*.csv`).
  const baseBetCsvs = fileNames
    .filter((name) => /^bet-report.*\.csv$/i.test(name))
    .sort((a, b) => a.localeCompare(b));
  const extendedBetCsvs = fileNames
    .filter((name) => /^ppm-bets-.*\.csv$/i.test(name))
    .sort((a, b) => a.localeCompare(b));
  const allBetCsvs = [...baseBetCsvs, ...extendedBetCsvs];
  const betFileStats = await Promise.all(
    allBetCsvs.map(async (file) => stat(join(ppmDir, file)).catch(() => null)),
  );
  const artifactMtime =
    betFileStats
      .filter((info): info is NonNullable<typeof info> => info !== null)
      .reduce<string | null>(
        (latest, info) =>
          latest === null || info.mtime.toISOString() > latest ? info.mtime.toISOString() : latest,
        null,
      ) ?? null;

  const byId = new Map<string, PpmLeg>();
  const betCsvTexts = await Promise.all(
    allBetCsvs.map((file) => Bun.file(join(ppmDir, file)).text()),
  );
  for (let i = 0; i < allBetCsvs.length; i++) {
    const file = allBetCsvs[i]!;
    const isReversedSlice = /reversed-credit/i.test(file);
    // ppm-bets-* files are newer 50-column snapshots/state slices and override core state/result
    // fields from the older bet-report*.csv base exports; base-only duplicates keep first row.
    const preferNextCore = /^ppm-bets-/i.test(file);
    const text = betCsvTexts[i]!;
    for (const leg of parsePpmCsvText(text)) {
      if (isReversedSlice) leg.isReversedCredit = true;
      const existing = byId.get(leg.id);
      byId.set(leg.id, existing ? mergePpmLeg(existing, leg, preferNextCore) : leg);
    }
  }

  const officialReport = await loadOfficialReportsFromCsvFiles(ppmDir, fileNames);
  if (allBetCsvs.length > 0) {
    log(
      `[ppm] loaded ${byId.size} legs from ${allBetCsvs.length} CSV export(s) (no gsBuilder JSON bundle found): ${allBetCsvs.map((f) => join(ppmDir, f)).join(', ')}`,
    );
  }

  return {
    legs: [...byId.values()],
    files: allBetCsvs.length,
    officialReport,
    artifactMtime,
    sourceMode: allBetCsvs.length > 0 ? 'csv' : 'none',
    sourceFiles: allBetCsvs,
    metadata: null,
    bundleTelemetry: null,
  };
}

function topKey(map: Map<string, number>, fallback = 'UNKNOWN'): string {
  let bestKey: string | undefined;
  let bestVal = -Infinity;
  for (const [key, val] of map.entries()) {
    if (
      bestKey === undefined ||
      val > bestVal ||
      (val === bestVal && key.localeCompare(bestKey) < 0)
    ) {
      bestKey = key;
      bestVal = val;
    }
  }
  return bestKey ?? fallback;
}

function topMarketRiskEntry<T extends { risk: number; market: string }>(
  map: ReadonlyMap<string, T>,
): T | undefined {
  let best: T | undefined;
  for (const item of map.values()) {
    if (
      best === undefined ||
      item.risk > best.risk ||
      (item.risk === best.risk && item.market.localeCompare(best.market) < 0)
    ) {
      best = item;
    }
  }
  return best;
}

export function buildPpmReport(
  legs: readonly PpmLeg[],
  fileCount: number,
  gsliveScores: readonly PlayerScore[],
  templates: Record<string, MarketTemplate> = {},
  officialReport: PpmOfficialReportSnapshot | null = null,
  gsliveTickets: readonly NormalizedTicket[] = [],
  sourceMode?: PpmSourceMode,
  bundleTelemetry?: PpmBundleTelemetry | null,
): PpmReport {
  const gsMap = new Map(gsliveScores.map((s) => [s.playerId, s]));
  const localBotRows: LocalBotDetectorBetRow[] = legs.map((leg) => ({
    playerId: leg.playerId,
    ticketId: leg.betGroup || leg.ticket || leg.id,
    betTimeSec: leg.betTime,
    selectionKey: [leg.eventId, leg.marketId, leg.period, leg.side, leg.figure].join('|'),
    isRejected: leg.state === 'reject',
    isAccepted:
      leg.state === 'win' ||
      leg.state === 'lose' ||
      leg.state === 'push' ||
      leg.state === 'pending' ||
      leg.state === 'cashout',
    timeUntilScoreSec: leg.timeUntilScore ?? null,
  }));
  const localBotByPlayer = evaluateLocalBotSignals(localBotRows);
  const localBotSignals = [...localBotByPlayer.values()]
    .filter((r) => r.isLocalBotCandidate)
    .sort(
      (a, b) =>
        b.computedPoints - a.computedPoints ||
        b.signs.length - a.signs.length ||
        a.playerId.localeCompare(b.playerId),
    );
  const ticketIds = new Set<string>();
  const issues: PpmIssueRow[] = [];

  const byPlayer = new Map<
    string,
    {
      playerId: string;
      agent: string;
      legs: number;
      tickets: Set<string>;
      events: Set<string>;
      activeDays: Set<number>;
      wins: number;
      losses: number;
      parlayLegs: number;
      risk: number;
      profit: number;
      maxWin: number;
      evSum: number;
      positiveEvLegs: number;
      expectedWins: number;
      winVar: number;
      profitVar: number;
      oddsList: number[];
      minTime: number;
      maxTime: number;
      eventRisk: Map<string, number>;
      sportRisk: Map<string, number>;
      leagueRisk: Map<string, number>;
      marketRisk: Map<
        string,
        { marketId: string; marketKind: string; market: string; risk: number }
      >;
      scoredLegs: Array<{ leg: PpmLeg; marketKind: string; p: number; winVar: number }>;
    }
  >();

  const byMarket = new Map<
    string,
    {
      sport: string;
      league: string;
      marketId: string;
      marketKind: string;
      market: string;
      legs: number;
      wins: number;
      losses: number;
      risk: number;
      playerProfit: number;
      evSum: number;
      positiveEvLegs: number;
      oddsSum: number;
    }
  >();

  const byEvent = new Map<
    string,
    {
      eventId: string;
      sport: string;
      league: string;
      matchup: string;
      legs: number;
      players: Set<string>;
      wins: number;
      losses: number;
      risk: number;
      playerProfit: number;
      evSum: number;
      positiveEvLegs: number;
      marketRisk: Map<
        string,
        { marketId: string; marketKind: string; market: string; risk: number }
      >;
    }
  >();

  let totalRisk = 0;
  let totalProfit = 0;
  let totalPosEvLegs = 0;
  let totalPosEvSum = 0;
  let enriched50ColLegs = 0;
  let canceledLegs = 0;
  let rejectedLegs = 0;
  let reversedCreditLegs = 0;
  let cashoutLegs = 0;
  let uncorrelatedOddsLegs = 0;
  const rejectedByPlayer = new Map<
    string,
    { count: number; risk: number; sample: PpmLeg; marketKind: string }
  >();
  const ppmMetaByPlayer = new Map<
    string,
    {
      profiles: Map<string, number>;
      maxDelay: number;
      ips: Set<string>;
      groups: Set<string>;
    }
  >();

  const marketKindCache = new Map<string, string>();
  const getMarketKind = (marketId: string, market: string): string => {
    const key = `${marketId}\0${market}`;
    let kind = marketKindCache.get(key);
    if (kind === undefined) {
      kind = resolveMarketKind(marketId, marketId ? templates[marketId] : undefined, market);
      marketKindCache.set(key, kind);
    }
    return kind;
  };

  for (const leg of legs) {
    if (leg.playerId) {
      let mAcc = ppmMetaByPlayer.get(leg.playerId);
      if (!mAcc) {
        mAcc = {
          profiles: new Map<string, number>(),
          maxDelay: 0,
          ips: new Set<string>(),
          groups: new Set<string>(),
        };
        ppmMetaByPlayer.set(leg.playerId, mAcc);
      }
      if (leg.profile) {
        mAcc.profiles.set(leg.profile, (mAcc.profiles.get(leg.profile) ?? 0) + 1);
      }
      if (leg.delay !== undefined && leg.delay > mAcc.maxDelay) mAcc.maxDelay = leg.delay;
      if (leg.ipAddress) mAcc.ips.add(leg.ipAddress);
      if (leg.userGroupId) mAcc.groups.add(leg.userGroupId);
    }
    const ticketKey = leg.betGroup || leg.ticket || leg.id;
    ticketIds.add(ticketKey);
    const marketKind = getMarketKind(leg.marketId, leg.market);
    if (leg.enriched50Col) enriched50ColLegs += 1;
    if (leg.state === 'cancel') canceledLegs += 1;
    if (leg.state === 'reject') rejectedLegs += 1;
    if (leg.isReversedCredit) reversedCreditLegs += 1;
    if (leg.state === 'cashout') cashoutLegs += 1;
    if (leg.uncorrelatedOdds !== undefined && leg.uncorrelatedOdds > 1) uncorrelatedOddsLegs += 1;

    if (leg.isReversedCredit) {
      issues.push({
        severity: 'high',
        code: 'PPM_REVERSED_CREDIT_REGRADE',
        legId: leg.id,
        betGroup: leg.betGroup,
        ticket: leg.ticket,
        playerId: leg.playerId,
        eventId: leg.eventId,
        sport: leg.sport,
        league: leg.league,
        marketId: leg.marketId,
        marketKind,
        market: leg.market,
        risk: Number.isFinite(leg.risk) ? leg.risk : 0,
        toWin: Number.isFinite(leg.toWin) ? leg.toWin : 0,
        result: Number.isFinite(leg.result) ? leg.result : 0,
        ev: Number.isFinite(leg.ev) ? leg.ev : 0,
        message:
          'PPM leg flagged under Reversed Credit (bad-credit) state — post-grading clawback/regrade.',
      });
    }

    if (leg.state === 'cancel') {
      if (leg.type === 'straight' && Number.isFinite(leg.result) && Math.abs(leg.result) > 0.02) {
        issues.push({
          severity: 'high',
          code: 'PPM_CANCELED_NONZERO_RESULT',
          legId: leg.id,
          betGroup: leg.betGroup,
          ticket: leg.ticket,
          playerId: leg.playerId,
          eventId: leg.eventId,
          sport: leg.sport,
          league: leg.league,
          marketId: leg.marketId,
          marketKind,
          market: leg.market,
          risk: Number.isFinite(leg.risk) ? leg.risk : 0,
          toWin: Number.isFinite(leg.toWin) ? leg.toWin : 0,
          result: leg.result,
          ev: Number.isFinite(leg.ev) ? leg.ev : 0,
          message: 'Canceled straight PPM leg carries a non-zero settled result.',
        });
      } else if (Number.isFinite(leg.ev) && leg.ev >= 10) {
        issues.push({
          severity: 'medium',
          code: 'PPM_CANCELED_POSITIVE_EV',
          legId: leg.id,
          betGroup: leg.betGroup,
          ticket: leg.ticket,
          playerId: leg.playerId,
          eventId: leg.eventId,
          sport: leg.sport,
          league: leg.league,
          marketId: leg.marketId,
          marketKind,
          market: leg.market,
          risk: Number.isFinite(leg.risk) ? leg.risk : 0,
          toWin: Number.isFinite(leg.toWin) ? leg.toWin : 0,
          result: Number.isFinite(leg.result) ? leg.result : 0,
          ev: leg.ev,
          message:
            'Canceled PPM leg had >= $10 positive bookmaker EV at placement (voided sharp/stale line).',
        });
      }
    }

    if (leg.state === 'reject') {
      const rej = rejectedByPlayer.get(leg.playerId) ?? {
        count: 0,
        risk: 0,
        sample: leg,
        marketKind,
      };
      rej.count += 1;
      if (Number.isFinite(leg.risk)) rej.risk += leg.risk;
      rejectedByPlayer.set(leg.playerId, rej);
      if (
        (Number.isFinite(leg.ev) && leg.ev >= 5) ||
        (Number.isFinite(leg.risk) && leg.risk >= 250)
      ) {
        issues.push({
          severity: 'medium',
          code: 'PPM_REJECTED_HIGH_EV_OR_STAKE',
          legId: leg.id,
          betGroup: leg.betGroup,
          ticket: leg.ticket,
          playerId: leg.playerId,
          eventId: leg.eventId,
          sport: leg.sport,
          league: leg.league,
          marketId: leg.marketId,
          marketKind,
          market: leg.market,
          risk: Number.isFinite(leg.risk) ? leg.risk : 0,
          toWin: Number.isFinite(leg.toWin) ? leg.toWin : 0,
          result: Number.isFinite(leg.result) ? leg.result : 0,
          ev: Number.isFinite(leg.ev) ? leg.ev : 0,
          message: 'Rejected PPM leg carried >= $5 positive EV or >= $250 stake.',
        });
      }
    }

    if (
      leg.state === 'cashout' &&
      Number.isFinite(leg.risk) &&
      leg.risk > 0 &&
      Number.isFinite(leg.toWin) &&
      leg.toWin > 0 &&
      Number.isFinite(leg.result) &&
      (leg.result < -leg.risk - 0.05 || leg.result > leg.toWin + 0.05)
    ) {
      issues.push({
        severity: 'high',
        code: 'PPM_CASHOUT_OUT_OF_RANGE',
        legId: leg.id,
        betGroup: leg.betGroup,
        ticket: leg.ticket,
        playerId: leg.playerId,
        eventId: leg.eventId,
        sport: leg.sport,
        league: leg.league,
        marketId: leg.marketId,
        marketKind,
        market: leg.market,
        risk: leg.risk,
        toWin: leg.toWin,
        result: leg.result,
        ev: Number.isFinite(leg.ev) ? leg.ev : 0,
        message: 'PPM early cashout result falls outside [-risk, +toWin] bounds.',
      });
    }

    if (
      leg.uncorrelatedOdds !== undefined &&
      leg.uncorrelatedOdds > 1 &&
      Number.isFinite(leg.decimalOdds) &&
      leg.decimalOdds > 1
    ) {
      const relDelta = Math.abs(leg.decimalOdds - leg.uncorrelatedOdds) / leg.uncorrelatedOdds;
      if (relDelta >= 0.35 && Number.isFinite(leg.risk) && leg.risk >= 50) {
        issues.push({
          severity: 'medium',
          code: 'PPM_CORRELATED_ODDS_DIVERGENCE',
          legId: leg.id,
          betGroup: leg.betGroup,
          ticket: leg.ticket,
          playerId: leg.playerId,
          eventId: leg.eventId,
          sport: leg.sport,
          league: leg.league,
          marketId: leg.marketId,
          marketKind,
          market: leg.market,
          risk: leg.risk,
          toWin: Number.isFinite(leg.toWin) ? leg.toWin : 0,
          result: Number.isFinite(leg.result) ? leg.result : 0,
          ev: Number.isFinite(leg.ev) ? leg.ev : 0,
          message:
            'Correlated parlay price (' +
            round(leg.decimalOdds, 3) +
            ') diverges ' +
            round(relDelta * 100, 1) +
            '% from Uncorrelated Odds (' +
            round(leg.uncorrelatedOdds, 3) +
            ').',
        });
      }
    }

    if (leg.betTime !== null && leg.gradeTime !== null && leg.betTime > leg.gradeTime + 60) {
      issues.push({
        severity: 'high',
        code: 'PPM_BET_AFTER_GRADE_TIME',
        legId: leg.id,
        betGroup: leg.betGroup,
        ticket: leg.ticket,
        playerId: leg.playerId,
        eventId: leg.eventId,
        sport: leg.sport,
        league: leg.league,
        marketId: leg.marketId,
        marketKind,
        market: leg.market,
        risk: Number.isFinite(leg.risk) ? leg.risk : 0,
        toWin: Number.isFinite(leg.toWin) ? leg.toWin : 0,
        result: Number.isFinite(leg.result) ? leg.result : 0,
        ev: Number.isFinite(leg.ev) ? leg.ev : 0,
        message: 'PPM leg bet time is later than its grade time.',
      });
    }

    if (
      leg.state === 'win' &&
      Number.isFinite(leg.result) &&
      Number.isFinite(leg.toWin) &&
      leg.toWin > 0 &&
      leg.result > leg.toWin + Math.max(0.1, leg.toWin * 0.02)
    ) {
      issues.push({
        severity: 'medium',
        code: 'PPM_PAYOUT_EXCEEDS_TO_WIN',
        legId: leg.id,
        betGroup: leg.betGroup,
        ticket: leg.ticket,
        playerId: leg.playerId,
        eventId: leg.eventId,
        sport: leg.sport,
        league: leg.league,
        marketId: leg.marketId,
        marketKind,
        market: leg.market,
        risk: Number.isFinite(leg.risk) ? leg.risk : 0,
        toWin: leg.toWin,
        result: leg.result,
        ev: Number.isFinite(leg.ev) ? leg.ev : 0,
        message:
          'PPM leg payout exceeds standalone To Win (check SGP correlation boost or payout rule).',
      });
    }

    if (Number.isFinite(leg.ev) && leg.ev > 0) {
      totalPosEvLegs += 1;
      totalPosEvSum += leg.ev;
      if (leg.ev >= 5) {
        issues.push({
          severity: 'low',
          code: 'PPM_HIGH_POSITIVE_EV_LEG',
          legId: leg.id,
          betGroup: leg.betGroup,
          ticket: leg.ticket,
          playerId: leg.playerId,
          eventId: leg.eventId,
          sport: leg.sport,
          league: leg.league,
          marketId: leg.marketId,
          marketKind,
          market: leg.market,
          risk: Number.isFinite(leg.risk) ? leg.risk : 0,
          toWin: Number.isFinite(leg.toWin) ? leg.toWin : 0,
          result: Number.isFinite(leg.result) ? leg.result : 0,
          ev: leg.ev,
          message: 'Bookmaker EV field shows >= $5 positive player expected value at placement.',
        });
      }
    }

    const isWin = leg.state === 'win';
    const isLoss = leg.state === 'lose';
    if (!isWin && !isLoss) continue;
    if (!(leg.risk > 0) || !(leg.decimalOdds > 1) || !Number.isFinite(leg.result)) continue;

    const p = 1 / leg.decimalOdds;
    const winVar = p * (1 - p);
    const profitVar = leg.risk * leg.risk * leg.decimalOdds * leg.decimalOdds * winVar;
    totalRisk += leg.risk;
    totalProfit += leg.result;

    let pEntry = byPlayer.get(leg.playerId);
    if (!pEntry) {
      pEntry = {
        playerId: leg.playerId,
        agent: leg.agent,
        legs: 0,
        tickets: new Set<string>(),
        events: new Set<string>(),
        activeDays: new Set<number>(),
        wins: 0,
        losses: 0,
        parlayLegs: 0,
        risk: 0,
        profit: 0,
        maxWin: 0,
        evSum: 0,
        positiveEvLegs: 0,
        expectedWins: 0,
        winVar: 0,
        profitVar: 0,
        oddsList: [],
        minTime: Number.POSITIVE_INFINITY,
        maxTime: Number.NEGATIVE_INFINITY,
        eventRisk: new Map<string, number>(),
        sportRisk: new Map<string, number>(),
        leagueRisk: new Map<string, number>(),
        marketRisk: new Map<
          string,
          { marketId: string; marketKind: string; market: string; risk: number }
        >(),
        scoredLegs: [],
      };
      byPlayer.set(leg.playerId, pEntry);
    }
    pEntry.legs += 1;
    pEntry.tickets.add(ticketKey);
    if (leg.eventId) pEntry.events.add(leg.eventId);
    const ts = leg.betTime ?? leg.gradeTime;
    if (ts !== null) {
      pEntry.minTime = Math.min(pEntry.minTime, ts);
      pEntry.maxTime = Math.max(pEntry.maxTime, ts);
      pEntry.activeDays.add(Math.floor(ts / 86_400));
    }
    if (isWin) pEntry.wins += 1;
    else pEntry.losses += 1;
    if (leg.type.includes('parlay')) pEntry.parlayLegs += 1;
    pEntry.risk += leg.risk;
    pEntry.profit += leg.result;
    if (leg.result > pEntry.maxWin) pEntry.maxWin = leg.result;
    if (Number.isFinite(leg.ev)) {
      pEntry.evSum += leg.ev;
      if (leg.ev > 0) pEntry.positiveEvLegs += 1;
    }
    pEntry.expectedWins += p;
    pEntry.winVar += winVar;
    pEntry.profitVar += profitVar;
    pEntry.oddsList.push(leg.decimalOdds);
    pEntry.scoredLegs.push({ leg, marketKind, p, winVar });
    if (leg.eventId) {
      pEntry.eventRisk.set(leg.eventId, (pEntry.eventRisk.get(leg.eventId) ?? 0) + leg.risk);
    }
    pEntry.sportRisk.set(leg.sport, (pEntry.sportRisk.get(leg.sport) ?? 0) + leg.risk);
    pEntry.leagueRisk.set(leg.league, (pEntry.leagueRisk.get(leg.league) ?? 0) + leg.risk);
    const mKey = leg.marketId + '|' + leg.market;
    let mCur = pEntry.marketRisk.get(mKey);
    if (!mCur) {
      mCur = {
        marketId: leg.marketId,
        marketKind,
        market: leg.market,
        risk: 0,
      };
      pEntry.marketRisk.set(mKey, mCur);
    }
    mCur.risk += leg.risk;

    const segKey = [leg.sport, leg.league, leg.marketId, leg.market].join('|');
    let seg = byMarket.get(segKey);
    if (!seg) {
      seg = {
        sport: leg.sport,
        league: leg.league,
        marketId: leg.marketId,
        marketKind,
        market: leg.market,
        legs: 0,
        wins: 0,
        losses: 0,
        risk: 0,
        playerProfit: 0,
        evSum: 0,
        positiveEvLegs: 0,
        oddsSum: 0,
      };
      byMarket.set(segKey, seg);
    }
    seg.legs += 1;
    if (isWin) seg.wins += 1;
    else seg.losses += 1;
    seg.risk += leg.risk;
    seg.playerProfit += leg.result;
    if (Number.isFinite(leg.ev)) {
      seg.evSum += leg.ev;
      if (leg.ev > 0) seg.positiveEvLegs += 1;
    }
    seg.oddsSum += leg.decimalOdds;

    if (leg.eventId) {
      let evEntry = byEvent.get(leg.eventId);
      if (!evEntry) {
        evEntry = {
          eventId: leg.eventId,
          sport: leg.sport,
          league: leg.league,
          matchup: matchupOf(leg.eventDetails),
          legs: 0,
          players: new Set<string>(),
          wins: 0,
          losses: 0,
          risk: 0,
          playerProfit: 0,
          evSum: 0,
          positiveEvLegs: 0,
          marketRisk: new Map<
            string,
            { marketId: string; marketKind: string; market: string; risk: number }
          >(),
        };
        byEvent.set(leg.eventId, evEntry);
      }
      evEntry.legs += 1;
      evEntry.players.add(leg.playerId);
      if (isWin) evEntry.wins += 1;
      else evEntry.losses += 1;
      evEntry.risk += leg.risk;
      evEntry.playerProfit += leg.result;
      if (Number.isFinite(leg.ev)) {
        evEntry.evSum += leg.ev;
        if (leg.ev > 0) evEntry.positiveEvLegs += 1;
      }
      let evM = evEntry.marketRisk.get(mKey);
      if (!evM) {
        evM = {
          marketId: leg.marketId,
          marketKind,
          market: leg.market,
          risk: 0,
        };
        evEntry.marketRisk.set(mKey, evM);
      }
      evM.risk += leg.risk;
    }
  }

  const players: PpmPlayerScoreRow[] = [];
  let gsliveOverlapPlayers = 0;

  const sevRank: Record<PpmPlayerScoreRow['severity'], number> = {
    none: 0,
    watch: 1,
    low: 2,
    medium: 3,
    high: 4,
  };

  for (const p of byPlayer.values()) {
    const gs = gsMap.get(p.playerId);
    if (gs) gsliveOverlapPlayers += 1;
    const winZ = p.winVar > 0 ? (p.wins - p.expectedWins) / Math.sqrt(p.winVar) : 0;
    const profitZ = p.profitVar > 0 ? p.profit / Math.sqrt(p.profitVar) : 0;
    const evAlphaZ = p.profitVar > 0 ? (p.profit - p.evSum) / Math.sqrt(p.profitVar) : 0;
    const maxZ = Math.max(winZ, profitZ);
    const profitExTopLeg = p.profit - p.maxWin;
    const roi = safeDivide(p.profit, p.risk);
    const topWinShare = p.profit > 0 ? safeDivide(p.maxWin, p.profit) : 0;
    const positiveEvShare = safeDivide(p.positiveEvLegs, p.legs);
    const parlayShare = safeDivide(p.parlayLegs, p.legs);
    const avgOdds = safeDivide(
      p.oddsList.reduce((s, v) => s + v, 0),
      p.oddsList.length,
    );

    const orderedLegs = [...p.scoredLegs].sort(
      (a, b) =>
        (a.leg.betTime ?? a.leg.gradeTime ?? 0) - (b.leg.betTime ?? b.leg.gradeTime ?? 0) ||
        a.leg.id.localeCompare(b.leg.id),
    );
    let longestWinStreak = 0;
    let currentWinStreak = 0;
    let cusumState = 0;
    let cusumPeak = 0;
    for (const item of orderedLegs) {
      const won = item.leg.state === 'win' ? 1 : 0;
      if (won) {
        currentWinStreak += 1;
        if (currentWinStreak > longestWinStreak) longestWinStreak = currentWinStreak;
      } else {
        currentWinStreak = 0;
      }
      const sd = Math.sqrt(Math.max(item.winVar, 1e-6));
      const zStep = (won - item.p) / sd;
      cusumState = Math.max(0, cusumState + zStep - 0.25);
      if (cusumState > cusumPeak) cusumPeak = cusumState;
    }
    const cusumWinRatio = orderedLegs.length > 0 ? cusumPeak / Math.sqrt(orderedLegs.length) : 0;

    // 6-channel multi-signal PPM qualification (1-5 below, 6 post-linkage) so no sharp, high-profit, +EV hunter, low-leg burst, gsLive overlap, or linked peer is missed
    const maxSev = (
      a: PpmPlayerScoreRow['severity'],
      b: PpmPlayerScoreRow['severity'],
    ): PpmPlayerScoreRow['severity'] => (sevRank[b] > sevRank[a] ? b : a);
    let severity: PpmPlayerScoreRow['severity'] = 'none';
    const channels: string[] = [];

    // Channel 1: Statistical edge (legs >= 10, profitable)
    if (p.legs >= 10 && p.profit > 0) {
      if (
        (maxZ >= 3.5 && profitExTopLeg > 0 && topWinShare < 0.65) ||
        (winZ >= 3.5 && profitExTopLeg > 0)
      ) {
        severity = maxSev(severity, 'high');
        channels.push('stat_edge');
      } else if (
        (maxZ >= 3.0 && topWinShare <= 0.75) ||
        (maxZ >= 2.5 && profitExTopLeg >= 500 && p.positiveEvLegs >= 1) ||
        (cusumWinRatio >= 2.2 && profitExTopLeg > 0)
      ) {
        severity = maxSev(severity, 'medium');
        channels.push('stat_edge');
      } else if ((maxZ >= 2.5 && topWinShare <= 0.75) || (maxZ >= 2.2 && profitExTopLeg >= 500)) {
        severity = maxSev(severity, 'low');
        channels.push('stat_edge');
      } else if (maxZ >= 2.0 && profitExTopLeg > 0) {
        severity = maxSev(severity, 'watch');
        channels.push('near_threshold_z');
      }
    }

    // Channel 2: Low-leg high-Z burst (5-9 legs, profitable even ex-top).
    // Capped at watch: a 5-9 leg burst alone is small-sample triage, not medium/high severity.
    if (p.legs >= 5 && p.legs < 10 && p.profit > 0 && profitExTopLeg > 0 && maxZ >= 2.5) {
      severity = maxSev(severity, 'watch');
      channels.push('low_leg_high_z');
    }

    // Channel 3: High persistent profit / realized alpha (beats high prop/parlay vig)
    if (p.legs >= 10 && p.profit >= 1000 && profitExTopLeg >= 750 && roi >= 0.15) {
      severity = maxSev(
        severity,
        profitExTopLeg >= 1500 && (maxZ >= 1.5 || evAlphaZ >= 2.0) ? 'low' : 'watch',
      );
      channels.push('high_persistent_profit');
    }

    // Channel 4: Bookmaker +EV hunter — require POSITIVE NET book EV (evSum > 0).
    // Previously the positiveEvLegs>=8 branch allowed negative total evSum.
    if (
      (p.positiveEvLegs >= 3 && p.evSum > 0) ||
      (p.positiveEvLegs >= 8 && positiveEvShare >= 0.2 && p.evSum > 0)
    ) {
      severity = maxSev(severity, p.positiveEvLegs >= 8 && p.evSum > 0 ? 'low' : 'watch');
      channels.push('ev_hunter');
    }

    // Channel 5: Cross-platform gsLive FLAGGED overlap (low/medium/high only).
    // gsLive 'watch' must not bump PPM severity or create circular watch -> watch -> flagged escalation.
    const gsliveSev = gs?.severity ?? 'not_in_gslive';
    if (gsliveSev === 'low' || gsliveSev === 'medium' || gsliveSev === 'high') {
      severity = maxSev(severity, 'watch');
      channels.push('gslive_flagged_overlap');
    }

    const topMarketEntry = topMarketRiskEntry(p.marketRisk);

    const flags: string[] = [];
    if (winZ >= 2.5) flags.push('win_rate_above_break_even');
    if (profitZ >= 2.5) flags.push('profit_above_break_even');
    if (evAlphaZ >= 2.5 && p.profit > 0) flags.push('alpha_over_book_ev');
    if (cusumWinRatio >= 2.0 && p.profit > 0) flags.push('persistent_cusum');
    if (roi >= 0.2 && p.legs >= 10) flags.push('high_roi');
    if (p.profit > 0 && topWinShare >= 0.5) flags.push('single_win_dependent');
    if (
      p.evSum > 0 &&
      ((p.positiveEvLegs >= 3 && positiveEvShare >= 0.15) || p.positiveEvLegs >= 8)
    ) {
      flags.push('positive_ev_hunter');
    }
    if (longestWinStreak >= 6) flags.push('hot_streak');
    if (parlayShare >= 0.7) flags.push('parlay_heavy');
    if (gs && gs.profit > 0 && p.profit > 0) flags.push('cross_platform_winner');
    if (gs && gs.profit < -100 && p.profit > 0) flags.push('gslive_loser_ppm_sharp');
    if (severity !== 'none') flags.push('ppm_' + severity + '_screen');

    const pMeta = ppmMetaByPlayer.get(p.playerId);
    const sortedPpmProfiles = [...(pMeta?.profiles.entries() ?? [])].sort((a, b) => b[1] - a[1]);
    const primaryProfile = sortedPpmProfiles[0]?.[0] ?? '';
    const allProfiles = sortedPpmProfiles.map(([k]) => k).join(';');
    const profileSwitched = sortedPpmProfiles.length > 1;
    if (profileSwitched) flags.push('ppm_profile_switched');
    const localBot = localBotByPlayer.get(p.playerId.trim().toUpperCase());
    if (localBot?.isLocalBotCandidate) flags.push('local_bot_signal');

    players.push({
      playerId: p.playerId,
      agent: p.agent,
      severity,
      qualificationChannels: channels.join(';'),
      legs: p.legs,
      tickets: p.tickets.size,
      distinctEvents: p.events.size,
      activeDays: Math.max(1, p.activeDays.size),
      wins: p.wins,
      losses: p.losses,
      risk: round(p.risk, 2),
      profit: round(p.profit, 3),
      profitExTopLeg: round(profitExTopLeg, 3),
      maxWin: round(p.maxWin, 2),
      topWinShare: round(topWinShare, 6),
      roi: round(roi, 6),
      expectedWins: round(p.expectedWins, 4),
      winZ: round(winZ, 4),
      winQ: 1,
      profitZ: round(profitZ, 4),
      evAlphaZ: round(evAlphaZ, 4),
      cusumWinRatio: round(cusumWinRatio, 4),
      evSum: round(p.evSum, 2),
      alphaOverEv: round(p.profit - p.evSum, 2),
      positiveEvLegs: p.positiveEvLegs,
      positiveEvShare: round(positiveEvShare, 6),
      avgStake: round(safeDivide(p.risk, p.legs), 2),
      avgOdds: round(avgOdds, 4),
      medianOdds: round(median(p.oddsList), 4),
      parlayShare: round(parlayShare, 6),
      longestWinStreak,
      currentWinStreak,
      firstBetAt: Number.isFinite(p.minTime) ? isoOf(p.minTime) : '',
      lastBetAt: Number.isFinite(p.maxTime) ? isoOf(p.maxTime) : '',
      topEventId: topKey(p.eventRisk, ''),
      topSport: topKey(p.sportRisk),
      topLeague: topKey(p.leagueRisk),
      topMarketId: topMarketEntry?.marketId ?? 'UNKNOWN',
      topMarketKind: topMarketEntry?.marketKind ?? 'other',
      topMarket: topMarketEntry?.market ?? 'UNKNOWN',
      gsliveSeverity: gsliveSev,
      gsliveProfit: round(gs?.profit ?? 0, 3),
      combinedProfit: round((gs?.profit ?? 0) + p.profit, 3),
      primaryProfile,
      allProfiles,
      profileSwitched,
      maxDelaySec: pMeta?.maxDelay ?? 0,
      ipCount: pMeta?.ips.size ?? 0,
      userGroups: [...(pMeta?.groups ?? [])].sort().join(';'),
      sameAgentPeers: '',
      ...(localBot?.isLocalBotCandidate
        ? {
            localBotSigns: localBot.signs.join(';'),
            localBotPoints: localBot.computedPoints,
          }
        : {}),
      flags: flags.join(';'),
    });
  }

  // Compute Benjamini-Hochberg FDR winQ across all PPM players with legs >= 5
  const fdrIndices: number[] = [];
  const fdrPValues: number[] = [];
  players.forEach((p, idx) => {
    if (p.legs >= 5) {
      fdrIndices.push(idx);
      fdrPValues.push(upperTailP(p.winZ));
    }
  });
  const fdrQValues = benjaminiHochberg(fdrPValues);
  fdrIndices.forEach((playerIdx, i) => {
    const row = players[playerIdx];
    if (row) row.winQ = round(fdrQValues[i] ?? 1, 6);
  });

  // Apply Benjamini-Hochberg FDR control to statistical-only qualifications.
  // PPM pools are large enough that a high q-value means raw-Z evidence is weak; do not
  // drop the account from triage, but cap high/medium/low claims to watch when q > 0.9.
  // Players with non-statistical channels (ev_hunter, high_persistent_profit, etc.) keep their severity.
  const statChannels = new Set(['stat_edge', 'near_threshold_z', 'low_leg_high_z']);
  for (const row of players) {
    if (row.severity === 'none' || row.legs < 5) continue;
    if (row.severity !== 'high' && row.severity !== 'medium' && row.severity !== 'low') continue;
    if (row.winQ <= 0.9) continue;
    const channels = row.qualificationChannels.split(';').filter(Boolean);
    const hasStat = channels.some((c) => statChannels.has(c));
    const hasNonStat = channels.some((c) => !statChannels.has(c));
    if (!hasStat || hasNonStat) continue;
    const oldSeverity = row.severity;
    row.severity = 'watch';
    row.qualificationChannels = 'near_threshold_z';
    const flagList = row.flags.split(';').filter((f) => f && f !== `ppm_${oldSeverity}_screen`);
    flagList.push('ppm_watch_screen');
    row.flags = flagList.join(';');
  }

  // Link same-agent sharp PPM & gsLive peers (e.g., KFLATS69/TOWN*, FRANK/J549547*, CAKEJAKE/JKK*, ANTEATER/AE*)
  const notableByAgent = new Map<string, Set<string>>();
  for (const p of players) {
    if (p.severity !== 'none' && p.agent) {
      const set = notableByAgent.get(p.agent) ?? new Set<string>();
      set.add(p.playerId);
      notableByAgent.set(p.agent, set);
    }
  }
  for (const gs of gsliveScores) {
    if (gs.severity !== 'none' && gs.agent) {
      const set = notableByAgent.get(gs.agent) ?? new Set<string>();
      set.add(gs.playerId);
      notableByAgent.set(gs.agent, set);
    }
  }
  for (const p of players) {
    if (!p.agent) continue;
    const peers = [...(notableByAgent.get(p.agent) ?? [])].filter((id) => id !== p.playerId).sort();
    p.sameAgentPeers = peers.join(';');
    if (peers.length > 0 && p.severity !== 'none') {
      p.flags = p.flags ? p.flags + ';same_agent_flagged_peer' : 'same_agent_flagged_peer';
    }
  }

  const severityOrder: Record<string, number> = { high: 0, medium: 1, low: 2, watch: 3, none: 4 };
  players.sort(
    (a, b) =>
      (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9) ||
      Math.max(b.winZ, b.profitZ) - Math.max(a.winZ, a.profitZ) ||
      b.profit - a.profit ||
      a.playerId.localeCompare(b.playerId),
  );

  const sharpPlayers = players.filter((p) => p.severity !== 'none');
  const sharpSet = new Set(sharpPlayers.map((p) => p.playerId));

  const dossierLegs: PpmLegEvidenceRow[] = [];
  const oddsBuckets: PpmOddsBucketRow[] = [];

  for (const playerId of sharpSet) {
    const p = byPlayer.get(playerId);
    if (!p) continue;
    const bucketAgg = new Map<
      string,
      {
        legs: number;
        wins: number;
        risk: number;
        profit: number;
        expWins: number;
        winVar: number;
        evSum: number;
      }
    >();
    for (const item of p.scoredLegs) {
      const { leg, marketKind, p: prob, winVar } = item;
      const won = leg.state === 'win' ? 1 : 0;
      const winZContrib = winVar > 0 ? (won - prob) / Math.sqrt(winVar) : 0;
      dossierLegs.push({
        playerId: leg.playerId,
        agent: leg.agent,
        legId: leg.id,
        betGroup: leg.betGroup,
        ticket: leg.ticket,
        eventId: leg.eventId,
        sport: leg.sport,
        league: leg.league,
        matchup: matchupOf(leg.eventDetails),
        eventDetails: leg.eventDetails,
        type: leg.type,
        marketId: leg.marketId,
        marketKind,
        market: leg.market,
        period: leg.period,
        side: leg.side,
        figure: leg.figure,
        risk: round(leg.risk, 2),
        decimalOdds: round(leg.decimalOdds, 4),
        toWin: round(Number.isFinite(leg.toWin) ? leg.toWin : 0, 2),
        result: round(leg.result, 3),
        ev: round(Number.isFinite(leg.ev) ? leg.ev : 0, 2),
        won,
        expectedWinProb: round(prob, 6),
        winZContribution: round(winZContrib, 4),
        betTimeIso: isoOf(leg.betTime),
        gradeTimeIso: isoOf(leg.gradeTime),
        state: leg.state,
        acceptType: leg.acceptType,
      });

      const bKey = oddsBucketOf(leg.decimalOdds);
      let b = bucketAgg.get(bKey);
      if (!b) {
        b = {
          legs: 0,
          wins: 0,
          risk: 0,
          profit: 0,
          expWins: 0,
          winVar: 0,
          evSum: 0,
        };
        bucketAgg.set(bKey, b);
      }
      b.legs += 1;
      b.wins += won;
      b.risk += leg.risk;
      b.profit += leg.result;
      b.expWins += prob;
      b.winVar += winVar;
      if (Number.isFinite(leg.ev)) b.evSum += leg.ev;
    }

    for (const bucket of BUCKET_ORDER) {
      const b = bucketAgg.get(bucket);
      if (!b) continue;
      oddsBuckets.push({
        playerId,
        bucket,
        legs: b.legs,
        wins: b.wins,
        risk: round(b.risk, 2),
        profit: round(b.profit, 3),
        roi: round(safeDivide(b.profit, b.risk), 6),
        expectedWins: round(b.expWins, 4),
        winZ: round(b.winVar > 0 ? (b.wins - b.expWins) / Math.sqrt(b.winVar) : 0, 4),
        evSum: round(b.evSum, 2),
      });
    }
  }

  dossierLegs.sort(
    (a, b) =>
      a.playerId.localeCompare(b.playerId) ||
      a.betTimeIso.localeCompare(b.betTimeIso) ||
      a.legId.localeCompare(b.legId),
  );

  const markets: PpmMarketEvRow[] = [...byMarket.values()]
    .map((m) => ({
      sport: m.sport,
      league: m.league,
      marketId: m.marketId,
      marketKind: m.marketKind,
      market: m.market,
      legs: m.legs,
      wins: m.wins,
      losses: m.losses,
      risk: round(m.risk, 2),
      playerProfit: round(m.playerProfit, 3),
      roi: round(safeDivide(m.playerProfit, m.risk), 6),
      evSum: round(m.evSum, 2),
      positiveEvLegs: m.positiveEvLegs,
      positiveEvShare: round(safeDivide(m.positiveEvLegs, m.legs), 6),
      avgOdds: round(safeDivide(m.oddsSum, m.legs), 4),
    }))
    .sort((a, b) => b.positiveEvLegs - a.positiveEvLegs || b.playerProfit - a.playerProfit);

  const events: PpmEventEvRow[] = [...byEvent.values()]
    .map((e) => {
      const topM = topMarketRiskEntry(e.marketRisk);
      return {
        eventId: e.eventId,
        sport: e.sport,
        league: e.league,
        matchup: e.matchup,
        topMarketId: topM?.marketId ?? 'UNKNOWN',
        topMarketKind: topM?.marketKind ?? 'other',
        topMarket: topM?.market ?? 'UNKNOWN',
        legs: e.legs,
        players: e.players.size,
        wins: e.wins,
        losses: e.losses,
        risk: round(e.risk, 2),
        playerProfit: round(e.playerProfit, 3),
        roi: round(safeDivide(e.playerProfit, e.risk), 6),
        evSum: round(e.evSum, 2),
        positiveEvLegs: e.positiveEvLegs,
        positiveEvShare: round(safeDivide(e.positiveEvLegs, e.legs), 6),
      };
    })
    .sort((a, b) => b.positiveEvLegs - a.positiveEvLegs || b.playerProfit - a.playerProfit);

  for (const [playerId, rej] of rejectedByPlayer) {
    if (rej.count < 5) continue;
    const leg = rej.sample;
    issues.push({
      severity: rej.count >= 15 ? 'medium' : 'low',
      code: 'PPM_REJECTED_PLAYER_BURST',
      legId: leg.id,
      betGroup: leg.betGroup,
      ticket: leg.ticket,
      playerId,
      eventId: leg.eventId,
      sport: leg.sport,
      league: leg.league,
      marketId: leg.marketId,
      marketKind: rej.marketKind,
      market: leg.market,
      risk: round(rej.risk, 2),
      toWin: 0,
      result: 0,
      ev: 0,
      message:
        'Player accumulated ' +
        rej.count +
        ' rejected PPM legs totaling $' +
        Math.round(rej.risk).toLocaleString('en-US') +
        ' attempted risk.',
    });
  }

  const issueSeverityOrder: Record<PpmIssueRow['severity'], number> = {
    high: 0,
    medium: 1,
    low: 2,
  };
  issues.sort(
    (a, b) =>
      issueSeverityOrder[a.severity] - issueSeverityOrder[b.severity] ||
      b.ev - a.ev ||
      b.result - a.result,
  );

  // Build PPM matching-play lead/lag (before vs after) & IP cross-reference linkage monitor
  const playerIps = new Map<string, Set<string>>();
  const playerGroups = new Map<string, Set<string>>();
  const ipToPlayers = new Map<string, Set<string>>();
  const addSetValue = (map: Map<string, Set<string>>, key: string, val: string): void => {
    if (!key || !val) return;
    let set = map.get(key);
    if (!set) {
      set = new Set<string>();
      map.set(key, set);
    }
    set.add(val);
  };
  for (const t of gsliveTickets) {
    for (const ip of t.ipAddresses) {
      addSetValue(playerIps, t.playerId, ip);
      addSetValue(ipToPlayers, ip, t.playerId);
    }
    for (const grp of t.userGroupIds) {
      addSetValue(playerGroups, t.playerId, grp);
    }
  }
  for (const l of legs) {
    if (l.ipAddress) {
      addSetValue(playerIps, l.playerId, l.ipAddress);
      addSetValue(ipToPlayers, l.ipAddress, l.playerId);
    }
    if (l.userGroupId) addSetValue(playerGroups, l.playerId, l.userGroupId);
  }

  const sharpById = new Map(sharpPlayers.map((p) => [p.playerId, p]));
  const allPpmById = new Map(players.map((p) => [p.playerId, p]));

  const legsByExactPlay = new Map<string, PpmLeg[]>();
  for (const l of legs) {
    if (!l.eventId || !l.marketId || l.betTime === null) continue;
    if (l.state === 'reject') continue;
    const rawDet = (l.eventDetails || '').toLowerCase();
    const det = (
      rawDet.includes('  ') || rawDet.includes('\t') || rawDet.includes('\n')
        ? rawDet.replace(/\s+/g, ' ')
        : rawDet
    ).trim();
    const playKey = [
      l.eventId,
      l.marketId,
      l.period.toLowerCase(),
      l.side.toLowerCase(),
      l.figure.trim(),
      det,
    ].join('|');
    let arr = legsByExactPlay.get(playKey);
    if (!arr) {
      arr = [];
      legsByExactPlay.set(playKey, arr);
    }
    arr.push(l);
  }

  interface RawMatchPair {
    sharpId: string;
    peerId: string;
    matches: Array<{
      sharpLeg: PpmLeg;
      peerLeg: PpmLeg;
      marketKind: string;
      deltaSec: number;
    }>;
  }
  const pairMatches = new Map<string, RawMatchPair>();
  for (const playLegs of legsByExactPlay.values()) {
    if (playLegs.length < 2) continue;
    const earliestByPlayer = new Map<string, PpmLeg>();
    for (const l of playLegs) {
      const cur = earliestByPlayer.get(l.playerId);
      if (!cur || (l.betTime ?? 0) < (cur.betTime ?? 0)) earliestByPlayer.set(l.playerId, l);
    }
    if (earliestByPlayer.size < 2) continue;
    const entries = [...earliestByPlayer.values()];
    for (const a of entries) {
      if (!sharpById.has(a.playerId)) continue;
      const mKind = getMarketKind(a.marketId, a.market);
      for (const b of entries) {
        if (a.playerId === b.playerId) continue;
        const bothSharp = sharpById.has(b.playerId);
        if (bothSharp && a.playerId > b.playerId) continue;
        const key = a.playerId + '||' + b.playerId;
        let cur = pairMatches.get(key);
        if (!cur) {
          cur = {
            sharpId: a.playerId,
            peerId: b.playerId,
            matches: [],
          };
          pairMatches.set(key, cur);
        }
        cur.matches.push({
          sharpLeg: a,
          peerLeg: b,
          marketKind: mKind,
          deltaSec: (b.betTime ?? 0) - (a.betTime ?? 0),
        });
      }
    }
  }

  // Ensure dedicated & low-user shared-IP pairs with any sharp player are also evaluated even with 0 matching plays
  for (const s of sharpPlayers) {
    const sIps = playerIps.get(s.playerId);
    if (!sIps) continue;
    for (const ip of sIps) {
      const users = ipToPlayers.get(ip);
      if (!users || users.size < 2) continue;
      const cls = classifySharedIp(ip, users.size);
      if (cls !== 'dedicated' && users.size > 5) continue;
      for (const peerId of users) {
        if (peerId === s.playerId) continue;
        if (sharpById.has(peerId) && s.playerId > peerId) continue;
        const key = s.playerId + '||' + peerId;
        const revKey = peerId + '||' + s.playerId;
        if (!pairMatches.has(key) && !pairMatches.has(revKey)) {
          pairMatches.set(key, { sharpId: s.playerId, peerId, matches: [] });
        }
      }
    }
  }

  const handleStemCache = new Map<string, string>();
  const getHandleStem = (id: string): string => {
    let stem = handleStemCache.get(id);
    if (stem === undefined) {
      stem = extractHandleStem(id);
      handleStemCache.set(id, stem);
    }
    return stem;
  };

  const coBetLinks: PpmCoBetLinkRow[] = [];
  for (const pair of pairMatches.values()) {
    const sRow = sharpById.get(pair.sharpId);
    if (!sRow) continue;
    const peerPpm = allPpmById.get(pair.peerId);
    const peerGs = gsMap.get(pair.peerId);
    const peerSharp = sharpById.get(pair.peerId);
    const peerAgent = peerPpm?.agent || peerGs?.agent || '';

    const aIps = playerIps.get(pair.sharpId);
    const bIps = playerIps.get(pair.peerId);
    const aIpSize = aIps?.size ?? 0;
    const bIpSize = bIps?.size ?? 0;
    const dedicatedSharedIps: string[] = [];
    const relaySharedIps: string[] = [];
    let minRelayUsers = Number.POSITIVE_INFINITY;
    if (aIps && bIps && aIpSize > 0 && bIpSize > 0) {
      for (const ip of aIps) {
        if (!bIps.has(ip)) continue;
        const uCount = ipToPlayers.get(ip)?.size ?? 1;
        if (classifySharedIp(ip, uCount) === 'dedicated') {
          dedicatedSharedIps.push(ip);
        } else {
          relaySharedIps.push(ip);
          if (uCount < minRelayUsers) minRelayUsers = uCount;
        }
      }
    }

    const matchCount = pair.matches.length;
    let syncWithin60s = 0;
    let syncWithin300s = 0;
    let peerBeforeCount = 0;
    let peerAfterCount = 0;
    let sameSecondCount = 0;
    let minAbsDelta = Number.POSITIVE_INFINITY;
    for (let i = 0; i < matchCount; i += 1) {
      const d = pair.matches[i]!.deltaSec;
      const ad = d < 0 ? -d : d;
      if (ad < minAbsDelta) minAbsDelta = ad;
      if (ad <= 60) syncWithin60s += 1;
      if (ad <= 300) syncWithin300s += 1;
      if (d < 0) peerBeforeCount += 1;
      else if (d > 0) peerAfterCount += 1;
      else sameSecondCount += 1;
    }

    const sameAgent = Boolean(sRow.agent && peerAgent && sRow.agent === peerAgent);
    const hasDedIp = dedicatedSharedIps.length > 0;
    const hasTightRelayIp =
      relaySharedIps.length > 0 && minRelayUsers <= 5 && (sameAgent || matchCount >= 2);
    const hasTightSync = syncWithin60s >= 2 || syncWithin300s >= 3;

    let sameHandleStem = false;
    let handleStemComputed = false;
    const aGrps = playerGroups.get(pair.sharpId);
    const bGrps = playerGroups.get(pair.peerId);
    let sharedUserGroups: string[] | null = null;
    const computeSharedUserGroups = (): string[] => {
      if (sharedUserGroups !== null) return sharedUserGroups;
      const out: string[] = [];
      if (aGrps && bGrps && aGrps.size > 0 && bGrps.size > 0) {
        for (const g of aGrps) {
          if (bGrps.has(g)) out.push(g);
        }
        if (out.length > 1) out.sort();
      }
      sharedUserGroups = out;
      return out;
    };

    const earlyPass = hasDedIp || hasTightRelayIp || hasTightSync || (sameAgent && matchCount >= 2);
    let distinctEvents = -1;
    if (!earlyPass) {
      if (matchCount < 2) continue;
      const stemA = getHandleStem(pair.sharpId);
      const stemB = getHandleStem(pair.peerId);
      sameHandleStem = Boolean(stemA && stemA === stemB);
      handleStemComputed = true;
      let hasStructOverlap = sameHandleStem;
      if (!hasStructOverlap) {
        hasStructOverlap = computeSharedUserGroups().length > 0;
      }
      if (!hasStructOverlap) {
        if (matchCount < 8) continue;
        if (syncWithin300s >= 2) {
          // hasHeavyOverlap is true
        } else {
          const evSet = new Set<string>();
          for (let i = 0; i < matchCount; i += 1) evSet.add(pair.matches[i]!.sharpLeg.eventId);
          distinctEvents = evSet.size;
          if (distinctEvents < 2) continue;
        }
      }
    }

    if (!handleStemComputed) {
      const stemA = getHandleStem(pair.sharpId);
      const stemB = getHandleStem(pair.peerId);
      sameHandleStem = Boolean(stemA && stemA === stemB);
    }
    const resolvedSharedGroups = computeSharedUserGroups();
    if (distinctEvents < 0) {
      const evSet = new Set<string>();
      for (let i = 0; i < matchCount; i += 1) evSet.add(pair.matches[i]!.sharpLeg.eventId);
      distinctEvents = evSet.size;
    }

    const deltas = pair.matches.map((m) => m.deltaSec).sort((x, y) => x - y);
    const medianDeltaSec =
      deltas.length > 0 ? Math.round(deltas[Math.floor(deltas.length / 2)] ?? 0) : null;
    const minAbsDeltaSec = matchCount > 0 ? Math.round(minAbsDelta) : null;

    // Price-impact & shared-play economics
    let samePriceCount = 0;
    let worseForFollowerCount = 0;
    let betterForFollowerCount = 0;
    let sharedWins = 0;
    let sharedSettled = 0;
    let sharedCombinedRisk = 0;
    let sharedCombinedProfit = 0;
    let bothPositiveEvCount = 0;
    for (const m of pair.matches) {
      const leader = m.deltaSec >= 0 ? m.sharpLeg : m.peerLeg;
      const follower = m.deltaSec >= 0 ? m.peerLeg : m.sharpLeg;
      const oddsDiff = follower.decimalOdds - leader.decimalOdds;
      if (Math.abs(oddsDiff) < 0.005) samePriceCount += 1;
      else if (oddsDiff < 0) worseForFollowerCount += 1;
      else betterForFollowerCount += 1;
      if (leader.state === 'win' || leader.state === 'lose') {
        sharedSettled += 1;
        if (leader.state === 'win') sharedWins += 1;
      }
      if (Number.isFinite(leader.risk)) sharedCombinedRisk += leader.risk;
      if (Number.isFinite(follower.risk)) sharedCombinedRisk += follower.risk;
      if (Number.isFinite(leader.result)) sharedCombinedProfit += leader.result;
      if (Number.isFinite(follower.result)) sharedCombinedProfit += follower.result;
      if (
        Number.isFinite(leader.ev) &&
        leader.ev > 0 &&
        Number.isFinite(follower.ev) &&
        follower.ev > 0
      ) {
        bothPositiveEvCount += 1;
      }
    }
    const sharedWinRate = sharedSettled > 0 ? sharedWins / sharedSettled : 0;

    let timingRole: PpmCoBetLinkRow['timingRole'] = 'mixed';
    if (matchCount === 0) {
      timingRole = 'ip_only';
    } else if (
      sameSecondCount >= Math.ceil(matchCount * 0.5) ||
      (medianDeltaSec !== null && Math.abs(medianDeltaSec) <= 5 && syncWithin60s >= 2)
    ) {
      timingRole = 'simultaneous';
    } else if (peerBeforeCount >= Math.ceil(matchCount * 0.6)) {
      timingRole = 'peer_before_leader';
    } else if (peerAfterCount >= Math.ceil(matchCount * 0.6)) {
      timingRole = 'peer_after_follower';
    }

    const ipCrossRefStatus: PpmCoBetLinkRow['ipCrossRefStatus'] =
      dedicatedSharedIps.length > 0
        ? 'dedicated_ip_match'
        : relaySharedIps.length > 0
          ? 'relay_ip_match'
          : aIpSize > 0 && bIpSize > 0
            ? 'both_have_ips_no_overlap'
            : 'missing_ip_data';

    const samePriceShare = matchCount > 0 ? samePriceCount / matchCount : 0;
    const mechanism: PpmCoBetLinkRow['mechanism'] =
      matchCount === 0 && hasDedIp
        ? 'dedicated_ip_cluster'
        : samePriceShare >= 0.6 && (syncWithin300s >= 2 || hasDedIp || matchCount >= 4)
          ? 'same_price_collar_split'
          : worseForFollowerCount > betterForFollowerCount && worseForFollowerCount >= 3
            ? 'line_moving_steam'
            : hasDedIp
              ? 'dedicated_ip_cluster'
              : timingRole === 'peer_after_follower' || timingRole === 'peer_before_leader'
                ? 'delayed_copycat'
                : 'mixed_overlap';

    let confidenceScore = 0;
    const signals: string[] = [];
    if (hasDedIp) {
      confidenceScore += 45 + Math.min(15, (dedicatedSharedIps.length - 1) * 10);
      signals.push('dedicated_ip');
    } else if (relaySharedIps.length > 0) {
      confidenceScore += minRelayUsers <= 3 ? 12 : 6;
      signals.push('relay_ip');
    }
    if (syncWithin60s >= 2) {
      confidenceScore += Math.min(35, 15 + syncWithin60s * 4);
      signals.push('sync_60s');
    } else if (syncWithin300s >= 2) {
      confidenceScore += Math.min(25, 8 + syncWithin300s * 3);
      signals.push('sync_5m');
    }
    if (matchCount >= 5) {
      confidenceScore += Math.min(20, matchCount);
      signals.push('repeat_matching_plays');
    }
    if (sameAgent) {
      confidenceScore += 18;
      signals.push('same_agent');
    }
    if (sameHandleStem) {
      confidenceScore += 14;
      signals.push('handle_stem');
    }
    if (resolvedSharedGroups.length > 0) {
      confidenceScore += 12;
      signals.push('shared_group');
    }
    if (mechanism === 'same_price_collar_split') signals.push('same_price_split');
    else if (mechanism === 'line_moving_steam') signals.push('line_moving_steam');
    if (timingRole === 'peer_before_leader') signals.push('peer_before_leader');
    else if (timingRole === 'peer_after_follower') signals.push('peer_after_follower');
    else if (timingRole === 'simultaneous') signals.push('simultaneous_betting');
    confidenceScore = Math.min(100, confidenceScore);

    const sampleMatches = [...pair.matches]
      .sort((x, y) => Math.abs(x.deltaSec) - Math.abs(y.deltaSec))
      .slice(0, 2)
      .map((m) => {
        const sign = m.deltaSec > 0 ? '+' : '';
        return (
          'ev ' +
          m.sharpLeg.eventId +
          ' [' +
          m.sharpLeg.marketId +
          '] ' +
          sign +
          Math.round(m.deltaSec) +
          's'
        );
      })
      .join(' · ');

    coBetLinks.push({
      sharpPlayerId: pair.sharpId,
      sharpSeverity: sRow.severity,
      sharpAgent: sRow.agent,
      peerPlayerId: pair.peerId,
      peerIsSharp: Boolean(peerSharp),
      peerSeverity: peerSharp?.severity ?? 'peer',
      peerAgent,
      peerLegs: peerPpm?.legs ?? 0,
      peerProfit: round(peerPpm?.profit ?? 0, 2),
      peerEvSum: round(peerPpm?.evSum ?? 0, 2),
      matchingPlays: matchCount,
      distinctEvents,
      syncWithin60s,
      syncWithin300s,
      peerBeforeCount,
      peerAfterCount,
      sameSecondCount,
      medianDeltaSec,
      minAbsDeltaSec,
      timingRole,
      sameAgent,
      sameHandleStem,
      sharedUserGroups: resolvedSharedGroups.join(';'),
      dedicatedSharedIps: dedicatedSharedIps.join(';'),
      relaySharedIps: relaySharedIps.join(';'),
      sharpIpCount: aIpSize,
      peerIpCount: bIpSize,
      ipCrossRefStatus,
      confidenceScore,
      samePriceCount,
      worseForFollowerCount,
      betterForFollowerCount,
      sharedWinRate: round(sharedWinRate, 4),
      sharedCombinedRisk: round(sharedCombinedRisk, 2),
      sharedCombinedProfit: round(sharedCombinedProfit, 2),
      bothPositiveEvCount,
      mechanism,
      signals: signals.join(';'),
      sampleMatches,
    });
  }

  coBetLinks.sort(
    (a, b) =>
      b.confidenceScore - a.confidenceScore ||
      b.syncWithin300s - a.syncWithin300s ||
      b.matchingPlays - a.matchingPlays ||
      a.sharpPlayerId.localeCompare(b.sharpPlayerId),
  );
  const topCoBetLinks = coBetLinks.slice(0, 250);

  // Channel 6: Promote high-confidence linked shadow peers (Dedicated IP OR high-conf co-bet sync) into PPM watch dossiers
  const promotedIds = new Set<string>();
  for (const link of topCoBetLinks) {
    if (link.peerIsSharp) continue;
    const isDedicatedIp = link.ipCrossRefStatus === 'dedicated_ip_match';
    const isStrongCoBet =
      (link.confidenceScore >= 60 && link.matchingPlays >= 4 && link.syncWithin300s >= 3) ||
      (link.syncWithin60s >= 4 && link.matchingPlays >= 6);
    if (!isDedicatedIp && !isStrongCoBet) continue;
    const peerRow = allPpmById.get(link.peerPlayerId);
    if (!peerRow || peerRow.severity !== 'none') continue;
    peerRow.severity = 'watch';
    peerRow.qualificationChannels = peerRow.qualificationChannels
      ? peerRow.qualificationChannels + ';syndicate_linked_peer'
      : 'syndicate_linked_peer';
    peerRow.flags = peerRow.flags
      ? peerRow.flags + ';syndicate_linked_peer'
      : 'syndicate_linked_peer';
    sharpPlayers.push(peerRow);
    sharpById.set(peerRow.playerId, peerRow);
    promotedIds.add(peerRow.playerId);
  }
  if (promotedIds.size > 0) {
    // Re-update peerIsSharp / peerSeverity on topCoBetLinks and generate dossierLegs & oddsBuckets for promoted shadow peers
    for (const link of topCoBetLinks) {
      if (promotedIds.has(link.peerPlayerId)) {
        link.peerIsSharp = true;
        link.peerSeverity = 'watch';
      }
    }
    for (const playerId of promotedIds) {
      const p = byPlayer.get(playerId);
      if (!p) continue;
      const bucketAgg = new Map<
        string,
        {
          legs: number;
          wins: number;
          risk: number;
          profit: number;
          expWins: number;
          winVar: number;
          evSum: number;
        }
      >();
      for (const item of p.scoredLegs) {
        const { leg, marketKind, p: prob, winVar } = item;
        const won = leg.state === 'win' ? 1 : 0;
        const winZContrib = winVar > 0 ? (won - prob) / Math.sqrt(winVar) : 0;
        dossierLegs.push({
          playerId: leg.playerId,
          agent: leg.agent,
          legId: leg.id,
          betGroup: leg.betGroup,
          ticket: leg.ticket,
          eventId: leg.eventId,
          sport: leg.sport,
          league: leg.league,
          matchup: matchupOf(leg.eventDetails),
          eventDetails: leg.eventDetails,
          type: leg.type,
          marketId: leg.marketId,
          marketKind,
          market: leg.market,
          period: leg.period,
          side: leg.side,
          figure: leg.figure,
          risk: round(leg.risk, 2),
          decimalOdds: round(leg.decimalOdds, 4),
          toWin: round(Number.isFinite(leg.toWin) ? leg.toWin : 0, 2),
          result: round(leg.result, 3),
          ev: round(Number.isFinite(leg.ev) ? leg.ev : 0, 2),
          won,
          expectedWinProb: round(prob, 6),
          winZContribution: round(winZContrib, 4),
          betTimeIso: isoOf(leg.betTime),
          gradeTimeIso: isoOf(leg.gradeTime),
          state: leg.state,
          acceptType: leg.acceptType,
        });
        const bKey = oddsBucketOf(leg.decimalOdds);
        const b = bucketAgg.get(bKey) ?? {
          legs: 0,
          wins: 0,
          risk: 0,
          profit: 0,
          expWins: 0,
          winVar: 0,
          evSum: 0,
        };
        bucketAgg.set(bKey, b);
        b.legs += 1;
        b.wins += won;
        b.risk += leg.risk;
        b.profit += leg.result;
        b.expWins += prob;
        b.winVar += winVar;
        if (Number.isFinite(leg.ev)) b.evSum += leg.ev;
      }
      for (const bucket of BUCKET_ORDER) {
        const b = bucketAgg.get(bucket);
        if (!b) continue;
        oddsBuckets.push({
          playerId,
          bucket,
          legs: b.legs,
          wins: b.wins,
          risk: round(b.risk, 2),
          profit: round(b.profit, 3),
          roi: round(safeDivide(b.profit, b.risk), 6),
          expectedWins: round(b.expWins, 4),
          winZ: round(b.winVar > 0 ? (b.wins - b.expWins) / Math.sqrt(b.winVar) : 0, 4),
          evSum: round(b.evSum, 2),
        });
      }
    }
    dossierLegs.sort(
      (a, b) =>
        a.playerId.localeCompare(b.playerId) ||
        a.betTimeIso.localeCompare(b.betTimeIso) ||
        a.legId.localeCompare(b.legId),
    );
    players.sort(
      (a, b) =>
        (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9) ||
        Math.max(b.winZ, b.profitZ) - Math.max(a.winZ, a.profitZ) ||
        b.profit - a.profit ||
        a.playerId.localeCompare(b.playerId),
    );
    sharpPlayers.sort(
      (a, b) =>
        (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9) ||
        Math.max(b.winZ, b.profitZ) - Math.max(a.winZ, a.profitZ) ||
        b.profit - a.profit ||
        a.playerId.localeCompare(b.playerId),
    );
  }

  // Build play-by-play co-bet evidence ledger for high-confidence pairs
  const coBetEvidence: PpmCoBetPlayRow[] = [];
  for (const link of topCoBetLinks) {
    const keepForEvidence =
      link.confidenceScore >= 55 ||
      link.ipCrossRefStatus === 'dedicated_ip_match' ||
      link.syncWithin60s >= 2;
    if (!keepForEvidence || link.matchingPlays === 0) continue;
    const pk = link.sharpPlayerId + '||' + link.peerPlayerId;
    const raw = pairMatches.get(pk);
    if (!raw) continue;
    const sharedIp = link.dedicatedSharedIps || link.relaySharedIps || '';
    const sortedMatches = [...raw.matches]
      .sort((a, b) => Math.abs(a.deltaSec) - Math.abs(b.deltaSec))
      .slice(0, 30);
    for (const m of sortedMatches) {
      const leader = m.deltaSec >= 0 ? m.sharpLeg : m.peerLeg;
      const follower = m.deltaSec >= 0 ? m.peerLeg : m.sharpLeg;
      const absDelta = Math.abs(Math.round(m.deltaSec));
      const oddsMove = round(follower.decimalOdds - leader.decimalOdds, 4);
      const priceImpact: PpmCoBetPlayRow['priceImpact'] =
        Math.abs(oddsMove) < 0.005
          ? 'same_price'
          : oddsMove < 0
            ? 'worse_for_follower'
            : 'better_for_follower';
      coBetEvidence.push({
        pairKey: pk,
        sharpPlayerId: link.sharpPlayerId,
        peerPlayerId: link.peerPlayerId,
        eventId: leader.eventId,
        sport: leader.sport,
        league: leader.league,
        marketId: leader.marketId,
        marketKind: m.marketKind,
        market: leader.market,
        eventDetails: leader.eventDetails,
        leaderId: leader.playerId,
        leaderAgent: leader.agent,
        leaderBetTimeIso: isoOf(leader.betTime),
        leaderOdds: round(leader.decimalOdds, 3),
        leaderRisk: round(Number.isFinite(leader.risk) ? leader.risk : 0, 2),
        leaderResult: round(Number.isFinite(leader.result) ? leader.result : 0, 2),
        leaderEv: round(Number.isFinite(leader.ev) ? leader.ev : 0, 2),
        leaderState: leader.state,
        followerId: follower.playerId,
        followerAgent: follower.agent,
        followerBetTimeIso: isoOf(follower.betTime),
        followerOdds: round(follower.decimalOdds, 3),
        followerRisk: round(Number.isFinite(follower.risk) ? follower.risk : 0, 2),
        followerResult: round(Number.isFinite(follower.result) ? follower.result : 0, 2),
        followerEv: round(Number.isFinite(follower.ev) ? follower.ev : 0, 2),
        followerState: follower.state,
        deltaSec: absDelta,
        oddsMove,
        priceImpact,
        sameAgent: link.sameAgent,
        sharedIp,
      });
    }
  }
  coBetEvidence.sort(
    (a, b) =>
      a.deltaSec - b.deltaSec || b.leaderRisk + b.followerRisk - (a.leaderRisk + a.followerRisk),
  );
  const topCoBetEvidence = coBetEvidence.slice(0, 600);

  // Build connected-component Firing-Order Syndicate Chains from high-confidence edges
  const strongEdges = topCoBetLinks.filter(
    (r) =>
      r.ipCrossRefStatus === 'dedicated_ip_match' ||
      r.confidenceScore >= 60 ||
      (r.syncWithin60s >= 4 && r.matchingPlays >= 6),
  );
  const adj = new Map<string, PpmCoBetLinkRow[]>();
  for (const e of strongEdges) {
    const aList = adj.get(e.sharpPlayerId) ?? [];
    aList.push(e);
    adj.set(e.sharpPlayerId, aList);
    const bList = adj.get(e.peerPlayerId) ?? [];
    bList.push(e);
    adj.set(e.peerPlayerId, bList);
  }
  const visitedNodes = new Set<string>();
  const coBetChains: PpmCoBetChainRow[] = [];
  for (const startNode of adj.keys()) {
    if (visitedNodes.has(startNode)) continue;
    const queue = [startNode];
    const compNodes = new Set<string>([startNode]);
    visitedNodes.add(startNode);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of adj.get(cur) ?? []) {
        const other = edge.sharpPlayerId === cur ? edge.peerPlayerId : edge.sharpPlayerId;
        if (!visitedNodes.has(other)) {
          visitedNodes.add(other);
          compNodes.add(other);
          queue.push(other);
        }
      }
    }
    if (compNodes.size < 2) continue;
    const compEdges = strongEdges.filter(
      (e) => compNodes.has(e.sharpPlayerId) && compNodes.has(e.peerPlayerId),
    );
    // Order nodes by net lead score: how often node bets BEFORE other nodes in the chain
    const leadScore = new Map<string, number>();
    for (const n of compNodes) leadScore.set(n, 0);
    for (const e of compEdges) {
      leadScore.set(
        e.sharpPlayerId,
        (leadScore.get(e.sharpPlayerId) ?? 0) + (e.peerAfterCount - e.peerBeforeCount),
      );
      leadScore.set(
        e.peerPlayerId,
        (leadScore.get(e.peerPlayerId) ?? 0) + (e.peerBeforeCount - e.peerAfterCount),
      );
    }
    const orderedNodes = [...compNodes].sort(
      (a, b) => (leadScore.get(b) ?? 0) - (leadScore.get(a) ?? 0) || a.localeCompare(b),
    );
    const agentsSet = new Set<string>();
    const dedIpSet = new Set<string>();
    const relayIpSet = new Set<string>();
    const grpSet = new Set<string>();
    let totalEdgeMatches = 0;
    let tightSync60s = 0;
    let samePriceTot = 0;
    for (const e of compEdges) {
      if (e.sharpAgent) agentsSet.add(e.sharpAgent);
      if (e.peerAgent) agentsSet.add(e.peerAgent);
      for (const ip of e.dedicatedSharedIps.split(';').filter(Boolean)) dedIpSet.add(ip);
      for (const ip of e.relaySharedIps.split(';').filter(Boolean)) relayIpSet.add(ip);
      for (const g of e.sharedUserGroups.split(';').filter(Boolean)) grpSet.add(g);
      totalEdgeMatches += e.matchingPlays;
      tightSync60s += e.syncWithin60s;
      samePriceTot += e.samePriceCount;
    }
    let combinedRisk = 0;
    let combinedProfit = 0;
    let sharpCount = 0;
    let shadowCount = 0;
    for (const n of orderedNodes) {
      const row = allPpmById.get(n);
      if (row) {
        combinedRisk += row.risk;
        combinedProfit += row.profit;
      }
      if (promotedIds.has(n) || !sharpById.has(n)) shadowCount += 1;
      else sharpCount += 1;
    }
    const agentsArr = [...agentsSet].sort();
    const label =
      agentsArr.length === 1
        ? agentsArr[0] + ' Ring'
        : agentsArr.slice(0, 3).join(' / ') + ' Cross-Agent Chain';
    const firingSummary = orderedNodes.join(' → ');
    coBetChains.push({
      chainId: '',
      label,
      membersOrdered: orderedNodes.join(';'),
      memberCount: orderedNodes.length,
      sharpCount,
      shadowCount,
      agents: agentsArr.join(';'),
      dedicatedIps: [...dedIpSet].sort().join(';'),
      relayIps: [...relayIpSet].sort().join(';'),
      sharedGroups: [...grpSet].sort().join(';'),
      totalEdgeMatches,
      tightSync60s,
      samePriceShare: round(totalEdgeMatches > 0 ? samePriceTot / totalEdgeMatches : 0, 4),
      combinedRisk: round(combinedRisk, 2),
      combinedProfit: round(combinedProfit, 2),
      firingSummary,
    });
  }
  coBetChains.sort(
    (a, b) =>
      (b.dedicatedIps ? 1 : 0) - (a.dedicatedIps ? 1 : 0) ||
      b.totalEdgeMatches - a.totalEdgeMatches ||
      b.memberCount - a.memberCount,
  );
  const assignedChainIds = assignPpmChainIds(
    coBetChains.map((c) => ({
      agents: c.agents,
      dedicatedIps: c.dedicatedIps,
      sharedGroups: c.sharedGroups,
      members: c.membersOrdered,
    })),
  );
  coBetChains.forEach((c, i) => {
    c.chainId = assignedChainIds[i]!;
  });

  const linkedSharpsSet = new Set<string>();
  for (const row of topCoBetLinks) {
    linkedSharpsSet.add(row.sharpPlayerId);
    if (row.peerIsSharp) linkedSharpsSet.add(row.peerPlayerId);
  }
  const coBetSummary: PpmCoBetSummary = {
    totalLinks: topCoBetLinks.length,
    sharpsWithCoBetOrIpLinks: linkedSharpsSet.size,
    sharpsWithIpCoverage: sharpPlayers.filter((s) => (playerIps.get(s.playerId)?.size ?? 0) > 0)
      .length,
    peerBeforeLeaders: topCoBetLinks.filter((r) => r.timingRole === 'peer_before_leader').length,
    peerAfterFollowers: topCoBetLinks.filter((r) => r.timingRole === 'peer_after_follower').length,
    simultaneousPairs: topCoBetLinks.filter((r) => r.timingRole === 'simultaneous').length,
    dedicatedIpMatches: topCoBetLinks.filter((r) => r.ipCrossRefStatus === 'dedicated_ip_match')
      .length,
    relayIpMatches: topCoBetLinks.filter((r) => r.ipCrossRefStatus === 'relay_ip_match').length,
    tightSync60sPairs: topCoBetLinks.filter((r) => r.syncWithin60s >= 2).length,
    chainsCount: coBetChains.length,
    promotedShadowPeers: promotedIds.size,
    evidencePlays: topCoBetEvidence.length,
  };

  const gsliveFlaggedOverlap = sharpPlayers.filter((p) => {
    const s = gsMap.get(p.playerId)?.severity;
    return s === 'low' || s === 'medium' || s === 'high';
  }).length;

  return {
    summary: {
      files: fileCount,
      legs: legs.length,
      tickets: ticketIds.size,
      events: events.length,
      players: players.length,
      gsliveOverlapPlayers,
      gsliveFlaggedOverlap,
      risk: round(totalRisk, 2),
      playerProfit: round(totalProfit, 3),
      positiveEvLegs: totalPosEvLegs,
      positiveEvSum: round(totalPosEvSum, 2),
      sharpCandidates: sharpPlayers.length,
      dossierCount: sharpPlayers.length,
      issues: issues.length,
      coBetLinks: topCoBetLinks.length,
      dedicatedIpLinks: coBetSummary.dedicatedIpMatches,
      enriched50ColLegs,
      canceledLegs,
      rejectedLegs,
      reversedCreditLegs,
      cashoutLegs,
      uncorrelatedOddsLegs,
      ...(sourceMode ? { sourceMode } : {}),
      ...(bundleTelemetry
        ? {
            bundlesLoaded: bundleTelemetry.bundlesLoaded,
            betLogTicketsLoaded: bundleTelemetry.betLogTicketsLoaded,
            eventLogTicketsLoaded: bundleTelemetry.eventLogTicketsLoaded,
            droppedBetRows: bundleTelemetry.droppedBetRows,
            ...(Object.keys(bundleTelemetry.reportErrors).length > 0
              ? { reportErrors: { ...bundleTelemetry.reportErrors } }
              : {}),
            ...(bundleTelemetry.source?.collectorVersion
              ? { collectorVersion: bundleTelemetry.source.collectorVersion }
              : {}),
          }
        : {}),
      localBotCandidates: localBotSignals.length,
      officialReport,
    },
    players,
    sharpPlayers,
    dossierLegs,
    oddsBuckets,
    markets,
    events,
    issues,
    coBetLinks: topCoBetLinks,
    coBetEvidence: topCoBetEvidence,
    coBetChains,
    coBetSummary,
    localBotSignals,
    officialReport,
    ...(bundleTelemetry ? { bundleTelemetry } : {}),
  };
}
