import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { toCsv } from './csv.ts';
import { type CachedLegsEnvelope, writeCachedProfileLegs } from './profiling-data.ts';
import type { PlayerProfileRow, ProfilingReport } from './profiling-engine.ts';
import type { SliceBreakdownRow } from './slice-analytics.ts';

function numOrEmpty(v: number | null): number | '' {
  return v === null ? '' : v;
}

export interface SliceBreakdownCsvRow {
  dimension: string;
  scopeDomain: string;
  sliceKey: string;
  label: string;
  sport: string;
  subSport: string;
  period: string;
  market: string;
  marketKind: string;
  rawPeriods: string;
  legs: number;
  settledLegs: number;
  openLegs: number;
  tickets: number;
  customers: number;
  wins: number;
  losses: number;
  pushes: number;
  winRate: number | '';
  settledRiskUsd: number;
  openRiskUsd: number;
  playerNetUsd: number;
  roi: number | '';
  bookHoldPct: number | '';
  avgOdds: number | '';
  gsLegs: number;
  gsNetUsd: number;
  gsOpenRiskUsd: number;
  ppmLegs: number;
  ppmNetUsd: number;
  ppmOpenRiskUsd: number;
  f402Legs: number;
  f402NetUsd: number;
  f402OpenRiskUsd: number;
  slippageLegs: number;
  slippageAvgBps: number | '';
  slippageMedianBps: number | '';
  slippagePositiveShare: number | '';
  evLegs: number;
  evSumUsd: number | '';
  evEdgeBps: number | '';
  positiveEvLegShare: number | '';
  uncorrelatedLegs: number;
  uncorrelatedEdgeBpsAvg: number | '';
  clvLegs: number;
  clvBpsAvg: number | '';
  customerClvCount: number;
  customerClvBpsAvg: number | '';
  latencyLegs: number;
  medianAcceptSec: number | '';
  p90AcceptSec: number | '';
  maxAcceptSec: number | '';
  medianDelaySec: number | '';
  medianAcceptMinusDelaySec: number | '';
  overrun5sCount: number;
  overrun20sCount: number;
  delayBypassCount: number;
  acceptAnyMoveCount: number;
  acceptAnyMoveRate: number | '';
  suppTriggerCount: number;
  suppRejectCount: number;
  nonOmegaCount: number;
  medianGradeAfterResultSec: number | '';
  negativeGradeLagCount: number;
  betToGradeMedianHours: number | '';
  topPlayers: string;
}

export const SLICE_BREAKDOWN_COLUMNS: readonly (keyof SliceBreakdownCsvRow)[] = [
  'dimension',
  'scopeDomain',
  'sliceKey',
  'label',
  'sport',
  'subSport',
  'period',
  'market',
  'marketKind',
  'rawPeriods',
  'legs',
  'settledLegs',
  'openLegs',
  'tickets',
  'customers',
  'wins',
  'losses',
  'pushes',
  'winRate',
  'settledRiskUsd',
  'openRiskUsd',
  'playerNetUsd',
  'roi',
  'bookHoldPct',
  'avgOdds',
  'gsLegs',
  'gsNetUsd',
  'gsOpenRiskUsd',
  'ppmLegs',
  'ppmNetUsd',
  'ppmOpenRiskUsd',
  'f402Legs',
  'f402NetUsd',
  'f402OpenRiskUsd',
  'slippageLegs',
  'slippageAvgBps',
  'slippageMedianBps',
  'slippagePositiveShare',
  'evLegs',
  'evSumUsd',
  'evEdgeBps',
  'positiveEvLegShare',
  'uncorrelatedLegs',
  'uncorrelatedEdgeBpsAvg',
  'clvLegs',
  'clvBpsAvg',
  'customerClvCount',
  'customerClvBpsAvg',
  'latencyLegs',
  'medianAcceptSec',
  'p90AcceptSec',
  'maxAcceptSec',
  'medianDelaySec',
  'medianAcceptMinusDelaySec',
  'overrun5sCount',
  'overrun20sCount',
  'delayBypassCount',
  'acceptAnyMoveCount',
  'acceptAnyMoveRate',
  'suppTriggerCount',
  'suppRejectCount',
  'nonOmegaCount',
  'medianGradeAfterResultSec',
  'negativeGradeLagCount',
  'betToGradeMedianHours',
  'topPlayers',
];

