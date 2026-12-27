import { round, round2 } from './math.ts';
import type { ProfileDomain, ProfileLeg } from './profiling-data.ts';
import { baseStemOf } from './profiling-data.ts';

export const SLICE_DIMENSIONS = [
  'sport',
  'subSport',
  'period',
  'periodGroup',
  'market',
  'marketKind',
  'marketId',
  'betType',
  'profile',
  'agent',
  'sport_period',
  'subSport_period',
  'market_period',
  'marketKind_period',
  'market_subSport',
  'player',
  'player_sport',
  'player_period',
  'subSport_market_period',
] as const;

export type SliceDimension = (typeof SLICE_DIMENSIONS)[number];

export type SliceDomainScope = 'all' | ProfileDomain;

export const SLICE_SORT_FIELDS = [
  'netUsd',
  'winRate',
  'riskUsd',
  'legs',
  'latencyP90',
  'latencyMedian',
  'slippageBps',
  'evBps',
  'clvBps',
  'holdPct',
] as const;

export type SliceSortField = (typeof SLICE_SORT_FIELDS)[number];

export interface DomainSliceStats {
  legs: number;
  playerNetUsd: number;
  openRiskUsd: number;
}

export interface SliceBreakdownRow {
  dimension: SliceDimension;
  scopeDomain: SliceDomainScope;
  sliceKey: string;
  label: string;
  sport: string;
  subSport: string;
  period: string;
  market: string;
  marketKind: string;
  rawPeriods: string[];
  legs: number;
  settledLegs: number;
  openLegs: number;
  tickets: number;
  customers: number;
  wins: number;
  losses: number;
  pushes: number;
  winRate: number | null;
  settledRiskUsd: number;
  openRiskUsd: number;
  playerNetUsd: number;
  roi: number | null;
  bookHoldPct: number | null;
  avgOdds: number | null;
  byDomain: Record<ProfileDomain, DomainSliceStats>;
  /** gsLive accepted odds vs requested/opening odds — price slippage proxy, NOT closing CLV. */
  slippageLegs: number;
  slippageAvgBps: number | null;
  slippageMedianBps: number | null;
  slippagePositiveShare: number | null;
  /** PPM model EV (leg.ev > 0 = positive EV leg per ppm.ts convention). */
  evLegs: number;
  evSumUsd: number | null;
  evEdgeBps: number | null;
  positiveEvLegShare: number | null;
  uncorrelatedLegs: number;
  uncorrelatedEdgeBpsAvg: number | null;
  /** True per-leg closing-line CLV from price-snapshot clv_report rows (when snapshots exist). */
  clvLegs: number;
  clvBpsAvg: number | null;
  /** Customer-level measured clvBps from customer-patterns for customers active in this slice. */
  customerClvCount: number;
  customerClvBpsAvg: number | null;
  latencyLegs: number;
  medianAcceptSec: number | null;
  p90AcceptSec: number | null;
  maxAcceptSec: number | null;
  medianDelaySec: number | null;
  medianAcceptMinusDelaySec: number | null;
  overrun5sCount: number;
  overrun20sCount: number;
  delayBypassCount: number;
  acceptAnyMoveCount: number;
  acceptAnyMoveRate: number | null;
  suppTriggerCount: number;
  suppRejectCount: number;
  nonOmegaCount: number;
  medianGradeAfterResultSec: number | null;
  negativeGradeLagCount: number;
  betToGradeMedianHours: number | null;
  topPlayers: Array<{ playerId: string; netUsd: number; legs: number }>;
}

export interface AggregateSlicesArgs {
  dimension: SliceDimension;
  scopeDomain?: SliceDomainScope;
  playerIds?: readonly string[];
  agent?: string;
  sport?: string;
  subSport?: string;
  period?: string;
  market?: string;
  marketKind?: string;
  marketId?: string;
  betType?: string;
  profile?: string;
  sortBy?: SliceSortField;
  sortOrder?: 'desc' | 'asc';
  minCount?: number;
  limit?: number;
  offset?: number;
  skipMatchedPlayers?: boolean;
}

export interface AggregateSlicesResult {
  totalMatched: number;
  totalSlices: number;
  matchedLegs: number;
  matchedPlayers: number;
  returned: number;
  rows: SliceBreakdownRow[];
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function sortValOf(r: SliceBreakdownRow, sortBy: string): number | null {
  switch (sortBy) {
    case 'netUsd':
      return r.playerNetUsd;
    case 'winRate':
      return r.winRate;
    case 'riskUsd':
      return r.settledRiskUsd;
    case 'legs':
      return r.legs;
    case 'latencyP90':
      return r.p90AcceptSec;
    case 'latencyMedian':
      return r.medianAcceptSec;
    case 'slippageBps':
      return r.slippageAvgBps;
    case 'evBps':
      return r.evEdgeBps;
    case 'clvBps':
      return r.clvBpsAvg ?? r.customerClvBpsAvg;
    case 'holdPct':
      return r.bookHoldPct;
    default:
      return r.legs;
  }
}

export function medianOf(values: readonly number[]): number | null {
  const len = values.length;
  if (len === 0) return null;
  if (len === 1) return round(values[0]!, 3);
  if (len === 2) return round((values[0]! + values[1]!) / 2, 3);
  const s = Float64Array.from(values);
  s.sort();
  const mid = Math.floor(len / 2);
  const v = len % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
  return round(v, 3);
}

export function percentileOf(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = Float64Array.from(values);
  s.sort();
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return round(s[idx]!, 3);
}

function safeDiv(n: number, d: number): number | null {
  return d > 0 ? n / d : null;
}

function upper(s: string): string {
  return s.trim().toUpperCase();
}

export function customerClvMaps(rows: readonly Record<string, unknown>[]): {
  byId: Map<string, number>;
  byStem: Map<string, number[]>;
} {
  const byId = new Map<string, number>();
  const byStem = new Map<string, number[]>();
  for (const r of rows) {
    const id = strOf(r.customerId).trim().toUpperCase();
    if (!id) continue;
    const clvRaw = r.clvBps;
    if (clvRaw === null || clvRaw === undefined || clvRaw === '') continue;
    const clv = Number(clvRaw);
    if (!Number.isFinite(clv)) continue;
    byId.set(id, clv);
    const stem = baseStemOf(id);
    if (stem) {
      const list = byStem.get(stem) ?? [];
      list.push(clv);
      byStem.set(stem, list);
    }
  }
  return { byId, byStem };
}

function strOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return '';
}

function dimKey(leg: ProfileLeg, dim: SliceDimension): string {
  switch (dim) {
    case 'sport':
      return leg.sport || 'UNKNOWN';
    case 'subSport':
      return leg.subSport || 'UNKNOWN';
    case 'period':
      return leg.canonicalPeriod;
    case 'periodGroup':
      return leg.periodGroup || 'UNKNOWN';
    case 'market':
      return leg.canonicalMarket;
    case 'marketKind':
      return leg.marketKind || 'UNKNOWN';
    case 'marketId':
      return `${leg.domain}:${leg.marketId || 'UNKNOWN'}`;
    case 'betType':
      return leg.betType || 'unknown';
    case 'profile':
      return leg.profile || 'unassigned';
    case 'agent':
      return leg.agent || 'UNKNOWN';
    case 'sport_period':
      return `${leg.sport}|${leg.canonicalPeriod}`;
    case 'subSport_period':
      return `${leg.subSport || 'UNKNOWN'}|${leg.canonicalPeriod}`;
    case 'market_period':
      return `${leg.canonicalMarket}|${leg.canonicalPeriod}`;
    case 'marketKind_period':
      return `${leg.marketKind}|${leg.canonicalPeriod}`;
    case 'market_subSport':
      return `${leg.canonicalMarket}|${leg.subSport || 'UNKNOWN'}`;
    case 'player':
      return (leg.playerId || 'UNKNOWN').toUpperCase();
    case 'player_sport':
      return `${(leg.playerId || 'UNKNOWN').toUpperCase()}|${leg.sport}`;
    case 'player_period':
      return `${(leg.playerId || 'UNKNOWN').toUpperCase()}|${leg.canonicalPeriod}`;
    case 'subSport_market_period':
      return `${leg.subSport || 'UNKNOWN'}|${leg.canonicalMarket}|${leg.canonicalPeriod}`;
    default:
      return 'UNKNOWN';
  }
}

