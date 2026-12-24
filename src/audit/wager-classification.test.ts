import { describe, expect, test } from 'bun:test';

import { checkSupplementalAndFeedSignals } from './extra-checks.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import type { NormalizedLeg, NormalizedTicket, RawBet, ReportingMetadata } from './types.ts';

function rawLeg(overrides: Partial<RawBet>): RawBet {
  return {
    id: 'leg-1',
    betGroupId: 'group-1',
    sequenceNumber: '1',
    partnerUserID: 'PLAYER_1',
    userID: '42',
    profile: 'PLAYER_1',
    agent: 'AGENT_1',
    sID: '1',
    lID: '10',
    eID: 'EVENT_1',
    bet: '10',
    fVal: '2',
    fVal_new: '2',
    type: '1',
    state: '2',
    betDetails: JSON.stringify({ m: '5', k: 2.5 }),
    ...overrides,
  };
}

describe('wager classification normalization', () => {
  test('classifies bet type and same-event SGP/BetBuilder legs', () => {
    const metadata: ReportingMetadata = {
      eventsMetadata: {
        sports: { '1': { n: 'Soccer' } },
        leagues: { '10': { n: 'Test League', s: 1, platformSport: '1' } },
      },
      marketTemplatesById: {
        '5': { description: 'Total', marketStyleId: 42, behavior: 5, isTotal: true },
      },
    };
    const context = buildMarketContext(metadata, new Map());
    const tickets = normalizeTickets(
      [rawLeg({ id: 'leg-1', sequenceNumber: '1' }), rawLeg({ id: 'leg-2', sequenceNumber: '2' })],
      context,
    );

    expect(tickets).toHaveLength(1);
    const ticket = tickets[0]!;
    expect(ticket.betType).toBe('parlay');
    expect(ticket.isSameGameParlay).toBe(true);
    expect(ticket.sgpEvidence).toContain('same_event_multi_leg');
    expect(ticket.legs[0]?.marketStyleId).toBe('42');
  });

  test('prefers betDetails.ms over template marketStyleId and maps teaser/straight', () => {
    const metadata: ReportingMetadata = {
      marketTemplatesById: {
        '5': { description: 'Total', marketStyleId: 42, behavior: 5, isTotal: true },
      },
    };
    const context = buildMarketContext(metadata, new Map());
    const teaser = normalizeTickets(
      [
        rawLeg({
          id: 'leg-3',
          betGroupId: 'group-3',
          type: '2',
          betDetails: JSON.stringify({ m: '5', k: 2.5, ms: 7 }),
        }),
      ],
      context,
    )[0]!;
    expect(teaser.betType).toBe('teaser');
    expect(teaser.isSameGameParlay).toBe(false);
    expect(teaser.legs[0]?.marketStyleId).toBe('7');

    const correlated = normalizeTickets(
      [
        rawLeg({
          id: 'leg-5',
          betGroupId: 'group-5',
          betDetails: JSON.stringify({ m: '5', k: 2.5, lg: { m: 1, s: [[1, 2]] } }),
        }),
      ],
      context,
    )[0]!;
    expect(correlated.isSameGameParlay).toBe(true);
    expect(correlated.sgpEvidence).toContain('correlated_leg_group_lg');

    const straight = normalizeTickets(
      [rawLeg({ id: 'leg-4', betGroupId: 'group-4', type: '0' })],
      context,
    )[0]!;
    expect(straight.betType).toBe('straight');
  });

  test('flags acceptance after supplementalConfirmation.windowEndTime as stale correlation', () => {
    const leg = {
      betId: 'leg-stale',
      eventId: 'EVENT_1',
      sportGroup: 'SOCCER',
      marketId: '5',
      marketKind: 'total',
      marketName: 'Total',
      supplementalConfirmationState: 'ACCEPTED',
      supplementalMarginSeconds: -2.5,
      supplementalWindowEndMs: 1_797_138_000_000,
      acceptTimeIso: '2026-12-12 21:00:02.500',
      acceptLatencySeconds: 2.5,
      delay: 5,
      timeUntilScore: null,
      adminUser: '',
      hasManualLine: false,
      isWin: '0',
    } as unknown as NormalizedLeg;
    const ticket = {
      ticketId: 'ticket-stale',
      playerId: 'PLAYER_1',
      state: '2',
      legCount: 1,
      bet: 10,
      groupResult: 10,
      legs: [leg],
    } as unknown as NormalizedTicket;

    const issues = checkSupplementalAndFeedSignals(ticket);
    const stale = issues.find((issue) => issue.code === 'SGP_STALE_CORRELATION');
    expect(stale).toBeDefined();
    expect(stale?.severity).toBe('high');
    expect(stale?.evidence).toContain('"supplementalMarginSec":-2.5');
  });
});
