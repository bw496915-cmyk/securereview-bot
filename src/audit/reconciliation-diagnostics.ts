import {
  HOURLY_ROLLUP_BASES,
  hourlyRollupStart,
  isReconcilableTicket,
  RECONCILIATION_BASES,
  type ReconciliationBasis,
  ticketInReconciliationWindow,
} from './reconciliation-basis.ts';
import type { NormalizedTicket, UserReportRow } from './types.ts';

export type { ReconciliationBasis } from './reconciliation-basis.ts';

export interface ReconciliationDiagnosticRow {
  playerId: string;
  userId: string;
  agent: string;
  reportLegs: number;
  eventLegs: number;
  calcLegs: number;
  logLegs: number;
  resultLegs: number;
  reportProfit: number;
  eventProfit: number;
  calcProfit: number;
  logProfit: number;
  resultProfit: number;
  profitDiff: number;
  legDiff: number;
  bestMatchingBasis: ReconciliationBasis | 'none';
  causeHint: string;
}

interface Totals {
  risk: number;
  bet: number;
  toWin: number;
  profit: number;
  wagerCount: number;
  legCount: number;
}

const BASES = RECONCILIATION_BASES;

function inWindow(
  ticket: NormalizedTicket,
  basis: ReconciliationBasis,
  from: number,
  to: number,
): boolean {
  return ticketInReconciliationWindow(ticket, basis, from, to);
}

function emptyTotals(): Totals {
  return { risk: 0, bet: 0, toWin: 0, profit: 0, wagerCount: 0, legCount: 0 };
}

