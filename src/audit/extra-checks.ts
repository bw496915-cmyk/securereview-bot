import type {
  AuditIssue,
  EventRecord,
  NormalizedLeg,
  NormalizedTicket,
  Severity,
} from './types.ts';

function magnitudeTolerance(...values: number[]): number {
  const magnitude = Math.max(
    1,
    ...values.map((value) => (Number.isFinite(value) ? Math.abs(value) : 0)),
  );
  return Math.max(0.02, magnitude * 0.0001);
}

function makeIssue(
  ticket: NormalizedTicket,
  leg: NormalizedLeg | undefined,
  severity: Severity,
  code: string,
  message: string,
  evidence: Record<string, unknown>,
): AuditIssue {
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

export function checkStraightResultMismatch(ticket: NormalizedTicket): AuditIssue[] {
  if (ticket.state !== '2' || ticket.legCount !== 1 || ticket.type !== '0') return [];
  const leg = ticket.legs[0];
  if (!leg || !Number.isFinite(leg.result) || !Number.isFinite(ticket.groupResult)) return [];
  if (ticket.isFree) return [];
  const tolerance = magnitudeTolerance(ticket.bet, ticket.toWin, ticket.groupResult);
  if (Math.abs(leg.result - ticket.groupResult) <= tolerance) return [];
  return [
    makeIssue(
      ticket,
      leg,
      'high',
      'STRAIGHT_RESULT_MISMATCH',
      'Straight-bet leg result differs from the ticket group result.',
      {
        legResult: leg.result,
        groupResult: ticket.groupResult,
        isWin: leg.isWin,
        bet: ticket.bet,
        toWin: ticket.toWin,
      },
    ),
  ];
}

export function checkDuplicateTicketNumbers(tickets: readonly NormalizedTicket[]): AuditIssue[] {
  const byNumber = new Map<string, NormalizedTicket[]>();
  for (const ticket of tickets) {
    const number = ticket.ticketNumber.trim();
    if (!number || number === '0') continue;
    const list = byNumber.get(number);
    if (list) list.push(ticket);
    else byNumber.set(number, [ticket]);
  }

  const issues: AuditIssue[] = [];
  for (const [ticketNumber, matching] of byNumber) {
    const ticketIds = [...new Set(matching.map((ticket) => ticket.ticketId))];
    if (ticketIds.length <= 1) continue;
    const playerIds = [...new Set(matching.map((ticket) => ticket.playerId))];
    const evidence = { ticketNumber, ticketIds, playerIds, ticketCount: ticketIds.length };
    for (const ticket of matching) {
      issues.push(
        makeIssue(
          ticket,
          ticket.legs[0],
          'medium',
          'DUPLICATE_TICKET_NUMBER',
          'Ticket number is reused across multiple ticket groups.',
          evidence,
        ),
      );
    }
  }
  return issues;
}

export function checkDuplicateLegsInTicket(ticket: NormalizedTicket): AuditIssue[] {
  if (ticket.legs.length < 2) return [];
  const occurrences = new Map<string, NormalizedLeg[]>();
  for (const leg of ticket.legs) {
    const key = [leg.eventId, leg.marketId, leg.period].join('|');
    const existing = occurrences.get(key);
    if (existing) existing.push(leg);
    else occurrences.set(key, [leg]);
  }
  const issues: AuditIssue[] = [];
  for (const [key, legs] of occurrences) {
    if (legs.length <= 1) continue;
    issues.push(
      makeIssue(
        ticket,
        legs[0],
        'medium',
        'DUPLICATE_LEG_IN_TICKET',
        'Ticket contains multiple legs for the same event, market, and period.',
        {
          key,
          legCount: legs.length,
          betIds: legs.map((leg) => leg.betId),
          lines: legs.map((leg) => leg.line),
          odds: legs.map((leg) => leg.odds),
        },
      ),
    );
  }
  return issues;
}

export function checkExtremeOddsMovement(ticket: NormalizedTicket): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const leg of ticket.legs) {
    if (!(leg.openingOdds > 1) || !(leg.odds > 1)) continue;
    const relativeMove = Math.abs(leg.odds - leg.openingOdds) / leg.openingOdds;
    if (relativeMove <= 1) continue;
    issues.push(
      makeIssue(
        ticket,
        leg,
        'low',
        'EXTREME_ODDS_MOVEMENT',
        'Leg odds moved by more than 100% between opening and final values.',
        {
          openingOdds: leg.openingOdds,
          finalOdds: leg.odds,
          relativeMove,
          eventId: leg.eventId,
          marketId: leg.marketId,
          period: leg.period,
        },
      ),
    );
  }
  return issues;
}

