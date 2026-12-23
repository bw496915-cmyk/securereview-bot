import { describe, expect, test } from 'bun:test';

import { buildMarketContext, normalizeTickets } from './normalize.ts';
import type { PpmLeg } from './ppm.ts';
import { type LegOutcome, ppmLegsToProfileLegs, type ProfileLeg } from './profiling-data.ts';
import { runSettlementOracle } from './settlement-oracle.ts';
import { aggregateSlices } from './slice-analytics.ts';
import type { RawBet, ReportingMetadata } from './types.ts';

function profileLeg(outcome: LegOutcome, riskUsd: number, netUsd: number): ProfileLeg {
  return {
    domain: 'gsbuilder',
    playerId: 'P1',
    agent: 'A1',
    profile: 'PLAYER_P1',
    betType: 'straight',
    ticketId: 'T1',
    legId: `L-${outcome}-${riskUsd}`,
    eventId: 'E1',
    sport: 'BASKETBALL',
    subSport: 'NBA',
    marketId: '1',
    marketKind: 'moneyline',
    marketLabel: 'Moneyline',
    canonicalMarket: 'moneyline',
    period: 'Game',
    canonicalPeriod: 'GAME',
    periodGroup: 'GAME',
    odds: 2,
    openingOdds: 2,
    outcome,
    riskUsd,
    netUsd,
    riskBasis: 'leg',
    evUsd: null,
    uncorrelatedOdds: 0,
    acceptLatencySec: null,
    configuredDelaySec: null,
    acceptCode: '1',
    acceptAnyMove: false,
    supplementalState: '',
    feedSource: 'omega',
    gradeAfterResultSec: null,
    betToGradeSec: null,
    live: false,
    ipAddress: '',
    timestamp: null,
  };
}

function ppmLeg(state: string, risk: number): PpmLeg {
  return {
    id: `PPM-${state}`,
    betGroup: `T-${state}`,
    ticket: `T-${state}`,
    partner: 'P1',
    playerId: 'P1',
    agent: 'A1',
    profile: 'PLAYER_P1',
    eventId: 'E1',
    sport: 'Basketball',
    league: 'NBA',
    eventDetails: 'Home vs Away',
    type: 'Straight',
    market: 'Moneyline',
    marketId: '1',
    period: 'Game',
    side: 'Home',
    figure: '',
    risk,
    toWin: risk,
    result: 0,
    ev: 0,
    decimalOdds: 2,
    betTime: 1_700_000_000,
    gradeTime: 1_700_003_600,
    state,
    acceptType: '1',
  };
}

const metadata: ReportingMetadata = {
  currency: 'USD',
  marketTemplatesById: {
    '5': { description: 'Total', category: 'Main Lines' },
    '6': { description: 'Spread', category: 'Main Lines' },
  },
  eventsMetadata: {},
};
const eventMap = new Map([
  ['E1', { eventId: 'E1', sport: 'Football', league: 'NFL', isMajorLeague: true }],
]);

function rawBet(overrides: Partial<RawBet> = {}): RawBet {
  return {
    id: 'leg-1',
    betGroupId: 'ticket-1',
    sequenceNumber: '1',
    partnerUserID: 'PLAYER1',
    userID: '1001',
    profile: 'PLAYER_PLAYER1',
    agent: 'AGENT1',
    sID: '1',
    lID: '10',
    eID: 'E1',
    team1: 'Home',
    team2: 'Away',
    period: 'm',
    bet: '100',
    betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
    fVal: '2',
    fVal_new: '2',
    isWin: '1',
    logTime: '1797138000',
    eventStartTime: '1797138000',
    state: '2',
    calcTime: '1797138100',
    resultTime: '1797138100',
    currency: 'USD',
    ticketNumber: 'T100',
    result: '100',
    reversedCredit: null,
    rrSizeMap: '1',
    betGroupFinalOdds: '2',
    betGroupToWin: '100',
    type: '0',
    betGroupResult: '100',
    marketTypeCategory: 'Main Lines',
    freeBetDetails: null,
    ifBet: null,
    teaserName: null,
    openParlay: null,
    openSpots: null,
    ...overrides,
  };
}