function numeric(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function addTicket(target: Totals, ticket: NormalizedTicket): void {
  const n = ticket.legCount;
  if (n <= 0) return;
  const bet = Number.isFinite(ticket.bet) ? ticket.bet : 0;
  const toWin = Number.isFinite(ticket.toWin) ? ticket.toWin : 0;
  const result = Number.isFinite(ticket.groupResult) ? ticket.groupResult : 0;
  target.risk += bet;
  target.bet += Math.min(bet, toWin);
  target.toWin += toWin;
  target.profit += -result;
  target.wagerCount += n * (Math.round(10000 / n) / 10000);
  target.legCount += n;
}

function moneyTolerance(reportValue: number): number {
  return Math.max(0.05, Math.abs(reportValue) * 0.00001);
}

function matchesReport(raw: Totals | undefined, report: Totals | undefined): boolean {
  if (!raw || !report) return false;
  return (
    Math.abs(raw.risk - report.risk) <= moneyTolerance(report.risk) &&
    Math.abs(raw.bet - report.bet) <= moneyTolerance(report.bet) &&
    Math.abs(raw.toWin - report.toWin) <= moneyTolerance(report.toWin) &&
    Math.abs(raw.profit - report.profit) <= moneyTolerance(report.profit) &&
    Math.abs(raw.wagerCount - report.wagerCount) <= 0.001 &&
    Math.abs(raw.legCount - report.legCount) <= 0.001
  );
}

function closestBasis(
  totals: Record<ReconciliationBasis, Map<string, Totals>>,
  playerId: string,
  report: Totals,
): ReconciliationBasis | 'none' {
  let best: ReconciliationBasis | 'none' = 'none';
  let bestLegDiff = Number.POSITIVE_INFINITY;
  let bestProfitDiff = Number.POSITIVE_INFINITY;
  for (const basis of BASES) {
    const raw = totals[basis].get(playerId);
    if (!raw) continue;
    const legDiff = Math.abs(raw.legCount - report.legCount);
    const profitDiff = Math.abs(raw.profit - report.profit);
    if (legDiff < bestLegDiff || (legDiff === bestLegDiff && profitDiff < bestProfitDiff)) {
      best = basis;
      bestLegDiff = legDiff;
      bestProfitDiff = profitDiff;
    }
  }
  if (best === 'none') return 'none';
  if (bestLegDiff <= 0.001 && bestProfitDiff <= moneyTolerance(report.profit)) return best;
  return 'none';
}

export function diagnoseReconciliation(
  tickets: readonly NormalizedTicket[],
  userRows: readonly UserReportRow[],
  from: number,
  to: number,
): ReconciliationDiagnosticRow[] {
  const rawByBasis: Record<ReconciliationBasis, Map<string, Totals>> = {
    eventStart: new Map(),
    calcTime: new Map(),
    logTime: new Map(),
    resultTime: new Map(),
  };
  const hourlyFrom = hourlyRollupStart(from);
  const hourlyByBasis: Partial<Record<ReconciliationBasis, Map<string, Totals>>> = {};
  if (hourlyFrom !== null && hourlyFrom <= to) {
    for (const basis of HOURLY_ROLLUP_BASES) hourlyByBasis[basis] = new Map();
  }
  const metaByPlayer = new Map<string, { userId: string; agent: string }>();

  for (const ticket of tickets) {
    if (!isReconcilableTicket(ticket)) continue;
    const meta = metaByPlayer.get(ticket.playerId);
    if (!meta) {
      metaByPlayer.set(ticket.playerId, { userId: ticket.userId, agent: ticket.agent });
    }
    for (const basis of BASES) {
      if (!inWindow(ticket, basis, from, to)) continue;
      const map = rawByBasis[basis];
      const totals = map.get(ticket.playerId) ?? emptyTotals();
      map.set(ticket.playerId, totals);
      addTicket(totals, ticket);
    }
    if (hourlyFrom !== null && hourlyFrom <= to) {
      for (const basis of HOURLY_ROLLUP_BASES) {
        if (!inWindow(ticket, basis, hourlyFrom, to)) continue;
        const map = hourlyByBasis[basis]!;
        const totals = map.get(ticket.playerId) ?? emptyTotals();
        map.set(ticket.playerId, totals);
        addTicket(totals, ticket);
      }
    }
  }

  const reportByPlayer = new Map<string, Totals>();
  const reportMeta = new Map<string, { userId: string; agent: string }>();
  for (const row of userRows) {
    const playerId = row.partnerUserId === undefined ? '' : String(row.partnerUserId);
    if (!playerId) continue;
    const totals = reportByPlayer.get(playerId) ?? emptyTotals();
    reportByPlayer.set(playerId, totals);
    totals.risk += numeric(row.risk);
    totals.bet += numeric(row.bet);
    totals.toWin += numeric(row.toWin);
    totals.profit += numeric(row.profit);
    totals.wagerCount += numeric(row.wagerCount);
    totals.legCount += numeric(row.legCount);
    const userId = row.userId === undefined ? '' : String(row.userId);
    const agent = row.agent === undefined ? '' : String(row.agent);
    const meta = reportMeta.get(playerId);
    if (!meta) reportMeta.set(playerId, { userId, agent });
    else {
      if (!meta.userId) meta.userId = userId;
      if (!meta.agent) meta.agent = agent;
    }
  }

  const playerIds = new Set<string>([...rawByBasis.eventStart.keys(), ...reportByPlayer.keys()]);
  const rows: ReconciliationDiagnosticRow[] = [];
  for (const playerId of playerIds) {
    const event = rawByBasis.eventStart.get(playerId);
    const report = reportByPlayer.get(playerId);
    if (matchesReport(event, report)) continue;

    const eventTotals = event ?? emptyTotals();
    const reportTotals = report ?? emptyTotals();
    const calc = rawByBasis.calcTime.get(playerId) ?? emptyTotals();
    const log = rawByBasis.logTime.get(playerId) ?? emptyTotals();
    const result = rawByBasis.resultTime.get(playerId) ?? emptyTotals();
    const legDiff = reportTotals.legCount - eventTotals.legCount;
    const profitDiff = reportTotals.profit - eventTotals.profit;
    let bestMatchingBasis = closestBasis(rawByBasis, playerId, reportTotals);
    let hourlyMatchedBasis: ReconciliationBasis | null = null;
    if (bestMatchingBasis === 'none' && hourlyFrom !== null && hourlyFrom <= to) {
      for (const basis of HOURLY_ROLLUP_BASES) {
        const candidate = hourlyByBasis[basis]?.get(playerId) ?? emptyTotals();
        if (matchesReport(candidate, reportTotals)) {
          bestMatchingBasis = basis;
          hourlyMatchedBasis = basis;
          break;
        }
      }
    }

    let causeHint = 'mixed_time_basis';
    if (hourlyMatchedBasis !== null) {
      causeHint = `report_matches_hourly_rollup_${hourlyMatchedBasis}`;
    } else if (bestMatchingBasis === 'calcTime') causeHint = 'report_matches_settlement_time';
    else if (bestMatchingBasis === 'logTime') causeHint = 'report_matches_log_time';
    else if (bestMatchingBasis === 'resultTime') causeHint = 'report_matches_result_time';
    else if (legDiff > 0.001) causeHint = 'report_has_extra_legs_or_raw_missing';
    else if (legDiff < -0.001) causeHint = 'report_has_fewer_legs';

    const meta = metaByPlayer.get(playerId);
    const repMeta = reportMeta.get(playerId);
    rows.push({
      playerId,
      userId: repMeta?.userId || meta?.userId || '',
      agent: repMeta?.agent || meta?.agent || '',
      reportLegs: reportTotals.legCount,
      eventLegs: eventTotals.legCount,
      calcLegs: calc.legCount,
      logLegs: log.legCount,
      resultLegs: result.legCount,
      reportProfit: reportTotals.profit,
      eventProfit: eventTotals.profit,
      calcProfit: calc.profit,
      logProfit: log.profit,
      resultProfit: result.profit,
      profitDiff,
      legDiff,
      bestMatchingBasis,
      causeHint,
    });
  }

  rows.sort(
    (a, b) =>
      Math.abs(b.profitDiff) - Math.abs(a.profitDiff) ||
      Math.abs(b.legDiff) - Math.abs(a.legDiff) ||
      a.playerId.localeCompare(b.playerId),
  );
  return rows;
}
