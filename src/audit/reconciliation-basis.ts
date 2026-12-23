import type { NormalizedLeg, NormalizedTicket } from './types.ts';

export type ReconciliationBasis = 'eventStart' | 'calcTime' | 'logTime' | 'resultTime';

export const RECONCILIATION_BASES: readonly ReconciliationBasis[] = [
  'eventStart',
  'calcTime',
  'logTime',
  'resultTime',
];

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
