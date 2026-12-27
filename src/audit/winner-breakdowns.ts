import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import {
  escapeHtmlBasic,
  escapeHtmlFull,
  isPlainRecord as isRecord,
  toFiniteNumber as num,
} from '../core/coerce.ts';
import { toCsv } from './csv.ts';
import type { AuditDomainId } from './domains.ts';
import type { Fantasy402Bundle, Fantasy402Report } from './fantasy402.ts';
import { resolveMarketKind } from './market-registry.ts';
import { round2 } from './math.ts';
import type { PpmLeg, PpmPlayerScoreRow } from './ppm.ts';
import { isScorableTicket } from './scoring.ts';
import type { MarketTemplate, NormalizedTicket } from './types.ts';

export type WinnerBreakdownDimension =
  | 'domain'
  | 'channel'
  | 'betType'
  | 'subSport'
  | 'marketId'
  | 'subSport_betType'
  | 'channel_betType'
  | 'channel_subSport'
  | 'subSport_marketId';

export const WINNER_BREAKDOWN_DIMENSIONS: readonly WinnerBreakdownDimension[] = [
  'domain',
  'channel',
  'betType',
  'subSport',
  'marketId',
  'subSport_betType',
  'channel_betType',
  'channel_subSport',
  'subSport_marketId',
];

export const WINNER_DIMENSION_LABELS: Record<WinnerBreakdownDimension, string> = {
  domain: 'By Domain',
  channel: 'By Channel (writer / stage / primary player channel)',
  betType: 'By Bet Type',
  subSport: 'By Sub-Sport / League',
  marketId: 'By Market ID (within domain)',
  subSport_betType: 'Sub-Sport × Bet Type (within domain)',
  channel_betType: 'Channel × Bet Type (within domain)',
  channel_subSport: 'Channel × Sub-Sport (within domain)',
  subSport_marketId: 'Sub-Sport × Market ID (within domain)',
};

export type WinnerBreakdownRow = {
  dimension: WinnerBreakdownDimension;
  domain: AuditDomainId;
  channel: string;
  betType: string;
  subSport: string;
  marketId: string;
  marketLabel: string;
  sliceKey: string;
  metricScope: string;
  unitBasis: string;
  count: number;
  wins: number | '';
  losses: number | '';
  winRate: number | '';
  riskUsd: number | '';
  playerNetUsd: number | '';
  bookHoldPct: number | '';
  openTickets: number;
  openRiskUsd: number;
  openToWinUsd: number;
  evSumUsd: number | '';
  distinctTickets: number;
  customers: number;
  sampleFlag: string;
};

export const WINNER_BREAKDOWN_COLUMNS: readonly (keyof WinnerBreakdownRow)[] = [
  'dimension',
  'domain',
  'sliceKey',
  'marketLabel',
  'channel',
  'betType',
  'subSport',
  'marketId',
  'metricScope',
  'unitBasis',
  'count',
  'wins',
  'losses',
  'winRate',
  'riskUsd',
  'playerNetUsd',
  'bookHoldPct',
  'openTickets',
  'openRiskUsd',
  'openToWinUsd',
  'evSumUsd',
  'distinctTickets',
  'customers',
  'sampleFlag',
];

export interface WinnerDomainCard {
  domain: AuditDomainId;
  label: string;
  metricScope: string;
  settledBasis: string;
  settledCount: number;
  wins: number;
  losses: number;
  winRate: number | null;
  settledRiskUsd: number;
  playerNetUsd: number;
  bookHoldPct: number | null;
  evSumUsd: number | null;
  openTickets: number;
  openRiskUsd: number;
  openToWinUsd: number;
  countedOpenRiskExclAlertUsd: number | null;
  note: string;
}

export interface WinnerSubSportCompareRow {
  subSport: string;
  gsliveCount: number;
  gsliveWinRate: number | null;
  gsliveNetUsd: number;
  gsliveHoldPct: number | null;
  gsbuilderCount: number;
  gsbuilderWinRate: number | null;
  gsbuilderNetUsd: number;
  gsbuilderHoldPct: number | null;
}

export interface WinnerR2StateRow {
  state: string;
  wagers: number;
  legs: number;
  legRiskUsd: number;
  legResultUsd: number;
  gradeLagP50: number | null;
}

export interface WinnerF402PendingSubSportRow {
  subSport: string;
  games: number;
  wageredUsd: number;
  toWinUsd: number;
  riskSharePct: number;
}

export interface WinnerBreakdownSummary {
  generatedAt: string;
  windowText: string;
  basisNotes: string[];
  sourceWarnings: string[];
  domainCards: WinnerDomainCard[];
  subSportComparison: WinnerSubSportCompareRow[];
  r2StateRollup: {
    capturedAt: string | null;
    windowText: string;
    states: WinnerR2StateRow[];
  } | null;
  f402PendingBySubSport: {
    asOf: string | null;
    totalWageredUsd: number;
    totalToWinUsd: number;
    rows: WinnerF402PendingSubSportRow[];
  } | null;
  byDimensionCounts: Record<string, number>;
}

export interface WinnerBreakdownReport {
  summary: WinnerBreakdownSummary;
  rows: WinnerBreakdownRow[];
}

export interface WinnerBreakdownBuildInput {
  gsLiveTickets: readonly NormalizedTicket[];
  ppmLegs: readonly PpmLeg[];
  ppmPlayers: readonly PpmPlayerScoreRow[];
  marketTemplates?: Record<string, MarketTemplate>;
  fantasy402Report: Fantasy402Report;
  fantasy402Bundle?: Fantasy402Bundle | null;
  wagersByState?: Record<string, unknown> | null;
  windowText?: string;
}

interface SliceSpec {
  dimension: WinnerBreakdownDimension;
  domain: AuditDomainId;
  channel: string;
  betType: string;
  subSport: string;
  marketId: string;
  marketLabel: string;
  metricScope: string;
  unitBasis: string;
}

interface BucketAcc {
  id: number;
  spec: SliceSpec;
  count: number;
  wins: number;
  losses: number;
  risk: number;
  net: number;
  openTickets: number;
  openRisk: number;
  openToWin: number;
  evSum: number;
  hasEv: boolean;
  players: Set<number>;
  lastPlayerIdx: number;
  tickets: Set<number>;
  lastTicketIdx: number;
  marketNames: Map<number, number> | null;
}