export function checkWinToLossRegrade(ticket: NormalizedTicket): AuditIssue[] {
  if (ticket.state !== '2' || !(ticket.bet > 0) || !(ticket.toWin > 0)) return [];
  const fullPayout = ticket.bet + ticket.toWin;
  const tolerance = Math.max(0.1, magnitudeTolerance(ticket.bet, ticket.toWin, fullPayout));
  const stakeTolerance = Math.max(0.5, magnitudeTolerance(ticket.bet));
  const issues: AuditIssue[] = [];
  for (const leg of ticket.legs) {
    if (leg.isWin !== '0' || !(leg.reversedCreditAmount > 0)) continue;
    if (Math.abs(leg.reversedCreditAmount - fullPayout) <= tolerance) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'WIN_TO_LOSS_REGRADE',
          'Ticket carries a full win-payout reversedCredit clawback and is now settled as a loss.',
          {
            bet: ticket.bet,
            toWin: ticket.toWin,
            reversedCredit: leg.reversedCreditAmount,
            reversedCreditTime: leg.reversedCreditTime,
            calcTime: leg.calcTime,
            groupResult: ticket.groupResult,
            eventResult: leg.eventResult,
          },
        ),
      );
    } else if (leg.reversedCreditAmount > ticket.bet + stakeTolerance) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'PARTIAL_WIN_TO_LOSS_REGRADE',
          'Ticket carries a partial/push-adjusted win-payout reversedCredit clawback exceeding stake and is now settled as a loss.',
          {
            bet: ticket.bet,
            toWin: ticket.toWin,
            reversedCredit: leg.reversedCreditAmount,
            excessOverStake: leg.reversedCreditAmount - ticket.bet,
            reversedCreditTime: leg.reversedCreditTime,
            calcTime: leg.calcTime,
            groupResult: ticket.groupResult,
            eventResult: leg.eventResult,
          },
        ),
      );
    }
  }
  return issues;
}

export function checkTimestampOrderAnomalies(ticket: NormalizedTicket): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const leg of ticket.legs) {
    if (
      leg.logTime !== null &&
      ((leg.resultTime !== null && leg.logTime > leg.resultTime) ||
        (leg.calcTime !== null && leg.logTime > leg.calcTime))
    ) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'BET_LOGGED_AFTER_RESULT',
          'Ticket leg logTime is later than its official resultTime or calcTime.',
          {
            logTime: leg.logTime,
            resultTime: leg.resultTime,
            calcTime: leg.calcTime,
            eventStartTime: leg.eventStartTime,
            secondsAfterResult: leg.resultTime !== null ? leg.logTime - leg.resultTime : null,
            isWin: leg.isWin,
            bet: ticket.bet,
            groupResult: ticket.groupResult,
            eventResult: leg.eventResult || undefined,
          },
        ),
      );
    }
    if (
      ticket.state === '2' &&
      (leg.isWin === '0' || leg.isWin === '1') &&
      leg.calcTime !== null &&
      leg.eventStartTime !== null &&
      leg.calcTime < leg.eventStartTime
    ) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'SETTLED_BEFORE_EVENT_START',
          'Binary win/loss leg was graded before the scheduled eventStartTime.',
          {
            calcTime: leg.calcTime,
            eventStartTime: leg.eventStartTime,
            secondsBeforeStart: leg.eventStartTime - leg.calcTime,
            isWin: leg.isWin,
            groupResult: ticket.groupResult,
            eventResult: leg.eventResult,
          },
        ),
      );
    }
  }
  return issues;
}

export function checkPendingWithSettlementData(ticket: NormalizedTicket): AuditIssue[] {
  if (ticket.state !== '1') return [];
  const hasResult = Number.isFinite(ticket.groupResult);
  const hasPostStartCalc =
    ticket.calcTime !== null &&
    (ticket.eventStartTime === null || ticket.calcTime > ticket.eventStartTime + 300);
  if (!hasResult && !hasPostStartCalc) return [];
  return [
    makeIssue(
      ticket,
      ticket.legs[0],
      'high',
      'PENDING_WITH_SETTLEMENT_DATA',
      'Ticket remains in pending state (state=1) despite carrying a settlement timestamp or result.',
      {
        state: ticket.state,
        calcTime: ticket.calcTime,
        eventStartTime: ticket.eventStartTime,
        groupResult: Number.isFinite(ticket.groupResult) ? ticket.groupResult : null,
        bet: ticket.bet,
      },
    ),
  ];
}

