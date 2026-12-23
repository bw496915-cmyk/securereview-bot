import type { AuditIssue, EventRecord, NormalizedTicket, Severity } from './types.ts';

function near(a: number, b: number, tolerance: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance;
}

function magnitudeTolerance(...values: number[]): number {
  const magnitude = Math.max(
    1,
    ...values.map((value) => (Number.isFinite(value) ? Math.abs(value) : 0)),
  );
  return Math.max(0.02, magnitude * 0.0001);
}

function issue(
  ticket: NormalizedTicket,
  severity: Severity,
  code: string,
  message: string,
  evidence: Record<string, unknown>,
  legIndex = 0,
): AuditIssue {
  const leg = ticket.legs[legIndex] ?? ticket.legs[0];
  return {
    ticketId: ticket.ticketId,
    betId: leg?.betId ?? '',
    playerId: ticket.playerId,
    eventId: leg?.eventId ?? '',
    sport: leg?.sportGroup ?? '',
    marketId: leg?.marketId ?? '',
    marketKind: leg?.marketKind ?? '',
    market: leg?.marketName ?? '',
    severity,
    code,
    message,
    evidence: JSON.stringify(evidence),
  };
}

function isStandardStraight(ticket: NormalizedTicket): boolean {
  return (
    ticket.legCount === 1 &&
    ticket.type === '0' &&
    ticket.state === '2' &&
    !ticket.isFree &&
    !ticket.hasIfBet
  );
}

function isStandardParlay(ticket: NormalizedTicket): boolean {
  const rrMask = Number(ticket.rrSizeMap);
  const isRoundRobin =
    ticket.legCount >= 3 &&
    Number.isFinite(rrMask) &&
    rrMask >= 2 &&
    rrMask !== 1 << (ticket.legCount - 1);
  return (
    ticket.legCount > 1 &&
    ticket.type === '1' &&
    ticket.state === '2' &&
    !ticket.isFree &&
    !isRoundRobin &&
    !ticket.hasIfBet &&
    !ticket.hasTeaser &&
    !ticket.hasOpenParlay
  );
}

function straightAllowedResults(ticket: NormalizedTicket, isWin: string): number[] | null {
  if (isWin === '1') return [ticket.toWin, ticket.toWin / 2];
  if (isWin === '0') return [-ticket.bet, -ticket.bet / 2];
  if (isWin === '-1' || isWin === '-2') return [0];
  return null;
}

