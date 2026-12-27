import { describe, expect, test } from 'bun:test';

import { buildMarketRegistry } from './market-registry.ts';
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

  test('grades markets 150, 151, 329, 371, 372, 534, and baseball s11/s12 deterministically and reports scoreVerifiable coverage', () => {
    const tickets = normalizeTickets(
      [
        rawBet({
          id: 'm150-push',
          betGroupId: 't-150-p',
          betDetails: JSON.stringify({ m: 150, k: 1 }),
          eventResult: '2-1',
          isWin: '-1',
        }),
        rawBet({
          id: 'm150-t2-win',
          betGroupId: 't-150-w',
          betDetails: JSON.stringify({ m: 150, k: 1 }),
          eventResult: '0-2',
          isWin: '1',
        }),
        rawBet({
          id: 'm150-draw-loss',
          betGroupId: 't-150-dl',
          betDetails: JSON.stringify({ m: 150, k: 2 }),
          eventResult: '0-2',
          isWin: '0',
        }),
        rawBet({
          id: 'm151-t1-win',
          betGroupId: 't-151-t1',
          betDetails: JSON.stringify({ m: 151, k: 1 }),
          eventResult: '3-0',
          isWin: '1',
        }),
        rawBet({
          id: 'm151-draw-win',
          betGroupId: 't-151-w',
          betDetails: JSON.stringify({ m: 151, k: 2 }),
          eventResult: '1-1',
          isWin: '1',
        }),
        rawBet({
          id: 'baseball-s11-win',
          betGroupId: 't-mlb-s11',
          sID: '1',
          period: 's11',
          betDetails: JSON.stringify({ m: 5, k: 5.5, sk: 2 }),
          eventResult: '(0-0 0-1 2-1 0-0 0-0 0-0 1-0 -)',
          isWin: '1',
        }),
        rawBet({
          id: 'baseball-s12-loss',
          betGroupId: 't-mlb-s12',
          sID: '1',
          period: 's12',
          betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 2 }),
          eventResult: '(1-0 1-1 0-0 0-0 -)',
          isWin: '0',
        }),
        rawBet({
          id: 'm329-win',
          betGroupId: 't-329-w',
          betDetails: JSON.stringify({ m: 329, k: 1, d: '1 & Yes' }),
          eventResult: '2-1',
          isWin: '1',
        }),
        rawBet({
          id: 'm371-win',
          betGroupId: 't-371-w',
          betDetails: JSON.stringify({ m: 371, k: 1 }),
          eventResult: '3-0(1-0,2-0)',
          isWin: '1',
        }),
        rawBet({
          id: 'm372-loss',
          betGroupId: 't-372-l',
          betDetails: JSON.stringify({ m: 372, k: 1 }),
          eventResult: '2-1(1-1,1-0)',
          isWin: '0',
        }),
        rawBet({
          id: 'm534-win',
          betGroupId: 't-534-w',
          betDetails: JSON.stringify({ m: 534, k: 1 }),
          eventResult: '2-1(1-0,0-1,1-0)',
          isWin: '1',
        }),
        rawBet({
          id: 'direct-101',
          betGroupId: 't-dir',
          betDetails: JSON.stringify({ m: 101, k: 9.5, sk: 1 }),
          eventResult: 'Settled directly',
          isWin: '1',
        }),
      ],
      buildMarketContext(metadata, eventMap),
    );
    const res = runSettlementOracle(tickets);
    expect(res.summary.mismatches).toBe(0);
    expect(res.summary.covered).toBe(11);
    expect(res.summary.directSettledLegs).toBe(1);
    expect(res.summary.scoreVerifiableLegs).toBe(11);
    expect(res.summary.scoreVerifiableCoverageRate).toBe(1);
    expect(res.summary.coverageRate).toBeCloseTo(11 / 12, 5);
  });

  test('classifies unsupported rule on s1 when period score IS available as unsupported_rule_or_line', () => {
    const res = runOracle({
      period: 's1',
      eventResult: '2-1(1-0,1-1)',
      betDetails: JSON.stringify({ m: 999, k: 1 }),
      isWin: '1',
    });
    expect(res.summary.covered).toBe(0);
    expect(res.summary.skippedByReason.unsupported_rule_or_line).toBe(1);
    expect(res.summary.skippedByReason.non_main_period ?? 0).toBe(0);
  });

  test('market-registry marks statIds/statistic totals unsupported while keeping set markets supported', () => {
    const reg = buildMarketRegistry(
      {
        '71': { id: 71, description: 'SET SPREAD', isSpread: true, behavior: 6 },
        '72': { id: 72, description: 'SET TOTAL', isTotal: true, behavior: 5 },
        '101': {
          id: 101,
          description: 'TOTAL CORNERS',
          isTotal: true,
          behavior: 5,
          statistic: 'CORNERS',
        },
        '152': { id: 152, description: 'TOTAL CARDS', isTotal: true, behavior: 5 },
        '150': { id: 150, description: 'T1 WIN NO BET', isMoneyLine: true, behavior: 150 },
        '371': { id: 371, description: 'TEAM 1 SCORE BOTH HALVES', behavior: 163 },
      },
      {},
      {
        '101': { id: 1, name: 'corners' },
        '152': { id: 3, name: 'cards' },
      },
    );
    const byId = new Map(reg.rows.map((r) => [r.marketId, r]));
    expect(byId.get('71')?.supported).toBe(true);
    expect(byId.get('72')?.supported).toBe(true);
    expect(byId.get('101')?.supported).toBe(false);
    expect(byId.get('101')?.requires).toBe('stat_feed:corners');
    expect(byId.get('101')?.statName).toBe('corners');
    expect(byId.get('152')?.supported).toBe(false);
    expect(byId.get('152')?.requires).toBe('stat_feed:cards');
    expect(byId.get('150')?.supported).toBe(true);
    expect(byId.get('371')?.supported).toBe(true);
  });
});