export function checkManualGradingAndInterventions(ticket: NormalizedTicket): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const leg of ticket.legs) {
    if (ticket.state === '2' && /manually graded/i.test(leg.eventResult)) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'medium',
          'MANUALLY_GRADED_SETTLEMENT',
          'Settled leg was manually graded without a feed score string.',
          {
            isWin: leg.isWin,
            bet: ticket.bet,
            groupResult: ticket.groupResult,
            reversedCredit: leg.reversedCreditAmount,
            eventResult: leg.eventResult,
          },
        ),
      );
    }
    if (leg.manualLogExists) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'medium',
          'MANUAL_LOG_INTERVENTION',
          'Ticket leg has manualLogExists=1 indicating manual trader/admin intervention.',
          {
            state: ticket.state,
            isWin: leg.isWin,
            bet: ticket.bet,
            groupResult: ticket.groupResult,
            eventResult: leg.eventResult,
          },
        ),
      );
    }
    if (/confirmation failed/i.test(leg.eventResult)) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'low',
          'CONFIRMATION_FAILED_VOID',
          'Supplemental live bet confirmation failed and voided the leg.',
          {
            state: ticket.state,
            isWin: leg.isWin,
            bet: ticket.bet,
            delay: leg.delay,
            eventResult: leg.eventResult,
          },
        ),
      );
    }
  }
  return issues;
}

export function checkCashoutBounds(ticket: NormalizedTicket): AuditIssue[] {
  if (ticket.state !== '3' || !(ticket.bet > 0) || !(ticket.toWin > 0)) return [];
  const tolerance = magnitudeTolerance(ticket.bet, ticket.toWin);
  if (
    Number.isFinite(ticket.groupResult) &&
    ticket.groupResult >= -ticket.bet - tolerance &&
    ticket.groupResult <= ticket.toWin + tolerance
  ) {
    return [];
  }
  return [
    makeIssue(
      ticket,
      ticket.legs[0],
      'high',
      'CASHOUT_RESULT_OUT_OF_RANGE',
      'Early cashout result falls outside the [-bet, +toWin] bounds.',
      {
        bet: ticket.bet,
        toWin: ticket.toWin,
        groupResult: ticket.groupResult,
      },
    ),
  ];
}

export function checkAcceptLatencyAnomalies(ticket: NormalizedTicket): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const leg of ticket.legs) {
    if (leg.acceptLatencySeconds === null || !(leg.delay > 0)) continue;
    const delta = leg.acceptLatencySeconds - leg.delay;
    if (leg.delay >= 3 && delta < -2 && leg.acceptLatencySeconds >= -1) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'ACCEPT_DELAY_BYPASS',
          'Live bet was accepted significantly faster than its configured acceptance delay.',
          {
            delay: leg.delay,
            acceptLatencySec: Math.round(leg.acceptLatencySeconds * 100) / 100,
            deltaSec: Math.round(delta * 100) / 100,
            bet: ticket.bet,
            isWin: leg.isWin,
            groupResult: ticket.groupResult,
          },
        ),
      );
    } else if (delta > 20) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'medium',
          'ACCEPT_LATENCY_SPIKE',
          'Live acceptance latency exceeded configured delay by more than 20s (engine stall or delayed confirmation).',
          {
            delay: leg.delay,
            acceptLatencySec: Math.round(leg.acceptLatencySeconds * 100) / 100,
            deltaSec: Math.round(delta * 100) / 100,
            acceptTime: leg.acceptTimeIso,
            bet: ticket.bet,
            isWin: leg.isWin,
            groupResult: ticket.groupResult,
          },
        ),
      );
    }
  }
  return issues;
}

