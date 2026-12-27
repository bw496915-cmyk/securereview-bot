import { formatEpochSecIso as isoTime } from '../core/format-math.ts';
import { safeDivide } from './math.ts';
import { createPlayerPatternAccumulator } from './patterns.ts';
import { createPlayerScoreAccumulator, isScorableTicket } from './scoring.ts';
import type { NormalizedTicket } from './types.ts';

export interface ReplayOptions {
  cutoffStart?: number;
  cutoffEnd?: number;
  stepSeconds?: number;
  horizonSeconds?: number;
  minTickets?: number;
  maxCutoffs?: number;
}

export interface ReplayEventRow {
  cutoffIso: string;
  horizonEndIso: string;
  lookbackTickets: number;
  eligiblePlayers: number;
  alerts: number;
  observableAlerts: number;
  futureTickets: number;
  futureRisk: number;
  futureProfit: number;
  futureRoi: number;
  baselineFutureRoi: number;
  lift: number;
  precisionPositive: number;
  avgFutureProfit: number;
}

export interface ReplayAlertRow {
  cutoffIso: string;
  playerId: string;
  userId: string;
  agent: string;
  severity: string;
  lookbackTickets: number;
  lookbackRisk: number;
  lookbackProfit: number;
  winZ: number;
  profitZ: number;
  cusumWinRatio: number;
  futureTickets: number;
  futureRisk: number;
  futureProfit: number;
  futureRoi: number;
  futureWins: number;
  futurePositive: number;
  observable: boolean;
  patterns: string;
}

export interface ReplaySummary {
  cutoffs: number;
  alertInstances: number;
  observableAlertInstances: number;
  uniquePlayers: number;
  averageLift: number;
  averagePrecisionPositive: number;
  averageFutureRoi: number;
  averageBaselineFutureRoi: number;
}

export interface ReplaySnapshotRow {
  cutoffIso: string;
  playerId: string;
  userId: string;
  agent: string;
  severity: string;
  tickets: number;
  risk: number;
  profit: number;
  roi: number;
  winZ: number;
  profitZ: number;
  cusumWinRatio: number;
  cusumProfitRatio: number;
  avgOdds: number;
  liveShare: number;
  parlayShare: number;
  topMarketShare: number;
  stakeHhi: number;
  longestWinStreak: number;
  maxLimitShare?: number;
  toWinSizingShare?: number;
  altLineShare?: number;
  positiveOddsMoveShare?: number;
  maxEventStack?: number;
  patterns: string;
  futureTickets: number;
  futureRisk: number;
  futureProfit: number;
  futureRoi: number;
  futurePositive: number;
  observable: boolean;
}

export interface ReplayResult {
  events: ReplayEventRow[];
  alerts: ReplayAlertRow[];
  snapshots: ReplaySnapshotRow[];
  summary: ReplaySummary;
}

function settledAt(ticket: NormalizedTicket): number | null {
  const calc = ticket.calcTime;
  const log = ticket.logTime;
  if (calc === null && log === null) return null;
  if (calc === null) return log;
  if (log === null) return calc;
  return Math.max(calc, log);
}

