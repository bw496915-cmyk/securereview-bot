import { median } from '../core/format-math.ts';
import { safeDivide } from './math.ts';
import { isScorableTicket } from './scoring.ts';
import type { NormalizedLeg, NormalizedTicket, PlayerScore } from './types.ts';

export interface PriceSnapshotRow {
  betId?: string;
  ticketId?: string;
  eventId?: string;
  marketId?: string;
  period?: string;
  selection?: string;
  line?: number | string;
  odds?: number | string;
  closingOdds?: number | string;
  price?: number | string;
  fairProb?: number | string;
  noVigProb?: number | string;
  trueProbability?: number | string;
  capturedAt?: string | number;
  source?: string;
  [key: string]: unknown;
}

export interface ClvRow {
  ticketId: string;
  betId: string;
  playerId: string;
  eventId: string;
  marketId: string;
  period: string;
  selection: string;
  offeredOdds: number;
  closingOdds: number;
  fairProb: number;
  fairProbSource: string;
  clv: number;
  expectedValue: number;
  snapshotSource: string;
}

export interface ClvSummary {
  snapshots: number;
  legsConsidered: number;
  matchedLegs: number;
  coverageRate: number;
  averageClv: number;
  positiveClvRate: number;
  averageExpectedValue: number;
  impliedFallbackRows: number;
}

export interface PriceMovementRow {
  playerId: string;
  userId: string;
  agent: string;
  legs: number;
  avgMovement: number;
  medianMovement: number;
  positiveMovementShare: number;
  avgImpliedProbMove: number;
  liveShare: number;
}

export interface ClvReport {
  rows: ClvRow[];
  summary: ClvSummary;
}

