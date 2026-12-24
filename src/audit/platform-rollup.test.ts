import { describe, expect, test } from 'bun:test';

import { buildPlatformRollup } from './platform-rollup.ts';

describe('buildPlatformRollup (Buckeye: Ganchrow vs Fantasy402)', () => {
  test('aggregates gsLive (live) and gsBuilder (prematch) under ganchrow separately from fantasy402', () => {
    const rollup = buildPlatformRollup({
      crossDomainMultiDomainPlayers: 1493,
      domains: {
        gslive: {
          tickets: 45393,
          scoredPlayers: 3144,
          playerAlerts: 10,
          deterministicIssues: 314,
        },
        gsbuilder: {
          tickets: 22256,
          legs: 49838,
          players: 2303,
          sharpCandidates: 77,
          issues: 466,
        },
        fantasy402: {
          wagers: 642,
          customers: 273,
          flaggedCustomers: 49,
          flagsCount: 90,
        },
      },
    });

    expect(rollup.crossDomainMultiDomainPlayers).toBe(1493);
    expect(rollup.ganchrow.domainIds).toEqual(['gslive', 'gsbuilder']);
    expect(rollup.ganchrow.flavors).toEqual(['live', 'prematch']);
    expect(rollup.ganchrow.hasSettledData).toBe(true);
    expect(rollup.ganchrow.totalTicketsAndWagers).toBe(45393 + 22256);
    expect(rollup.ganchrow.totalLegsAndWagers).toBe(45393 + 49838);
    expect(rollup.ganchrow.totalFlagged).toBe(87);
    expect(rollup.ganchrow.totalIssues).toBe(780);

    expect(rollup.fantasy402.domainIds).toEqual(['fantasy402']);
    expect(rollup.fantasy402.flavors).toEqual([]);
    expect(rollup.fantasy402.hasSettledData).toBe(false);
    expect(rollup.fantasy402.totalTicketsAndWagers).toBe(642);
    expect(rollup.fantasy402.totalLegsAndWagers).toBe(642);
    expect(rollup.fantasy402.totalFlagged).toBe(49);
    expect(rollup.fantasy402.totalIssues).toBe(90);
  });

  test('handles null/empty runSummary safely with zeroed totals', () => {
    const empty = buildPlatformRollup(null);
    expect(empty.ganchrow.totalTicketsAndWagers).toBe(0);
    expect(empty.fantasy402.totalTicketsAndWagers).toBe(0);
    expect(empty.crossDomainMultiDomainPlayers).toBe(0);
  });
});