function dimParts(leg: ProfileLeg, dim: SliceDimension): { key: string; label: string } {
  switch (dim) {
    case 'sport':
      return { key: leg.sport || 'UNKNOWN', label: leg.sport || 'UNKNOWN' };
    case 'subSport':
      return { key: leg.subSport || 'UNKNOWN', label: leg.subSport || 'UNKNOWN' };
    case 'period':
      return { key: leg.canonicalPeriod, label: leg.canonicalPeriod };
    case 'periodGroup':
      return { key: leg.periodGroup || 'UNKNOWN', label: leg.periodGroup || 'UNKNOWN' };
    case 'market':
      return { key: leg.canonicalMarket, label: leg.canonicalMarket };
    case 'marketKind':
      return {
        key: leg.marketKind || 'UNKNOWN',
        label: leg.marketKind || leg.marketLabel || 'UNKNOWN',
      };
    case 'marketId':
      return {
        key: `${leg.domain}:${leg.marketId || 'UNKNOWN'}`,
        label: `[${leg.domain}] ${leg.marketId || '?'} ${leg.marketLabel}`.trim(),
      };
    case 'betType':
      return { key: leg.betType || 'unknown', label: leg.betType || 'unknown' };
    case 'profile':
      return { key: leg.profile || 'unassigned', label: leg.profile || 'unassigned' };
    case 'agent':
      return { key: leg.agent || 'UNKNOWN', label: leg.agent || 'UNKNOWN' };
    case 'sport_period':
      return {
        key: `${leg.sport}|${leg.canonicalPeriod}`,
        label: `${leg.sport} · ${leg.canonicalPeriod}`,
      };
    case 'subSport_period':
      return {
        key: `${leg.subSport || 'UNKNOWN'}|${leg.canonicalPeriod}`,
        label: `${leg.subSport || 'UNKNOWN'} · ${leg.canonicalPeriod}`,
      };
    case 'market_period':
      return {
        key: `${leg.canonicalMarket}|${leg.canonicalPeriod}`,
        label: `${leg.canonicalMarket} · ${leg.canonicalPeriod}`,
      };
    case 'marketKind_period':
      return {
        key: `${leg.marketKind}|${leg.canonicalPeriod}`,
        label: `${leg.marketKind} · ${leg.canonicalPeriod}`,
      };
    case 'market_subSport':
      return {
        key: `${leg.canonicalMarket}|${leg.subSport || 'UNKNOWN'}`,
        label: `${leg.canonicalMarket} · ${leg.subSport || 'UNKNOWN'}`,
      };
    case 'player':
      return { key: (leg.playerId || 'UNKNOWN').toUpperCase(), label: leg.playerId || 'UNKNOWN' };
    case 'player_sport':
      return {
        key: `${(leg.playerId || 'UNKNOWN').toUpperCase()}|${leg.sport}`,
        label: `${leg.playerId} · ${leg.sport}`,
      };
    case 'player_period':
      return {
        key: `${(leg.playerId || 'UNKNOWN').toUpperCase()}|${leg.canonicalPeriod}`,
        label: `${leg.playerId} · ${leg.canonicalPeriod}`,
      };
    case 'subSport_market_period':
      return {
        key: `${leg.subSport || 'UNKNOWN'}|${leg.canonicalMarket}|${leg.canonicalPeriod}`,
        label: `${leg.subSport || 'UNKNOWN'} · ${leg.canonicalMarket} · ${leg.canonicalPeriod}`,
      };
    default:
      return { key: 'UNKNOWN', label: 'UNKNOWN' };
  }
}

function fieldsForDim(
  leg: ProfileLeg,
  dim: SliceDimension,
): Pick<SliceBreakdownRow, 'sport' | 'subSport' | 'period' | 'market' | 'marketKind'> {
  return {
    sport: dim === 'sport' || dim.startsWith('sport_') || dim === 'player_sport' ? leg.sport : '',
    subSport:
      dim === 'subSport' ||
      dim.startsWith('subSport_') ||
      dim === 'market_subSport' ||
      dim === 'subSport_market_period'
        ? leg.subSport
        : '',
    period:
      dim === 'period' ||
      dim.endsWith('_period') ||
      dim === 'player_period' ||
      dim === 'subSport_market_period'
        ? leg.canonicalPeriod
        : '',
    market:
      dim === 'market' || dim.startsWith('market_') || dim === 'subSport_market_period'
        ? leg.canonicalMarket
        : '',
    marketKind: dim === 'marketKind' || dim.startsWith('marketKind_') ? leg.marketKind : '',
  };
}

function quantilesOf(values: readonly number[]): {
  median: number | null;
  p90: number | null;
  max: number | null;
} {
  const len = values.length;
  if (len === 0) return { median: null, p90: null, max: null };
  if (len === 1) {
    const v = round(values[0]!, 3);
    return { median: v, p90: v, max: v };
  }
  const s = Float64Array.from(values);
  s.sort();
  const mid = Math.floor(len / 2);
  const med = len % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
  const p90Idx = Math.min(len - 1, Math.max(0, Math.ceil((90 / 100) * len) - 1));
  return {
    median: round(med, 3),
    p90: round(s[p90Idx]!, 3),
    max: round(s[len - 1]!, 3),
  };
}

function topThreePlayers<K>(
  players: ReadonlyMap<K, { legs: number; net: number }>,
  toId: (k: K) => string,
): Array<{ playerId: string; netUsd: number; legs: number }> {
  let tp0: { playerId: string; netUsd: number; legs: number } | undefined;
  let tp1: { playerId: string; netUsd: number; legs: number } | undefined;
  let tp2: { playerId: string; netUsd: number; legs: number } | undefined;
  for (const [key, v] of players) {
    const netUsd = round2(v.net);
    const legs = v.legs;
    if (!tp0 || netUsd > tp0.netUsd || (netUsd === tp0.netUsd && legs > tp0.legs)) {
      tp2 = tp1;
      tp1 = tp0;
      tp0 = { playerId: toId(key), netUsd, legs };
    } else if (!tp1 || netUsd > tp1.netUsd || (netUsd === tp1.netUsd && legs > tp1.legs)) {
      tp2 = tp1;
      tp1 = { playerId: toId(key), netUsd, legs };
    } else if (!tp2 || netUsd > tp2.netUsd || (netUsd === tp2.netUsd && legs > tp2.legs)) {
      tp2 = { playerId: toId(key), netUsd, legs };
    }
  }
  const out: Array<{ playerId: string; netUsd: number; legs: number }> = [];
  if (tp0) out.push(tp0);
  if (tp1) out.push(tp1);
  if (tp2) out.push(tp2);
  return out;
}

interface SliceAccBase {
  parts: { key: string; label: string };
  sampleLeg: ProfileLeg;
  legs: number;
  settledLegs: number;
  openLegs: number;
  wins: number;
  losses: number;
  pushes: number;
  risk: number;
  openRisk: number;
  net: number;
  oddsSum: number;
  oddsCount: number;
  slippages: number[];
  slipSum: number;
  slipPosCount: number;
  evLegs: number;
  evSum: number;
  evRisk: number;
  posEvCount: number;
  uncorrSum: number;
  uncorrCount: number;
  clvSum: number;
  clvCount: number;
  latVals: number[];
  delayVals: number[];
  deltaVals: number[];
  over5: number;
  over20: number;
  bypass: number;
  a2Count: number;
  suppTrig: number;
  suppRej: number;
  nonOmega: number;
  gradeVals: number[];
  negGrade: number;
  betToGrade: number[];
  domGs: DomainSliceStats;
  domPpm: DomainSliceStats;
  domF402: DomainSliceStats;
}

interface SliceAcc extends SliceAccBase {
  tickets: Set<string>;
  players: Map<string, { legs: number; net: number }>;
  rawPeriods: Set<string>;
}

interface IndexedSliceAcc extends SliceAccBase {
  id: number;
  tickets: Set<number>;
  lastTicketIdx: number;
  players: Map<number, { legs: number; net: number }>;
  lastPlayerIdx: number;
  lastPlayerEntry: { legs: number; net: number } | null;
  rawPeriodIdxs: Set<number>;
  lastRawPeriodIdx: number;
}

interface LegScratch {
  tidx: number;
  pidx: number;
  ridx: number;
  domCode: 0 | 1 | 2;
  settled: boolean;
  isOpen: boolean;
  outcomeCode: 0 | 1 | 2 | 3;
  riskUsd: number;
  netUsd: number;
  odds: number;
  hasSlip: boolean;
  slipVal: number;
  hasEv: boolean;
  evUsd: number;
  hasUncorr: boolean;
  uncorrVal: number;
  hasClv: boolean;
  clvVal: number;
  hasLat: boolean;
  lat: number;
  hasDelay: boolean;
  delay: number;
  hasDelta: boolean;
  delta: number;
  over5: boolean;
  over20: boolean;
  bypass: boolean;
  a2: boolean;
  suppTrig: boolean;
  suppRej: boolean;
  nonOmega: boolean;
  hasGrade: boolean;
  grade: number;
  negGrade: boolean;
  hasB2g: boolean;
  b2gHours: number;
}

