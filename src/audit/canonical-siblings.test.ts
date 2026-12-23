import { describe, expect, test } from 'bun:test';

import type { ProfileLeg } from './profiling-data.ts';
import {
  buildCrossDomainPlayerProfile,
  buildPlayerProfileRows,
  datasetFromProfileLegs,
} from './profiling-engine.ts';

function leg(overrides: Partial<ProfileLeg> & Pick<ProfileLeg, 'legId' | 'playerId'>): ProfileLeg {
  return {
    domain: 'gslive',
    agent: 'AG1',
    profile: 'SHARP',
    betType: 'straight',
    ticketId: 'T-' + overrides.legId,
    eventId: 'E-' + overrides.legId,
    sport: 'BASKETBALL',
    subSport: 'NBA',
    marketId: '5',
    marketKind: 'spread',
    marketLabel: 'Spread',
    canonicalMarket: 'SPREAD',
    period: 'm',
    canonicalPeriod: 'FULL_GAME',
    periodGroup: 'FULL',
    odds: 2,
    openingOdds: 2,
    outcome: 'win',
    riskUsd: 100,
    netUsd: 100,
    riskBasis: 'leg',
    evUsd: 0,
    uncorrelatedOdds: 2,
    acceptLatencySec: 2,
    configuredDelaySec: 0,
    acceptCode: 'OK',
    acceptAnyMove: false,
    supplementalState: '',
    feedSource: 'test',
    gradeAfterResultSec: 50,
    betToGradeSec: 500,
    live: true,
    ipAddress: '1.2.3.4',
    timestamp: 1_700_000_000,
    ...overrides,
  };
}

describe('canonical sibling-consolidated player profiles', () => {
  const dataset = datasetFromProfileLegs({
    legs: [
      leg({ legId: 'L1', playerId: 'SIB_0', acceptLatencySec: 2, riskUsd: 100, netUsd: 80 }),
      leg({ legId: 'L2', playerId: 'SIB_1', acceptLatencySec: 20, riskUsd: 300, netUsd: -100 }),
    ],
    pipelineClvLegs: [
      {
        betId: 'L1',
        playerId: 'SIB_0',
        eventId: 'E-L1',
        marketId: '5',
        period: 'm',
        offeredOdds: 2,
        closingOdds: 1.95,
        clvBps: 50,
      },
      {
        betId: 'L2',
        playerId: 'SIB_1',
        eventId: 'E-L2',
        marketId: '5',
        period: 'm',
        offeredOdds: 2,
        closingOdds: 1.9,
        clvBps: 200,
      },
    ],
    customerPatternRows: [
      { customerId: 'SIB_0', clvBps: 100, betCount: 10 },
      { customerId: 'SIB_1', clvBps: 300, betCount: 30 },
    ],
  });

  test('collapses sibling handles into one canonical row with summed legs and merged CLV', () => {
    const rows = buildPlayerProfileRows(dataset);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.canonicalKey).toBe('SIB');
    expect(row.playerIds).toEqual(['SIB_0', 'SIB_1']);
    expect(row.legs).toBe(2);
    expect(row.settledRiskUsd).toBe(400);
    expect(row.playerNetUsd).toBe(-20);
    expect(row.pipelineClvBpsAvg).toBe(125);
    expect(row.customerPatternsClvBps).toBe(200);
    expect(row.customerPatternsBetCount).toBe(40);

    const merged = buildCrossDomainPlayerProfile(dataset, 'SIB_0');
    expect(merged.found).toBe(true);
    expect(merged.canonicalKey).toBe('SIB');
    expect(merged.identityIds).toEqual(['SIB_0', 'SIB_1']);
    expect(merged.profile?.legs).toBe(2);
    expect(merged.measuredClv.customerPatternsClvBps).toBe(200);
    expect(merged.customerPatternMatches).toHaveLength(2);
  });

  test('exact mode recomputes the entire profile from one handle without sibling fallback', () => {
    const exact = buildCrossDomainPlayerProfile(dataset, 'SIB_0', { includeSiblings: false });
    expect(exact.found).toBe(true);
    expect(exact.identityIds).toEqual(['SIB_0']);
    expect(exact.profile?.playerId).toBe('SIB_0');
    expect(exact.profile?.playerIds).toEqual(['SIB_0']);
    expect(exact.profile?.legs).toBe(1);
    expect(exact.profile?.settledRiskUsd).toBe(100);
    expect(exact.profile?.playerNetUsd).toBe(80);
    expect(exact.profile?.pipelineClvBpsAvg).toBe(50);
    expect(exact.profile?.customerPatternsClvBps).toBe(100);
    expect(exact.profile?.customerPatternsBetCount).toBe(10);
    expect(exact.measuredClv.customerPatternsClvBps).toBe(100);
    expect(exact.customerPatternMatches).toHaveLength(1);
    expect(exact.price.pipelineClvBpsAvg).toBe(50);
  });
});