export function sliceRowToCsv(r: SliceBreakdownRow): SliceBreakdownCsvRow {
  return {
    dimension: r.dimension,
    scopeDomain: r.scopeDomain,
    sliceKey: r.sliceKey,
    label: r.label,
    sport: r.sport,
    subSport: r.subSport,
    period: r.period,
    market: r.market,
    marketKind: r.marketKind,
    rawPeriods: r.rawPeriods.join(';'),
    legs: r.legs,
    settledLegs: r.settledLegs,
    openLegs: r.openLegs,
    tickets: r.tickets,
    customers: r.customers,
    wins: r.wins,
    losses: r.losses,
    pushes: r.pushes,
    winRate: numOrEmpty(r.winRate),
    settledRiskUsd: r.settledRiskUsd,
    openRiskUsd: r.openRiskUsd,
    playerNetUsd: r.playerNetUsd,
    roi: numOrEmpty(r.roi),
    bookHoldPct: numOrEmpty(r.bookHoldPct),
    avgOdds: numOrEmpty(r.avgOdds),
    gsLegs: r.byDomain.gslive.legs,
    gsNetUsd: r.byDomain.gslive.playerNetUsd,
    gsOpenRiskUsd: r.byDomain.gslive.openRiskUsd,
    ppmLegs: r.byDomain.gsbuilder.legs,
    ppmNetUsd: r.byDomain.gsbuilder.playerNetUsd,
    ppmOpenRiskUsd: r.byDomain.gsbuilder.openRiskUsd,
    f402Legs: r.byDomain.fantasy402.legs,
    f402NetUsd: r.byDomain.fantasy402.playerNetUsd,
    f402OpenRiskUsd: r.byDomain.fantasy402.openRiskUsd,
    slippageLegs: r.slippageLegs,
    slippageAvgBps: numOrEmpty(r.slippageAvgBps),
    slippageMedianBps: numOrEmpty(r.slippageMedianBps),
    slippagePositiveShare: numOrEmpty(r.slippagePositiveShare),
    evLegs: r.evLegs,
    evSumUsd: numOrEmpty(r.evSumUsd),
    evEdgeBps: numOrEmpty(r.evEdgeBps),
    positiveEvLegShare: numOrEmpty(r.positiveEvLegShare),
    uncorrelatedLegs: r.uncorrelatedLegs,
    uncorrelatedEdgeBpsAvg: numOrEmpty(r.uncorrelatedEdgeBpsAvg),
    clvLegs: r.clvLegs,
    clvBpsAvg: numOrEmpty(r.clvBpsAvg),
    customerClvCount: r.customerClvCount,
    customerClvBpsAvg: numOrEmpty(r.customerClvBpsAvg),
    latencyLegs: r.latencyLegs,
    medianAcceptSec: numOrEmpty(r.medianAcceptSec),
    p90AcceptSec: numOrEmpty(r.p90AcceptSec),
    maxAcceptSec: numOrEmpty(r.maxAcceptSec),
    medianDelaySec: numOrEmpty(r.medianDelaySec),
    medianAcceptMinusDelaySec: numOrEmpty(r.medianAcceptMinusDelaySec),
    overrun5sCount: r.overrun5sCount,
    overrun20sCount: r.overrun20sCount,
    delayBypassCount: r.delayBypassCount,
    acceptAnyMoveCount: r.acceptAnyMoveCount,
    acceptAnyMoveRate: numOrEmpty(r.acceptAnyMoveRate),
    suppTriggerCount: r.suppTriggerCount,
    suppRejectCount: r.suppRejectCount,
    nonOmegaCount: r.nonOmegaCount,
    medianGradeAfterResultSec: numOrEmpty(r.medianGradeAfterResultSec),
    negativeGradeLagCount: r.negativeGradeLagCount,
    betToGradeMedianHours: numOrEmpty(r.betToGradeMedianHours),
    topPlayers: JSON.stringify(r.topPlayers),
  };
}