function createSliceAccBase(parts: { key: string; label: string }, leg: ProfileLeg): SliceAccBase {
  return {
    parts,
    sampleLeg: leg,
    legs: 0,
    settledLegs: 0,
    openLegs: 0,
    wins: 0,
    losses: 0,
    pushes: 0,
    risk: 0,
    openRisk: 0,
    net: 0,
    oddsSum: 0,
    oddsCount: 0,
    slippages: [],
    slipSum: 0,
    slipPosCount: 0,
    evLegs: 0,
    evSum: 0,
    evRisk: 0,
    posEvCount: 0,
    uncorrSum: 0,
    uncorrCount: 0,
    clvSum: 0,
    clvCount: 0,
    latVals: [],
    delayVals: [],
    deltaVals: [],
    over5: 0,
    over20: 0,
    bypass: 0,
    a2Count: 0,
    suppTrig: 0,
    suppRej: 0,
    nonOmega: 0,
    gradeVals: [],
    negGrade: 0,
    betToGrade: [],
    domGs: { legs: 0, playerNetUsd: 0, openRiskUsd: 0 },
    domPpm: { legs: 0, playerNetUsd: 0, openRiskUsd: 0 },
    domF402: { legs: 0, playerNetUsd: 0, openRiskUsd: 0 },
  };
}

function buildRowFromAcc(
  acc: SliceAccBase,
  dimension: SliceDimension,
  scopeDomain: SliceDomainScope,
  rawPeriods: string[],
  ticketsSize: number,
  customersSize: number,
  clvCount: number,
  clvSum: number,
  topPlayers: Array<{ playerId: string; netUsd: number; legs: number }>,
): SliceBreakdownRow {
  const slipLen = acc.slippages.length;
  const slipMean = slipLen ? acc.slipSum / slipLen : null;
  const slipMed = medianOf(acc.slippages);
  const b2gMed = medianOf(acc.betToGrade);
  const slipPos = slipLen ? acc.slipPosCount / slipLen : null;
  const uncorrMean = acc.uncorrCount > 0 ? acc.uncorrSum / acc.uncorrCount : null;
  const latQ = quantilesOf(acc.latVals);

  return {
    dimension,
    scopeDomain,
    sliceKey: acc.parts.key,
    label: acc.parts.label,
    ...fieldsForDim(acc.sampleLeg, dimension),
    rawPeriods,
    legs: acc.legs,
    settledLegs: acc.settledLegs,
    openLegs: acc.openLegs,
    tickets: ticketsSize,
    customers: customersSize,
    wins: acc.wins,
    losses: acc.losses,
    pushes: acc.pushes,
    winRate: safeDiv(acc.wins, acc.wins + acc.losses),
    settledRiskUsd: round2(acc.risk),
    openRiskUsd: round2(acc.openRisk),
    playerNetUsd: round2(acc.net),
    roi: acc.risk > 0 ? round4(acc.net / acc.risk) : null,
    bookHoldPct: acc.risk > 0 ? round4((-acc.net / acc.risk) * 100) : null,
    avgOdds: acc.oddsCount > 0 ? round(acc.oddsSum / acc.oddsCount, 3) : null,
    byDomain: {
      gslive: {
        legs: acc.domGs.legs,
        playerNetUsd: round2(acc.domGs.playerNetUsd),
        openRiskUsd: round2(acc.domGs.openRiskUsd),
      },
      gsbuilder: {
        legs: acc.domPpm.legs,
        playerNetUsd: round2(acc.domPpm.playerNetUsd),
        openRiskUsd: round2(acc.domPpm.openRiskUsd),
      },
      fantasy402: {
        legs: acc.domF402.legs,
        playerNetUsd: round2(acc.domF402.playerNetUsd),
        openRiskUsd: round2(acc.domF402.openRiskUsd),
      },
    },
    slippageLegs: slipLen,
    slippageAvgBps: slipMean !== null ? round2(slipMean) : null,
    slippageMedianBps: slipMed !== null ? round2(slipMed) : null,
    slippagePositiveShare: slipPos !== null ? round4(slipPos) : null,
    evLegs: acc.evLegs,
    evSumUsd: acc.evLegs > 0 ? round2(acc.evSum) : null,
    evEdgeBps: acc.evLegs > 0 && acc.evRisk > 0 ? round2((acc.evSum / acc.evRisk) * 10_000) : null,
    positiveEvLegShare: acc.evLegs > 0 ? round4(acc.posEvCount / acc.evLegs) : null,
    uncorrelatedLegs: acc.uncorrCount,
    uncorrelatedEdgeBpsAvg: uncorrMean !== null ? round2(uncorrMean) : null,
    clvLegs: acc.clvCount,
    clvBpsAvg: acc.clvCount > 0 ? round2(acc.clvSum / acc.clvCount) : null,
    customerClvCount: clvCount,
    customerClvBpsAvg: clvCount > 0 ? round2(clvSum / clvCount) : null,
    latencyLegs: acc.latVals.length,
    medianAcceptSec: latQ.median,
    p90AcceptSec: latQ.p90,
    maxAcceptSec: latQ.max,
    medianDelaySec: medianOf(acc.delayVals),
    medianAcceptMinusDelaySec: medianOf(acc.deltaVals),
    overrun5sCount: acc.over5,
    overrun20sCount: acc.over20,
    delayBypassCount: acc.bypass,
    acceptAnyMoveCount: acc.a2Count,
    acceptAnyMoveRate: acc.latVals.length ? round4(acc.a2Count / acc.latVals.length) : null,
    suppTriggerCount: acc.suppTrig,
    suppRejectCount: acc.suppRej,
    nonOmegaCount: acc.nonOmega,
    medianGradeAfterResultSec: medianOf(acc.gradeVals),
    negativeGradeLagCount: acc.negGrade,
    betToGradeMedianHours: b2gMed !== null ? round(b2gMed, 3) : null,
    topPlayers,
  };
}

function applyLegToBase(
  acc: SliceAccBase,
  pEntry: { legs: number; net: number },
  s: LegScratch,
): void {
  acc.legs += 1;
  pEntry.legs += 1;

  const dStat = s.domCode === 0 ? acc.domGs : s.domCode === 1 ? acc.domPpm : acc.domF402;
  dStat.legs += 1;

  if (s.settled) {
    acc.settledLegs += 1;
    acc.risk += s.riskUsd;
    acc.net += s.netUsd;
    dStat.playerNetUsd += s.netUsd;
    pEntry.net += s.netUsd;
    if (s.outcomeCode === 1) acc.wins += 1;
    else if (s.outcomeCode === 2) acc.losses += 1;
    else if (s.outcomeCode === 3) acc.pushes += 1;
  } else if (s.isOpen) {
    acc.openLegs += 1;
    acc.openRisk += s.riskUsd;
    dStat.openRiskUsd += s.riskUsd;
  }

  if (s.odds > 1) {
    acc.oddsSum += s.odds;
    acc.oddsCount += 1;
  }
  if (s.hasSlip) {
    acc.slippages.push(s.slipVal);
    acc.slipSum += s.slipVal;
    if (s.slipVal > 0) acc.slipPosCount += 1;
  }
  if (s.hasEv) {
    acc.evLegs += 1;
    acc.evSum += s.evUsd;
    acc.evRisk += s.riskUsd;
    if (s.evUsd > 0) acc.posEvCount += 1;
  }
  if (s.hasUncorr) {
    acc.uncorrSum += s.uncorrVal;
    acc.uncorrCount += 1;
  }
  if (s.hasClv) {
    acc.clvSum += s.clvVal;
    acc.clvCount += 1;
  }
  if (s.hasLat) {
    acc.latVals.push(s.lat);
    if (s.hasDelta) {
      acc.deltaVals.push(s.delta);
      if (s.over5) acc.over5 += 1;
      if (s.over20) acc.over20 += 1;
      if (s.bypass) acc.bypass += 1;
    }
  }
  if (s.hasDelay) acc.delayVals.push(s.delay);
  if (s.a2) acc.a2Count += 1;
  if (s.suppTrig) acc.suppTrig += 1;
  if (s.suppRej) acc.suppRej += 1;
  if (s.nonOmega) acc.nonOmega += 1;
  if (s.hasGrade) {
    acc.gradeVals.push(s.grade);
    if (s.negGrade) acc.negGrade += 1;
  }
  if (s.hasB2g) acc.betToGrade.push(s.b2gHours);
}

function applyLegToIndexedAcc(acc: IndexedSliceAcc, s: LegScratch): void {
  if (acc.lastTicketIdx !== s.tidx) {
    acc.lastTicketIdx = s.tidx;
    acc.tickets.add(s.tidx);
  }
  if (s.ridx >= 0 && acc.lastRawPeriodIdx !== s.ridx) {
    acc.lastRawPeriodIdx = s.ridx;
    acc.rawPeriodIdxs.add(s.ridx);
  }
  let pEntry = acc.lastPlayerIdx === s.pidx ? acc.lastPlayerEntry : null;
  if (pEntry === null) {
    pEntry = acc.players.get(s.pidx) ?? null;
    if (pEntry === null) {
      pEntry = { legs: 0, net: 0 };
      acc.players.set(s.pidx, pEntry);
    }
    acc.lastPlayerIdx = s.pidx;
    acc.lastPlayerEntry = pEntry;
  }
  applyLegToBase(acc, pEntry, s);
}