function runOracle(overrides: Partial<RawBet> = {}) {
  const tickets = normalizeTickets([rawBet(overrides)], buildMarketContext(metadata, eventMap));
  return runSettlementOracle(tickets);
}

describe('slice analytics void/reject outcome handling', () => {
  test('cancel (void) and reject (other) legs are excluded from settled P&L and open risk', () => {
    const mapped = ppmLegsToProfileLegs([ppmLeg('cancel', 100), ppmLeg('reject', 100)]);
    expect(mapped.map((l) => l.outcome)).toEqual(['void', 'other']);

    const legs = [
      ...mapped,
      profileLeg('win', 50, 50),
      profileLeg('loss', 50, -50),
      profileLeg('pending', 200, 0),
    ];
    const res = aggregateSlices(
      legs,
      new Map(),
      { byId: new Map(), byStem: new Map() },
      { dimension: 'sport', minCount: 1 },
    );
    const row = res.rows[0];
    expect(row).toBeDefined();
    if (!row) return;
    expect(row.legs).toBe(5);
    expect(row.settledLegs).toBe(2);
    expect(row.openLegs).toBe(1);
    expect(row.settledRiskUsd).toBe(100);
    expect(row.openRiskUsd).toBe(200);
    expect(row.playerNetUsd).toBe(0);
    expect(row.winRate).toBe(0.5);
    expect(row.roi).toBe(0);
  });

  test('a lone cancelled leg yields 0 settled/open legs, 0 openRiskUsd, null roi', () => {
    const res = aggregateSlices(
      [ppmLegsToProfileLegs([ppmLeg('cancel', 100)])[0]!],
      new Map(),
      { byId: new Map(), byStem: new Map() },
      { dimension: 'sport', minCount: 1 },
    );
    const row = res.rows[0]!;
    expect(row.settledLegs).toBe(0);
    expect(row.openLegs).toBe(0);
    expect(row.settledRiskUsd).toBe(0);
    expect(row.openRiskUsd).toBe(0);
    expect(row.byDomain.gsbuilder.openRiskUsd).toBe(0);
    expect(row.roi).toBeNull();
  });
});

describe('settlement oracle segment and void grading fixes', () => {
  test('s1 and h1 with only final score return unsupported instead of full-score fallback', () => {
    for (const period of ['s1', 'h1']) {
      const res = runOracle({ period, eventResult: '3-1', isWin: '0' });
      expect(res.summary.covered).toBe(0);
      expect(res.summary.mismatches).toBe(0);
      expect(res.summary.skipped).toBe(1);
      expect(res.summary.skippedByReason.non_main_period).toBe(1);
    }
    const main = runOracle({ period: 'm', eventResult: '3-1', isWin: '1' });
    expect(main.summary.covered).toBe(1);
  });

  test('void or unrecognized isWin codes are skipped rather than graded as push', () => {
    for (const isWin of ['-2', '', '2']) {
      const res = runOracle({
        period: 'm',
        eventResult: '3-1',
        isWin,
        betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
      });
      expect(res.summary.covered).toBe(0);
      expect(res.summary.mismatches).toBe(0);
      expect(res.summary.skippedByReason.void_or_ungraded_is_win).toBe(1);
    }
    // Legit push (-1) against reconstructed push still grades as a match.
    const push = runOracle({
      period: 'm',
      eventResult: '2-0',
      isWin: '-1',
      betDetails: JSON.stringify({ m: 5, k: 2, sk: 1 }),
    });
    expect(push.summary.covered).toBe(1);
    expect(push.summary.matched).toBe(1);
    expect(push.summary.pushes).toBe(1);
  });
});
