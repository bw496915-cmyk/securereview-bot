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

function isSettledPnl(l: ProfileLeg): boolean {
  const o = l.outcome;
  return o === 'win' || o === 'loss' || o === 'push' || o === 'cashout';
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
  if (values.length === 0) return null;
  const s = Float64Array.from(values);
  s.sort();
  const mid = Math.floor(s.length / 2);
  const v = s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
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
      return leg.marketId || 'UNKNOWN';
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
        key: leg.marketId || 'UNKNOWN',
        label: `${leg.marketId || '?'} ${leg.marketLabel}`.trim(),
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

interface SliceAcc {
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
  oddsVals: number[];
  slippages: number[];
  evLegs: number;
  evSum: number;
  evRisk: number;
  posEvCount: number;
  uncorrVals: number[];
  clvVals: number[];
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
  tickets: Set<string>;
  players: Map<string, { legs: number; net: number }>;
  rawPeriods: Set<string>;
  dom: Record<ProfileDomain, DomainSliceStats>;
}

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
  const marketIdNeedle = args.marketId?.trim() || null;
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
  const skipMatchedPlayers = args.skipMatchedPlayers === true;
  const map = new Map<string, SliceAcc>();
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
      if (marketIdNeedle && leg.marketId !== marketIdNeedle) continue;
      if (betTypeNeedle && leg.betType.toLowerCase() !== betTypeNeedle) continue;
      if (profileNeedle && !leg.profile.toLowerCase().includes(profileNeedle)) continue;
    }

    matchedLegs += 1;
    if (matchedPlayers !== null) matchedPlayers.add(upper(leg.playerId) || 'UNKNOWN');

    const key = dimKey(leg, args.dimension);
    let acc = map.get(key);
    if (!acc) {
      const parts = dimParts(leg, args.dimension);
      const domStats = (): DomainSliceStats => ({ legs: 0, playerNetUsd: 0, openRiskUsd: 0 });
      acc = {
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
        oddsVals: [],
        slippages: [],
        evLegs: 0,
        evSum: 0,
        evRisk: 0,
        posEvCount: 0,
        uncorrVals: [],
        clvVals: [],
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
        tickets: new Set<string>(),
        players: new Map<string, { legs: number; net: number }>(),
        rawPeriods: new Set<string>(),
        dom: { gslive: domStats(), gsbuilder: domStats(), fantasy402: domStats() },
      };
      map.set(key, acc);
    }

    acc.legs += 1;
    acc.tickets.add(leg.ticketId);
    if (leg.period) acc.rawPeriods.add(leg.period);

    const pid = leg.playerId || 'UNKNOWN';
    let pEntry = acc.players.get(pid);
    if (!pEntry) {
      pEntry = { legs: 0, net: 0 };
      acc.players.set(pid, pEntry);
    }
    pEntry.legs += 1;

    const dStat = acc.dom[leg.domain];
    dStat.legs += 1;

    const settled = isSettledPnl(leg);
    if (settled) {
      acc.settledLegs += 1;
      acc.risk += leg.riskUsd;
      acc.net += leg.netUsd;
      dStat.playerNetUsd += leg.netUsd;
      pEntry.net += leg.netUsd;
      if (leg.outcome === 'win') acc.wins += 1;
      else if (leg.outcome === 'loss') acc.losses += 1;
      else if (leg.outcome === 'push') acc.pushes += 1;
    } else if (leg.outcome !== 'void' && leg.outcome !== 'other') {
      acc.openLegs += 1;
      acc.openRisk += leg.riskUsd;
      dStat.openRiskUsd += leg.riskUsd;
    }

    if (leg.odds > 1) acc.oddsVals.push(leg.odds);
    if (leg.domain === 'gslive' && leg.odds > 1 && leg.openingOdds > 1) {
      acc.slippages.push((leg.odds / leg.openingOdds - 1) * 10_000);
    }
    if (leg.evUsd !== null) {
      acc.evLegs += 1;
      acc.evSum += leg.evUsd;
      acc.evRisk += leg.riskUsd;
      if (leg.evUsd > 0) acc.posEvCount += 1;
    }
    if (leg.uncorrelatedOdds > 1 && leg.odds > 1) {
      acc.uncorrVals.push((leg.odds / leg.uncorrelatedOdds - 1) * 10_000);
    }
    if (hasPipelineClv) {
      const clvLeg = pipelineClvByBetId.get(leg.legId);
      if (clvLeg !== undefined) acc.clvVals.push(clvLeg);
    }

    if (leg.acceptLatencySec !== null) {
      acc.latVals.push(leg.acceptLatencySec);
      if (leg.configuredDelaySec !== null && leg.configuredDelaySec > 0) {
        const delta = leg.acceptLatencySec - leg.configuredDelaySec;
        acc.deltaVals.push(delta);
        if (delta > 5) acc.over5 += 1;
        if (delta > 20) acc.over20 += 1;
        if (leg.configuredDelaySec >= 3 && delta < -2 && leg.acceptLatencySec >= -1)
          acc.bypass += 1;
      }
    }
    if (leg.configuredDelaySec !== null) acc.delayVals.push(leg.configuredDelaySec);
    if (leg.acceptAnyMove) acc.a2Count += 1;
    if (leg.supplementalState) acc.suppTrig += 1;
    if (leg.supplementalState === 'REJECTED') acc.suppRej += 1;
    if (leg.feedSource && leg.feedSource !== 'omega' && leg.feedSource.toLowerCase() !== 'omega')
      acc.nonOmega += 1;
    if (leg.gradeAfterResultSec !== null) {
      acc.gradeVals.push(leg.gradeAfterResultSec);
      if (leg.gradeAfterResultSec < -1) acc.negGrade += 1;
    }
    if (leg.betToGradeSec !== null) acc.betToGrade.push(leg.betToGradeSec / 3600);
  }

  const materializeRow = (acc: SliceAcc): SliceBreakdownRow => {
    let clvCount = 0;
    let clvSum = 0;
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

    const topPlayers = [...acc.players.entries()]
      .map(([playerId, v]) => ({ playerId, netUsd: round2(v.net), legs: v.legs }))
      .sort((a, b) => b.netUsd - a.netUsd || b.legs - a.legs)
      .slice(0, 3);

    const slipMean = acc.slippages.length
      ? acc.slippages.reduce((a, b) => a + b, 0) / acc.slippages.length
      : null;
    const slipMed = medianOf(acc.slippages);
    const b2gMed = medianOf(acc.betToGrade);
    const slipPos = acc.slippages.length
      ? acc.slippages.filter((v) => v > 0).length / acc.slippages.length
      : null;
    const uncorrMean = acc.uncorrVals.length
      ? acc.uncorrVals.reduce((a, b) => a + b, 0) / acc.uncorrVals.length
      : null;
    // One TypedArray sort for latency quantiles + max (Bun 1.5 native fast numeric sort).
    const latSorted = Float64Array.from(acc.latVals);
    latSorted.sort();
    const latLen = latSorted.length;
    const latMedian =
      latLen === 0
        ? null
        : round(
            latLen % 2 === 0
              ? (latSorted[latLen / 2 - 1]! + latSorted[latLen / 2]!) / 2
              : latSorted[Math.floor(latLen / 2)]!,
            3,
          );
    const latP90 =
      latLen === 0
        ? null
        : round(latSorted[Math.min(latLen - 1, Math.max(0, Math.ceil(0.9 * latLen) - 1))]!, 3);
    const latMax = latLen ? round(latSorted[latLen - 1]!, 3) : null;

    return {
      dimension: args.dimension,
      scopeDomain,
      sliceKey: acc.parts.key,
      label: acc.parts.label,
      ...fieldsForDim(acc.sampleLeg, args.dimension),
      rawPeriods: [...acc.rawPeriods].sort((a, b) => a.localeCompare(b)).slice(0, 5),
      legs: acc.legs,
      settledLegs: acc.settledLegs,
      openLegs: acc.openLegs,
      tickets: acc.tickets.size,
      customers: acc.players.size,
      wins: acc.wins,
      losses: acc.losses,
      pushes: acc.pushes,
      winRate: safeDiv(acc.wins, acc.wins + acc.losses),
      settledRiskUsd: round2(acc.risk),
      openRiskUsd: round2(acc.openRisk),
      playerNetUsd: round2(acc.net),
      roi: acc.risk > 0 ? round4(acc.net / acc.risk) : null,
      bookHoldPct: acc.risk > 0 ? round4((-acc.net / acc.risk) * 100) : null,
      avgOdds: acc.oddsVals.length
        ? round(acc.oddsVals.reduce((a, b) => a + b, 0) / acc.oddsVals.length, 3)
        : null,
      byDomain: {
        gslive: {
          legs: acc.dom.gslive.legs,
          playerNetUsd: round2(acc.dom.gslive.playerNetUsd),
          openRiskUsd: round2(acc.dom.gslive.openRiskUsd),
        },
        gsbuilder: {
          legs: acc.dom.gsbuilder.legs,
          playerNetUsd: round2(acc.dom.gsbuilder.playerNetUsd),
          openRiskUsd: round2(acc.dom.gsbuilder.openRiskUsd),
        },
        fantasy402: {
          legs: acc.dom.fantasy402.legs,
          playerNetUsd: round2(acc.dom.fantasy402.playerNetUsd),
          openRiskUsd: round2(acc.dom.fantasy402.openRiskUsd),
        },
      },
      slippageLegs: acc.slippages.length,
      slippageAvgBps: slipMean !== null ? round2(slipMean) : null,
      slippageMedianBps: slipMed !== null ? round2(slipMed) : null,
      slippagePositiveShare: slipPos !== null ? round4(slipPos) : null,
      evLegs: acc.evLegs,
      evSumUsd: acc.evLegs > 0 ? round2(acc.evSum) : null,
      evEdgeBps:
        acc.evLegs > 0 && acc.evRisk > 0 ? round2((acc.evSum / acc.evRisk) * 10_000) : null,
      positiveEvLegShare: acc.evLegs > 0 ? round4(acc.posEvCount / acc.evLegs) : null,
      uncorrelatedLegs: acc.uncorrVals.length,
      uncorrelatedEdgeBpsAvg: uncorrMean !== null ? round2(uncorrMean) : null,
      clvLegs: acc.clvVals.length,
      clvBpsAvg: acc.clvVals.length
        ? round2(acc.clvVals.reduce((a, b) => a + b, 0) / acc.clvVals.length)
        : null,
      customerClvCount: clvCount,
      customerClvBpsAvg: clvCount > 0 ? round2(clvSum / clvCount) : null,
      latencyLegs: acc.latVals.length,
      medianAcceptSec: latMedian,
      p90AcceptSec: latP90,
      maxAcceptSec: latMax,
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
  };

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

  const sign = sortOrder === 'desc' ? -1 : 1;
  const eligibleAccs: SliceAcc[] = [];
  for (const acc of map.values()) {
    if (acc.legs >= minCount) eligibleAccs.push(acc);
  }

  const cheapSort =
    sortBy === 'netUsd' || sortBy === 'winRate' || sortBy === 'riskUsd' || sortBy === 'legs';
  let pageRows: SliceBreakdownRow[];
  if (cheapSort) {
    // Select top-N buckets on cheap accumulators first, then materialize only the page.
    const accSortVal = (acc: SliceAcc): number | null => {
      if (sortBy === 'winRate') return safeDiv(acc.wins, acc.wins + acc.losses);
      if (sortBy === 'riskUsd') return round2(acc.risk);
      if (sortBy === 'legs') return acc.legs;
      return round2(acc.net);
    };
    eligibleAccs.sort((a, b) =>
      compareVals(accSortVal(a), accSortVal(b), a.legs, b.legs, a.parts.key, b.parts.key),
    );
    pageRows = eligibleAccs.slice(offset, offset + limit).map(materializeRow);
  } else {
    const allRows = eligibleAccs.map(materializeRow);
    allRows.sort((a, b) =>
      compareVals(
        sortValOf(a, sortBy),
        sortValOf(b, sortBy),
        a.legs,
        b.legs,
        a.sliceKey,
        b.sliceKey,
      ),
    );
    pageRows = allRows.slice(offset, offset + limit);
  }

  return {
    totalMatched: eligibleAccs.length,
    totalSlices: eligibleAccs.length,
    matchedLegs,
    matchedPlayers: matchedPlayers ? matchedPlayers.size : 0,
    returned: pageRows.length,
    rows: pageRows,
  };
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

  return {
    legs: legs.length,
    acceptSample: lat.length,
    delaySample: delays.length,
    latencySampleLegs: lat.length,
    medianAcceptSec: medianOf(lat),
    p90AcceptSec: percentileOf(lat, 90),
    maxAcceptSec: lat.length ? round(Math.max(...lat), 3) : null,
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
    medianGradeAfterResultSec: medianOf(grades),
    p90GradeAfterResultSec: percentileOf(grades, 90),
    negativeGradeLagCount: negGrade,
    betToGradeSampleLegs: b2g.length,
    betToGradeMedianHours: medianOf(b2g),
    betToGradeP90Hours: percentileOf(b2g, 90),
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
  const uncorr: number[] = [];
  const clv: number[] = [];
  let evLegs = 0;
  let evSum = 0;
  let evRisk = 0;
  let posEv = 0;
  for (const l of legs) {
    if (l.domain === 'gslive' && l.odds > 1 && l.openingOdds > 1) {
      slips.push((l.odds / l.openingOdds - 1) * 10_000);
    }
    if (l.evUsd !== null) {
      evLegs += 1;
      evSum += l.evUsd;
      evRisk += l.riskUsd;
      if (l.evUsd > 0) posEv += 1;
    }
    if (l.uncorrelatedOdds > 1 && l.odds > 1) {
      uncorr.push((l.odds / l.uncorrelatedOdds - 1) * 10_000);
    }
    const c = pipelineClvByBetId.get(l.legId);
    if (c !== undefined) clv.push(c);
  }
  const slipMean = slips.length ? slips.reduce((a, b) => a + b, 0) / slips.length : null;
  return {
    legs: legs.length,
    slippageSample: slips.length,
    evSample: evLegs,
    uncorrelatedSample: uncorr.length,
    slippageLegs: slips.length,
    slippageAvgBps: slipMean !== null ? round2(slipMean) : null,
    slippageMedianBps: slips.length ? round2(medianOf(slips)!) : null,
    slippagePositiveShare: slips.length
      ? round4(slips.filter((v) => v > 0).length / slips.length)
      : null,
    evLegs,
    evSumUsd: evLegs ? round2(evSum) : null,
    evEdgeBps: evLegs && evRisk > 0 ? round2((evSum / evRisk) * 10_000) : null,
    positiveEvLegShare: evLegs ? round4(posEv / evLegs) : null,
    uncorrelatedLegs: uncorr.length,
    uncorrelatedEdgeBpsAvg: uncorr.length
      ? round2(uncorr.reduce((a, b) => a + b, 0) / uncorr.length)
      : null,
    clvLegs: clv.length,
    clvBpsAvg: clv.length ? round2(clv.reduce((a, b) => a + b, 0) / clv.length) : null,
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