function str(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v.trim() || fallback;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function cleanSubSport(s: unknown, fallback = 'UNKNOWN'): string {
  const u = str(s).toUpperCase();
  return u || fallback;
}

export function gsLiveBetTypeOf(
  t: Pick<NormalizedTicket, 'legCount' | 'type' | 'hasTeaser' | 'hasIfBet' | 'hasOpenParlay'>,
): string {
  if (t.hasTeaser) return 'teaser';
  if (t.hasIfBet) return 'if_bet';
  if (t.hasOpenParlay) return 'open_parlay';
  if (t.legCount > 1) return 'parlay';
  if (t.legCount === 1 && t.type === '0') return 'straight';
  if (t.legCount === 1 && (t.type === '' || t.type === 'S')) return 'straight';
  return `type_${t.type || 'unknown'}_1leg`;
}

const PPM_CHANNEL_PRIORITY = [
  'stat_edge',
  'ev_hunter',
  'high_persistent_profit',
  'low_leg_high_z',
  'gslive_flagged_overlap',
  'near_threshold_z',
];

export function ppmPrimaryChannelOf(p: PpmPlayerScoreRow | undefined): string {
  if (!p) return 'unflagged';
  const set = new Set((p.qualificationChannels || '').split(';').filter(Boolean));
  for (const c of PPM_CHANNEL_PRIORITY) {
    if (set.has(c)) return c;
  }
  if ((p.severity || 'none') !== 'none') return 'other_flagged';
  return 'unflagged';
}

function emptyBucket(id: number, spec: SliceSpec): BucketAcc {
  return {
    id,
    spec,
    count: 0,
    wins: 0,
    losses: 0,
    risk: 0,
    net: 0,
    openTickets: 0,
    openRisk: 0,
    openToWin: 0,
    evSum: 0,
    hasEv: false,
    players: new Set<number>(),
    lastPlayerIdx: -1,
    tickets: new Set<number>(),
    lastTicketIdx: -1,
    marketNames: spec.marketLabel === '' ? new Map<number, number>() : null,
  };
}

function internId(map: Map<string, number>, val: string): number {
  let id = map.get(val);
  if (id === undefined) {
    id = map.size;
    map.set(val, id);
  }
  return id;
}

function internLabel(map: Map<string, number>, names: string[], val: string): number {
  let id = map.get(val);
  if (id === undefined) {
    id = names.length;
    names.push(val);
    map.set(val, id);
  }
  return id;
}

function addSettledToBucket(
  b: BucketAcc,
  won: boolean,
  risk: number,
  net: number,
  playerIdx: number,
  ticketIdx: number,
  hasEv: boolean,
  ev: number,
): void {
  b.count += 1;
  if (won) b.wins += 1;
  else b.losses += 1;
  b.risk += risk;
  b.net += net;
  if (hasEv) {
    b.evSum += ev;
    b.hasEv = true;
  }
  if (playerIdx >= 0 && b.lastPlayerIdx !== playerIdx) {
    b.lastPlayerIdx = playerIdx;
    b.players.add(playerIdx);
  }
  if (ticketIdx >= 0 && b.lastTicketIdx !== ticketIdx) {
    b.lastTicketIdx = ticketIdx;
    b.tickets.add(ticketIdx);
  }
}

function addOpenToBucket(
  b: BucketAcc,
  risk: number,
  toWin: number,
  playerIdx: number,
  ticketIdx: number,
): void {
  b.openTickets += 1;
  b.openRisk += risk;
  b.openToWin += toWin;
  if (playerIdx >= 0 && b.lastPlayerIdx !== playerIdx) {
    b.lastPlayerIdx = playerIdx;
    b.players.add(playerIdx);
  }
  if (ticketIdx >= 0 && b.lastTicketIdx !== ticketIdx) {
    b.lastTicketIdx = ticketIdx;
    b.tickets.add(ticketIdx);
  }
}

function bucketToRow(b: BucketAcc, mLabelNames: readonly string[]): WinnerBreakdownRow {
  const s = b.spec;
  const isSettled = s.metricScope === 'settled';
  const decided = b.wins + b.losses;
  const winRate = isSettled && decided > 0 ? round6(b.wins / decided) : '';
  const holdPct = isSettled && b.risk > 0 ? round2((-b.net / b.risk) * 100) : '';
  let marketLabel = s.marketLabel;
  if (!marketLabel) {
    let bestIdx = -1;
    let bestCount = -1;
    if (b.marketNames) {
      for (const [labelIdx, cnt] of b.marketNames) {
        if (cnt > bestCount) {
          bestCount = cnt;
          bestIdx = labelIdx;
        }
      }
    }
    const topName = bestIdx >= 0 ? mLabelNames[bestIdx]! : '';
    marketLabel = topName || s.subSport || s.channel || s.betType || s.domain;
  }
  const coords = [s.channel, s.betType, s.subSport, s.marketId].filter(Boolean);
  const sliceKey = coords.length
    ? `${s.domain} · ${coords.join(' · ')}`
    : `${s.domain} · ${s.dimension}`;
  return {
    dimension: s.dimension,
    domain: s.domain,
    channel: s.channel,
    betType: s.betType,
    subSport: s.subSport,
    marketId: s.marketId,
    marketLabel,
    sliceKey,
    metricScope: s.metricScope,
    unitBasis: s.unitBasis,
    count: isSettled ? b.count : b.openTickets,
    wins: isSettled ? b.wins : '',
    losses: isSettled ? b.losses : '',
    winRate,
    riskUsd: isSettled ? round2(b.risk) : '',
    playerNetUsd: isSettled ? round2(b.net) : '',
    bookHoldPct: isSettled ? holdPct : '',
    openTickets: isSettled ? 0 : b.openTickets,
    openRiskUsd: round2(b.openRisk),
    openToWinUsd: round2(b.openToWin),
    evSumUsd: isSettled && b.hasEv ? round2(b.evSum) : '',
    distinctTickets: b.tickets.size,
    customers: b.players.size,
    sampleFlag: isSettled && b.count < 20 ? 'small_sample' : '',
  };
}

const COMP_MULT = 1_048_576;

function touchSingleBucket(
  map: Map<string, BucketAcc>,
  key: string,
  dimension: WinnerBreakdownDimension,
  domain: AuditDomainId,
  channel: string,
  betType: string,
  subSport: string,
  marketId: string,
  marketLabel: string,
  metricScope: string,
  unitBasis: string,
): BucketAcc {
  let b = map.get(key);
  if (!b) {
    b = emptyBucket(map.size, {
      dimension,
      domain,
      channel,
      betType,
      subSport,
      marketId,
      marketLabel,
      metricScope,
      unitBasis,
    });
    map.set(key, b);
  }
  return b;
}

function touchCompositeBucket(
  map: Map<number, BucketAcc>,
  key: number,
  dimension: WinnerBreakdownDimension,
  domain: AuditDomainId,
  channel: string,
  betType: string,
  subSport: string,
  marketId: string,
  marketLabel: string,
  metricScope: string,
  unitBasis: string,
): BucketAcc {
  let b = map.get(key);
  if (!b) {
    b = emptyBucket(map.size, {
      dimension,
      domain,
      channel,
      betType,
      subSport,
      marketId,
      marketLabel,
      metricScope,
      unitBasis,
    });
    map.set(key, b);
  }
  return b;
}

function bumpMarketName(b: BucketAcc, labelIdx: number): void {
  const m = b.marketNames;
  if (m !== null) m.set(labelIdx, (m.get(labelIdx) ?? 0) + 1);
}

interface F402OpenSliceInput {
  playerId: string;
  wagerType: string;
  writer: string;
  risk: number;
  toWin: number;
  legsCount: number;
  sport: string;
  wagerNumber: string;
}

export function buildF402OpenWinnerSlices(wagers: readonly F402OpenSliceInput[]): {
  rows: WinnerBreakdownRow[];
  openTickets: number;
  openRiskAllWritersUsd: number;
  openToWinAllWritersUsd: number;
  alertTickets: number;
  alertRiskUsd: number;
} {
  const chMap = new Map<string, BucketAcc>();
  const btMap = new Map<string, BucketAcc>();
  const subMap = new Map<string, BucketAcc>();
  const mktMap = new Map<string, BucketAcc>();
  const subBtMap = new Map<number, BucketAcc>();
  const chBtMap = new Map<number, BucketAcc>();
  const chSubMap = new Map<number, BucketAcc>();
  const subMktMap = new Map<number, BucketAcc>();

  const playerToIdx = new Map<string, number>();
  const ticketToIdx = new Map<string, number>();
  const subCache = new Map<string, string>();
  const mLabelNames: string[] = [];

  let openTickets = 0;
  let openRiskAll = 0;
  let openToWinAll = 0;
  let alertTickets = 0;
  let alertRisk = 0;

  for (const w of wagers) {
    openTickets += 1;
    openRiskAll += w.risk;
    openToWinAll += w.toWin;
    const writer = (w.writer || 'unknown').trim().toLowerCase() || 'unknown';
    if (writer === 'alert') {
      alertTickets += 1;
      alertRisk += w.risk;
    }
    const playerId = w.playerId.trim();
    const pIdx = playerId ? internId(playerToIdx, playerId) : -1;
    const code = (w.wagerType || 'unknown').trim() || 'unknown';
    const bt = `${code} (${w.legsCount === 1 ? '1-leg' : 'multi-leg'})`;
    const rawSport = (w.sport || '').split('/')[0] ?? '';
    let sub = subCache.get(rawSport);
    if (sub === undefined) {
      sub = cleanSubSport(rawSport, 'UNKNOWN');
      subCache.set(rawSport, sub);
    }
    const ticketId = w.wagerNumber || `${playerId}:${w.risk}`;
    const tIdx = ticketId ? internId(ticketToIdx, ticketId) : -1;

    const bCh = touchSingleBucket(
      chMap,
      writer,
      'channel',
      'fantasy402',
      writer,
      '',
      '',
      '',
      '',
      'open_liability',
      'open_ticket',
    );
    const bBt = touchSingleBucket(
      btMap,
      bt,
      'betType',
      'fantasy402',
      '',
      bt,
      '',
      '',
      '',
      'open_liability',
      'open_ticket',
    );
    const bSub = touchSingleBucket(
      subMap,
      sub,
      'subSport',
      'fantasy402',
      '',
      '',
      sub,
      '',
      '',
      'open_liability',
      'open_ticket',
    );
    const bMkt = touchSingleBucket(
      mktMap,
      '',
      'marketId',
      'fantasy402',
      '',
      '',
      '',
      '',
      '',
      'open_liability',
      'open_ticket',
    );
    const bSubBt = touchCompositeBucket(
      subBtMap,
      bSub.id * COMP_MULT + bBt.id,
      'subSport_betType',
      'fantasy402',
      '',
      bt,
      sub,
      '',
      '',
      'open_liability',
      'open_ticket',
    );
    const bChBt = touchCompositeBucket(
      chBtMap,
      bCh.id * COMP_MULT + bBt.id,
      'channel_betType',
      'fantasy402',
      writer,
      bt,
      '',
      '',
      '',
      'open_liability',
      'open_ticket',
    );
    const bChSub = touchCompositeBucket(
      chSubMap,
      bCh.id * COMP_MULT + bSub.id,
      'channel_subSport',
      'fantasy402',
      writer,
      '',
      sub,
      '',
      '',
      'open_liability',
      'open_ticket',
    );
    const bSubMkt = touchCompositeBucket(
      subMktMap,
      bSub.id * COMP_MULT + bMkt.id,
      'subSport_marketId',
      'fantasy402',
      '',
      '',
      sub,
      '',
      '',
      'open_liability',
      'open_ticket',
    );

    addOpenToBucket(bCh, w.risk, w.toWin, pIdx, tIdx);
    addOpenToBucket(bBt, w.risk, w.toWin, pIdx, tIdx);
    addOpenToBucket(bSub, w.risk, w.toWin, pIdx, tIdx);
    addOpenToBucket(bMkt, w.risk, w.toWin, pIdx, tIdx);
    addOpenToBucket(bSubBt, w.risk, w.toWin, pIdx, tIdx);
    addOpenToBucket(bChBt, w.risk, w.toWin, pIdx, tIdx);
    addOpenToBucket(bChSub, w.risk, w.toWin, pIdx, tIdx);
    addOpenToBucket(bSubMkt, w.risk, w.toWin, pIdx, tIdx);
  }

  const rows: WinnerBreakdownRow[] = [];
  for (const b of chMap.values()) rows.push(bucketToRow(b, mLabelNames));
  for (const b of btMap.values()) rows.push(bucketToRow(b, mLabelNames));
  for (const b of subMap.values()) rows.push(bucketToRow(b, mLabelNames));
  for (const b of mktMap.values()) rows.push(bucketToRow(b, mLabelNames));
  for (const b of subBtMap.values()) rows.push(bucketToRow(b, mLabelNames));
  for (const b of chBtMap.values()) rows.push(bucketToRow(b, mLabelNames));
  for (const b of chSubMap.values()) rows.push(bucketToRow(b, mLabelNames));
  for (const b of subMktMap.values()) rows.push(bucketToRow(b, mLabelNames));
  return {
    rows,
    openTickets,
    openRiskAllWritersUsd: round2(openRiskAll),
    openToWinAllWritersUsd: round2(openToWinAll),
    alertTickets,
    alertRiskUsd: round2(alertRisk),
  };
}

export function f402OpenWagersFromReport(report: Fantasy402Report): F402OpenSliceInput[] {
  return report.wagers.map((w) => ({
    playerId: w.playerId,
    wagerType: w.wagerType,
    writer: w.writer,
    risk: w.risk,
    toWin: w.toWin,
    legsCount: w.legsCount,
    sport: w.sport,
    wagerNumber: w.wagerNumber,
  }));
}

function extractR2StateRollup(
  raw: Record<string, unknown> | null | undefined,
): WinnerBreakdownSummary['r2StateRollup'] {
  if (!raw || !Array.isArray(raw.states)) return null;
  const states: WinnerR2StateRow[] = [];
  for (const item of raw.states) {
    if (!isRecord(item)) continue;
    const lag = isRecord(item.gradeLagMinutes) ? item.gradeLagMinutes.p50 : null;
    states.push({
      state: str(item.state, 'unknown'),
      wagers: num(item.wagers),
      legs: num(item.legs),
      legRiskUsd: round2(num(item.legRisk)),
      legResultUsd: round2(num(item.legResult)),
      gradeLagP50: lag === null || lag === undefined ? null : num(lag),
    });
  }
  if (states.length === 0) return null;
  const win = isRecord(raw.window) ? raw.window : {};
  const from = str(win.observedStart);
  const to = str(win.observedEnd);
  return {
    capturedAt: str(raw.capturedAt) || str(raw.generatedAt) || null,
    windowText: from && to ? `${from.slice(0, 16)} → ${to.slice(0, 16)} UTC` : 'window n/a',
    states,
  };
}

function extractF402PendingSubSports(
  bundle: Fantasy402Bundle | null | undefined,
): WinnerBreakdownSummary['f402PendingBySubSport'] {
  const lb = isRecord(bundle?.liveBets) ? bundle?.liveBets : null;
  const sum = lb && isRecord(lb.summary) ? lb.summary : null;
  const bySub = sum && isRecord(sum.bySubSport) ? sum.bySubSport : null;
  if (!bySub) return null;
  const rows: WinnerF402PendingSubSportRow[] = [];
  let totalWagered = 0;
  for (const [k, v] of Object.entries(bySub)) {
    if (!isRecord(v)) continue;
    const wageredUsd = num(v.wagered) / 100;
    totalWagered += wageredUsd;
    rows.push({
      subSport: k,
      games: num(v.games),
      wageredUsd: round2(wageredUsd),
      toWinUsd: round2(num(v.toWin) / 100),
      riskSharePct: 0,
    });
  }
  rows.sort((a, b) => b.wageredUsd - a.wageredUsd);
  for (const r of rows) {
    r.riskSharePct = totalWagered > 0 ? round2((r.wageredUsd / totalWagered) * 100) : 0;
  }
  const fresh = sum && isRecord(sum.freshness) ? str(sum.freshness.asOf) : '';
  return {
    asOf: fresh || str(lb?.generatedAt) || null,
    totalWageredUsd: round2(totalWagered),
    totalToWinUsd: round2(rows.reduce((s, r) => s + r.toWinUsd, 0)),
    rows,
  };
}

export function buildWinnerBreakdowns(input: WinnerBreakdownBuildInput): WinnerBreakdownReport {
  const templates = input.marketTemplates ?? {};
  const playerToIdx = new Map<string, number>();
  const ticketToIdx = new Map<string, number>();
  const mLabelToIdx = new Map<string, number>();
  const mLabelNames: string[] = [];
  const subSportCache = new Map<string, string>();
  const getSubSport = (raw: string): string => {
    let s = subSportCache.get(raw);
    if (s === undefined) {
      s = cleanSubSport(raw);
      subSportCache.set(raw, s);
    }
    return s;
  };

  // Per-(domain, dimension) Maps eliminate giant composite string keys and preserve tie-break order.
  const gsChMap = new Map<string, BucketAcc>();
  const gsBtMap = new Map<string, BucketAcc>();
  const gsChBtMap = new Map<number, BucketAcc>();
  const gsSubMap = new Map<string, BucketAcc>();
  const gsMktMap = new Map<string, BucketAcc>();
  const gsSubBtMap = new Map<number, BucketAcc>();
  const gsChSubMap = new Map<number, BucketAcc>();
  const gsSubMktMap = new Map<number, BucketAcc>();

  // 1. gsLive settled tickets (window-filtered, scorable non-free settled win/loss).
  // Ticket-level slices for domain/channel/betType; leg-allocated slices for marketId/subSport & combos.
  let gsCount = 0;
  let gsWins = 0;
  let gsRisk = 0;
  let gsNet = 0;
  const gsPlayers = new Set<string>();
  const gsSubs = new Map<string, { count: number; wins: number; risk: number; net: number }>();
  for (const t of input.gsLiveTickets) {
    if (!isScorableTicket(t)) continue;
    gsCount += 1;
    const won = t.settlement === 'win';
    if (won) gsWins += 1;
    gsRisk += t.bet;
    gsNet += t.groupResult;
    gsPlayers.add(t.playerId);

    const pIdx = t.playerId ? internId(playerToIdx, t.playerId) : -1;
    const tIdx = t.ticketId ? internId(ticketToIdx, t.ticketId) : -1;
    const ch = t.legs.some((l) => l.live) ? 'in_play' : 'pregame';
    const bt = gsLiveBetTypeOf(t);
    const legN = Math.max(1, t.legs.length);

    // Pure ticket-level slices: channel, betType, channel_betType (and domain)
    const bCh = touchSingleBucket(
      gsChMap,
      ch,
      'channel',
      'gslive',
      ch,
      '',
      '',
      '',
      '',
      'settled',
      'ticket',
    );
    const bBt = touchSingleBucket(
      gsBtMap,
      bt,
      'betType',
      'gslive',
      '',
      bt,
      '',
      '',
      '',
      'settled',
      'ticket',
    );
    const bChBt = touchCompositeBucket(
      gsChBtMap,
      bCh.id * COMP_MULT + bBt.id,
      'channel_betType',
      'gslive',
      ch,
      bt,
      '',
      '',
      '',
      'settled',
      'ticket',
    );
    addSettledToBucket(bCh, won, t.bet, t.groupResult, pIdx, tIdx, false, 0);
    addSettledToBucket(bBt, won, t.bet, t.groupResult, pIdx, tIdx, false, 0);
    addSettledToBucket(bChBt, won, t.bet, t.groupResult, pIdx, tIdx, false, 0);

    // Leg-allocated slices for subSport, marketId and cross-tabs with subSport (sums equal ticket totals).
    const share = 1 / legN;
    const legRisk = t.bet * share;
    const legNet = t.groupResult * share;
    for (const leg of t.legs) {
      const sub = getSubSport(leg.leagueName || leg.sportName);
      const mkt = leg.marketId ? str(leg.marketId, 'UNKNOWN') : 'UNKNOWN';
      const mLabel = `${leg.marketName || 'Market'}${leg.marketTypeCategory ? ' (' + leg.marketTypeCategory + ')' : ''}`;
      const labelIdx = internLabel(mLabelToIdx, mLabelNames, mLabel);
      let cur = gsSubs.get(sub);
      if (!cur) {
        cur = { count: 0, wins: 0, risk: 0, net: 0 };
        gsSubs.set(sub, cur);
      }
      cur.count += 1;
      if (won) cur.wins += 1;
      cur.risk += legRisk;
      cur.net += legNet;

      const bSub = touchSingleBucket(
        gsSubMap,
        sub,
        'subSport',
        'gslive',
        '',
        '',
        sub,
        '',
        '',
        'settled',
        'leg_allocated',
      );
      const bMkt = touchSingleBucket(
        gsMktMap,
        mkt,
        'marketId',
        'gslive',
        '',
        '',
        '',
        mkt,
        mLabel,
        'settled',
        'leg_allocated',
      );
      const bSubBt = touchCompositeBucket(
        gsSubBtMap,
        bSub.id * COMP_MULT + bBt.id,
        'subSport_betType',
        'gslive',
        '',
        bt,
        sub,
        '',
        '',
        'settled',
        'leg_allocated',
      );
      const bChSub = touchCompositeBucket(
        gsChSubMap,
        bCh.id * COMP_MULT + bSub.id,
        'channel_subSport',
        'gslive',
        ch,
        '',
        sub,
        '',
        '',
        'settled',
        'leg_allocated',
      );
      const bSubMkt = touchCompositeBucket(
        gsSubMktMap,
        bSub.id * COMP_MULT + bMkt.id,
        'subSport_marketId',
        'gslive',
        '',
        '',
        sub,
        mkt,
        mLabel,
        'settled',
        'leg_allocated',
      );

      addSettledToBucket(bSub, won, legRisk, legNet, pIdx, tIdx, false, 0);
      addSettledToBucket(bMkt, won, legRisk, legNet, pIdx, tIdx, false, 0);
      addSettledToBucket(bSubBt, won, legRisk, legNet, pIdx, tIdx, false, 0);
      addSettledToBucket(bChSub, won, legRisk, legNet, pIdx, tIdx, false, 0);
      addSettledToBucket(bSubMkt, won, legRisk, legNet, pIdx, tIdx, false, 0);
      bumpMarketName(bSub, labelIdx);
      bumpMarketName(bSubBt, labelIdx);
      bumpMarketName(bChSub, labelIdx);
    }
  }

  // 2. gsBuilder settled legs (per-leg stakes/results in calcTime CSV).
  const ppmChMap = new Map<string, BucketAcc>();
  const ppmBtMap = new Map<string, BucketAcc>();
  const ppmSubMap = new Map<string, BucketAcc>();
  const ppmMktMap = new Map<string, BucketAcc>();
  const ppmSubBtMap = new Map<number, BucketAcc>();
  const ppmChBtMap = new Map<number, BucketAcc>();
  const ppmChSubMap = new Map<number, BucketAcc>();
  const ppmSubMktMap = new Map<number, BucketAcc>();

  const primaryChByPlayer = new Map<string, string>();
  for (const p of input.ppmPlayers) primaryChByPlayer.set(p.playerId, ppmPrimaryChannelOf(p));
  let ppmCount = 0;
  let ppmWins = 0;
  let ppmRisk = 0;
  let ppmNet = 0;
  let ppmEv = 0;
  const ppmPlayersSet = new Set<string>();
  const ppmSubs = new Map<string, { count: number; wins: number; risk: number; net: number }>();
  const marketKindCache = new Map<string, string>();
  const mLabelByMktKey = new Map<string, { label: string; idx: number }>();

  for (const leg of input.ppmLegs) {
    if (leg.state !== 'win' && leg.state !== 'lose') continue;
    if (!(leg.risk > 0) || !Number.isFinite(leg.result)) continue;
    const won = leg.state === 'win';
    ppmCount += 1;
    if (won) ppmWins += 1;
    ppmRisk += leg.risk;
    ppmNet += leg.result;
    const evVal = Number.isFinite(leg.ev) ? leg.ev : 0;
    ppmEv += evVal;
    ppmPlayersSet.add(leg.playerId);

    const pIdx = leg.playerId ? internId(playerToIdx, leg.playerId) : -1;
    const ticketId = leg.betGroup || leg.ticket || leg.id;
    const tIdx = ticketId ? internId(ticketToIdx, ticketId) : -1;
    const ch = primaryChByPlayer.get(leg.playerId) ?? 'unflagged';
    const rawBt = (leg.type || 'unknown').toLowerCase();
    const bt = rawBt.includes('parlay') ? 'parlay' : rawBt;
    const sub = getSubSport(leg.league || leg.sport);
    const mkt = leg.marketId ? str(leg.marketId, 'UNKNOWN') : 'UNKNOWN';
    const mkCacheKey = `${mkt}\0${leg.market}`;
    let mEntry = mLabelByMktKey.get(mkCacheKey);
    if (!mEntry) {
      let mKind = marketKindCache.get(mkCacheKey);
      if (mKind === undefined) {
        mKind = resolveMarketKind(mkt, templates[mkt], leg.market);
        marketKindCache.set(mkCacheKey, mKind);
      }
      const label = `${leg.market || 'Market'} [${mKind}]`;
      mEntry = { label, idx: internLabel(mLabelToIdx, mLabelNames, label) };
      mLabelByMktKey.set(mkCacheKey, mEntry);
    }

    let cur = ppmSubs.get(sub);
    if (!cur) {
      cur = { count: 0, wins: 0, risk: 0, net: 0 };
      ppmSubs.set(sub, cur);
    }
    cur.count += 1;
    if (won) cur.wins += 1;
    cur.risk += leg.risk;
    cur.net += leg.result;

    const bCh = touchSingleBucket(
      ppmChMap,
      ch,
      'channel',
      'gsbuilder',
      ch,
      '',
      '',
      '',
      '',
      'settled',
      'leg',
    );
    const bBt = touchSingleBucket(
      ppmBtMap,
      bt,
      'betType',
      'gsbuilder',
      '',
      bt,
      '',
      '',
      '',
      'settled',
      'leg',
    );
    const bSub = touchSingleBucket(
      ppmSubMap,
      sub,
      'subSport',
      'gsbuilder',
      '',
      '',
      sub,
      '',
      '',
      'settled',
      'leg',
    );
    const bMkt = touchSingleBucket(
      ppmMktMap,
      mkt,
      'marketId',
      'gsbuilder',
      '',
      '',
      '',
      mkt,
      mEntry.label,
      'settled',
      'leg',
    );
    const bSubBt = touchCompositeBucket(
      ppmSubBtMap,
      bSub.id * COMP_MULT + bBt.id,
      'subSport_betType',
      'gsbuilder',
      '',
      bt,
      sub,
      '',
      '',
      'settled',
      'leg',
    );
    const bChBt = touchCompositeBucket(
      ppmChBtMap,
      bCh.id * COMP_MULT + bBt.id,
      'channel_betType',
      'gsbuilder',
      ch,
      bt,
      '',
      '',
      '',
      'settled',
      'leg',
    );
    const bChSub = touchCompositeBucket(
      ppmChSubMap,
      bCh.id * COMP_MULT + bSub.id,
      'channel_subSport',
      'gsbuilder',
      ch,
      '',
      sub,
      '',
      '',
      'settled',
      'leg',
    );
    const bSubMkt = touchCompositeBucket(
      ppmSubMktMap,
      bSub.id * COMP_MULT + bMkt.id,
      'subSport_marketId',
      'gsbuilder',
      '',
      '',
      sub,
      mkt,
      mEntry.label,
      'settled',
      'leg',
    );

    addSettledToBucket(bCh, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    addSettledToBucket(bBt, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    addSettledToBucket(bSub, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    addSettledToBucket(bMkt, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    addSettledToBucket(bSubBt, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    addSettledToBucket(bChBt, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    addSettledToBucket(bChSub, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    addSettledToBucket(bSubMkt, won, leg.risk, leg.result, pIdx, tIdx, true, evVal);
    bumpMarketName(bCh, mEntry.idx);
    bumpMarketName(bBt, mEntry.idx);
    bumpMarketName(bSub, mEntry.idx);
    bumpMarketName(bSubBt, mEntry.idx);
    bumpMarketName(bChBt, mEntry.idx);
    bumpMarketName(bChSub, mEntry.idx);
  }

  // 3. fantasy402 open ticker liability slices (explicitly open_liability, never settled winners).
  const f402Open = buildF402OpenWinnerSlices(f402OpenWagersFromReport(input.fantasy402Report));

  // Domain summary rows (one per domain in each domain's natural basis; F402 marked open_liability).
  const domainRows: WinnerBreakdownRow[] = [];
  const buildDomainRow = (card: WinnerDomainCard): WinnerBreakdownRow => ({
    dimension: 'domain',
    domain: card.domain,
    channel: '',
    betType: '',
    subSport: '',
    marketId: '',
    marketLabel: card.label,
    sliceKey: card.domain,
    metricScope: card.metricScope.startsWith('settled') ? 'settled' : 'open_liability',
    unitBasis: card.settledBasis || 'open_ticket',
    count: card.metricScope.startsWith('settled') ? card.settledCount : card.openTickets,
    wins: card.metricScope.startsWith('settled') ? card.wins : '',
    losses: card.metricScope.startsWith('settled') ? card.losses : '',
    winRate: card.winRate !== null ? round6(card.winRate) : '',
    riskUsd: card.metricScope.startsWith('settled') ? round2(card.settledRiskUsd) : '',
    playerNetUsd: card.metricScope.startsWith('settled') ? round2(card.playerNetUsd) : '',
    bookHoldPct: card.bookHoldPct !== null ? round2(card.bookHoldPct) : '',
    openTickets: card.openTickets,
    openRiskUsd: round2(card.openRiskUsd),
    openToWinUsd: round2(card.openToWinUsd),
    evSumUsd: card.evSumUsd !== null ? round2(card.evSumUsd) : '',
    distinctTickets: card.openTickets,
    customers: 0,
    sampleFlag: '',
  });

  const gsDecided = gsWins + (gsCount - gsWins);
  const gsCard: WinnerDomainCard = {
    domain: 'gslive',
    label: 'gsLive (settled tickets)',
    metricScope: 'settled_ticket_basis',
    settledBasis: 'ticket',
    settledCount: gsCount,
    wins: gsWins,
    losses: gsCount - gsWins,
    winRate: gsDecided > 0 ? gsWins / gsDecided : null,
    settledRiskUsd: round2(gsRisk),
    playerNetUsd: round2(gsNet),
    bookHoldPct: gsRisk > 0 ? round2((-gsNet / gsRisk) * 100) : null,
    evSumUsd: null,
    openTickets: 0,
    openRiskUsd: 0,
    openToWinUsd: 0,
    countedOpenRiskExclAlertUsd: null,
    note: `Settled non-free win/loss tickets in analysis window (${gsPlayers.size.toLocaleString('en-US')} customers). Channel = in_play vs pregame; subSport & marketId slices use leg-allocated even share of ticket risk/net.`,
  };

  const ppmDecided = ppmWins + (ppmCount - ppmWins);
  const ppmCard: WinnerDomainCard = {
    domain: 'gsbuilder',
    label: 'gsBuilder / PPM (settled legs)',
    metricScope: 'settled_leg_basis',
    settledBasis: 'leg',
    settledCount: ppmCount,
    wins: ppmWins,
    losses: ppmCount - ppmWins,
    winRate: ppmDecided > 0 ? ppmWins / ppmDecided : null,
    settledRiskUsd: round2(ppmRisk),
    playerNetUsd: round2(ppmNet),
    bookHoldPct: ppmRisk > 0 ? round2((-ppmNet / ppmRisk) * 100) : null,
    evSumUsd: round2(ppmEv),
    openTickets: 0,
    openRiskUsd: 0,
    openToWinUsd: 0,
    countedOpenRiskExclAlertUsd: null,
    note: `Settled win/lose legs (${ppmPlayersSet.size.toLocaleString('en-US')} players). Excludes cancel/reject/push/cashout/half states. Channel = exclusive primary player qualification channel (sums reconcile to domain total).`,
  };

  const fCard: WinnerDomainCard = {
    domain: 'fantasy402',
    label: 'fantasy402 (OPEN liability — not settled)',
    metricScope: 'open_liability_no_settled_feed',
    settledBasis: '',
    settledCount: 0,
    wins: 0,
    losses: 0,
    winRate: null,
    settledRiskUsd: 0,
    playerNetUsd: 0,
    bookHoldPct: null,
    evSumUsd: null,
    openTickets: f402Open.openTickets,
    openRiskUsd: f402Open.openRiskAllWritersUsd,
    openToWinUsd: f402Open.openToWinAllWritersUsd,
    countedOpenRiskExclAlertUsd: num(input.fantasy402Report.summary.openRisk),
    note: `No settled F402 win/loss feed is captured upstream — showing OPEN ticker stakes by writer channel / wagerType code (incl. ${f402Open.alertTickets} ALERT-writer tickets worth $${f402Open.alertRiskUsd.toLocaleString('en-US')}). Settled W/L shown as blank, never fabricated.`,
  };
  domainRows.push(buildDomainRow(gsCard), buildDomainRow(ppmCard), buildDomainRow(fCard));

  // Sub-sport comparison matrix for shared league-named sub-sports on gsLive & gsBuilder only
  // (F402 ticker only exposes sport family names like FOOTBALL, so F402 is shown in its own Pending bySubSport table).
  const subNames = new Set<string>([...gsSubs.keys(), ...ppmSubs.keys()]);
  const subSportComparison: WinnerSubSportCompareRow[] = [...subNames]
    .map((sub) => {
      const g = gsSubs.get(sub);
      const p = ppmSubs.get(sub);
      return {
        subSport: sub,
        gsliveCount: g?.count ?? 0,
        gsliveWinRate: g && g.count > 0 ? round4(g.wins / g.count) : null,
        gsliveNetUsd: round2(g?.net ?? 0),
        gsliveHoldPct: g && g.risk > 0 ? round2((-g.net / g.risk) * 100) : null,
        gsbuilderCount: p?.count ?? 0,
        gsbuilderWinRate: p && p.count > 0 ? round4(p.wins / p.count) : null,
        gsbuilderNetUsd: round2(p?.net ?? 0),
        gsbuilderHoldPct: p && p.risk > 0 ? round2((-p.net / p.risk) * 100) : null,
      };
    })
    .sort(
      (a, b) =>
        b.gsliveCount * 10 + b.gsbuilderCount * 2 - (a.gsliveCount * 10 + a.gsbuilderCount * 2),
    )
    .slice(0, 20);

  const rows: WinnerBreakdownRow[] = [...domainRows];
  const pushBuckets = (m: ReadonlyMap<unknown, BucketAcc>): void => {
    for (const b of m.values()) rows.push(bucketToRow(b, mLabelNames));
  };
  pushBuckets(gsChMap);
  pushBuckets(gsBtMap);
  pushBuckets(gsChBtMap);
  pushBuckets(gsSubMap);
  pushBuckets(gsMktMap);
  pushBuckets(gsSubBtMap);
  pushBuckets(gsChSubMap);
  pushBuckets(gsSubMktMap);
  pushBuckets(ppmChMap);
  pushBuckets(ppmBtMap);
  pushBuckets(ppmSubMap);
  pushBuckets(ppmMktMap);
  pushBuckets(ppmSubBtMap);
  pushBuckets(ppmChBtMap);
  pushBuckets(ppmChSubMap);
  pushBuckets(ppmSubMktMap);
  const dimOrder = new Map<string, number>(WINNER_BREAKDOWN_DIMENSIONS.map((d, i) => [d, i]));
  const sortRisk = (r: WinnerBreakdownRow): number =>
    r.metricScope === 'settled' ? num(r.riskUsd) : num(r.openRiskUsd);
  rows.sort((a, b) => {
    const da = dimOrder.get(a.dimension) ?? 99;
    const db = dimOrder.get(b.dimension) ?? 99;
    if (da !== db) return da - db;
    const dd = a.domain.localeCompare(b.domain);
    if (dd !== 0) return dd;
    return sortRisk(b) - sortRisk(a);
  });

  const byDimensionCounts: Record<string, number> = {};
  for (const d of WINNER_BREAKDOWN_DIMENSIONS) byDimensionCounts[d] = 0;
  for (const r of rows) byDimensionCounts[r.dimension] = (byDimensionCounts[r.dimension] ?? 0) + 1;

  const basisNotes = [
    'Settled winners are computed ONLY for domains with settled outcomes: gsLive (ticket basis, isScorableTicket non-free settled win/loss) and gsBuilder (leg basis, state win/lose only — cancel/reject/push/cashout/half legs excluded from win rate).',
    'winRate = wins / (wins + losses) as a decimal 0..1. bookHoldPct = -playerNetUsd / riskUsd * 100 (positive = book profit hold, negative = bettors won net). playerNetUsd > 0 means customers won net.',
    'Channel meaning is domain-specific and never mixed across domains: fantasy402 = ticket writer channel (internet/alert/gslive/gsbuilder/blocked), gsLive = in_play/pregame betting stage, gsBuilder = exclusive primary player qualification channel (priority stat_edge > ev_hunter > high_persistent_profit > low_leg_high_z > gslive_flagged_overlap > near_threshold_z).',
    'marketId is domain-scoped (never pooled by bare marketId across books). On gsLive, marketId/subSport slices use unitBasis=leg_allocated (even share 1/legCount of ticket risk & net per leg, so sums match exact ticket totals; wins/losses are leg counts). On gsBuilder all settled rows are unitBasis=leg.',
    'fantasy402 has NO settled win/loss feed captured upstream (liveWagers = open ticker; live-bets = /Report/Pending open liability). fantasy402 rows therefore use metricScope=open_liability with winRate/riskUsd/playerNetUsd/bookHoldPct intentionally blank.',
    'F402 ticker subSport on slices is the leg SPORT family (FOOTBALL/BASKETBALL/HOCKEY), not NFL/NCAA sub-sport — use f402PendingBySubSport (from /Report/Pending bySubSport) for NFL/College-level open liability, and compare F402 sub-sports separately from gsLive/gsBuilder league labels.',
  ];

  const sourceWarnings: string[] = [];
  const pend = extractF402PendingSubSports(input.fantasy402Bundle);
  const r2States = extractR2StateRollup(input.wagersByState);
  if (r2States) {
    sourceWarnings.push(
      `R2 wagers-by-state/latest.json (kind=gslive-wagers, captured ${r2States.capturedAt ?? 'n/a'}, window ${r2States.windowText}) is an independent gsLive rollup over its own window — compare state totals to that window, not the local analysis window.`,
    );
  }
  if (pend) {
    sourceWarnings.push(
      `fantasy402 f402PendingBySubSport comes from /cloud/api/Report/Pending (asOf ${pend.asOf ?? 'n/a'}, $${pend.totalWageredUsd.toLocaleString('en-US')} pending wagered) — pending liability snapshot, different source/window from the getBetTicker open-ticket feed.`,
    );
  }

  return {
    summary: {
      generatedAt: new Date().toISOString(),
      windowText: input.windowText ?? 'analysis window per run options',
      basisNotes,
      sourceWarnings,
      domainCards: [gsCard, ppmCard, fCard],
      subSportComparison,
      r2StateRollup: r2States,
      f402PendingBySubSport: pend,
      byDimensionCounts,
    },
    rows,
  };
}

function csvRowsToSliceInputs(rows: readonly Record<string, string>[]): F402OpenSliceInput[] {
  return rows.map((r) => ({
    playerId: str(r.playerId),
    wagerType: str(r.wagerType),
    writer: str(r.writer),
    risk: num(r.risk),
    toWin: num(r.toWin),
    legsCount: num(r.legsCount) || 1,
    sport: str(r.sport),
    wagerNumber: str(r.wagerNumber),
  }));
}

// Live in-memory refresh for the F402 open-liability rows inside an AuditBotStore-shaped object.
export function refreshF402OpenWinnerSlicesInStore(store: {
  fantasy402Wagers: Array<Record<string, string>>;
  fantasy402Summary: Record<string, unknown>;
  winnerBreakdownRows: Array<Record<string, string>>;
  winnerBreakdownSummary: WinnerBreakdownSummary | null;
}): void {
  const open = buildF402OpenWinnerSlices(csvRowsToSliceInputs(store.fantasy402Wagers));
  const nonF402 = store.winnerBreakdownRows.filter((r) => r.domain !== 'fantasy402');
  const toStrRow = (r: WinnerBreakdownRow): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(r)) {
      out[k] =
        v === null || v === undefined
          ? ''
          : typeof v === 'string'
            ? v
            : typeof v === 'number' || typeof v === 'boolean'
              ? String(v)
              : '';
    }
    return out;
  };
  const domRowObj: WinnerBreakdownRow = {
    dimension: 'domain',
    domain: 'fantasy402',
    channel: '',
    betType: '',
    subSport: '',
    marketId: '',
    marketLabel: 'fantasy402 (OPEN liability — not settled)',
    sliceKey: 'fantasy402',
    metricScope: 'open_liability',
    unitBasis: 'open_ticket',
    count: open.openTickets,
    wins: '',
    losses: '',
    winRate: '',
    riskUsd: '',
    playerNetUsd: '',
    bookHoldPct: '',
    openTickets: open.openTickets,
    openRiskUsd: open.openRiskAllWritersUsd,
    openToWinUsd: open.openToWinAllWritersUsd,
    evSumUsd: '',
    distinctTickets: open.openTickets,
    customers: 0,
    sampleFlag: '',
  };
  store.winnerBreakdownRows = [domRowObj, ...open.rows].map(toStrRow).concat(nonF402);
  if (store.winnerBreakdownSummary) {
    store.winnerBreakdownSummary.domainCards = store.winnerBreakdownSummary.domainCards.map((c) =>
      c.domain === 'fantasy402'
        ? {
            ...c,
            openTickets: open.openTickets,
            openRiskUsd: open.openRiskAllWritersUsd,
            openToWinUsd: open.openToWinAllWritersUsd,
            countedOpenRiskExclAlertUsd: num(store.fantasy402Summary.openRisk),
            note: `Live F402 open ticker refreshed ${new Date().toISOString()}: ${open.openTickets} open tickets, $${open.openRiskAllWritersUsd.toLocaleString('en-US')} stake across all writers ($${open.alertRiskUsd.toLocaleString('en-US')} on ALERT writer, ${open.alertTickets} tickets). Settled W/L unavailable upstream.`,
          }
        : c,
    );
  }
}

function esc(v: unknown): string {
  return escapeHtmlBasic(str(v));
}

function fmtMoney(n: number | '' | null | undefined): string {
  if (n === '' || n === null || n === undefined) return '—';
  return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
}

function fmtPct(v: number | '' | null | undefined, digits = 1): string {
  if (v === '' || v === null || v === undefined) return '—';
  return (v * 100).toFixed(digits) + '%';
}

export function buildWinnerBreakdownsHtml(report: WinnerBreakdownReport): string {
  const s = report.summary;
  // Compact array payload for client-side filtering (all rows embedded so offline HTML works with zero server).
  const compact = report.rows.map((r) => [
    r.dimension,
    r.domain,
    r.channel,
    r.betType,
    r.subSport,
    r.marketId,
    r.marketLabel,
    r.metricScope,
    r.unitBasis,
    r.count,
    r.wins,
    r.losses,
    r.winRate,
    r.riskUsd,
    r.playerNetUsd,
    r.bookHoldPct,
    r.openRiskUsd,
    r.openToWinUsd,
    r.evSumUsd,
    r.customers,
    r.sampleFlag,
  ]);
  const cardsHtml = s.domainCards
    .map(
      (c) =>
        `<div class="card"><div class="muted">${esc(c.label)}</div>` +
        `<div class="kpi">${c.metricScope.startsWith('settled') ? fmtPct(c.winRate) : 'OPEN'} </div>` +
        `<div class="muted">` +
        (c.metricScope.startsWith('settled')
          ? `${c.settledCount.toLocaleString('en-US')} ${c.settledBasis}s (${c.wins}W-${c.losses}L)<br>Risk ${fmtMoney(c.settledRiskUsd)} · Player net <b style="color:${c.playerNetUsd > 0 ? '#f87171' : '#34d399'}">${fmtMoney(c.playerNetUsd)}</b><br>Book hold ${c.bookHoldPct !== null ? c.bookHoldPct.toFixed(2) + '%' : '—'}${c.evSumUsd !== null ? ' · EV sum ' + fmtMoney(c.evSumUsd) : ''}`
          : `${c.openTickets.toLocaleString('en-US')} open tix · Stake ${fmtMoney(c.openRiskUsd)}<br>To-win ${fmtMoney(c.openToWinUsd)} · Ex-ALERT book risk ${fmtMoney(c.countedOpenRiskExclAlertUsd)}`) +
        `</div></div>`,
    )
    .join('');

  const matrixRows = s.subSportComparison
    .slice(0, 15)
    .map(
      (m) =>
        `<tr><td><b>${esc(m.subSport)}</b></td><td>${m.gsliveCount.toLocaleString('en-US')}</td><td>${fmtPct(m.gsliveWinRate)}</td><td style="color:${m.gsliveNetUsd > 0 ? '#f87171' : '#34d399'}">${fmtMoney(m.gsliveNetUsd)}</td><td>${m.gsliveHoldPct !== null ? m.gsliveHoldPct.toFixed(1) + '%' : '—'}</td><td>${m.gsbuilderCount.toLocaleString('en-US')}</td><td>${fmtPct(m.gsbuilderWinRate)}</td><td style="color:${m.gsbuilderNetUsd > 0 ? '#f87171' : '#34d399'}">${fmtMoney(m.gsbuilderNetUsd)}</td><td>${m.gsbuilderHoldPct !== null ? m.gsbuilderHoldPct.toFixed(1) + '%' : '—'}</td></tr>`,
    )
    .join('');

  const pendHtml = s.f402PendingBySubSport
    ? `<h2>🔵 Fantasy402 Pending Liability by Sub-Sport (/Report/Pending)</h2><div class="card" style="overflow-x:auto"><table><thead><tr><th>Sub-Sport</th><th>Games</th><th>Pending Wagered</th><th>To Win</th><th>Risk Share</th></tr></thead><tbody>${s.f402PendingBySubSport.rows
        .slice(0, 25)
        .map(
          (r) =>
            `<tr><td><b>${esc(r.subSport)}</b></td><td>${r.games}</td><td>${fmtMoney(r.wageredUsd)}</td><td>${fmtMoney(r.toWinUsd)}</td><td>${r.riskSharePct}%</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : '';

  const r2Html = s.r2StateRollup
    ? `<h2>📦 R2 wagers-by-state gsLive State Cross-Check (independent window)</h2><div class="card" style="overflow-x:auto"><div class="muted">Captured ${esc(s.r2StateRollup.capturedAt ?? '')} · Window ${esc(s.r2StateRollup.windowText)}</div><table><thead><tr><th>Wager State</th><th>Wagers</th><th>Legs</th><th>Leg Risk</th><th>Leg Net Result</th><th>Grade Lag P50 (min)</th></tr></thead><tbody>${s.r2StateRollup.states
        .map(
          (r) =>
            `<tr><td><code>${esc(r.state)}</code></td><td>${r.wagers.toLocaleString('en-US')}</td><td>${r.legs.toLocaleString('en-US')}</td><td>${fmtMoney(r.legRiskUsd)}</td><td>${fmtMoney(r.legResultUsd)}</td><td>${r.gradeLagP50 ?? '—'}</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : '';

  const dimOptions = WINNER_BREAKDOWN_DIMENSIONS.map(
    (d) => `<option value="${escapeHtmlFull(d)}">${esc(WINNER_DIMENSION_LABELS[d] ?? d)}</option>`,
  ).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Winners &amp; P&amp;L Breakdowns by Domain / Channel / Market / Sub-Sport</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#0a0e17;color:#e5e7eb;margin:0;padding:22px;line-height:1.45}h1{margin:0 0 8px}h2{margin-top:26px;font-size:17px;color:#93c5fd}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}.card{background:#111827;border:1px solid #1f2937;border-radius:10px;padding:14px;margin-bottom:10px}.kpi{font-size:26px;font-weight:700}.muted{color:#94a3b8;font-size:12px}table{width:100%;border-collapse:collapse;font-size:12px}th,td{padding:7px 8px;border-bottom:1px solid #1f2937;text-align:left;vertical-align:top}th{color:#93c5fd}select,input{background:#0f172a;color:#e5e7eb;border:1px solid #334155;border-radius:8px;padding:8px 10px;font-size:13px;margin-right:8px;margin-bottom:8px}.pos{color:#34d399}.neg{color:#f87171}</style></head><body>
<h1>🏆 Winners, P&amp;L &amp; Liability Breakdowns Across Domains</h1>
<div class="muted">Generated ${esc(s.generatedAt)} · Window: ${esc(s.windowText)}</div>
<div class="grid" style="margin-top:14px">${cardsHtml}</div>
<div class="card" style="border-color:#f59e0b"><b>Basis &amp; Scope Rules (read before comparing)</b><ul>${s.basisNotes.map((n) => `<li class="muted">${esc(n)}</li>`).join('')}${s.sourceWarnings.map((n) => `<li style="color:#fbbf24;font-size:12px">${esc(n)}</li>`).join('')}</ul></div>
<h2>🆚 Sub-Sport / League Comparison (gsLive vs gsBuilder settled — shared league labels)</h2>
<div class="card" style="overflow-x:auto"><table><thead><tr><th>Sub-Sport</th><th>gsLive legs</th><th>gsLive win%</th><th>gsLive player net</th><th>gsLive hold</th><th>gsB legs</th><th>gsB win%</th><th>gsB player net</th><th>gsB hold</th></tr></thead><tbody>${matrixRows}</tbody></table></div>
${pendHtml}
${r2Html}
<h2>🔎 Interactive Slice Explorer (all ${report.rows.length.toLocaleString('en-US')} rows)</h2>
<div class="card">
<select id="dim">${dimOptions}</select>
<select id="dom"><option value="">All domains</option><option value="gslive">gslive</option><option value="gsbuilder">gsbuilder</option><option value="fantasy402">fantasy402</option></select>
<select id="sort"><option value="risk">Sort by risk</option><option value="net">Sort by player net</option><option value="winRate">Sort by win rate</option><option value="hold">Sort by book hold %</option></select>
<input id="q" placeholder="Filter channel, betType, subSport, marketId, label…" size="36">
<span class="muted" id="cnt"></span>
<div style="overflow-x:auto;margin-top:8px"><table><thead><tr><th>Domain</th><th>Channel</th><th>Bet Type</th><th>Sub-Sport</th><th>Mkt ID</th><th>Market / Label</th><th>Basis</th><th>Count</th><th>W-L</th><th>Win%</th><th>Risk $</th><th>Player Net</th><th>Hold%</th><th>Open Risk $</th></tr></thead><tbody id="tb"></tbody></table></div>
</div>
<script>
const DATA = ${JSON.stringify(compact)};
const dimEl = document.getElementById('dim'), domEl = document.getElementById('dom'), sortEl = document.getElementById('sort'), qEl = document.getElementById('q');
function fm(v) { return v === '' || v === null || v === undefined ? '—' : (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US'); }
function fp(v) { return v === '' || v === null || v === undefined ? '—' : (v * 100).toFixed(1) + '%'; }
function esc(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function render() {
  const dim = dimEl.value, dom = domEl.value, q = qEl.value.trim().toLowerCase(), sort = sortEl.value;
  let rows = DATA.filter(r => r[0] === dim && (!dom || r[1] === dom));
  if (q) rows = rows.filter(r => (r[2] + ' ' + r[3] + ' ' + r[4] + ' ' + r[5] + ' ' + r[6]).toLowerCase().includes(q));
  const val = (r) => {
    if (sort === 'winRate') return r[12] === '' ? -1 : r[12];
    if (sort === 'hold') return r[15] === '' ? -999 : r[15];
    if (sort === 'net') return r[14] === '' ? -1e18 : r[14];
    return r[13] === '' ? (r[16] || 0) : r[13];
  };
  rows.sort((a, b) => val(b) - val(a));
  document.getElementById('cnt').textContent = rows.length.toLocaleString('en-US') + ' slices (showing top ' + Math.min(300, rows.length) + ')';
  document.getElementById('tb').innerHTML = rows.slice(0, 300).map(r =>
    '<tr><td><b>' + esc(r[1]) + '</b></td><td>' + esc(r[2] || '—') + '</td><td>' + esc(r[3] || '—') + '</td><td>' + esc(r[4] || '—') + '</td><td>' + esc(r[5] || '—') + '</td><td>' + esc(r[6] || '') + (r[20] ? ' <span class="neg">*</span>' : '') + '</td><td class="muted">' + esc(r[8]) + '</td><td>' + Number(r[9]).toLocaleString('en-US') + '</td><td>' + (r[10] === '' ? '—' : r[10] + '-' + r[11]) + '</td><td>' + fp(r[12]) + '</td><td>' + fm(r[13]) + '</td><td class="' + (r[14] > 0 ? 'neg' : 'pos') + '">' + fm(r[14]) + '</td><td>' + (r[15] === '' ? '—' : Number(r[15]).toFixed(1) + '%') + '</td><td>' + (r[16] ? fm(r[16]) : '—') + '</td></tr>'
  ).join('');
}
dimEl.onchange = render; domEl.onchange = render; sortEl.onchange = render; qEl.oninput = render;
render();
</script></body></html>`;
}

export async function writeWinnerBreakdownOutputs(
  outDir: string,
  report: WinnerBreakdownReport,
): Promise<void> {
  const dir = join(outDir, 'winner_breakdowns');
  await mkdir(dir, { recursive: true });
  await Promise.all([
    Bun.write(
      join(outDir, 'winner_breakdowns_summary.json'),
      `${JSON.stringify(report.summary, null, 2)}\n`,
    ),
    Bun.write(join(outDir, 'winner_breakdowns.csv'), toCsv(WINNER_BREAKDOWN_COLUMNS, report.rows)),
    Bun.write(join(dir, 'index.html'), buildWinnerBreakdownsHtml(report)),
  ]);
}
