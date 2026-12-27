import {
  HOURLY_ROLLUP_BASES,
  hourlyRollupStart,
  isReconcilableTicket,
  RECONCILIATION_BASES,
  type ReconciliationBasis,
  ticketInReconciliationWindow,
} from './reconciliation-basis.ts';
import type {
  NormalizedTicket,
  ReportReconciliationRow,
  ReportReconciliationSummary,
  UserReportRow,
} from './types.ts';

export type { ReportReconciliationRow, ReportReconciliationSummary } from './types.ts';

interface Totals {
  risk: number;
  bet: number;
  toWin: number;
  profit: number;
  wagerCount: number;
  legCount: number;
}

const PRIMARY_BASIS: ReconciliationBasis = 'eventStart';

function emptyTotals(): Totals {
  return { risk: 0, bet: 0, toWin: 0, profit: 0, wagerCount: 0, legCount: 0 };
}

function numeric(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function addTotals(target: Totals, source: Totals): void {
  target.risk += source.risk;
  target.bet += source.bet;
  target.toWin += source.toWin;
  target.profit += source.profit;
  target.wagerCount += source.wagerCount;
  target.legCount += source.legCount;
}

function moneyTolerance(reportValue: number): number {
  return Math.max(0.05, Math.abs(reportValue) * 0.00001);
}

function totalsMatch(raw: Totals, report: Totals): boolean {
  return (
    Math.abs(raw.risk - report.risk) <= moneyTolerance(report.risk) &&
    Math.abs(raw.bet - report.bet) <= moneyTolerance(report.bet) &&
    Math.abs(raw.toWin - report.toWin) <= moneyTolerance(report.toWin) &&
    Math.abs(raw.profit - report.profit) <= moneyTolerance(report.profit) &&
    Math.abs(raw.wagerCount - report.wagerCount) <= 0.001 &&
    Math.abs(raw.legCount - report.legCount) <= 0.001
  );
}

function createBasisMaps(): Record<ReconciliationBasis, Map<string, Totals>> {
  return {
    eventStart: new Map(),
    calcTime: new Map(),
    logTime: new Map(),
    resultTime: new Map(),
  };
}

export function reconcilePlayerReport(
  tickets: readonly NormalizedTicket[],
  userRows: readonly UserReportRow[],
  from: number,
  to: number,
): { rows: ReportReconciliationRow[]; summary: ReportReconciliationSummary } {
  const rawByBasis = createBasisMaps();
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
    } else {
      if (!meta.userId) meta.userId = ticket.userId;
      if (!meta.agent) meta.agent = ticket.agent;
    }
    const n = ticket.legCount;
    const bet = Number.isFinite(ticket.bet) ? ticket.bet : 0;
    const toWin = Number.isFinite(ticket.toWin) ? ticket.toWin : 0;
    const groupResult = Number.isFinite(ticket.groupResult) ? ticket.groupResult : 0;
    const contribution: Totals = {
      risk: bet,
      bet: Math.min(bet, toWin),
      toWin,
      profit: -groupResult,
      wagerCount: n * (Math.round(10000 / n) / 10000),
      legCount: n,
    };
    for (const basis of RECONCILIATION_BASES) {
      if (!ticketInReconciliationWindow(ticket, basis, from, to)) continue;
      const totals = rawByBasis[basis].get(ticket.playerId) ?? emptyTotals();
      rawByBasis[basis].set(ticket.playerId, totals);
      addTotals(totals, contribution);
    }
    if (hourlyFrom !== null && hourlyFrom <= to) {
      for (const basis of HOURLY_ROLLUP_BASES) {
        if (!ticketInReconciliationWindow(ticket, basis, hourlyFrom, to)) continue;
        const map = hourlyByBasis[basis]!;
        const totals = map.get(ticket.playerId) ?? emptyTotals();
        map.set(ticket.playerId, totals);
        addTotals(totals, contribution);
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
    addTotals(totals, {
      risk: numeric(row.risk),
      bet: numeric(row.bet),
      toWin: numeric(row.toWin),
      profit: numeric(row.profit),
      wagerCount: numeric(row.wagerCount),
      legCount: numeric(row.legCount),
    });
    const meta = reportMeta.get(playerId);
    const userId = row.userId === undefined ? '' : String(row.userId);
    const agent = row.agent === undefined ? '' : String(row.agent);
    if (!meta) reportMeta.set(playerId, { userId, agent });
    else {
      if (!meta.userId) meta.userId = userId;
      if (!meta.agent) meta.agent = agent;
    }
  }

  const playerIds = new Set<string>([
    ...RECONCILIATION_BASES.flatMap((basis) => [...rawByBasis[basis].keys()]),
    ...reportByPlayer.keys(),
  ]);
  const rows: ReportReconciliationRow[] = [];
  const chosenRawByPlayer = new Map<string, Totals>();
  for (const playerId of playerIds) {
    const primary = rawByBasis[PRIMARY_BASIS].get(playerId) ?? emptyTotals();
    const report = reportByPlayer.get(playerId) ?? emptyTotals();

    let raw = primary;
    let matchedBasis: string | null = totalsMatch(primary, report) ? PRIMARY_BASIS : null;
    if (!matchedBasis) {
      for (const basis of RECONCILIATION_BASES) {
        if (basis === PRIMARY_BASIS) continue;
        const candidate = rawByBasis[basis].get(playerId);
        if (candidate && totalsMatch(candidate, report)) {
          raw = candidate;
          matchedBasis = basis;
          break;
        }
      }
    }
    if (!matchedBasis && hourlyFrom !== null && hourlyFrom <= to) {
      for (const basis of HOURLY_ROLLUP_BASES) {
        const candidate = hourlyByBasis[basis]?.get(playerId) ?? emptyTotals();
        if (totalsMatch(candidate, report)) {
          raw = candidate;
          matchedBasis = basis + '_hourly_rollup';
          break;
        }
      }
    }
    chosenRawByPlayer.set(playerId, raw);

    const rawMeta = metaByPlayer.get(playerId);
    const repMeta = reportMeta.get(playerId);

    const riskDiff = report.risk - raw.risk;
    const betDiff = report.bet - raw.bet;
    const toWinDiff = report.toWin - raw.toWin;
    const profitDiff = report.profit - raw.profit;
    const wagerCountDiff = report.wagerCount - raw.wagerCount;
    const legCountDiff = report.legCount - raw.legCount;

    const matches = {
      risk: Math.abs(riskDiff) <= moneyTolerance(report.risk),
      bet: Math.abs(betDiff) <= moneyTolerance(report.bet),
      toWin: Math.abs(toWinDiff) <= moneyTolerance(report.toWin),
      profit: Math.abs(profitDiff) <= moneyTolerance(report.profit),
      wagerCount: Math.abs(wagerCountDiff) <= 0.001,
      legCount: Math.abs(legCountDiff) <= 0.001,
    };
    const match = Object.values(matches).every(Boolean);
    const changed = Object.entries(matches)
      .filter(([, matched]) => !matched)
      .map(([name]) => name);
    const rawHasPlayer = RECONCILIATION_BASES.some((basis) => rawByBasis[basis].has(playerId));
    const note = match
      ? matchedBasis && matchedBasis !== PRIMARY_BASIS
        ? `timing_basis_matched:${matchedBasis}`
        : ''
      : rawHasPlayer && reportByPlayer.has(playerId)
        ? changed.join(',')
        : rawHasPlayer
          ? 'missing_in_report'
          : 'missing_in_raw';

    rows.push({
      playerId,
      userId: repMeta?.userId || rawMeta?.userId || '',
      agent: repMeta?.agent || rawMeta?.agent || '',
      rawRisk: raw.risk,
      rawBet: raw.bet,
      rawToWin: raw.toWin,
      rawProfit: raw.profit,
      rawWagerCount: raw.wagerCount,
      rawLegCount: raw.legCount,
      reportRisk: report.risk,
      reportBet: report.bet,
      reportToWin: report.toWin,
      reportProfit: report.profit,
      reportWagerCount: report.wagerCount,
      reportLegCount: report.legCount,
      riskDiff,
      betDiff,
      toWinDiff,
      profitDiff,
      wagerCountDiff,
      legCountDiff,
      match,
      note,
    });
  }

  rows.sort((a, b) => {
    if (a.match !== b.match) return a.match ? 1 : -1;
    return Math.abs(b.profitDiff) - Math.abs(a.profitDiff) || a.playerId.localeCompare(b.playerId);
  });

  const aggregate = (values: Iterable<Totals>): Totals => {
    const total = emptyTotals();
    for (const value of values) addTotals(total, value);
    return total;
  };
  const rawTotal = aggregate(chosenRawByPlayer.values());
  const reportTotal = aggregate(reportByPlayer.values());

  const summary: ReportReconciliationSummary = {
    from: new Date(from * 1000).toISOString(),
    to: new Date(to * 1000).toISOString(),
    players: rows.length,
    mismatches: rows.filter((row) => !row.match).length,
    rawRisk: rawTotal.risk,
    reportRisk: reportTotal.risk,
    riskDiff: reportTotal.risk - rawTotal.risk,
    rawBet: rawTotal.bet,
    reportBet: reportTotal.bet,
    betDiff: reportTotal.bet - rawTotal.bet,
    rawToWin: rawTotal.toWin,
    reportToWin: reportTotal.toWin,
    toWinDiff: reportTotal.toWin - rawTotal.toWin,
    rawProfit: rawTotal.profit,
    reportProfit: reportTotal.profit,
    profitDiff: reportTotal.profit - rawTotal.profit,
    rawWagerCount: rawTotal.wagerCount,
    reportWagerCount: reportTotal.wagerCount,
    wagerCountDiff: reportTotal.wagerCount - rawTotal.wagerCount,
    rawLegCount: rawTotal.legCount,
    reportLegCount: reportTotal.legCount,
    legCountDiff: reportTotal.legCount - rawTotal.legCount,
  };

  return { rows, summary };
}
