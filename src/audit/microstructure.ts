import { buildPpmAgentClusterId } from './cluster-id.ts';
import type { LinkageReport } from './linkage.ts';
import { clamp, round, safeDivide } from './math.ts';
import type { PpmPlayerScoreRow, PpmReport } from './ppm.ts';
import { isScorableTicket } from './scoring.ts';
import type { NormalizedTicket, PlayerScore, Severity } from './types.ts';

export type CollarStatus =
  | 'collar_evasion_ring'
  | 'uncollared_sharp'
  | 'collared_maxing'
  | 'already_cut'
  | 'standard';

export interface PlayerMicrostructureRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: Severity | 'none' | 'watch';
  ringClusterId: string;
  collarStatus: CollarStatus;
  recommendedAction: string;
  sharpExecutionScore: number;
  tickets: number;
  gsliveProfit: number;
  gsliveRoi: number;
  avgOfferedLimit: number;
  firstOfferedLimit: number;
  lastOfferedLimit: number;
  limitChangeRatio: number;
  maxLimitTickets: number;
  maxLimitShare: number;
  toWinSizedTickets: number;
  toWinSizingShare: number;
  altLineTickets: number;
  altLineShare: number;
  favorableSlippageShare: number;
  medianLiveElapsedMin: number;
  lateGameLiveShare: number;
  ppmLegs: number;
  ppmProfit: number;
  ppmEvSum: number;
  ppmPositiveEvLegs: number;
  ppmPositiveEvShare: number;
  combinedPlatformProfit: number;
}

export interface CollarEvasionGroupRow {
  groupId: string;
  platform: 'gsLive' | 'PPM' | 'Cross-Platform';
  mechanism: string;
  agentSummary: string;
  accountCount: number;
  flaggedCount: number;
  perAccountAvgLimit: number;
  syntheticEffectiveLimit: number;
  avgMaxLimitShare: number;
  totalTicketsOrLegs: number;
  gsliveProfit: number;
  ppmProfit: number;
  ppmEvSum: number;
  combinedProfit: number;
  targetFocus: string;
  members: string;
}

export interface MicrostructureSummary {
  scoredPlayers: number;
  limitMaxers: number;
  toWinSizers: number;
  altLineSpecialists: number;
  uncollaredSharps: number;
  collarEvasionRings: number;
  alreadyCutAccounts: number;
  crossPlatformSharpOverlap: number;
  topCombinedExposureProfit: number;
}

export interface MicrostructureReport {
  players: PlayerMicrostructureRow[];
  collarGroups: CollarEvasionGroupRow[];
  summary: MicrostructureSummary;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
}