export function runReplay(
  tickets: readonly NormalizedTicket[],
  options: ReplayOptions = {},
): ReplayResult {
  const scorable = tickets.filter(isScorableTicket);
  const logTimes = scorable
    .map((ticket) => ticket.logTime)
    .filter((value): value is number => value !== null);
  if (logTimes.length === 0) {
    return {
      events: [],
      alerts: [],
      snapshots: [],
      summary: {
        cutoffs: 0,
        alertInstances: 0,
        observableAlertInstances: 0,
        uniquePlayers: 0,
        averageLift: 0,
        averagePrecisionPositive: 0,
        averageFutureRoi: 0,
        averageBaselineFutureRoi: 0,
      },
    };
  }

  const minLog = Math.min(...logTimes);
  const maxLog = Math.max(...logTimes);
  const stepSeconds = options.stepSeconds ?? 86400;
  const horizonSeconds = options.horizonSeconds ?? 2 * 86400;
  const minTickets = options.minTickets ?? 5;
  const maxCutoffs = options.maxCutoffs ?? 30;
  let cutoffStart = options.cutoffStart ?? minLog + 3 * 86400;
  let cutoffEnd = options.cutoffEnd ?? maxLog - horizonSeconds;
  if (cutoffEnd < cutoffStart) {
    cutoffStart = minLog + 86400;
    cutoffEnd = maxLog - 86400;
  }
  if (cutoffEnd < cutoffStart) {
    return {
      events: [],
      alerts: [],
      snapshots: [],
      summary: {
        cutoffs: 0,
        alertInstances: 0,
        observableAlertInstances: 0,
        uniquePlayers: 0,
        averageLift: 0,
        averagePrecisionPositive: 0,
        averageFutureRoi: 0,
        averageBaselineFutureRoi: 0,
      },
    };
  }

  let effectiveStep = stepSeconds;
  const rawCutoffs = Math.floor((cutoffEnd - cutoffStart) / effectiveStep) + 1;
  if (rawCutoffs > maxCutoffs) {
    effectiveStep =
      Math.ceil((cutoffEnd - cutoffStart) / Math.max(1, maxCutoffs - 1) / 86400) * 86400;
  }

  const events: ReplayEventRow[] = [];
  const alerts: ReplayAlertRow[] = [];
  const snapshots: ReplaySnapshotRow[] = [];
  const uniquePlayers = new Set<string>();
  const scoreOptions = {
    dataDir: '',
    outDir: '',
    minTicketsForPlayer: minTickets,
    minTicketsForMarket: 20,
  };

  const settledEntries = scorable
    .map((ticket) => ({ ticket, settled: settledAt(ticket) }))
    .filter(
      (entry): entry is { ticket: NormalizedTicket; settled: number } => entry.settled !== null,
    )
    .sort((a, b) => a.settled - b.settled);
  const logEntries = scorable
    .filter((ticket): ticket is NormalizedTicket & { logTime: number } => ticket.logTime !== null)
    .sort((a, b) => a.logTime - b.logTime);

  const scoreAcc = createPlayerScoreAccumulator();
  const patternAcc = createPlayerPatternAccumulator();
  let pastTicketCount = 0;
  let pastPtr = 0;
  let futureStart = 0;
  let futureEnd = 0;

  for (let cutoff = cutoffStart; cutoff <= cutoffEnd; cutoff += effectiveStep) {
    const horizonEnd = cutoff + horizonSeconds;
    while (pastPtr < settledEntries.length && settledEntries[pastPtr]!.settled <= cutoff) {
      const ticket = settledEntries[pastPtr]!.ticket;
      scoreAcc.addTicket(ticket);
      patternAcc.addTicket(ticket);
      pastTicketCount += 1;
      pastPtr += 1;
    }
    while (futureStart < logEntries.length && logEntries[futureStart]!.logTime <= cutoff) {
      futureStart += 1;
    }
    if (futureEnd < futureStart) futureEnd = futureStart;
    while (futureEnd < logEntries.length && logEntries[futureEnd]!.logTime <= horizonEnd) {
      futureEnd += 1;
    }

    const pastScores = scoreAcc.finalize(scoreOptions);
    const pastPatternRows = patternAcc.finalize(pastScores);
    const pastPatterns = new Map(pastPatternRows.map((row) => [row.playerId, row]));

    const futureByPlayer = new Map<
      string,
      { tickets: number; risk: number; profit: number; wins: number }
    >();
    let baselineRisk = 0;
    let baselineProfit = 0;
    for (let fi = futureStart; fi < futureEnd; fi += 1) {
      const ticket = logEntries[fi]!;
      baselineRisk += ticket.bet;
      baselineProfit += ticket.groupResult;
      const entry = futureByPlayer.get(ticket.playerId) ?? {
        tickets: 0,
        risk: 0,
        profit: 0,
        wins: 0,
      };
      futureByPlayer.set(ticket.playerId, entry);
      entry.tickets += 1;
      entry.risk += ticket.bet;
      entry.profit += ticket.groupResult;
      if (ticket.settlement === 'win') entry.wins += 1;
    }
    const baselineFutureRoi = safeDivide(baselineProfit, baselineRisk);

    const cutoffAlerts = pastScores.filter(
      (score) =>
        score.severity === 'high' || score.severity === 'medium' || score.severity === 'low',
    );
    let alertFutureTickets = 0;
    let alertFutureRisk = 0;
    let alertFutureProfit = 0;
    let observableAlerts = 0;
    let positiveAlerts = 0;

    for (const score of cutoffAlerts) {
      const future = futureByPlayer.get(score.playerId) ?? {
        tickets: 0,
        risk: 0,
        profit: 0,
        wins: 0,
      };
      const observable = future.tickets > 0;
      const futureRoi = safeDivide(future.profit, future.risk);
      const futurePositive = observable && future.profit > 0 ? 1 : 0;
      if (observable) {
        observableAlerts += 1;
        alertFutureTickets += future.tickets;
        alertFutureRisk += future.risk;
        alertFutureProfit += future.profit;
        if (futurePositive) positiveAlerts += 1;
      }
      uniquePlayers.add(score.playerId);
      alerts.push({
        cutoffIso: isoTime(cutoff),
        playerId: score.playerId,
        userId: score.userId,
        agent: score.agent,
        severity: score.severity,
        lookbackTickets: score.tickets,
        lookbackRisk: score.risk,
        lookbackProfit: score.profit,
        winZ: score.winZ,
        profitZ: score.profitZ,
        cusumWinRatio: score.cusumWinRatio,
        futureTickets: future.tickets,
        futureRisk: future.risk,
        futureProfit: future.profit,
        futureRoi,
        futureWins: future.wins,
        futurePositive,
        observable,
        patterns: pastPatterns.get(score.playerId)?.patterns ?? '',
      });
    }

    for (const score of pastScores) {
      const future = futureByPlayer.get(score.playerId);
      if (!future || future.tickets === 0) continue;
      const pattern = pastPatterns.get(score.playerId);
      snapshots.push({
        cutoffIso: isoTime(cutoff),
        playerId: score.playerId,
        userId: score.userId,
        agent: score.agent,
        severity: score.severity,
        tickets: score.tickets,
        risk: score.risk,
        profit: score.profit,
        roi: score.roi,
        winZ: score.winZ,
        profitZ: score.profitZ,
        cusumWinRatio: score.cusumWinRatio,
        cusumProfitRatio: score.cusumProfitRatio,
        avgOdds: score.avgOdds,
        liveShare: pattern?.liveShare ?? 0,
        parlayShare: pattern?.parlayShare ?? 0,
        topMarketShare: pattern?.topMarketShare ?? 0,
        stakeHhi: pattern?.stakeHhi ?? 0,
        longestWinStreak: pattern?.longestWinStreak ?? 0,
        maxLimitShare: pattern?.maxLimitShare ?? 0,
        toWinSizingShare: pattern?.toWinSizingShare ?? 0,
        altLineShare: pattern?.altLineShare ?? 0,
        positiveOddsMoveShare: pattern?.positiveOddsMoveShare ?? 0,
        maxEventStack: pattern?.maxEventStack ?? 0,
        patterns: pattern?.patterns ?? '',
        futureTickets: future.tickets,
        futureRisk: future.risk,
        futureProfit: future.profit,
        futureRoi: safeDivide(future.profit, future.risk),
        futurePositive: future.profit > 0 ? 1 : 0,
        observable: true,
      });
    }

    const futureRoi = safeDivide(alertFutureProfit, alertFutureRisk);
    events.push({
      cutoffIso: isoTime(cutoff),
      horizonEndIso: isoTime(horizonEnd),
      lookbackTickets: pastTicketCount,
      eligiblePlayers: pastScores.length,
      alerts: cutoffAlerts.length,
      observableAlerts,
      futureTickets: alertFutureTickets,
      futureRisk: alertFutureRisk,
      futureProfit: alertFutureProfit,
      futureRoi,
      baselineFutureRoi,
      lift: futureRoi - baselineFutureRoi,
      precisionPositive: safeDivide(positiveAlerts, observableAlerts),
      avgFutureProfit: safeDivide(alertFutureProfit, observableAlerts),
    });
  }

  const mean = (values: readonly number[]): number =>
    values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

  return {
    events,
    alerts,
    snapshots,
    summary: {
      cutoffs: events.length,
      alertInstances: alerts.length,
      observableAlertInstances: alerts.filter((row) => row.observable).length,
      uniquePlayers: uniquePlayers.size,
      averageLift: mean(events.map((row) => row.lift)),
      averagePrecisionPositive: mean(events.map((row) => row.precisionPositive)),
      averageFutureRoi: mean(events.map((row) => row.futureRoi)),
      averageBaselineFutureRoi: mean(events.map((row) => row.baselineFutureRoi)),
    },
  };
}