function numeric(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function snapshotTimeMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) {
      return asNumber < 1_000_000_000_000 ? asNumber * 1000 : asNumber;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function selectionOf(leg: NormalizedLeg): string {
  if (leg.selectionKey) return leg.selectionKey;
  if (leg.descriptor) return leg.descriptor;
  return Number.isFinite(leg.line) ? String(leg.line) : '';
}

function lineOf(leg: NormalizedLeg): number {
  return Number.isFinite(leg.line) ? leg.line : 0;
}

function fallbackKey(leg: NormalizedLeg): string {
  return [leg.eventId, leg.marketId, leg.period, selectionOf(leg), lineOf(leg)].join('|');
}

export function buildClvReport(
  tickets: readonly NormalizedTicket[],
  snapshots: readonly PriceSnapshotRow[],
): ClvReport {
  const byBetId = new Map<string, PriceSnapshotRow>();
  const byTicketId = new Map<string, PriceSnapshotRow>();
  const byFallback = new Map<string, PriceSnapshotRow>();

  // Order by capture time ascending so the latest (closing) snapshot wins on key collisions.
  const orderedSnapshots = [...snapshots].sort(
    (a, b) => snapshotTimeMs(a.capturedAt) - snapshotTimeMs(b.capturedAt),
  );
  for (const snapshot of orderedSnapshots) {
    if (snapshot.betId) byBetId.set(String(snapshot.betId), snapshot);
    if (snapshot.ticketId) byTicketId.set(String(snapshot.ticketId), snapshot);
    if (snapshot.eventId !== undefined && snapshot.marketId !== undefined) {
      const key = [
        String(snapshot.eventId),
        String(snapshot.marketId),
        String(snapshot.period ?? ''),
        String(snapshot.selection ?? ''),
        numeric(snapshot.line ?? 0),
      ].join('|');
      byFallback.set(key, snapshot);
    }
  }

  const rows: ClvRow[] = [];
  let legsConsidered = 0;
  let impliedFallbackRows = 0;

  for (const ticket of tickets) {
    if (ticket.isFree || ticket.hasReversal || ticket.state !== '2') continue;
    for (const leg of ticket.legs) {
      if (!(leg.odds > 1)) continue;
      legsConsidered += 1;
      const snapshot =
        byBetId.get(leg.betId) ??
        (ticket.legs.length === 1 ? byTicketId.get(ticket.ticketId) : undefined) ??
        byFallback.get(fallbackKey(leg));
      if (!snapshot) continue;
      const closingOdds = numeric(snapshot.closingOdds ?? snapshot.odds ?? snapshot.price);
      if (!(closingOdds > 1)) continue;
      const fairRaw = numeric(snapshot.fairProb ?? snapshot.noVigProb ?? snapshot.trueProbability);
      const fairProb =
        Number.isFinite(fairRaw) && fairRaw > 0 && fairRaw < 1 ? fairRaw : 1 / closingOdds;
      const fairProbSource =
        Number.isFinite(fairRaw) && fairRaw > 0 && fairRaw < 1
          ? 'snapshot_fair_prob'
          : 'implied_from_closing';
      if (fairProbSource === 'implied_from_closing') impliedFallbackRows += 1;
      rows.push({
        ticketId: ticket.ticketId,
        betId: leg.betId,
        playerId: ticket.playerId,
        eventId: leg.eventId,
        marketId: leg.marketId,
        period: leg.period,
        selection: selectionOf(leg),
        offeredOdds: leg.odds,
        closingOdds,
        fairProb,
        fairProbSource,
        clv: leg.odds / closingOdds - 1,
        expectedValue: fairProb * leg.odds - 1,
        snapshotSource: String(snapshot.source ?? ''),
      });
    }
  }

  const matchedLegs = rows.length;
  const averageClv = safeDivide(
    rows.reduce((sum, row) => sum + row.clv, 0),
    matchedLegs,
  );
  const averageExpectedValue = safeDivide(
    rows.reduce((sum, row) => sum + row.expectedValue, 0),
    matchedLegs,
  );
  return {
    rows,
    summary: {
      snapshots: snapshots.length,
      legsConsidered,
      matchedLegs,
      coverageRate: safeDivide(matchedLegs, legsConsidered),
      averageClv,
      positiveClvRate: safeDivide(rows.filter((row) => row.clv > 0).length, matchedLegs),
      averageExpectedValue,
      impliedFallbackRows,
    },
  };
}

export function buildPriceMovementProxy(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
): PriceMovementRow[] {
  const aggregates = new Map<
    string,
    {
      movements: number[];
      impliedMoves: number[];
      liveLegs: number;
      legs: number;
    }
  >();

  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    for (const leg of ticket.legs) {
      if (!(leg.openingOdds > 1) || !(leg.odds > 1)) continue;
      const entry = aggregates.get(ticket.playerId) ?? {
        movements: [],
        impliedMoves: [],
        liveLegs: 0,
        legs: 0,
      };
      aggregates.set(ticket.playerId, entry);
      entry.legs += 1;
      entry.movements.push(leg.odds / leg.openingOdds - 1);
      entry.impliedMoves.push(1 / leg.odds - 1 / leg.openingOdds);
      if (leg.live) entry.liveLegs += 1;
    }
  }

  const rows: PriceMovementRow[] = [];
  for (const score of playerScores) {
    const entry = aggregates.get(score.playerId);
    if (!entry || entry.legs === 0) continue;
    rows.push({
      playerId: score.playerId,
      userId: score.userId,
      agent: score.agent,
      legs: entry.legs,
      avgMovement: safeDivide(
        entry.movements.reduce((sum, value) => sum + value, 0),
        entry.movements.length,
      ),
      medianMovement: median(entry.movements),
      positiveMovementShare: safeDivide(
        entry.movements.filter((value) => value > 0).length,
        entry.movements.length,
      ),
      avgImpliedProbMove: safeDivide(
        entry.impliedMoves.reduce((sum, value) => sum + value, 0),
        entry.impliedMoves.length,
      ),
      liveShare: safeDivide(entry.liveLegs, entry.legs),
    });
  }
  rows.sort((a, b) => b.legs - a.legs || a.playerId.localeCompare(b.playerId));
  return rows;
}
