import { baseStemOf, benjaminiHochberg, safeDivide, upperTailP } from './math.ts';
import type {
  AuditOptions,
  MarketScore,
  NormalizedTicket,
  PlayerScore,
  Severity,
} from './types.ts';

interface PlayerAccumulator {
  stem: string;
  handles: Set<string>;
  userId: string;
  agent: string;
  tickets: number;
  wins: number;
  losses: number;
  risk: number;
  profit: number;
  expectedWins: number;
  winVariance: number;
  profitVariance: number;
  oddsSum: number;
  maxWin: number;
  sportRisk: Map<string, number>;
  leagueRisk: Map<string, number>;
  sportLeagueRisk: Map<string, number>;
  marketRisk: Map<string, number>;
  sequence: Array<{
    order: number;
    ticketId: string;
    winResidual: number;
    profitResidual: number;
  }>;
}

interface MarketAccumulator {
  sport: string;
  marketTypeCategory: string;
  market: string;
  periodGroup: string;
  tickets: number;
  wins: number;
  losses: number;
  risk: number;
  playerProfit: number;
  expectedWins: number;
  winVariance: number;
  profitVariance: number;
  oddsSum: number;
}

export function isScorableTicket(ticket: NormalizedTicket): boolean {
  return (
    ticket.state === '2' &&
    !ticket.isFree &&
    Number.isFinite(ticket.bet) &&
    ticket.bet > 0 &&
    Number.isFinite(ticket.finalOdds) &&
    ticket.finalOdds > 1 &&
    (ticket.settlement === 'win' || ticket.settlement === 'loss')
  );
}

export function isScorableStraight(ticket: NormalizedTicket): boolean {
  return (
    isScorableTicket(ticket) &&
    ticket.legCount === 1 &&
    ticket.type === '0' &&
    !ticket.hasIfBet &&
    !ticket.hasTeaser &&
    !ticket.hasOpenParlay
  );
}