export function buildMicrostructureReport(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
  linkageReport?: LinkageReport,
  ppmReport?: PpmReport | null,
): MicrostructureReport {
  const ppmByPlayer = new Map<string, PpmPlayerScoreRow>(
    (ppmReport?.players ?? []).map((p) => [p.playerId, p]),
  );
  const ringByPlayer = new Map<string, string>();
  if (linkageReport) {
    for (const c of linkageReport.clusters) {
      for (const m of c.members.split(';').filter(Boolean)) {
        if (!ringByPlayer.has(m)) ringByPlayer.set(m, c.clusterId);
      }
    }
  }

  interface Accum {
    tickets: number;
    maxLimitTickets: number;
    toWinSizedTickets: number;
    altLineTickets: number;
    accept2Legs: number;
    totalLegs: number;
    limits: Array<{ order: number; limit: number }>;
    liveElapsedMins: number[];
    lateGameLiveCount: number;
    liveTicketCount: number;
    positiveMoves: number;
    comparedMoves: number;
  }

  const byPlayer = new Map<string, Accum>();
  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const acc = byPlayer.get(ticket.playerId) ?? {
      tickets: 0,
      maxLimitTickets: 0,
      toWinSizedTickets: 0,
      altLineTickets: 0,
      accept2Legs: 0,
      totalLegs: 0,
      limits: [],
      liveElapsedMins: [],
      lateGameLiveCount: 0,
      liveTicketCount: 0,
      positiveMoves: 0,
      comparedMoves: 0,
    };
    byPlayer.set(ticket.playerId, acc);
    acc.tickets += 1;
    if (ticket.isMaxLimit) acc.maxLimitTickets += 1;
    if (ticket.isToWinSized) acc.toWinSizedTickets += 1;
    if (ticket.hasAltLine) acc.altLineTickets += 1;
    if (ticket.offeredLimit !== null && ticket.offeredLimit > 0) {
      acc.limits.push({
        order: ticket.logTime ?? ticket.eventStartTime ?? ticket.calcTime ?? 0,
        limit: ticket.offeredLimit,
      });
    }
    if (
      ticket.legs.some((l) => l.live) &&
      ticket.logTime !== null &&
      ticket.eventStartTime !== null &&
      ticket.logTime > ticket.eventStartTime
    ) {
      const elapsedMin = (ticket.logTime - ticket.eventStartTime) / 60;
      if (elapsedMin <= 360) {
        acc.liveTicketCount += 1;
        acc.liveElapsedMins.push(elapsedMin);
        if (elapsedMin >= 90) acc.lateGameLiveCount += 1;
      }
    }
    for (const leg of ticket.legs) {
      acc.totalLegs += 1;
      if (leg.accept === '2') acc.accept2Legs += 1;
      if (
        Number.isFinite(leg.openingOdds) &&
        leg.openingOdds > 1 &&
        Number.isFinite(leg.odds) &&
        leg.odds > 1
      ) {
        acc.comparedMoves += 1;
        if (leg.odds > leg.openingOdds * 1.005) acc.positiveMoves += 1;
      }
    }
  }

  const players: PlayerMicrostructureRow[] = [];
  for (const score of playerScores) {
    const acc = byPlayer.get(score.playerId);
    if (!acc || acc.tickets === 0) continue;
    const orderedLimits = [...acc.limits].sort((a, b) => a.order - b.order);
    const sliceN = Math.max(1, Math.min(3, Math.floor(orderedLimits.length / 3) || 1));
    const firstOfferedLimit =
      orderedLimits.length > 0
        ? orderedLimits.slice(0, sliceN).reduce((s, x) => s + x.limit, 0) / sliceN
        : 0;
    const lastSlice = orderedLimits.slice(-sliceN);
    const lastOfferedLimit =
      lastSlice.length > 0
        ? lastSlice.reduce((s, x) => s + x.limit, 0) / lastSlice.length
        : 0;
    const avgOfferedLimit =
      orderedLimits.length > 0
        ? orderedLimits.reduce((s, x) => s + x.limit, 0) / orderedLimits.length
        : 0;
    const limitChangeRatio =
      firstOfferedLimit > 0 ? lastOfferedLimit / firstOfferedLimit : 1;

    const maxLimitShare = safeDivide(acc.maxLimitTickets, acc.tickets);
    const toWinSizingShare = safeDivide(acc.toWinSizedTickets, acc.tickets);
    const altLineShare = safeDivide(acc.altLineTickets, acc.tickets);
    const favorableSlippageShare = safeDivide(acc.accept2Legs, acc.totalLegs);
    const medianLiveElapsedMin = median(acc.liveElapsedMins);
    const lateGameLiveShare = safeDivide(acc.lateGameLiveCount, acc.liveTicketCount);
    const posMoveShare = safeDivide(acc.positiveMoves, acc.comparedMoves);

    const ppm = ppmByPlayer.get(score.playerId);
    const ppmLegs = ppm?.legs ?? 0;
    const ppmProfit = ppm?.profit ?? 0;
    const ppmEvSum = ppm?.evSum ?? 0;
    const ppmPositiveEvLegs = ppm?.positiveEvLegs ?? 0;
    const ppmPositiveEvShare = ppm?.positiveEvShare ?? 0;
    const combinedPlatformProfit = score.profit + ppmProfit;
    const ringClusterId = ringByPlayer.get(score.playerId) ?? '';

    // Composite Sharp Execution Score (0..100)
    let rawSharp = 0;
    const maxZ = Math.max(score.winZ, score.profitZ);
    if (score.profit > 0 && maxZ > 0) rawSharp += Math.min(34, maxZ * 8.5);
    if (score.cusumWinRatio >= 2.2 && score.profit > 0) rawSharp += Math.min(12, (score.cusumWinRatio - 2) * 5);
    if (acc.tickets >= 5) {
      rawSharp += maxLimitShare * 20;
      rawSharp += Math.min(14, toWinSizingShare * 26);
      rawSharp += Math.min(8, altLineShare * 14);
      rawSharp += Math.min(8, posMoveShare * 18);
    }
    if (ringClusterId !== '' && (score.profit > 0 || maxLimitShare >= 0.5)) rawSharp += 14;
    if (ppmEvSum > 5 || (ppmLegs >= 10 && ppmPositiveEvShare >= 0.15)) rawSharp += 10;
    else if (ppm && ppm.profit > 200 && Math.max(ppm.winZ, ppm.profitZ) >= 2.5) rawSharp += 8;

    const sharpExecutionScore = Math.round(clamp(rawSharp, 0, 100));

    let collarStatus: CollarStatus = 'standard';
    let recommendedAction = 'monitor_baseline';
    if (ringClusterId !== '' && acc.tickets >= 4 && maxLimitShare >= 0.4) {
      collarStatus = 'collar_evasion_ring';
      recommendedAction = 'link_collar_across_ring_accounts';
    } else if (limitChangeRatio <= 0.6 && orderedLimits.length >= 6) {
      collarStatus = 'already_cut';
      recommendedAction = 'verify_shadow_reentry';
    } else if (
      (score.severity === 'high' ||
        score.severity === 'medium' ||
        score.severity === 'low' ||
        sharpExecutionScore >= 58) &&
      score.profit > 0 &&
      lastOfferedLimit >= 200
    ) {
      collarStatus = 'uncollared_sharp';
      recommendedAction =
        lastOfferedLimit >= 1000
          ? 'urgent_collar_reduction_and_live_delay'
          : 'reduce_collar_to_50_100_and_audit_alt_lines';
    } else if (acc.tickets >= 5 && maxLimitShare >= 0.5 && lastOfferedLimit > 0 && lastOfferedLimit <= 150) {
      collarStatus = 'collared_maxing';
      recommendedAction = 'watch_for_multi_account_splitting';
    }

    players.push({
      playerId: score.playerId,
      userId: score.userId,
      agent: score.agent,
      severity: score.severity,
      ringClusterId,
      collarStatus,
      recommendedAction,
      sharpExecutionScore,
      tickets: acc.tickets,
      gsliveProfit: round(score.profit, 2),
      gsliveRoi: round(score.roi, 6),
      avgOfferedLimit: round(avgOfferedLimit, 2),
      firstOfferedLimit: round(firstOfferedLimit, 2),
      lastOfferedLimit: round(lastOfferedLimit, 2),
      limitChangeRatio: round(limitChangeRatio, 4),
      maxLimitTickets: acc.maxLimitTickets,
      maxLimitShare: round(maxLimitShare, 6),
      toWinSizedTickets: acc.toWinSizedTickets,
      toWinSizingShare: round(toWinSizingShare, 6),
      altLineTickets: acc.altLineTickets,
      altLineShare: round(altLineShare, 6),
      favorableSlippageShare: round(favorableSlippageShare, 6),
      medianLiveElapsedMin: round(medianLiveElapsedMin, 1),
      lateGameLiveShare: round(lateGameLiveShare, 6),
      ppmLegs,
      ppmProfit: round(ppmProfit, 2),
      ppmEvSum: round(ppmEvSum, 2),
      ppmPositiveEvLegs,
      ppmPositiveEvShare: round(ppmPositiveEvShare, 6),
      combinedPlatformProfit: round(combinedPlatformProfit, 2),
    });
  }

  players.sort(
    (a, b) =>
      b.sharpExecutionScore - a.sharpExecutionScore ||
      b.combinedPlatformProfit - a.combinedPlatformProfit ||
      a.playerId.localeCompare(b.playerId),
  );

  const microMap = new Map(players.map((p) => [p.playerId, p]));
  const collarGroups: CollarEvasionGroupRow[] = [];

  // 1. gsLive / Cross-Platform Ring Collar Circumvention diagnostics
  for (const cluster of linkageReport?.clusters ?? []) {
    const memberIds = cluster.members.split(';').filter(Boolean);
    const memberMicros = memberIds
      .map((id) => microMap.get(id))
      .filter((m): m is PlayerMicrostructureRow => m !== undefined);
    if (memberMicros.length < 2) continue;
    const activeMembers = memberMicros.filter((m) => m.gsliveProfit > 0 || m.maxLimitShare >= 0.35);
    const basis = activeMembers.length >= 2 ? activeMembers : memberMicros;
    const perAccountAvgLimit =
      basis.reduce((s, m) => s + m.avgOfferedLimit, 0) / Math.max(1, basis.length);
    const syntheticEffectiveLimit = perAccountAvgLimit * basis.length;
    const avgMaxLimitShare =
      basis.reduce((s, m) => s + m.maxLimitShare, 0) / Math.max(1, basis.length);
    const ppmProfit = memberMicros.reduce((s, m) => s + m.ppmProfit, 0);
    const ppmEvSum = memberMicros.reduce((s, m) => s + m.ppmEvSum, 0);
    const hasPpm = memberMicros.some((m) => m.ppmLegs > 0);

    collarGroups.push({
      groupId: cluster.clusterId,
      platform: hasPpm ? 'Cross-Platform' : 'gsLive',
      mechanism: cluster.label,
      agentSummary: cluster.agents.replaceAll(';', ', '),
      accountCount: memberMicros.length,
      flaggedCount: cluster.flaggedCount,
      perAccountAvgLimit: round(perAccountAvgLimit, 2),
      syntheticEffectiveLimit: round(syntheticEffectiveLimit, 2),
      avgMaxLimitShare: round(avgMaxLimitShare, 6),
      totalTicketsOrLegs: cluster.totalTickets + memberMicros.reduce((s, m) => s + m.ppmLegs, 0),
      gsliveProfit: round(cluster.combinedProfit, 2),
      ppmProfit: round(ppmProfit, 2),
      ppmEvSum: round(ppmEvSum, 2),
      combinedProfit: round(cluster.combinedProfit + ppmProfit, 2),
      targetFocus:
        avgMaxLimitShare >= 0.6
          ? 'Max-collar splitting (' + round(avgMaxLimitShare * 100, 0) + '% maxLim)'
          : 'Multi-account live / alt-line concentration',
      members: memberIds.join(';'),
    });
  }

  // 2. PPM Same-Agent Coordinated Prop / +EV Clusters (e.g. KFLATS69 TOWN1xx, FRANK J549*)
  if (ppmReport && ppmReport.players.length > 0) {
    const byPpmAgent = new Map<string, PpmPlayerScoreRow[]>();
    for (const p of ppmReport.players) {
      if (!p.agent) continue;
      const isSharpOrEv =
        (p.profit > 150 && Math.max(p.winZ, p.profitZ) >= 2.2) ||
        (p.evSum >= 15 && p.positiveEvLegs >= 3) ||
        p.gsliveSeverity !== 'none' && p.gsliveSeverity !== 'not_in_gslive';
      if (!isSharpOrEv) continue;
      const list = byPpmAgent.get(p.agent) ?? [];
      list.push(p);
      byPpmAgent.set(p.agent, list);
    }

    for (const [agent, members] of [...byPpmAgent.entries()].sort(
      (a, b) =>
        b[1].reduce((s, x) => s + x.combinedProfit, 0) -
        a[1].reduce((s, x) => s + x.combinedProfit, 0),
    )) {
      if (members.length < 2) continue;
      const gslivePnl = members.reduce((s, x) => s + x.gsliveProfit, 0);
      const ppmPnl = members.reduce((s, x) => s + x.profit, 0);
      const evSum = members.reduce((s, x) => s + x.evSum, 0);
      const totalLegs = members.reduce((s, x) => s + x.legs, 0);
      const topMarketCounts = new Map<string, number>();
      for (const m of members) {
        const key = '[' + m.topMarketId + '] ' + m.topMarket;
        topMarketCounts.set(key, (topMarketCounts.get(key) ?? 0) + m.legs);
      }
      const focusMarket =
        [...topMarketCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Player Props';
      const micros = members
        .map((m) => microMap.get(m.playerId))
        .filter((m): m is PlayerMicrostructureRow => m !== undefined);
      const avgLim =
        micros.length > 0
          ? micros.reduce((s, m) => s + m.avgOfferedLimit, 0) / micros.length
          : 0;
      const avgMaxLim =
        micros.length > 0
          ? micros.reduce((s, m) => s + m.maxLimitShare, 0) / micros.length
          : 0;

      collarGroups.push({
        groupId: buildPpmAgentClusterId(agent),
        platform: micros.length > 0 ? 'Cross-Platform' : 'PPM',
        mechanism: 'Same-Agent Prop / +EV Sheet Concentration (' + agent + ')',
        agentSummary: agent,
        accountCount: members.length,
        flaggedCount: members.filter(
          (m) => m.gsliveSeverity !== 'none' && m.gsliveSeverity !== 'not_in_gslive',
        ).length,
        perAccountAvgLimit: round(avgLim, 2),
        syntheticEffectiveLimit: round(avgLim * members.length, 2),
        avgMaxLimitShare: round(avgMaxLim, 6),
        totalTicketsOrLegs: totalLegs,
        gsliveProfit: round(gslivePnl, 2),
        ppmProfit: round(ppmPnl, 2),
        ppmEvSum: round(evSum, 2),
        combinedProfit: round(ppmPnl + gslivePnl, 2),
        targetFocus: focusMarket,
        members: members.map((m) => m.playerId).join(';'),
      });
    }
  }

  collarGroups.sort((a, b) => b.combinedProfit - a.combinedProfit);

  const summary: MicrostructureSummary = {
    scoredPlayers: players.length,
    limitMaxers: players.filter((p) => p.tickets >= 5 && p.maxLimitShare >= 0.5).length,
    toWinSizers: players.filter((p) => p.tickets >= 8 && p.toWinSizingShare >= 0.25).length,
    altLineSpecialists: players.filter((p) => p.tickets >= 8 && p.altLineShare >= 0.35).length,
    uncollaredSharps: players.filter((p) => p.collarStatus === 'uncollared_sharp').length,
    collarEvasionRings: collarGroups.length,
    alreadyCutAccounts: players.filter((p) => p.collarStatus === 'already_cut').length,
    crossPlatformSharpOverlap: players.filter(
      (p) =>
        (p.severity === 'high' ||
          p.severity === 'medium' ||
          p.severity === 'low' ||
          p.sharpExecutionScore >= 55) &&
        (p.ppmPositiveEvLegs > 0 || p.ppmProfit > 0),
    ).length,
    topCombinedExposureProfit: round(
      players
        .filter((p) => p.severity !== 'none' || p.ringClusterId !== '')
        .reduce((s, p) => s + p.combinedPlatformProfit, 0),
      2,
    ),
  };

  return {
    players,
    collarGroups,
    summary,
  };
}