export function auditTicket(
  ticket: NormalizedTicket,
  eventMap: Map<string, EventRecord>,
): AuditIssue[] {
  const issues: AuditIssue[] = [];

  if (ticket.fieldInconsistencies.length > 0) {
    issues.push(
      issue(
        ticket,
        'medium',
        'INCONSISTENT_TICKET_FIELDS',
        'Leg records in the same ticket disagree on ticket-level fields.',
        { fields: ticket.fieldInconsistencies, legCount: ticket.legCount },
      ),
    );
  }

  if (
    ticket.state === '2' &&
    (!Number.isFinite(ticket.bet) ||
      ticket.bet <= 0 ||
      !Number.isFinite(ticket.toWin) ||
      ticket.toWin <= 0 ||
      !Number.isFinite(ticket.finalOdds) ||
      ticket.finalOdds <= 1)
  ) {
    const voidZeroed =
      ticket.legs.length > 0 &&
      ticket.legs.every((leg) => leg.isWin === '-2' || leg.isWin === '-1') &&
      Number.isFinite(ticket.groupResult) &&
      Math.abs(ticket.groupResult) <= 0.02;
    issues.push(
      issue(
        ticket,
        voidZeroed ? 'low' : 'high',
        'INVALID_PRICE_OR_PAYOUT',
        voidZeroed
          ? 'Voided/cancelled settled ticket has zeroed final odds and negative toWin placeholder.'
          : 'Settled ticket has an invalid stake, final price, or potential payout.',
        {
          bet: ticket.bet,
          finalOdds: ticket.finalOdds,
          toWin: ticket.toWin,
          groupResult: ticket.groupResult,
          state: ticket.state,
          isWin: ticket.legs[0]?.isWin,
          legFinalOdds: Number.isFinite(ticket.legs[0]?.odds ?? Number.NaN)
            ? ticket.legs[0]?.odds
            : null,
          eventResult: ticket.legs[0]?.eventResult || undefined,
          voidZeroed,
        },
      ),
    );
  }

  if (
    ticket.state === '2' &&
    Number.isFinite(ticket.bet) &&
    ticket.bet > 0 &&
    Number.isFinite(ticket.toWin) &&
    ticket.toWin > 0 &&
    Number.isFinite(ticket.finalOdds) &&
    ticket.finalOdds > 1 &&
    Number.isFinite(ticket.expectedToWin)
  ) {
    const absoluteDelta = Math.abs(ticket.toWin - ticket.expectedToWin);
    const absTolerance = magnitudeTolerance(ticket.bet, ticket.toWin, ticket.expectedToWin);
    if (
      absoluteDelta > absTolerance &&
      Number.isFinite(ticket.payoutRelDelta) &&
      ticket.payoutRelDelta > 0.005
    ) {
      issues.push(
        issue(
          ticket,
          'medium',
          'TO_WIN_MISMATCH',
          'Potential payout does not match stake multiplied by final decimal odds minus one.',
          {
            bet: ticket.bet,
            finalOdds: ticket.finalOdds,
            toWin: ticket.toWin,
            expectedToWin: ticket.expectedToWin,
            delta: ticket.payoutDelta,
            relativeDelta: ticket.payoutRelDelta,
          },
        ),
      );
    }
  }

  if (
    ticket.state === '2' &&
    Number.isFinite(ticket.bet) &&
    ticket.bet > 0 &&
    Number.isFinite(ticket.finalOdds) &&
    ticket.finalOdds > 1 &&
    Number.isFinite(ticket.oddsProduct) &&
    Number.isFinite(ticket.oddsProductRelDelta) &&
    ticket.oddsProductRelDelta > 0.01
  ) {
    issues.push(
      issue(
        ticket,
        'medium',
        'ODDS_PRODUCT_MISMATCH',
        'Ticket final odds differ from the product of leg odds; check round-robin, correlated, or pricing logic.',
        {
          finalOdds: ticket.finalOdds,
          legOdds: ticket.legs.map((leg) => leg.odds),
          legOddsProduct: ticket.oddsProduct,
          relativeDelta: ticket.oddsProductRelDelta,
          rrSizeMap: ticket.rrSizeMap,
          type: ticket.type,
        },
      ),
    );
  }

  if (
    ticket.state === '2' &&
    Number.isFinite(ticket.bet) &&
    ticket.bet > 0 &&
    Number.isFinite(ticket.toWin) &&
    ticket.toWin > 0 &&
    Number.isFinite(ticket.groupResult)
  ) {
    const resultTolerance = magnitudeTolerance(ticket.bet, ticket.toWin);
    if (
      ticket.groupResult < -ticket.bet - resultTolerance ||
      ticket.groupResult > ticket.toWin + resultTolerance
    ) {
      issues.push(
        issue(
          ticket,
          'high',
          'RESULT_OUT_OF_RANGE',
          'Settled ticket profit is outside the possible loss-to-win range.',
          {
            bet: ticket.bet,
            toWin: ticket.toWin,
            result: ticket.groupResult,
          },
        ),
      );
    }
  }

  if (isStandardStraight(ticket)) {
    const leg = ticket.legs[0];
    if (leg) {
      const allowed = straightAllowedResults(ticket, leg.isWin);
      const resultTolerance = magnitudeTolerance(ticket.bet, ticket.toWin);
      if (allowed && !allowed.some((value) => near(ticket.groupResult, value, resultTolerance))) {
        issues.push(
          issue(
            ticket,
            'high',
            'SETTLEMENT_CONTRADICTION',
            'Straight-bet result contradicts the leg outcome flag.',
            {
              isWin: leg.isWin,
              bet: ticket.bet,
              toWin: ticket.toWin,
              result: ticket.groupResult,
              allowedResults: allowed,
            },
          ),
        );
      }
    }
  }

  if (isStandardParlay(ticket)) {
    const allBinary = ticket.legs.every((leg) => leg.isWin === '0' || leg.isWin === '1');
    if (allBinary) {
      const anyLegLost = ticket.legs.some((leg) => leg.isWin === '0');
      const expected = anyLegLost ? -ticket.bet : ticket.toWin;
      const resultTolerance = magnitudeTolerance(ticket.bet, ticket.toWin);
      if (!near(ticket.groupResult, expected, resultTolerance)) {
        issues.push(
          issue(
            ticket,
            'high',
            'SETTLEMENT_CONTRADICTION',
            'Parlay ticket result contradicts its binary leg outcomes.',
            {
              legOutcomes: ticket.legs.map((leg) => leg.isWin),
              bet: ticket.bet,
              toWin: ticket.toWin,
              result: ticket.groupResult,
              expected,
              rrSizeMap: ticket.rrSizeMap,
            },
          ),
        );
      }
    }
  }

  const missingEventLeg = ticket.legs.find((leg) => leg.eventId && !eventMap.has(leg.eventId));
  if (missingEventLeg && !ticket.isFree) {
    issues.push(
      issue(
        ticket,
        'low',
        'MISSING_EVENT_METADATA',
        'Ticket references an event that is not present in the loaded event metadata.',
        {
          eventId: missingEventLeg.eventId,
          team1: missingEventLeg.team1 || undefined,
          team2: missingEventLeg.team2 || undefined,
          state: ticket.state,
          sportId: missingEventLeg.sportId || undefined,
          leagueId: missingEventLeg.leagueId || undefined,
          eventStartTime: missingEventLeg.eventStartTime,
          bet: ticket.bet,
          source: 'event metadata',
        },
      ),
    );
  }

  if (ticket.state === '2' && (ticket.calcTime === null || ticket.logTime === null)) {
    issues.push(
      issue(
        ticket,
        'low',
        'MISSING_SETTLEMENT_TIMESTAMP',
        'Settled ticket is missing a logging or grading timestamp.',
        {
          logTime: ticket.logTime,
          calcTime: ticket.calcTime,
          eventStartTime: ticket.eventStartTime,
        },
      ),
    );
  }

  return issues;
}

export function runDeterministicAudits(
  tickets: readonly NormalizedTicket[],
  eventMap: Map<string, EventRecord>,
): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const ticket of tickets) {
    issues.push(...auditTicket(ticket, eventMap));
  }
  return issues;
}