export function scorePlayers(
  tickets: readonly NormalizedTicket[],
  options: AuditOptions,
): PlayerScore[] {
  const players = new Map<string, PlayerAccumulator>();

  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const odds = ticket.finalOdds;
    const p = 1 / odds;
    const win = ticket.settlement === 'win' ? 1 : 0;
    const varianceWin = p * (1 - p);
    const varianceProfit = ticket.bet * ticket.bet * odds * odds * varianceWin;
    const stem = baseStemOf(ticket.playerId) || ticket.playerId.trim().toUpperCase();
    const rawHandle = ticket.playerId.trim();
    const existing = players.get(stem);
    const player = existing ?? {
      stem,
      handles: new Set<string>(),
      userId: ticket.userId,
      agent: ticket.agent,
      tickets: 0,
      wins: 0,
      losses: 0,
      risk: 0,
      profit: 0,
      expectedWins: 0,
      winVariance: 0,
      profitVariance: 0,
      oddsSum: 0,
      maxWin: 0,
      sportRisk: new Map<string, number>(),
      leagueRisk: new Map<string, number>(),
      sportLeagueRisk: new Map<string, number>(),
      marketRisk: new Map<string, number>(),
      sequence: [],
    };
    if (!existing) players.set(stem, player);
    if (rawHandle) player.handles.add(rawHandle);

    player.tickets += 1;
    player.wins += win;
    player.losses += 1 - win;
    player.risk += ticket.bet;
    player.profit += ticket.groupResult;
    player.expectedWins += p;
    player.winVariance += varianceWin;
    player.profitVariance += varianceProfit;
    player.oddsSum += odds;
    player.maxWin = Math.max(player.maxWin, ticket.groupResult);
    const order = ticket.eventStartTime ?? ticket.calcTime ?? ticket.logTime ?? 0;
    player.sequence.push({
      order,
      ticketId: ticket.ticketId,
      winResidual: varianceWin > 0 ? (win - p) / Math.sqrt(varianceWin) : 0,
      profitResidual: varianceProfit > 0 ? ticket.groupResult / Math.sqrt(varianceProfit) : 0,
    });

    const perLegRisk = ticket.legCount > 0 ? ticket.bet / ticket.legCount : 0;
    for (const leg of ticket.legs) {
      player.sportRisk.set(leg.sportName, (player.sportRisk.get(leg.sportName) ?? 0) + perLegRisk);
      player.leagueRisk.set(
        leg.leagueName,
        (player.leagueRisk.get(leg.leagueName) ?? 0) + perLegRisk,
      );
      const slKey = leg.sportName + '|' + leg.leagueName;
      player.sportLeagueRisk.set(slKey, (player.sportLeagueRisk.get(slKey) ?? 0) + perLegRisk);
      const marketKey = (leg.marketId || 'UNKNOWN') + '|' + leg.marketName;
      player.marketRisk.set(marketKey, (player.marketRisk.get(marketKey) ?? 0) + perLegRisk);
    }
  }

  const baseScores: PlayerScore[] = [];
  for (const player of players.values()) {
    const ordered = [...player.sequence].sort(
      (a, b) => a.order - b.order || a.ticketId.localeCompare(b.ticketId),
    );
    let cusumWin = 0;
    let cusumProfit = 0;
    let cusumWinPeak = 0;
    let cusumProfitPeak = 0;
    for (const item of ordered) {
      cusumWin = Math.max(0, cusumWin + item.winResidual);
      cusumWinPeak = Math.max(cusumWinPeak, cusumWin);
      cusumProfit = Math.max(0, cusumProfit + item.profitResidual);
      cusumProfitPeak = Math.max(cusumProfitPeak, cusumProfit);
    }
    const cusumWinRatio = player.tickets > 0 ? cusumWinPeak / Math.sqrt(player.tickets) : 0;
    const cusumProfitRatio = player.tickets > 0 ? cusumProfitPeak / Math.sqrt(player.tickets) : 0;
    const winZ =
      player.winVariance > 0
        ? (player.wins - player.expectedWins) / Math.sqrt(player.winVariance)
        : 0;
    const profitZ =
      player.profitVariance > 0 ? player.profit / Math.sqrt(player.profitVariance) : 0;
    const topSport =
      [...player.sportRisk.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'UNKNOWN';
    const leaguePrefix = topSport + '|';
    const topLeague =
      [...player.sportLeagueRisk.entries()]
        .filter(([k]) => k.startsWith(leaguePrefix))
        .sort((a, b) => b[1] - a[1])[0]?.[0]
        ?.slice(leaguePrefix.length) ?? 'UNKNOWN';
    const topMarketKey =
      [...player.marketRisk.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'UNKNOWN|UNKNOWN';
    const pipeIdx = topMarketKey.indexOf('|');
    const topMarketId = pipeIdx >= 0 ? topMarketKey.slice(0, pipeIdx) : 'UNKNOWN';
    const topMarket = pipeIdx >= 0 ? topMarketKey.slice(pipeIdx + 1) : topMarketKey;

    const sortedHandles = [...player.handles].sort();
    const displayPlayerId = sortedHandles.length === 1 ? sortedHandles[0]! : player.stem;

    baseScores.push({
      playerId: displayPlayerId,
      userId: player.userId,
      agent: player.agent,
      baseStem: player.stem,
      handles: sortedHandles,
      tickets: player.tickets,
      wins: player.wins,
      losses: player.losses,
      risk: player.risk,
      profit: player.profit,
      roi: safeDivide(player.profit, player.risk),
      expectedWins: player.expectedWins,
      winVariance: player.winVariance,
      profitVariance: player.profitVariance,
      winZ,
      winP: upperTailP(winZ),
      winQ: 1,
      profitZ,
      profitP: upperTailP(profitZ),
      profitQ: 1,
      cusumWinPeak,
      cusumWinRatio,
      cusumProfitPeak,
      cusumProfitRatio,
      avgOdds: safeDivide(player.oddsSum, player.tickets),
      maxWin: player.maxWin,
      topSport,
      topLeague,
      topMarketId,
      topMarket,
      flags: '',
      severity: 'none',
      score: Math.max(winZ, profitZ),
    });
  }

  const tested = baseScores.filter((score) => score.tickets >= options.minTicketsForPlayer);
  const winQ = benjaminiHochberg(tested.map((score) => score.winP));
  const profitQ = benjaminiHochberg(tested.map((score) => score.profitP));
  for (let i = 0; i < tested.length; i += 1) {
    const score = tested[i];
    if (!score) continue;
    score.winQ = winQ[i] ?? 1;
    score.profitQ = profitQ[i] ?? 1;
  }

  for (const score of baseScores) {
    const flags: string[] = [];
    const minQ = Math.min(score.winQ, score.profitQ);
    const maxZ = Math.max(score.winZ, score.profitZ);
    if (score.winZ >= 2) flags.push('win_rate_above_break_even');
    if (score.profitZ >= 2) flags.push('profit_above_break_even');
    if (score.roi >= 0.15 && score.tickets >= options.minTicketsForPlayer) flags.push('high_roi');
    if (score.profit <= 0) flags.push('non_profitable');
    if (
      score.tickets >= 5 &&
      score.profit > 0 &&
      score.profit - Math.max(0, score.maxWin) < score.profit * 0.25
    ) {
      flags.push('single_win_dependent');
    }
    if (score.cusumWinRatio >= 3) flags.push('persistent_win_streak');
    if (score.cusumProfitRatio >= 3) flags.push('persistent_profit_streak');

    if (score.tickets < options.minTicketsForPlayer) {
      if (maxZ >= 3.5 && score.tickets >= 4 && score.profit > 0) {
        score.severity = 'watch';
        score.flags = [...flags, 'low_sample_hot_start'].join(';');
      } else {
        score.flags = flags.join(';');
      }
      continue;
    }

    let severity: Severity | 'none' | 'watch' = 'none';
    if (score.profit > 0) {
      if (maxZ >= 3.5 && minQ <= 0.25 && score.tickets >= 20) {
        severity = 'high';
      } else if (
        (maxZ >= 3 && minQ <= 0.25) ||
        ((score.cusumWinRatio >= 3.8 || score.cusumProfitRatio >= 3.8) && maxZ >= 2.5)
      ) {
        severity = 'medium';
      } else if (maxZ >= 2.5 || score.cusumWinRatio >= 3 || score.cusumProfitRatio >= 3) {
        severity = 'low';
      }
    } else if (score.tickets >= 20 && score.winZ >= 3.5 && score.winQ <= 0.05) {
      // Losing/breakeven accounts can still show an impossible win rate when stake sizing
      // concentrates losses on a few big tickets. Keep them in watch triage instead of dropping
      // the win-rate signal entirely behind the profit gate.
      severity = 'watch';
      flags.push('non_profitable_win_rate_anomaly');
    }
    score.severity = severity;
    if (severity !== 'none') flags.push('statistical_screen');
    score.flags = flags.join(';');
  }

  baseScores.sort((a, b) => {
    const order: Record<string, number> = { high: 0, medium: 1, low: 2, watch: 3, none: 4 };
    const severityDelta = (order[a.severity] ?? 9) - (order[b.severity] ?? 9);
    if (severityDelta !== 0) return severityDelta;
    return b.score - a.score;
  });
  return baseScores;
}

export function scoreMarketSegments(
  tickets: readonly NormalizedTicket[],
  options: AuditOptions,
): MarketScore[] {
  const segments = new Map<string, MarketAccumulator>();

  for (const ticket of tickets) {
    if (!isScorableStraight(ticket)) continue;
    const leg = ticket.legs[0];
    if (!leg) continue;
    const key = [leg.sportGroup, leg.marketTypeCategory, leg.marketName, leg.periodGroup].join('|');
    const odds = ticket.finalOdds;
    const p = 1 / odds;
    const win = ticket.settlement === 'win' ? 1 : 0;
    const varianceWin = p * (1 - p);
    const varianceProfit = ticket.bet * ticket.bet * odds * odds * varianceWin;
    const existing = segments.get(key);
    const segment = existing ?? {
      sport: leg.sportGroup,
      marketTypeCategory: leg.marketTypeCategory,
      market: leg.marketName,
      periodGroup: leg.periodGroup,
      tickets: 0,
      wins: 0,
      losses: 0,
      risk: 0,
      playerProfit: 0,
      expectedWins: 0,
      winVariance: 0,
      profitVariance: 0,
      oddsSum: 0,
    };
    if (!existing) segments.set(key, segment);

    segment.tickets += 1;
    segment.wins += win;
    segment.losses += 1 - win;
    segment.risk += ticket.bet;
    segment.playerProfit += ticket.groupResult;
    segment.expectedWins += p;
    segment.winVariance += varianceWin;
    segment.profitVariance += varianceProfit;
    segment.oddsSum += odds;
  }

  const scores: MarketScore[] = [];
  for (const segment of segments.values()) {
    const winZ =
      segment.winVariance > 0
        ? (segment.wins - segment.expectedWins) / Math.sqrt(segment.winVariance)
        : 0;
    const profitZ =
      segment.profitVariance > 0 ? segment.playerProfit / Math.sqrt(segment.profitVariance) : 0;
    const houseProfit = -segment.playerProfit;
    scores.push({
      sport: segment.sport,
      marketTypeCategory: segment.marketTypeCategory,
      market: segment.market,
      periodGroup: segment.periodGroup,
      tickets: segment.tickets,
      wins: segment.wins,
      losses: segment.losses,
      risk: segment.risk,
      playerProfit: segment.playerProfit,
      houseProfit,
      roi: safeDivide(segment.playerProfit, segment.risk),
      hold: safeDivide(houseProfit, segment.risk),
      expectedWins: segment.expectedWins,
      winZ,
      winP: upperTailP(winZ),
      winQ: 1,
      profitZ,
      profitP: upperTailP(profitZ),
      profitQ: 1,
      avgOdds: safeDivide(segment.oddsSum, segment.tickets),
      flags: '',
      severity: 'none',
      score: Math.max(winZ, profitZ),
    });
  }

  const eligible = scores.filter((score) => score.tickets >= options.minTicketsForMarket);
  const winQ = benjaminiHochberg(eligible.map((score) => score.winP));
  const profitQ = benjaminiHochberg(eligible.map((score) => score.profitP));
  for (let i = 0; i < eligible.length; i += 1) {
    const score = eligible[i];
    if (!score) continue;
    score.winQ = winQ[i] ?? 1;
    score.profitQ = profitQ[i] ?? 1;
  }

  for (const score of scores) {
    if (score.tickets < options.minTicketsForMarket) continue;
    const flags: string[] = [];
    if (score.winZ >= 2.5) flags.push('outcomes_beat_break_even_price');
    if (score.profitZ >= 2 && score.houseProfit < 0) flags.push('house_loss_beyond_chance');
    if (score.hold < 0) flags.push('negative_realized_hold');
    const maxZ = Math.max(score.winZ, score.profitZ);

    let severity: Severity | 'none' = 'none';
    if (
      score.tickets >= 50 &&
      ((score.winZ >= 4 && score.winQ <= 0.05) || (score.profitZ >= 3 && score.profitQ <= 0.05))
    ) {
      severity = 'high';
    } else if (
      (score.winZ >= 3 && score.winQ <= 0.1) ||
      (score.profitZ >= 2.5 && score.profitQ <= 0.1)
    ) {
      severity = 'medium';
    } else if (maxZ >= 2 || (score.hold < -0.03 && score.profitZ >= 1.8 && score.tickets >= 100)) {
      severity = 'low';
    }
    score.severity = severity;
    if (severity !== 'none') flags.push('statistical_screen');
    score.flags = flags.join(';');
  }

  scores.sort((a, b) => {
    const order: Record<string, number> = { high: 0, medium: 1, low: 2, watch: 3, none: 4 };
    const severityDelta = (order[a.severity] ?? 9) - (order[b.severity] ?? 9);
    if (severityDelta !== 0) return severityDelta;
    return b.score - a.score;
  });
  return scores;
}