function createLegScratch(): LegScratch {
  return {
    tidx: 0,
    pidx: 0,
    ridx: -1,
    domCode: 0,
    settled: false,
    isOpen: false,
    outcomeCode: 0,
    riskUsd: 0,
    netUsd: 0,
    odds: 0,
    hasSlip: false,
    slipVal: 0,
    hasEv: false,
    evUsd: 0,
    hasUncorr: false,
    uncorrVal: 0,
    hasClv: false,
    clvVal: 0,
    hasLat: false,
    lat: 0,
    hasDelay: false,
    delay: 0,
    hasDelta: false,
    delta: 0,
    over5: false,
    over20: false,
    bypass: false,
    a2: false,
    suppTrig: false,
    suppRej: false,
    nonOmega: false,
    hasGrade: false,
    grade: 0,
    negGrade: false,
    hasB2g: false,
    b2gHours: 0,
  };
}

function fillLegScratch(
  s: LegScratch,
  leg: ProfileLeg,
  hasPipelineClv: boolean,
  pipelineClvByBetId: ReadonlyMap<string, number>,
): void {
  s.domCode = leg.domain === 'gslive' ? 0 : leg.domain === 'gsbuilder' ? 1 : 2;
  const o = leg.outcome;
  if (o === 'win') {
    s.settled = true;
    s.isOpen = false;
    s.outcomeCode = 1;
  } else if (o === 'loss') {
    s.settled = true;
    s.isOpen = false;
    s.outcomeCode = 2;
  } else if (o === 'push') {
    s.settled = true;
    s.isOpen = false;
    s.outcomeCode = 3;
  } else if (o === 'cashout') {
    s.settled = true;
    s.isOpen = false;
    s.outcomeCode = 0;
  } else {
    s.settled = false;
    s.isOpen = o !== 'void' && o !== 'other';
    s.outcomeCode = 0;
  }
  s.riskUsd = leg.riskUsd;
  s.netUsd = leg.netUsd;
  s.odds = leg.odds;

  const hasSlip = s.domCode === 0 && leg.odds > 1 && leg.openingOdds > 1;
  s.hasSlip = hasSlip;
  s.slipVal = hasSlip ? (leg.odds / leg.openingOdds - 1) * 10_000 : 0;

  if (leg.evUsd !== null) {
    s.hasEv = true;
    s.evUsd = leg.evUsd;
  } else {
    s.hasEv = false;
    s.evUsd = 0;
  }

  const hasUncorr = leg.uncorrelatedOdds > 1 && leg.odds > 1;
  s.hasUncorr = hasUncorr;
  s.uncorrVal = hasUncorr ? (leg.odds / leg.uncorrelatedOdds - 1) * 10_000 : 0;

  if (hasPipelineClv) {
    const c = pipelineClvByBetId.get(leg.legId);
    if (c !== undefined) {
      s.hasClv = true;
      s.clvVal = c;
    } else {
      s.hasClv = false;
      s.clvVal = 0;
    }
  } else {
    s.hasClv = false;
    s.clvVal = 0;
  }

  if (leg.acceptLatencySec !== null) {
    s.hasLat = true;
    s.lat = leg.acceptLatencySec;
    if (leg.configuredDelaySec !== null && leg.configuredDelaySec > 0) {
      const delta = leg.acceptLatencySec - leg.configuredDelaySec;
      s.hasDelta = true;
      s.delta = delta;
      s.over5 = delta > 5;
      s.over20 = delta > 20;
      s.bypass = leg.configuredDelaySec >= 3 && delta < -2 && leg.acceptLatencySec >= -1;
    } else {
      s.hasDelta = false;
      s.delta = 0;
      s.over5 = false;
      s.over20 = false;
      s.bypass = false;
    }
  } else {
    s.hasLat = false;
    s.lat = 0;
    s.hasDelta = false;
    s.delta = 0;
    s.over5 = false;
    s.over20 = false;
    s.bypass = false;
  }

  if (leg.configuredDelaySec !== null) {
    s.hasDelay = true;
    s.delay = leg.configuredDelaySec;
  } else {
    s.hasDelay = false;
    s.delay = 0;
  }

  s.a2 = leg.acceptAnyMove;
  s.suppTrig = Boolean(leg.supplementalState);
  s.suppRej = leg.supplementalState === 'REJECTED';
  s.nonOmega = Boolean(
    leg.feedSource && leg.feedSource !== 'omega' && leg.feedSource.toLowerCase() !== 'omega',
  );

  if (leg.gradeAfterResultSec !== null) {
    s.hasGrade = true;
    s.grade = leg.gradeAfterResultSec;
    s.negGrade = leg.gradeAfterResultSec < -1;
  } else {
    s.hasGrade = false;
    s.grade = 0;
    s.negGrade = false;
  }

  if (leg.betToGradeSec !== null) {
    s.hasB2g = true;
    s.b2gHours = leg.betToGradeSec / 3600;
  } else {
    s.hasB2g = false;
    s.b2gHours = 0;
  }
}

function createIndexedAcc(
  id: number,
  parts: { key: string; label: string },
  leg: ProfileLeg,
): IndexedSliceAcc {
  return {
    ...createSliceAccBase(parts, leg),
    id,
    tickets: new Set<number>(),
    lastTicketIdx: -1,
    players: new Map<number, { legs: number; net: number }>(),
    lastPlayerIdx: -1,
    lastPlayerEntry: null,
    rawPeriodIdxs: new Set<number>(),
    lastRawPeriodIdx: -1,
  };
}

function internStrId(map: Map<string, number>, val: string): number {
  let id = map.get(val);
  if (id === undefined) {
    id = map.size;
    map.set(val, id);
  }
  return id;
}

const SLICE_COMP_MULT = 1_048_576;
const SLICE_TRIPLE_MULT = 131_072;

export function aggregateSlices(
  legs: readonly ProfileLeg[],
  pipelineClvByBetId: ReadonlyMap<string, number>,
  customerClv: { byId: Map<string, number>; byStem: Map<string, number[]> },
  args: AggregateSlicesArgs,
): AggregateSlicesResult {
  const scopeDomain = args.scopeDomain ?? 'all';
  const playerIdFilter =
    args.playerIds && args.playerIds.length > 0 ? new Set(args.playerIds.map(upper)) : null;
  const agentNeedle = args.agent?.trim().toLowerCase() || null;
  const sportNeedle = args.sport ? upper(args.sport) : null;
  const subSportNeedle = args.subSport ? upper(args.subSport) : null;
  const periodNeedle = args.period ? upper(args.period) : null;
  const marketNeedle = args.market ? upper(args.market) : null;
  const marketKindNeedle = args.marketKind ? args.marketKind.trim().toLowerCase() : null;
  const marketIdNeedle = args.marketId ? args.marketId.trim().toLowerCase() : null;
  const betTypeNeedle = args.betType ? args.betType.trim().toLowerCase() : null;
  const profileNeedle = args.profile ? args.profile.trim().toLowerCase() : null;
  const minCount = args.minCount ?? 1;
  const limit = Math.max(1, Math.min(5000, args.limit ?? 50));
  const offset = Math.max(0, Math.floor(args.offset ?? 0));
  const sortBy = args.sortBy ?? 'legs';
  const sortOrder = args.sortOrder ?? 'desc';

  const hasFilters =
    scopeDomain !== 'all' ||
    playerIdFilter !== null ||
    agentNeedle !== null ||
    sportNeedle !== null ||
    subSportNeedle !== null ||
    periodNeedle !== null ||
    marketNeedle !== null ||
    marketKindNeedle !== null ||
    marketIdNeedle !== null ||
    betTypeNeedle !== null ||
    profileNeedle !== null;

  const hasPipelineClv = pipelineClvByBetId.size > 0;
  const hasCustomerClv = customerClv.byId.size > 0 || customerClv.byStem.size > 0;
  const skipMatchedPlayers = args.skipMatchedPlayers === true;
  const map = new Map<string, SliceAcc>();
  let matchedLegs = 0;
  const matchedPlayers = skipMatchedPlayers ? null : new Set<string>();
  const scratch = createLegScratch();

  for (const leg of legs) {
    if (hasFilters) {
      if (scopeDomain !== 'all' && leg.domain !== scopeDomain) continue;
      if (playerIdFilter && !playerIdFilter.has(upper(leg.playerId))) continue;
      if (agentNeedle && !leg.agent.toLowerCase().includes(agentNeedle)) continue;
      if (
        sportNeedle &&
        upper(leg.sport) !== sportNeedle &&
        !upper(leg.sport).includes(sportNeedle)
      )
        continue;
      if (subSportNeedle && !upper(leg.subSport).includes(subSportNeedle)) continue;
      if (
        periodNeedle &&
        leg.canonicalPeriod !== periodNeedle &&
        upper(leg.period) !== periodNeedle
      )
        continue;
      if (
        marketNeedle &&
        leg.canonicalMarket !== marketNeedle &&
        !leg.canonicalMarket.includes(marketNeedle)
      )
        continue;
      if (marketKindNeedle && leg.marketKind.toLowerCase() !== marketKindNeedle) continue;
      if (
        marketIdNeedle &&
        leg.marketId.toLowerCase() !== marketIdNeedle &&
        `${leg.domain}:${leg.marketId}`.toLowerCase() !== marketIdNeedle
      )
        continue;
      if (betTypeNeedle && leg.betType.toLowerCase() !== betTypeNeedle) continue;
      if (profileNeedle && !leg.profile.toLowerCase().includes(profileNeedle)) continue;
    }

    matchedLegs += 1;
    if (matchedPlayers !== null) matchedPlayers.add(upper(leg.playerId) || 'UNKNOWN');

    const key = dimKey(leg, args.dimension);
    let acc = map.get(key);
    if (!acc) {
      const base = createSliceAccBase(dimParts(leg, args.dimension), leg);
      acc = {
        ...base,
        tickets: new Set<string>(),
        players: new Map<string, { legs: number; net: number }>(),
        rawPeriods: new Set<string>(),
      };
      map.set(key, acc);
    }

    acc.tickets.add(leg.ticketId);
    if (leg.period) acc.rawPeriods.add(leg.period);

    const pid = leg.playerId || 'UNKNOWN';
    let pEntry = acc.players.get(pid);
    if (!pEntry) {
      pEntry = { legs: 0, net: 0 };
      acc.players.set(pid, pEntry);
    }

    fillLegScratch(scratch, leg, hasPipelineClv, pipelineClvByBetId);
    applyLegToBase(acc, pEntry, scratch);
  }

  const materializeRow = (acc: SliceAcc): SliceBreakdownRow => {
    let clvCount = 0;
    let clvSum = 0;
    if (hasCustomerClv) {
      const seenStems = new Set<string>();
      for (const pid of acc.players.keys()) {
        const exact = customerClv.byId.get(upper(pid));
        if (exact !== undefined) {
          clvCount += 1;
          clvSum += exact;
          continue;
        }
        const stem = baseStemOf(pid);
        if (stem && !seenStems.has(stem)) {
          const stemVals = customerClv.byStem.get(stem);
          if (stemVals && stemVals.length > 0) {
            seenStems.add(stem);
            clvCount += 1;
            clvSum += stemVals.reduce((a, b) => a + b, 0) / stemVals.length;
          }
        }
      }
    }

    const topPlayers = topThreePlayers(acc.players, (id) => id);
    return buildRowFromAcc(
      acc,
      args.dimension,
      scopeDomain,
      [...acc.rawPeriods].sort((a, b) => a.localeCompare(b)).slice(0, 5),
      acc.tickets.size,
      acc.players.size,
      clvCount,
      clvSum,
      topPlayers,
    );
  };

  return finalizeSliceResult(map, materializeRow, {
    matchedLegs,
    matchedPlayers: matchedPlayers ? matchedPlayers.size : 0,
    minCount,
    limit,
    offset,
    sortBy,
    sortOrder,
  });
}

