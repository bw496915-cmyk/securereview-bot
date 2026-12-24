import { describe, expect, test } from 'bun:test';

import { buildPlatformRollup } from './platform-rollup.ts';

describe('buildPlatformRollup (Buckeye: Ganchrow vs Fantasy402)', () => {
  test('separates domain, flavor, tickets, legs, wagers, and cross-platform overlap', () => {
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
          overlapPlayers: 1402,
          sharpCandidates: 77,
          issues: 466,
        },
        fantasy402: {
          wagers: 642,
          customers: 273,
          flaggedCustomers: 67,
          flagsCount: 90,
          overlapGsLive: 133,
          overlapGsBuilder: 93,
          overlapPlayers: 91,
        },
      },
    });

    expect(rollup.ganchrow.domainIds).toEqual(['gslive', 'gsbuilder']);
    expect(rollup.ganchrow.flavors).toEqual(['live', 'prematch']);
    expect(rollup.ganchrow.hasSettledData).toBe(true);
    expect(rollup.ganchrow.tickets).toBe(45393 + 22256);
    expect(rollup.ganchrow.legs).toBe(49838);
    expect(rollup.ganchrow.wagers).toBe(0);
    expect(rollup.ganchrow.flagged).toBe(87);
    expect(rollup.ganchrow.issues).toBe(780);

    expect(rollup.fantasy402.domainIds).toEqual(['fantasy402']);
    expect(rollup.fantasy402.flavors).toEqual([]);
    expect(rollup.fantasy402.hasSettledData).toBe(false);
    expect(rollup.fantasy402.tickets).toBe(0);
    expect(rollup.fantasy402.legs).toBe(0);
    expect(rollup.fantasy402.wagers).toBe(642);
    expect(rollup.fantasy402.flagged).toBe(67);
    expect(rollup.fantasy402.issues).toBe(90);

    expect(rollup.overlap).toEqual({
      gsLiveAndGsBuilder: 1402,
      fantasy402AndGsLive: 133,
      fantasy402AndGsBuilder: 93,
      threeWayPlayers: 91,
      multiDomainPlayers: 1493,
    });

    const gsLive = rollup.ganchrow.domains.find((d) => d.domainId === 'gslive')!;
    const gsBuilder = rollup.ganchrow.domains.find((d) => d.domainId === 'gsbuilder')!;
    const subtotal = rollup.rows.find((r) => r.platform === 'ganchrow' && r.isSubtotal)!;
    expect(subtotal.players).toBe(
      gsLive.players + gsBuilder.players - rollup.overlap.gsLiveAndGsBuilder,
    );
    expect(subtotal.players).toBeGreaterThanOrEqual(Math.max(gsLive.players, gsBuilder.players));
    expect(subtotal.flagged).toBeLessThanOrEqual(gsLive.flagged + gsBuilder.flagged);
    expect(subtotal.flagged).toBeGreaterThanOrEqual(Math.max(gsLive.flagged, gsBuilder.flagged));

    expect(rollup.rows).toEqual([
      {
        platform: 'ganchrow',
        domain: 'gslive',
        flavor: 'live',
        isSubtotal: false,
        settledData: true,
        tickets: 45393,
        legs: null,
        wagers: null,
        players: 3144,
        flagged: 10,
        issues: 314,
      },
      {
        platform: 'ganchrow',
        domain: 'gsbuilder',
        flavor: 'prematch',
        isSubtotal: false,
        settledData: true,
        tickets: 22256,
        legs: 49838,
        wagers: null,
        players: 2303,
        flagged: 77,
        issues: 466,
      },
      {
        platform: 'ganchrow',
        domain: '',
        flavor: null,
        isSubtotal: true,
        settledData: true,
        tickets: 67649,
        legs: 49838,
        wagers: null,
        players: 4045,
        flagged: 87,
        issues: 780,
      },
      {
        platform: 'fantasy402',
        domain: 'fantasy402',
        flavor: null,
        isSubtotal: false,
        settledData: false,
        tickets: null,
        legs: null,
        wagers: 642,
        players: 273,
        flagged: 67,
        issues: 90,
      },
    ]);
  });

  test('handles null/empty runSummary safely with zeroed totals', () => {
    const empty = buildPlatformRollup(null);
    expect(empty.ganchrow.tickets).toBe(0);
    expect(empty.fantasy402.wagers).toBe(0);
    expect(empty.overlap.multiDomainPlayers).toBe(0);
  });
});