export function checkSupplementalAndFeedSignals(ticket: NormalizedTicket): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const leg of ticket.legs) {
    if (
      leg.supplementalConfirmationState === 'REJECTED' &&
      (leg.isWin !== '-2' ||
        (ticket.legCount === 1 &&
          Number.isFinite(ticket.groupResult) &&
          Math.abs(ticket.groupResult) > 0.02))
    ) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'SUPPLEMENTAL_CONFIRMATION_MISMATCH',
          'Supplemental confirmation was REJECTED but leg was not cleanly voided with zero result.',
          {
            confirmationState: leg.supplementalConfirmationState,
            state: ticket.state,
            isWin: leg.isWin,
            bet: ticket.bet,
            groupResult: ticket.groupResult,
          },
        ),
      );
    } else if (leg.supplementalConfirmationState === 'PENDING' && ticket.state === '2') {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'SUPPLEMENTAL_CONFIRMATION_MISMATCH',
          'Ticket settled as complete while supplementalConfirmation remained PENDING.',
          {
            confirmationState: leg.supplementalConfirmationState,
            state: ticket.state,
            isWin: leg.isWin,
            bet: ticket.bet,
            groupResult: ticket.groupResult,
          },
        ),
      );
    }
    if (leg.supplementalMarginSeconds !== null && leg.supplementalMarginSeconds < 0) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'SGP_STALE_CORRELATION',
          'Wager was accepted after supplementalConfirmation.windowEndTime; correlation/confirmation data may have been stale.',
          {
            supplementalMarginSec: Math.round(leg.supplementalMarginSeconds * 100) / 100,
            supplementalWindowEndMs: leg.supplementalWindowEndMs,
            acceptTime: leg.acceptTimeIso,
            acceptLatencySec: leg.acceptLatencySeconds,
            delay: leg.delay,
            state: ticket.state,
            confirmationState: leg.supplementalConfirmationState,
            isWin: leg.isWin,
            bet: ticket.bet,
            groupResult: ticket.groupResult,
          },
        ),
      );
    }
    if (leg.timeUntilScore !== null && leg.timeUntilScore >= 0 && leg.timeUntilScore <= 15) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'high',
          'LOW_TIME_UNTIL_SCORE',
          'Live bet placed within 15 seconds of a scoring event (potential past-posting / courtsiding signal).',
          {
            timeUntilScoreSec: leg.timeUntilScore,
            delay: leg.delay,
            bet: ticket.bet,
            isWin: leg.isWin,
            groupResult: ticket.groupResult,
          },
        ),
      );
    }
    if (leg.adminUser) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'medium',
          'ADMIN_MANUAL_INTERVENTION',
          'Ticket leg records a non-empty adminUser indicating manual admin/trader edit.',
          {
            adminUser: leg.adminUser,
            state: ticket.state,
            isWin: leg.isWin,
            bet: ticket.bet,
            groupResult: ticket.groupResult,
          },
        ),
      );
    }
    if (leg.hasManualLine === true) {
      issues.push(
        makeIssue(
          ticket,
          leg,
          'medium',
          'MANUAL_LINE_WAGER',
          'Bet placed on a manual/trader-adjusted line (hasManualLine or wagertype=1155 — audit for bad-line hunting).',
          {
            hasManualLine: true,
            wagerTypeCode: leg.wagerTypeCode ?? null,
            odds: leg.odds,
            openingOdds: leg.openingOdds,
            bet: ticket.bet,
            isWin: leg.isWin,
            groupResult: ticket.groupResult,
          },
        ),
      );
    }
  }
  return issues;
}

export function runExtendedAudits(
  tickets: readonly NormalizedTicket[],
  eventMap: Map<string, EventRecord>,
): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const ticket of tickets) {
    issues.push(...checkStraightResultMismatch(ticket));
    issues.push(...checkDuplicateLegsInTicket(ticket));
    issues.push(...checkExtremeOddsMovement(ticket));
    issues.push(...checkWinToLossRegrade(ticket));
    issues.push(...checkTimestampOrderAnomalies(ticket));
    issues.push(...checkPendingWithSettlementData(ticket));
    issues.push(...checkManualGradingAndInterventions(ticket));
    issues.push(...checkCashoutBounds(ticket));
    issues.push(...checkAcceptLatencyAnomalies(ticket));
    issues.push(...checkSupplementalAndFeedSignals(ticket));
  }
  issues.push(...checkDuplicateTicketNumbers(tickets));
  if (issues.length > 0 && eventMap.size === 0) {
    // Keeps the event metadata argument part of the deterministic audit contract.
    return issues;
  }
  return issues;
}