function finalizeSliceResult<T extends SliceAccBase>(
  map: ReadonlyMap<unknown, T>,
  materializeRow: (acc: T) => SliceBreakdownRow,
  opts: {
    matchedLegs: number;
    matchedPlayers: number;
    minCount: number;
    limit: number;
    offset: number;
    sortBy: SliceSortField;
    sortOrder: 'desc' | 'asc';
  },
): AggregateSlicesResult {
  const sign = opts.sortOrder === 'desc' ? -1 : 1;
  const compareVals = (
    va: number | null,
    vb: number | null,
    legsA: number,
    legsB: number,
    keyA: string,
    keyB: string,
  ): number => {
    if (va === null && vb === null) return keyA.localeCompare(keyB);
    if (va === null) return 1;
    if (vb === null) return -1;
    const diff = (va - vb) * sign;
    return diff !== 0 ? diff : legsB - legsA || keyA.localeCompare(keyB);
  };

  const eligibleAccs: T[] = [];
  for (const acc of map.values()) {
    if (acc.legs >= opts.minCount) eligibleAccs.push(acc);
  }

  const cheapSort =
    opts.sortBy === 'netUsd' ||
    opts.sortBy === 'winRate' ||
    opts.sortBy === 'riskUsd' ||
    opts.sortBy === 'legs';
  let pageRows: SliceBreakdownRow[];
  if (cheapSort) {
    const accSortVal = (acc: T): number | null => {
      if (opts.sortBy === 'winRate') return safeDiv(acc.wins, acc.wins + acc.losses);
      if (opts.sortBy === 'riskUsd') return round2(acc.risk);
      if (opts.sortBy === 'legs') return acc.legs;
      return round2(acc.net);
    };
    eligibleAccs.sort((a, b) =>
      compareVals(accSortVal(a), accSortVal(b), a.legs, b.legs, a.parts.key, b.parts.key),
    );
    pageRows = eligibleAccs.slice(opts.offset, opts.offset + opts.limit).map(materializeRow);
  } else {
    const allRows = eligibleAccs.map(materializeRow);
    allRows.sort((a, b) =>
      compareVals(
        sortValOf(a, opts.sortBy),
        sortValOf(b, opts.sortBy),
        a.legs,
        b.legs,
        a.sliceKey,
        b.sliceKey,
      ),
    );
    pageRows = allRows.slice(opts.offset, opts.offset + opts.limit);
  }

  return {
    totalMatched: eligibleAccs.length,
    totalSlices: eligibleAccs.length,
    matchedLegs: opts.matchedLegs,
    matchedPlayers: opts.matchedPlayers,
    returned: pageRows.length,
    rows: pageRows,
  };
}