export interface PlayerProfileCsvRow {
  playerId: string;
  canonicalKey: string;
  playerIds: string;
  agents: string;
  domains: string;
  domainCount: number;
  legs: number;
  settledLegs: number;
  openLegs: number;
  gsLegs: number;
  ppmLegs: number;
  f402Legs: number;
  wins: number;
  losses: number;
  pushes: number;
  winRate: number | '';
  settledRiskUsd: number;
  openRiskUsd: number;
  playerNetUsd: number;
  roi: number | '';
  bookHoldPct: number | '';
  avgOdds: number | '';
  gsLatencyMedianSec: number | '';
  gsLatencyP90Sec: number | '';
  gsLatencyMaxSec: number | '';
  gsLatencyOverrun5s: number;
  gsLatencyOverrun20s: number;
  gsLatencyBypass: number;
  gsAcceptAnyMove: number;
  ppmDelayMedianSec: number | '';
  ppmBetToGradeMedianHours: number | '';
  gsSlippageAvgBps: number | '';
  gsSlippageMedianBps: number | '';
  gsSlippagePositiveShare: number | '';
  ppmEvSumUsd: number | '';
  ppmEvEdgeBps: number | '';
  ppmPositiveEvShare: number | '';
  ppmUncorrelatedEdgeBps: number | '';
  pipelineClvLegs: number;
  pipelineClvBpsAvg: number | '';
  customerPatternsClvBps: number | '';
  customerPatternsBetCount: number | '';
  harvestClvBps: number | '';
  harvestContextType: string;
  harvestSharpScore: number | '';
  harvestDelaySec: number | '';
  harvestWagerLimitUsd: number | '';
  topSport: string;
  topSubSport: string;
  topPeriod: string;
  topMarket: string;
  topBetType: string;
  topProfile: string;
}

export const PLAYER_PROFILE_COLUMNS: readonly (keyof PlayerProfileCsvRow)[] = [
  'playerId',
  'canonicalKey',
  'playerIds',
  'agents',
  'domains',
  'domainCount',
  'legs',
  'settledLegs',
  'openLegs',
  'gsLegs',
  'ppmLegs',
  'f402Legs',
  'wins',
  'losses',
  'pushes',
  'winRate',
  'settledRiskUsd',
  'openRiskUsd',
  'playerNetUsd',
  'roi',
  'bookHoldPct',
  'avgOdds',
  'gsLatencyMedianSec',
  'gsLatencyP90Sec',
  'gsLatencyMaxSec',
  'gsLatencyOverrun5s',
  'gsLatencyOverrun20s',
  'gsLatencyBypass',
  'gsAcceptAnyMove',
  'ppmDelayMedianSec',
  'ppmBetToGradeMedianHours',
  'gsSlippageAvgBps',
  'gsSlippageMedianBps',
  'gsSlippagePositiveShare',
  'ppmEvSumUsd',
  'ppmEvEdgeBps',
  'ppmPositiveEvShare',
  'ppmUncorrelatedEdgeBps',
  'pipelineClvLegs',
  'pipelineClvBpsAvg',
  'customerPatternsClvBps',
  'customerPatternsBetCount',
  'harvestClvBps',
  'harvestContextType',
  'harvestSharpScore',
  'harvestDelaySec',
  'harvestWagerLimitUsd',
  'topSport',
  'topSubSport',
  'topPeriod',
  'topMarket',
  'topBetType',
  'topProfile',
];

