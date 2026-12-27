import type { NormalizedLeg, NormalizedTicket } from './types.ts';

export type ReconciliationBasis = 'eventStart' | 'calcTime' | 'logTime' | 'resultTime';

export const RECONCILIATION_BASES: readonly ReconciliationBasis[] = [
  'eventStart',
  'calcTime',
  'logTime',
  'resultTime',
];

/**
 * Manager Tools `/manager-tools/reports/?kind=users-report|summary-report` serves
 * hourly pre-aggregated rollups bucketed on whole UTC hours (`hour_bucket >= from`).
 * When `from` is mid-hour (`from % 3600 !== 0`), the opening partial hour is omitted
 * and the effective rollup start shifts to `Math.ceil(from / 3600) * 3600`.
 */
export const HOURLY_ROLLUP_BASES: readonly ReconciliationBasis[] = ['resultTime', 'calcTime'];

export function hourlyRollupStart(from: number): number | null {
  if (!Number.isFinite(from) || from % 3600 === 0) return null;
  return Math.ceil(from / 3600) * 3600;
}

/**
 * True when a ticket is eligible to appear in Manager Tools settled users/summary reports.
 * Excludes free bets, empty tickets, pending (`state === '1'`), and rejected/cancelled tickets.
 */
export function isReconcilableTicket(ticket: NormalizedTicket): boolean {
  if (ticket.isFree || ticket.legCount <= 0) return false;
  if (ticket.settlement === 'pending') return false;
  const state = ticket.state.trim();
  if (state === '1' || state === '-1' || state === '4') return false;
  return true;
}

export function reconciliationLegTime(
  leg: NormalizedLeg,
  basis: ReconciliationBasis,
): number | null {
  if (basis === 'eventStart') return leg.eventStartTime;
  if (basis === 'calcTime') return leg.calcTime;
  if (basis === 'logTime') return leg.logTime;
  return leg.resultTime;
}

export function ticketInReconciliationWindow(
  ticket: NormalizedTicket,
  basis: ReconciliationBasis,
  from: number,
  to: number,
): boolean {
  return ticket.legs.some((leg) => {
    const value = reconciliationLegTime(leg, basis);
    return value !== null && value >= from && value <= to;
  });
}