export function aggregateSliceDimensions(
  legs: readonly ProfileLeg[],
  pipelineClvByBetId: ReadonlyMap<string, number>,
  customerClv: { byId: Map<string, number>; byStem: Map<string, number[]> },
  dimensions: readonly SliceDimension[],
  args: Omit<AggregateSlicesArgs, 'dimension'> = {},
): Map<SliceDimension, AggregateSlicesResult> {
  const scopeDomain = args.scopeDomain ?? 'all';
  const playerIdFilter =
    args.playerIds && args.playerIds.length > 0 ? new Set(args.playerIds.map(upper)) : null;
  const agentNeedle = args.agent?.trim().toLowerCase() || null;
  const sportNeedle = args.sport ? upper(args.sport) : null;
  const subSportNeedle = args.subSport ? upper(args.subSport) : null;
  const periodNeedle = args.period ? upper(args.period) : null;
  const marketNeedle = args.market ? upper(args.market) : null;
  const marketKindNeedle = args.marketKind ? args.marketKind.trim().toLowerCase() : null;
  const marketIdNeedle = args.marketId ? args.marketId.trim().toLowerCase() : null;
  const betTypeNeedle = args.betType ? args.betType.trim().toLowerCase() : null;
  const profileNeedle = args.profile ? args.profile.trim().toLowerCase() : null;
  const minCount = args.minCount ?? 1;
  const limit = Math.max(1, Math.min(5000, args.limit ?? 50));
  const offset = Math.max(0, Math.floor(args.offset ?? 0));
  const sortBy = args.sortBy ?? 'legs';
  const sortOrder = args.sortOrder ?? 'desc';

  const hasFilters =
    scopeDomain !== 'all' ||
    playerIdFilter !== null ||
    agentNeedle !== null ||
    sportNeedle !== null ||
    subSportNeedle !== null ||
    periodNeedle !== null ||
    marketNeedle !== null ||
    marketKindNeedle !== null ||
    marketIdNeedle !== null ||
    betTypeNeedle !== null ||
    profileNeedle !== null;

  const hasPipelineClv = pipelineClvByBetId.size > 0;
  const hasCustomerClv = customerClv.byId.size > 0 || customerClv.byStem.size > 0;
  const skipMatchedPlayers = args.skipMatchedPlayers === true;
  const dimCount = dimensions.length;

  let spMap: Map<string, IndexedSliceAcc> | null = null;
  let ssMap: Map<string, IndexedSliceAcc> | null = null;
  let perMap: Map<string, IndexedSliceAcc> | null = null;
  let pgMap: Map<string, IndexedSliceAcc> | null = null;
  let mkMap: Map<string, IndexedSliceAcc> | null = null;
  let mkkMap: Map<string, IndexedSliceAcc> | null = null;
  let midMap: Map<string, IndexedSliceAcc> | null = null;
  let btMap: Map<string, IndexedSliceAcc> | null = null;
  let prMap: Map<string, IndexedSliceAcc> | null = null;
  let agMap: Map<string, IndexedSliceAcc> | null = null;
  let plMap: Map<string, IndexedSliceAcc> | null = null;

  let spPerMap: Map<number, IndexedSliceAcc> | null = null;
  let ssPerMap: Map<number, IndexedSliceAcc> | null = null;
  let mkPerMap: Map<number, IndexedSliceAcc> | null = null;
  let mkkPerMap: Map<number, IndexedSliceAcc> | null = null;
  let mkSsMap: Map<number, IndexedSliceAcc> | null = null;
  let plSpMap: Map<number, IndexedSliceAcc> | null = null;
  let plPerMap: Map<number, IndexedSliceAcc> | null = null;
  let ssMkPerMap: Map<number, IndexedSliceAcc> | null = null;

  let needSpId = false;
  let needSsId = false;
  let needPerId = false;
  let needMkId = false;
  let needMkkId = false;
  let needsUpperPid = false;

  const dimMaps: Array<ReadonlyMap<unknown, IndexedSliceAcc>> = [];
  for (let i = 0; i < dimCount; i += 1) {
    const d = dimensions[i]!;
    switch (d) {
      case 'sport':
        spMap = new Map();
        dimMaps.push(spMap);
        break;
      case 'subSport':
        ssMap = new Map();
        dimMaps.push(ssMap);
        break;
      case 'period':
        perMap = new Map();
        dimMaps.push(perMap);
        break;
      case 'periodGroup':
        pgMap = new Map();
        dimMaps.push(pgMap);
        break;
      case 'market':
        mkMap = new Map();
        dimMaps.push(mkMap);
        break;
      case 'marketKind':
        mkkMap = new Map();
        dimMaps.push(mkkMap);
        break;
      case 'marketId':
        midMap = new Map();
        dimMaps.push(midMap);
        break;
      case 'betType':
        btMap = new Map();
        dimMaps.push(btMap);
        break;
      case 'profile':
        prMap = new Map();
        dimMaps.push(prMap);
        break;
      case 'agent':
        agMap = new Map();
        dimMaps.push(agMap);
        break;
      case 'player':
        plMap = new Map();
        needsUpperPid = true;
        dimMaps.push(plMap);
        break;
      case 'sport_period':
        spPerMap = new Map();
        needSpId = true;
        needPerId = true;
        dimMaps.push(spPerMap);
        break;
      case 'subSport_period':
        ssPerMap = new Map();
        needSsId = true;
        needPerId = true;
        dimMaps.push(ssPerMap);
        break;
      case 'market_period':
        mkPerMap = new Map();
        needMkId = true;
        needPerId = true;
        dimMaps.push(mkPerMap);
        break;
      case 'marketKind_period':
        mkkPerMap = new Map();
        needMkkId = true;
        needPerId = true;
        dimMaps.push(mkkPerMap);
        break;
      case 'market_subSport':
        mkSsMap = new Map();
        needMkId = true;
        needSsId = true;
        dimMaps.push(mkSsMap);
        break;
      case 'player_sport':
        plSpMap = new Map();
        needSpId = true;
        needsUpperPid = true;
        dimMaps.push(plSpMap);
        break;
      case 'player_period':
        plPerMap = new Map();
        needPerId = true;
        needsUpperPid = true;
        dimMaps.push(plPerMap);
        break;
      case 'subSport_market_period':
        ssMkPerMap = new Map();
        needSsId = true;
        needMkId = true;
        needPerId = true;
        dimMaps.push(ssMkPerMap);
        break;
    }
  }

  const spFallback = needSpId && !spMap ? new Map<string, number>() : null;
  const ssFallback = needSsId && !ssMap ? new Map<string, number>() : null;
  const perFallback = needPerId && !perMap ? new Map<string, number>() : null;
  const mkFallback = needMkId && !mkMap ? new Map<string, number>() : null;
  const mkkFallback = needMkkId && !mkkMap ? new Map<string, number>() : null;

  const ticketIdToIdx = new Map<string, number>();
  let nextTicketIdx = 0;
  const playerIdToIdx = new Map<string, number>();
  const playerNames: string[] = [];
  const rawPeriodToIdx = new Map<string, number>();
  const rawPeriodNames: string[] = [];
  const scratch = createLegScratch();

  let matchedLegs = 0;
  const matchedPlayers = skipMatchedPlayers ? null : new Set<string>();

  for (const leg of legs) {
    if (hasFilters) {
      if (scopeDomain !== 'all' && leg.domain !== scopeDomain) continue;
      if (playerIdFilter && !playerIdFilter.has(upper(leg.playerId))) continue;
      if (agentNeedle && !leg.agent.toLowerCase().includes(agentNeedle)) continue;
      if (
        sportNeedle &&
        upper(leg.sport) !== sportNeedle &&
        !upper(leg.sport).includes(sportNeedle)
      )
        continue;
      if (subSportNeedle && !upper(leg.subSport).includes(subSportNeedle)) continue;
      if (
        periodNeedle &&
        leg.canonicalPeriod !== periodNeedle &&
        upper(leg.period) !== periodNeedle
      )
        continue;
      if (
        marketNeedle &&
        leg.canonicalMarket !== marketNeedle &&
        !leg.canonicalMarket.includes(marketNeedle)
      )
        continue;
      if (marketKindNeedle && leg.marketKind.toLowerCase() !== marketKindNeedle) continue;
      if (
        marketIdNeedle &&
        leg.marketId.toLowerCase() !== marketIdNeedle &&
        `${leg.domain}:${leg.marketId}`.toLowerCase() !== marketIdNeedle
      )
        continue;
      if (betTypeNeedle && leg.betType.toLowerCase() !== betTypeNeedle) continue;
      if (profileNeedle && !leg.profile.toLowerCase().includes(profileNeedle)) continue;
    }

    matchedLegs += 1;
    const pid = leg.playerId || 'UNKNOWN';
    if (matchedPlayers !== null) matchedPlayers.add(upper(leg.playerId) || 'UNKNOWN');

    let tidx = ticketIdToIdx.get(leg.ticketId);
    if (tidx === undefined) {
      tidx = nextTicketIdx;
      nextTicketIdx += 1;
      ticketIdToIdx.set(leg.ticketId, tidx);
    }

    let pidx = playerIdToIdx.get(pid);
    if (pidx === undefined) {
      pidx = playerNames.length;
      playerNames.push(pid);
      playerIdToIdx.set(pid, pidx);
    }

    let ridx = -1;
    if (leg.period) {
      let existing = rawPeriodToIdx.get(leg.period);
      if (existing === undefined) {
        existing = rawPeriodNames.length;
        rawPeriodNames.push(leg.period);
        rawPeriodToIdx.set(leg.period, existing);
      }
      ridx = existing;
    }

    scratch.tidx = tidx;
    scratch.pidx = pidx;
    scratch.ridx = ridx;
    fillLegScratch(scratch, leg, hasPipelineClv, pipelineClvByBetId);

    const sport = leg.sport || 'UNKNOWN';
    const subSport = leg.subSport || 'UNKNOWN';
    const period = leg.canonicalPeriod;
    const market = leg.canonicalMarket;
    const marketKind = leg.marketKind || 'UNKNOWN';

    let spId = -1;
    if (spMap !== null) {
      let acc = spMap.get(sport);
      if (!acc) {
        acc = createIndexedAcc(spMap.size, { key: sport, label: sport }, leg);
        spMap.set(sport, acc);
      }
      spId = acc.id;
      applyLegToIndexedAcc(acc, scratch);
    } else if (spFallback !== null) {
      spId = internStrId(spFallback, sport);
    }

    let ssId = -1;
    if (ssMap !== null) {
      let acc = ssMap.get(subSport);
      if (!acc) {
        acc = createIndexedAcc(ssMap.size, { key: subSport, label: subSport }, leg);
        ssMap.set(subSport, acc);
      }
      ssId = acc.id;
      applyLegToIndexedAcc(acc, scratch);
    } else if (ssFallback !== null) {
      ssId = internStrId(ssFallback, subSport);
    }

    let perId = -1;
    if (perMap !== null) {
      let acc = perMap.get(period);
      if (!acc) {
        acc = createIndexedAcc(perMap.size, { key: period, label: period }, leg);
        perMap.set(period, acc);
      }
      perId = acc.id;
      applyLegToIndexedAcc(acc, scratch);
    } else if (perFallback !== null) {
      perId = internStrId(perFallback, period);
    }

    if (pgMap !== null) {
      const pg = leg.periodGroup || 'UNKNOWN';
      let acc = pgMap.get(pg);
      if (!acc) {
        acc = createIndexedAcc(pgMap.size, { key: pg, label: pg }, leg);
        pgMap.set(pg, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    let mkId = -1;
    if (mkMap !== null) {
      let acc = mkMap.get(market);
      if (!acc) {
        acc = createIndexedAcc(mkMap.size, { key: market, label: market }, leg);
        mkMap.set(market, acc);
      }
      mkId = acc.id;
      applyLegToIndexedAcc(acc, scratch);
    } else if (mkFallback !== null) {
      mkId = internStrId(mkFallback, market);
    }

    let mkkId = -1;
    if (mkkMap !== null) {
      let acc = mkkMap.get(marketKind);
      if (!acc) {
        acc = createIndexedAcc(
          mkkMap.size,
          { key: marketKind, label: leg.marketKind || leg.marketLabel || 'UNKNOWN' },
          leg,
        );
        mkkMap.set(marketKind, acc);
      }
      mkkId = acc.id;
      applyLegToIndexedAcc(acc, scratch);
    } else if (mkkFallback !== null) {
      mkkId = internStrId(mkkFallback, marketKind);
    }

    if (midMap !== null) {
      const mid = `${leg.domain}:${leg.marketId || 'UNKNOWN'}`;
      let acc = midMap.get(mid);
      if (!acc) {
        acc = createIndexedAcc(
          midMap.size,
          { key: mid, label: `[${leg.domain}] ${leg.marketId || '?'} ${leg.marketLabel}`.trim() },
          leg,
        );
        midMap.set(mid, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (btMap !== null) {
      const bt = leg.betType || 'unknown';
      let acc = btMap.get(bt);
      if (!acc) {
        acc = createIndexedAcc(btMap.size, { key: bt, label: bt }, leg);
        btMap.set(bt, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (prMap !== null) {
      const pr = leg.profile || 'unassigned';
      let acc = prMap.get(pr);
      if (!acc) {
        acc = createIndexedAcc(prMap.size, { key: pr, label: pr }, leg);
        prMap.set(pr, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (agMap !== null) {
      const ag = leg.agent || 'UNKNOWN';
      let acc = agMap.get(ag);
      if (!acc) {
        acc = createIndexedAcc(agMap.size, { key: ag, label: ag }, leg);
        agMap.set(ag, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    const upperPid = needsUpperPid ? pid.toUpperCase() : '';
    if (plMap !== null) {
      let acc = plMap.get(upperPid);
      if (!acc) {
        acc = createIndexedAcc(plMap.size, { key: upperPid, label: pid }, leg);
        plMap.set(upperPid, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (spPerMap !== null) {
      const ck = spId * SLICE_COMP_MULT + perId;
      let acc = spPerMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          spPerMap.size,
          { key: `${sport}|${period}`, label: `${sport} · ${period}` },
          leg,
        );
        spPerMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (ssPerMap !== null) {
      const ck = ssId * SLICE_COMP_MULT + perId;
      let acc = ssPerMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          ssPerMap.size,
          { key: `${subSport}|${period}`, label: `${subSport} · ${period}` },
          leg,
        );
        ssPerMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (mkPerMap !== null) {
      const ck = mkId * SLICE_COMP_MULT + perId;
      let acc = mkPerMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          mkPerMap.size,
          { key: `${market}|${period}`, label: `${market} · ${period}` },
          leg,
        );
        mkPerMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (mkkPerMap !== null) {
      const ck = mkkId * SLICE_COMP_MULT + perId;
      let acc = mkkPerMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          mkkPerMap.size,
          { key: `${leg.marketKind}|${period}`, label: `${leg.marketKind} · ${period}` },
          leg,
        );
        mkkPerMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (mkSsMap !== null) {
      const ck = mkId * SLICE_COMP_MULT + ssId;
      let acc = mkSsMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          mkSsMap.size,
          { key: `${market}|${subSport}`, label: `${market} · ${subSport}` },
          leg,
        );
        mkSsMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (plSpMap !== null) {
      const ck = pidx * SLICE_COMP_MULT + spId;
      let acc = plSpMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          plSpMap.size,
          { key: `${upperPid}|${leg.sport}`, label: `${leg.playerId} · ${leg.sport}` },
          leg,
        );
        plSpMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (plPerMap !== null) {
      const ck = pidx * SLICE_COMP_MULT + perId;
      let acc = plPerMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          plPerMap.size,
          { key: `${upperPid}|${period}`, label: `${leg.playerId} · ${period}` },
          leg,
        );
        plPerMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }

    if (ssMkPerMap !== null) {
      const ck = (ssId * SLICE_TRIPLE_MULT + mkId) * SLICE_TRIPLE_MULT + perId;
      let acc = ssMkPerMap.get(ck);
      if (!acc) {
        acc = createIndexedAcc(
          ssMkPerMap.size,
          {
            key: `${subSport}|${market}|${period}`,
            label: `${subSport} · ${market} · ${period}`,
          },
          leg,
        );
        ssMkPerMap.set(ck, acc);
      }
      applyLegToIndexedAcc(acc, scratch);
    }
  }

  // Precompute per-playerIdx CLV lookup once instead of per slice x player.
  const exactClvByPidx: Array<number | undefined> = [];
  const stemByPidx: string[] = [];
  const stemMeanByPidx: Array<number | undefined> = [];
  if (hasCustomerClv) {
    for (let i = 0; i < playerNames.length; i += 1) {
      const pid = playerNames[i]!;
      const exact = customerClv.byId.get(upper(pid));
      exactClvByPidx.push(exact);
      if (exact !== undefined) {
        stemByPidx.push('');
        stemMeanByPidx.push(undefined);
      } else {
        const stem = baseStemOf(pid);
        const stemVals = stem ? customerClv.byStem.get(stem) : undefined;
        if (stem && stemVals && stemVals.length > 0) {
          stemByPidx.push(stem);
          let sum = 0;
          for (let j = 0; j < stemVals.length; j += 1) sum += stemVals[j]!;
          stemMeanByPidx.push(sum / stemVals.length);
        } else {
          stemByPidx.push('');
          stemMeanByPidx.push(undefined);
        }
      }
    }
  }

  const results = new Map<SliceDimension, AggregateSlicesResult>();
  const matchedPlayersSize = matchedPlayers ? matchedPlayers.size : 0;
  const resolvePlayerName = (pidx: number): string => playerNames[pidx]!;

  for (let i = 0; i < dimCount; i += 1) {
    const dim = dimensions[i]!;
    const map = dimMaps[i]!;
    const materializeRow = (acc: IndexedSliceAcc): SliceBreakdownRow => {
      let clvCount = 0;
      let clvSum = 0;
      if (hasCustomerClv) {
        const seenStems = new Set<string>();
        for (const pidx of acc.players.keys()) {
          const exact = exactClvByPidx[pidx];
          if (exact !== undefined) {
            clvCount += 1;
            clvSum += exact;
            continue;
          }
          const stem = stemByPidx[pidx]!;
          if (stem && !seenStems.has(stem)) {
            const mean = stemMeanByPidx[pidx];
            if (mean !== undefined) {
              seenStems.add(stem);
              clvCount += 1;
              clvSum += mean;
            }
          }
        }
      }
      const rawPeriods: string[] = [];
      for (const rIdx of acc.rawPeriodIdxs) rawPeriods.push(rawPeriodNames[rIdx]!);
      if (rawPeriods.length > 1) rawPeriods.sort((a, b) => a.localeCompare(b));
      const topPlayers = topThreePlayers(acc.players, resolvePlayerName);
      return buildRowFromAcc(
        acc,
        dim,
        scopeDomain,
        rawPeriods.length > 5 ? rawPeriods.slice(0, 5) : rawPeriods,
        acc.tickets.size,
        acc.players.size,
        clvCount,
        clvSum,
        topPlayers,
      );
    };

    results.set(
      dim,
      finalizeSliceResult(map, materializeRow, {
        matchedLegs,
        matchedPlayers: matchedPlayersSize,
        minCount,
        limit,
        offset,
        sortBy,
        sortOrder,
      }),
    );
  }

  return results;
}

export interface LatencySummary {
  legs: number;
  acceptSample: number;
  delaySample: number;
  latencySampleLegs: number;
  medianAcceptSec: number | null;
  p90AcceptSec: number | null;
  maxAcceptSec: number | null;
  medianDelaySec: number | null;
  medianAcceptMinusDelaySec: number | null;
  overrun5sCount: number;
  overrun5sRate: number | null;
  overrun20sCount: number;
  delayBypassCount: number;
  acceptAnyMoveCount: number;
  acceptAnyMoveRate: number | null;
  suppTriggerCount: number;
  suppRejectCount: number;
  nonOmegaCount: number;
  feedSources: Record<string, number>;
  acceptCodes: Record<string, number>;
  delaySampleLegs: number;
  medianGradeAfterResultSec: number | null;
  p90GradeAfterResultSec: number | null;
  negativeGradeLagCount: number;
  betToGradeSampleLegs: number;
  betToGradeMedianHours: number | null;
  betToGradeP90Hours: number | null;
}

function topCounts(map: Map<string, number>, cap = 8): Record<string, number> {
  return Object.fromEntries(
    [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, cap),
  );
}

export function summarizeLatency(legs: readonly ProfileLeg[]): LatencySummary {
  const lat: number[] = [];
  const delays: number[] = [];
  const deltas: number[] = [];
  const grades: number[] = [];
  const b2g: number[] = [];
  const feeds = new Map<string, number>();
  const codes = new Map<string, number>();
  let over5 = 0;
  let over20 = 0;
  let bypass = 0;
  let a2 = 0;
  let suppT = 0;
  let suppR = 0;
  let nonOmega = 0;
  let negGrade = 0;

  for (const l of legs) {
    if (l.configuredDelaySec !== null) delays.push(l.configuredDelaySec);
    if (l.acceptCode) codes.set(l.acceptCode, (codes.get(l.acceptCode) ?? 0) + 1);
    if (l.acceptAnyMove) a2 += 1;
    if (l.supplementalState) suppT += 1;
    if (l.supplementalState === 'REJECTED') suppR += 1;
    if (l.feedSource) {
      feeds.set(l.feedSource, (feeds.get(l.feedSource) ?? 0) + 1);
      if (l.feedSource.toLowerCase() !== 'omega') nonOmega += 1;
    }
    if (l.gradeAfterResultSec !== null) {
      grades.push(l.gradeAfterResultSec);
      if (l.gradeAfterResultSec < -1) negGrade += 1;
    }
    if (l.betToGradeSec !== null) b2g.push(l.betToGradeSec / 3600);
    if (l.acceptLatencySec !== null) {
      lat.push(l.acceptLatencySec);
      if (l.configuredDelaySec !== null && l.configuredDelaySec > 0) {
        const d = l.acceptLatencySec - l.configuredDelaySec;
        deltas.push(d);
        if (d > 5) over5 += 1;
        if (d > 20) over20 += 1;
        if (l.configuredDelaySec >= 3 && d < -2 && l.acceptLatencySec >= -1) bypass += 1;
      }
    }
  }

  const latQ = quantilesOf(lat);
  const gradeQ = quantilesOf(grades);
  const b2gQ = quantilesOf(b2g);

  return {
    legs: legs.length,
    acceptSample: lat.length,
    delaySample: delays.length,
    latencySampleLegs: lat.length,
    medianAcceptSec: latQ.median,
    p90AcceptSec: latQ.p90,
    maxAcceptSec: latQ.max,
    medianDelaySec: medianOf(delays),
    medianAcceptMinusDelaySec: medianOf(deltas),
    overrun5sCount: over5,
    overrun5sRate: deltas.length ? round4(over5 / deltas.length) : null,
    overrun20sCount: over20,
    delayBypassCount: bypass,
    acceptAnyMoveCount: a2,
    acceptAnyMoveRate: lat.length ? round4(a2 / lat.length) : null,
    suppTriggerCount: suppT,
    suppRejectCount: suppR,
    nonOmegaCount: nonOmega,
    feedSources: topCounts(feeds, 6),
    acceptCodes: topCounts(codes, 6),
    delaySampleLegs: delays.length,
    medianGradeAfterResultSec: gradeQ.median,
    p90GradeAfterResultSec: gradeQ.p90,
    negativeGradeLagCount: negGrade,
    betToGradeSampleLegs: b2g.length,
    betToGradeMedianHours: b2gQ.median,
    betToGradeP90Hours: b2gQ.p90,
  };
}

export interface PriceValueSummary {
  legs: number;
  slippageSample: number;
  evSample: number;
  uncorrelatedSample: number;
  slippageLegs: number;
  slippageAvgBps: number | null;
  slippageMedianBps: number | null;
  slippagePositiveShare: number | null;
  evLegs: number;
  evSumUsd: number | null;
  evEdgeBps: number | null;
  positiveEvLegShare: number | null;
  uncorrelatedLegs: number;
  uncorrelatedEdgeBpsAvg: number | null;
  clvLegs: number;
  clvBpsAvg: number | null;
}

export function summarizePriceValue(
  legs: readonly ProfileLeg[],
  pipelineClvByBetId: ReadonlyMap<string, number>,
): PriceValueSummary {
  const slips: number[] = [];
  let slipSum = 0;
  let slipPos = 0;
  let uncorrSum = 0;
  let uncorrCount = 0;
  let clvSum = 0;
  let clvCount = 0;
  let evLegs = 0;
  let evSum = 0;
  let evRisk = 0;
  let posEv = 0;
  const hasPipelineClv = pipelineClvByBetId.size > 0;
  for (const l of legs) {
    if (l.domain === 'gslive' && l.odds > 1 && l.openingOdds > 1) {
      const s = (l.odds / l.openingOdds - 1) * 10_000;
      slips.push(s);
      slipSum += s;
      if (s > 0) slipPos += 1;
    }
    if (l.evUsd !== null) {
      evLegs += 1;
      evSum += l.evUsd;
      evRisk += l.riskUsd;
      if (l.evUsd > 0) posEv += 1;
    }
    if (l.uncorrelatedOdds > 1 && l.odds > 1) {
      uncorrSum += (l.odds / l.uncorrelatedOdds - 1) * 10_000;
      uncorrCount += 1;
    }
    if (hasPipelineClv) {
      const c = pipelineClvByBetId.get(l.legId);
      if (c !== undefined) {
        clvSum += c;
        clvCount += 1;
      }
    }
  }
  const slipLen = slips.length;
  const slipMean = slipLen ? slipSum / slipLen : null;
  return {
    legs: legs.length,
    slippageSample: slipLen,
    evSample: evLegs,
    uncorrelatedSample: uncorrCount,
    slippageLegs: slipLen,
    slippageAvgBps: slipMean !== null ? round2(slipMean) : null,
    slippageMedianBps: slipLen ? round2(medianOf(slips)!) : null,
    slippagePositiveShare: slipLen ? round4(slipPos / slipLen) : null,
    evLegs,
    evSumUsd: evLegs ? round2(evSum) : null,
    evEdgeBps: evLegs && evRisk > 0 ? round2((evSum / evRisk) * 10_000) : null,
    positiveEvLegShare: evLegs ? round4(posEv / evLegs) : null,
    uncorrelatedLegs: uncorrCount,
    uncorrelatedEdgeBpsAvg: uncorrCount > 0 ? round2(uncorrSum / uncorrCount) : null,
    clvLegs: clvCount,
    clvBpsAvg: clvCount > 0 ? round2(clvSum / clvCount) : null,
  };
}

export interface MiniSliceItem {
  key: string;
  label: string;
  legs: number;
  wins: number;
  losses: number;
  netUsd: number;
  openRiskUsd: number;
  p90AccSec: number | null;
  slipBps: number | null;
  evBps: number | null;
  gl: number;
  gb: number;
  f4: number;
}

export interface PlayerExtras {
  playerId: string;
  agents: string[];
  latencyGsLive: LatencySummary;
  latencyPpm: LatencySummary;
  priceGsLive: PriceValueSummary;
  pricePpm: PriceValueSummary;
  measuredClv: {
    customerPatternsClvBps: number | null;
    customerPatternsBetCount: number | null;
    customerPatternsAsOf: string | null;
    harvestClvBps: number | null;
  };
  breakdowns: {
    sport: MiniSliceItem[];
    subSport: MiniSliceItem[];
    period: MiniSliceItem[];
    market: MiniSliceItem[];
    betType: MiniSliceItem[];
    profile: MiniSliceItem[];
  };
}

function toMini(row: SliceBreakdownRow): MiniSliceItem {
  return {
    key: row.sliceKey,
    label: row.label,
    legs: row.legs,
    wins: row.wins,
    losses: row.losses,
    netUsd: row.playerNetUsd,
    openRiskUsd: row.openRiskUsd,
    p90AccSec: row.p90AcceptSec,
    slipBps: row.slippageAvgBps,
    evBps: row.evEdgeBps,
    gl: row.byDomain.gslive.legs,
    gb: row.byDomain.gsbuilder.legs,
    f4: row.byDomain.fantasy402.legs,
  };
}

export function buildPlayerExtras(
  playerId: string,
  playerLegs: readonly ProfileLeg[],
  agents: readonly string[],
  cpClvBps: number | null,
  cpBetCount: number | null,
  cpAsOf: string | null,
  harvestClvBps: number | null,
  emptyClvMap: ReadonlyMap<string, number>,
  emptyCustClv: { byId: Map<string, number>; byStem: Map<string, number[]> },
): PlayerExtras {
  const gsLegs = playerLegs.filter((l) => l.domain === 'gslive');
  const ppmLegs = playerLegs.filter((l) => l.domain === 'gsbuilder');
  const mini = (dim: SliceDimension): MiniSliceItem[] =>
    aggregateSlices(playerLegs, emptyClvMap, emptyCustClv, {
      dimension: dim,
      sortBy: 'legs',
      sortOrder: 'desc',
      minCount: 1,
      limit: 5,
    }).rows.map(toMini);

  return {
    playerId,
    agents: [...agents].filter(Boolean).slice(0, 8),
    latencyGsLive: summarizeLatency(gsLegs),
    latencyPpm: summarizeLatency(ppmLegs),
    priceGsLive: summarizePriceValue(gsLegs, emptyClvMap),
    pricePpm: summarizePriceValue(ppmLegs, emptyClvMap),
    measuredClv: {
      customerPatternsClvBps: cpClvBps,
      customerPatternsBetCount: cpBetCount,
      customerPatternsAsOf: cpAsOf,
      harvestClvBps,
    },
    breakdowns: {
      sport: mini('sport'),
      subSport: mini('subSport'),
      period: mini('period'),
      market: mini('market'),
      betType: mini('betType'),
      profile: mini('profile'),
    },
  };
}