export function playerProfileToCsv(p: PlayerProfileRow): PlayerProfileCsvRow {
  return {
    playerId: p.playerId,
    canonicalKey: p.canonicalKey,
    playerIds: p.playerIds.join(';'),
    agents: p.agents.join(';'),
    domains: p.domains.join(';'),
    domainCount: p.domainCount,
    legs: p.legs,
    settledLegs: p.settledLegs,
    openLegs: p.openLegs,
    gsLegs: p.gsLegs,
    ppmLegs: p.ppmLegs,
    f402Legs: p.f402Legs,
    wins: p.wins,
    losses: p.losses,
    pushes: p.pushes,
    winRate: numOrEmpty(p.winRate),
    settledRiskUsd: p.settledRiskUsd,
    openRiskUsd: p.openRiskUsd,
    playerNetUsd: p.playerNetUsd,
    roi: numOrEmpty(p.roi),
    bookHoldPct: numOrEmpty(p.bookHoldPct),
    avgOdds: numOrEmpty(p.avgOdds),
    gsLatencyMedianSec: numOrEmpty(p.gsLatency.medianAcceptSec),
    gsLatencyP90Sec: numOrEmpty(p.gsLatency.p90AcceptSec),
    gsLatencyMaxSec: numOrEmpty(p.gsLatency.maxAcceptSec),
    gsLatencyOverrun5s: p.gsLatency.overrun5sCount,
    gsLatencyOverrun20s: p.gsLatency.overrun20sCount,
    gsLatencyBypass: p.gsLatency.delayBypassCount,
    gsAcceptAnyMove: p.gsLatency.acceptAnyMoveCount,
    ppmDelayMedianSec: numOrEmpty(p.ppmLatency.medianDelaySec),
    ppmBetToGradeMedianHours: numOrEmpty(p.ppmLatency.betToGradeMedianHours),
    gsSlippageAvgBps: numOrEmpty(p.gsPrice.slippageAvgBps),
    gsSlippageMedianBps: numOrEmpty(p.gsPrice.slippageMedianBps),
    gsSlippagePositiveShare: numOrEmpty(p.gsPrice.slippagePositiveShare),
    ppmEvSumUsd: numOrEmpty(p.ppmPrice.evSumUsd),
    ppmEvEdgeBps: numOrEmpty(p.ppmPrice.evEdgeBps),
    ppmPositiveEvShare: numOrEmpty(p.ppmPrice.positiveEvLegShare),
    ppmUncorrelatedEdgeBps: numOrEmpty(p.ppmPrice.uncorrelatedEdgeBpsAvg),
    pipelineClvLegs: p.pipelineClvLegs,
    pipelineClvBpsAvg: numOrEmpty(p.pipelineClvBpsAvg),
    customerPatternsClvBps: numOrEmpty(p.customerPatternsClvBps),
    customerPatternsBetCount: p.customerPatternsBetCount ?? '',
    harvestClvBps: numOrEmpty(p.harvestClvBps),
    harvestContextType: p.harvestContextType,
    harvestSharpScore: numOrEmpty(p.harvestSharpScore),
    harvestDelaySec: numOrEmpty(p.harvestDelaySec),
    harvestWagerLimitUsd: numOrEmpty(p.harvestWagerLimitUsd),
    topSport: p.topSport,
    topSubSport: p.topSubSport,
    topPeriod: p.topPeriod,
    topMarket: p.topMarket,
    topBetType: p.topBetType,
    topProfile: p.topProfile,
  };
}

export async function writeProfilingOutputs(
  outDir: string,
  report: ProfilingReport,
): Promise<void> {
  const sliceCsvRows = report.sliceRows.map(sliceRowToCsv);
  const profileCsvRows = report.playerProfiles.map(playerProfileToCsv);
  const envelope: CachedLegsEnvelope = {
    version: 1,
    fingerprint: report.dataset.fingerprint,
    builtAt: report.dataset.builtAt,
    legs: report.dataset.legs,
    pipelineClvEntries: [...report.dataset.pipelineClvByBetId.entries()],
  };
  await Promise.all([
    writeFile(join(outDir, 'slice_breakdowns.csv'), toCsv(SLICE_BREAKDOWN_COLUMNS, sliceCsvRows)),
    writeFile(join(outDir, 'player_profiles.csv'), toCsv(PLAYER_PROFILE_COLUMNS, profileCsvRows)),
    writeFile(
      join(outDir, 'profiling_summary.json'),
      JSON.stringify(report.summary, null, 2) + '\n',
    ),
    writeCachedProfileLegs(outDir, envelope),
  ]);
}
