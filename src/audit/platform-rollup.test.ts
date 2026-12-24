import { describe, expect, test } from 'bun:test';

import { buildPlatformRollup } from './platform-rollup.ts';

describe('buildPlatformRollup (Buckeye: Ganchrow vs Fantasy402)', () => {
  test('separates domain, flavor, tickets, legs, wagers, flaggedCountMode, rates, and 3-way grand total', () => {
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
          overlapGsLive: 158,
          overlapGsBuilder: 115,
          overlapPlayers: 91,
        },
      },
    });

    expect(rollup.ganchrow.flaggedCountMode).toBe('sum_upper_bound');
    expect(rollup.ganchrow.flagged).toBe(87);
    expect(rollup.fantasy402.flaggedCountMode).toBe('unique');
    expect(rollup.fantasy402.flagged).toBe(67);

    const gsLive = rollup.ganchrow.domains.find((d) => d.domainId === 'gslive')!;
    const gsBuilder = rollup.ganchrow.domains.find((d) => d.domainId === 'gsbuilder')!;
    const f402 = rollup.fantasy402.domains.find((d) => d.domainId === 'fantasy402')!;
    const subtotal = rollup.rows.find((r) => r.platform === 'ganchrow' && r.isSubtotal)!;
    const gsBuilderRow = rollup.rows.find((r) => r.domain === 'gsbuilder')!;
    const grandTotal = rollup.grandTotal;

    // 2-way Ganchrow invariants
    expect(subtotal.players).toBe(
      gsLive.players + gsBuilder.players - rollup.overlap.gsLiveAndGsBuilder,
    );
    expect(subtotal.players).toBeGreaterThanOrEqual(Math.max(gsLive.players, gsBuilder.players));
    expect(subtotal.flagged).toBeLessThanOrEqual(gsLive.flagged + gsBuilder.flagged);
    expect(subtotal.flagged).toBeGreaterThanOrEqual(Math.max(gsLive.flagged, gsBuilder.flagged));

    // 3-way all-platform grand total invariants (matches live profilingPlayers=4136)
    expect(grandTotal.players).toBe(4136);
    expect(grandTotal.players).toBeGreaterThanOrEqual(Math.max(subtotal.players!, f402.players));
    expect(grandTotal.players).toBeLessThanOrEqual(subtotal.players! + f402.players);
    expect(grandTotal.isGrandTotal).toBe(true);
    expect(grandTotal.flaggedCountMode).toBe('sum_upper_bound');

    // Derived rates
    expect(gsBuilderRow.legsPerTicket).toBe(2.24);
    expect(subtotal.legsPerTicket).toBeNull(); // gslive.legs is null -> never compute bogus 0.74
    expect(gsBuilderRow.flaggedRateBps).toBe(Math.round((77 / 2303) * 10_000));
    expect(gsBuilderRow.issuesPer1k).toBe(Math.round((466 / 22256) * 1000 * 10) / 10);
    expect(grandTotal.legsPerTicket).toBeNull();
    expect(grandTotal.issuesPer1k).toBeNull();
  });

  test('switches ganchrow flaggedCountMode to unique when flagged overlap is supplied', () => {
    const rollup = buildPlatformRollup({
      gsLiveAndGsBuilderFlaggedOverlap: 5,
      domains: {
        gslive: { tickets: 100, scoredPlayers: 50, playerAlerts: 10, deterministicIssues: 1 },
        gsbuilder: {
          tickets: 80,
          legs: 160,
          players: 40,
          overlapPlayers: 20,
          sharpCandidates: 20,
          issues: 2,
        },
        fantasy402: { wagers: 10, customers: 5, flaggedCustomers: 1, flagsCount: 1 },
      },
    });
    expect(rollup.overlap.gsLiveAndGsBuilderFlagged).toBe(5);
    expect(rollup.ganchrow.flaggedCountMode).toBe('unique');
    expect(rollup.ganchrow.flagged).toBe(25);
  });

  test('computes legs/ticket and unique flagged totals when modern rollup fields are emitted', () => {
    const rollup = buildPlatformRollup({
      gsLiveAndGsBuilderFlaggedOverlap: 5,
      crossDomainUniqueFlaggedPlayers: 101,
      domains: {
        gslive: {
          tickets: 45393,
          legs: 50294,
          scoredPlayers: 3144,
          playerAlerts: 10,
          deterministicIssues: 323,
        },
        gsbuilder: {
          tickets: 22256,
          legs: 49838,
          players: 2303,
          overlapPlayers: 1402,
          gsliveFlaggedOverlap: 5,
          sharpCandidates: 77,
          issues: 466,
        },
        fantasy402: {
          wagers: 339,
          legs: 489,
          customers: 154,
          flaggedCustomers: 19,
          flagsCount: 33,
          overlapGsLive: 116,
          overlapGsBuilder: 54,
          overlapPlayers: 48,
        },
      },
    });

    const gsLiveRow = rollup.rows.find((r) => r.domain === 'gslive')!;
    const subtotal = rollup.rows.find((r) => r.platform === 'ganchrow' && r.isSubtotal)!;
    const f402Row = rollup.rows.find((r) => r.domain === 'fantasy402')!;
    const grandTotal = rollup.grandTotal;

    expect(gsLiveRow.legs).toBe(50294);
    expect(gsLiveRow.legsPerTicket).toBe(1.11);
    expect(gsLiveRow.settledDataScope).toBe('settled');
    expect(gsLiveRow.legsPerWager).toBeNull();
    expect(subtotal.legs).toBe(100132);
    expect(subtotal.legsPerTicket).toBe(1.48);
    expect(subtotal.settledDataScope).toBe('settled');
    expect(subtotal.legsPerWager).toBeNull();
    expect(subtotal.flagged).toBe(82);
    expect(subtotal.flaggedCountMode).toBe('unique');
    expect(f402Row.legs).toBe(489);
    expect(f402Row.legsPerTicket).toBeNull();
    expect(f402Row.legsPerWager).toBe(1.44);
    expect(f402Row.settledDataScope).toBe('open_only');
    expect(grandTotal.legs).toBe(100621);
    expect(grandTotal.flagged).toBe(101);
    expect(grandTotal.flaggedCountMode).toBe('unique');
    expect(grandTotal.legsPerTicket).toBeNull();
    expect(grandTotal.legsPerWager).toBeNull();
    expect(grandTotal.settledDataScope).toBe('mixed');
  });

  test('falls back to rawLegs for gslive legs when domains.gslive.legs is absent', () => {
    const rollup = buildPlatformRollup({
      rawLegs: 120,
      domains: {
        gslive: { tickets: 100, scoredPlayers: 40, playerAlerts: 2, deterministicIssues: 1 },
        gsbuilder: {
          tickets: 50,
          legs: 90,
          players: 30,
          overlapPlayers: 10,
          sharpCandidates: 4,
          issues: 2,
        },
        fantasy402: { wagers: 5, customers: 4, flaggedCustomers: 1, flagsCount: 1 },
      },
    });

    const gsLiveRow = rollup.rows.find((r) => r.domain === 'gslive')!;
    const subtotal = rollup.rows.find((r) => r.platform === 'ganchrow' && r.isSubtotal)!;
    expect(gsLiveRow.legs).toBe(120);
    expect(gsLiveRow.legsPerTicket).toBe(1.2);
    expect(subtotal.legs).toBe(210);
    expect(subtotal.legsPerTicket).toBe(1.4);
  });

  test('handles null/empty runSummary safely with zeroed totals and null rates', () => {
    const empty = buildPlatformRollup(null);
    expect(empty.ganchrow.tickets).toBe(0);
    expect(empty.fantasy402.wagers).toBe(0);
    expect(empty.grandTotal.players).toBe(0);
    expect(empty.grandTotal.flaggedRateBps).toBeNull();
    expect(empty.overlap.gsLiveAndGsBuilderFlagged).toBeNull();
  });
});
