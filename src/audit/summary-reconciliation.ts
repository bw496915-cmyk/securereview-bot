import {
  HOURLY_ROLLUP_BASES,
  hourlyRollupStart,
  isReconcilableTicket,
  RECONCILIATION_BASES,
  type ReconciliationBasis,
  ticketInReconciliationWindow,
} from './reconciliation-basis.ts';
import type { NormalizedTicket, SummaryReportRow } from './types.ts';

export interface SummaryReconciliationRow {
  sport: string;
  marketTypeCategory: string;
  market: string;
  rawRisk: number;
  rawBet: number;
  rawToWin: number;
  rawProfit: number;
  rawWagerCount: number;
  rawLegCount: number;
  reportRisk: number;
  reportBet: number;
  reportToWin: number;
  reportProfit: number;
  reportWagerCount: number;
  reportLegCount: number;
  profitDiff: number;
  legDiff: number;
  match: boolean;
  note: string;
}

export interface SummaryReconciliationSummary {
  from: string;
  to: string;
  segments: number;
  mismatches: number;
  rawProfit: number;
  reportProfit: number;
  profitDiff: number;
  rawLegCount: number;
  reportLegCount: number;
  legCountDiff: number;
}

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

function add(target: Totals, source: Totals): void {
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

function matchTotals(raw: Totals, report: Totals): boolean {
  return (
    Math.abs(raw.risk - report.risk) <= moneyTolerance(report.risk) &&
    Math.abs(raw.bet - report.bet) <= moneyTolerance(report.bet) &&
    Math.abs(raw.toWin - report.toWin) <= moneyTolerance(report.toWin) &&
    Math.abs(raw.profit - report.profit) <= moneyTolerance(report.profit) &&
    Math.abs(raw.wagerCount - report.wagerCount) <= 0.001 &&
    Math.abs(raw.legCount - report.legCount) <= 0.001
  );
}

function createSegmentMaps(): Record<ReconciliationBasis, Map<string, Totals>> {
  return {
    eventStart: new Map(),
    calcTime: new Map(),
    logTime: new Map(),
    resultTime: new Map(),
  };
}

export function reconcileSummaryReport(
  tickets: readonly NormalizedTicket[],
  summaryRows: readonly SummaryReportRow[],
  from: number,
  to: number,
): { rows: SummaryReconciliationRow[]; summary: SummaryReconciliationSummary } {
  const rawByBasis = createSegmentMaps();
  const hourlyFrom = hourlyRollupStart(from);
  const hourlyByBasis: Partial<Record<ReconciliationBasis, Map<string, Totals>>> = {};
  if (hourlyFrom !== null && hourlyFrom <= to) {
    for (const basis of HOURLY_ROLLUP_BASES) hourlyByBasis[basis] = new Map();
  }

  for (const ticket of tickets) {
    if (!isReconcilableTicket(ticket)) continue;
    const n = ticket.legCount;
    const gbet = Number.isFinite(ticket.bet) ? ticket.bet : 0;
    const gtw = Number.isFinite(ticket.toWin) ? ticket.toWin : 0;
    const gres = Number.isFinite(ticket.groupResult) ? ticket.groupResult : 0;
    const margins = ticket.legs.map((leg) =>
      Math.max(0, Number.isFinite(leg.odds) && leg.odds > 1 ? leg.odds - 1 : 0),
    );
    const sumMargins = margins.reduce((sum, value) => sum + value, 0);
    const weights =
      sumMargins > 0 ? margins.map((value) => value / sumMargins) : ticket.legs.map(() => 1 / n);
    const legRisk = gbet / n;
    const legBet = Math.min(gbet, gtw) / n;
    const legWagerCount = Math.round(10000 / n) / 10000;

    const addTicketLegs = (rawBySegment: Map<string, Totals>): void => {
      for (let i = 0; i < ticket.legs.length; i += 1) {
        const leg = ticket.legs[i];
        if (!leg) continue;
        const key = [leg.sportGroup, leg.marketTypeCategory, leg.marketName].join('|');
        const totals = rawBySegment.get(key) ?? emptyTotals();
        rawBySegment.set(key, totals);
        const weight = weights[i] ?? 1 / n;
        add(totals, {
          risk: legRisk,
          bet: legBet,
          toWin: gtw * weight,
          profit: -gres * weight,
          wagerCount: legWagerCount,
          legCount: 1,
        });
      }
    };

    for (const basis of RECONCILIATION_BASES) {
      if (!ticketInReconciliationWindow(ticket, basis, from, to)) continue;
      addTicketLegs(rawByBasis[basis]);
    }
    if (hourlyFrom !== null && hourlyFrom <= to) {
      for (const basis of HOURLY_ROLLUP_BASES) {
        if (!ticketInReconciliationWindow(ticket, basis, hourlyFrom, to)) continue;
        addTicketLegs(hourlyByBasis[basis]!);
      }
    }
  }

  const reportBySegment = new Map<string, Totals>();
  for (const row of summaryRows) {
    const sport = String(row.sport ?? '').toUpperCase();
    const category = String(row.marketTypeCategory ?? '').toUpperCase();
    const market = String(row.wagerType ?? '').toUpperCase();
    const key = [sport, category, market].join('|');
    const totals = reportBySegment.get(key) ?? emptyTotals();
    reportBySegment.set(key, totals);
    add(totals, {
      risk: numeric(row.risk),
      bet: numeric(row.bet),
      toWin: numeric(row.toWin),
      profit: numeric(row.profit),
      wagerCount: numeric(row.wagerCount),
      legCount: numeric(row.legCount),
    });
  }

  const keys = new Set<string>([
    ...RECONCILIATION_BASES.flatMap((basis) => [...rawByBasis[basis].keys()]),
    ...reportBySegment.keys(),
  ]);
  const rows: SummaryReconciliationRow[] = [];
  const chosenRawBySegment = new Map<string, Totals>();
  for (const key of keys) {
    const [sport = '', category = '', market = ''] = key.split('|');
    const primary = rawByBasis[PRIMARY_BASIS].get(key) ?? emptyTotals();
    const report = reportBySegment.get(key) ?? emptyTotals();
    let raw = primary;
    let matchedBasis: string | null = matchTotals(primary, report) ? PRIMARY_BASIS : null;
    if (!matchedBasis) {
      for (const basis of RECONCILIATION_BASES) {
        if (basis === PRIMARY_BASIS) continue;
        const candidate = rawByBasis[basis].get(key);
        if (candidate && matchTotals(candidate, report)) {
          raw = candidate;
          matchedBasis = basis;
          break;
        }
      }
    }
    if (!matchedBasis && hourlyFrom !== null && hourlyFrom <= to) {
      for (const basis of HOURLY_ROLLUP_BASES) {
        const candidate = hourlyByBasis[basis]?.get(key) ?? emptyTotals();
        if (matchTotals(candidate, report)) {
          raw = candidate;
          matchedBasis = basis + '_hourly_rollup';
          break;
        }
      }
    }
    chosenRawBySegment.set(key, raw);
    const match = matchedBasis !== null;
    const changed: string[] = [];
    if (Math.abs(raw.risk - report.risk) > moneyTolerance(report.risk)) changed.push('risk');
    if (Math.abs(raw.bet - report.bet) > moneyTolerance(report.bet)) changed.push('bet');
    if (Math.abs(raw.toWin - report.toWin) > moneyTolerance(report.toWin)) changed.push('toWin');
    if (Math.abs(raw.profit - report.profit) > moneyTolerance(report.profit))
      changed.push('profit');
    if (Math.abs(raw.wagerCount - report.wagerCount) > 0.001) changed.push('wagerCount');
    if (Math.abs(raw.legCount - report.legCount) > 0.001) changed.push('legCount');
    const rawHasSegment = RECONCILIATION_BASES.some((basis) => rawByBasis[basis].has(key));
    const note = match
      ? matchedBasis && matchedBasis !== PRIMARY_BASIS
        ? `timing_basis_matched:${matchedBasis}`
        : ''
      : rawHasSegment && reportBySegment.has(key)
        ? changed.join(',')
        : rawHasSegment
          ? 'missing_in_report'
          : 'missing_in_raw';
    rows.push({
      sport,
      marketTypeCategory: category,
      market,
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
      profitDiff: report.profit - raw.profit,
      legDiff: report.legCount - raw.legCount,
      match,
      note,
    });
  }

  rows.sort((a, b) => {
    if (a.match !== b.match) return a.match ? 1 : -1;
    return Math.abs(b.profitDiff) - Math.abs(a.profitDiff) || a.sport.localeCompare(b.sport);
  });

  const totalsFor = (values: Iterable<Totals>): Totals => {
    const total = emptyTotals();
    for (const value of values) add(total, value);
    return total;
  };
  const rawTotal = totalsFor(chosenRawBySegment.values());
  const reportTotal = totalsFor(reportBySegment.values());

  return {
    rows,
    summary: {
      from: new Date(from * 1000).toISOString(),
      to: new Date(to * 1000).toISOString(),
      segments: rows.length,
      mismatches: rows.filter((row) => !row.match).length,
      rawProfit: rawTotal.profit,
      reportProfit: reportTotal.profit,
      profitDiff: reportTotal.profit - rawTotal.profit,
      rawLegCount: rawTotal.legCount,
      reportLegCount: reportTotal.legCount,
      legCountDiff: reportTotal.legCount - rawTotal.legCount,
    },
  };
}
