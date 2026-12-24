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

  test('handles null/empty runSummary safely with zeroed totals and null rates', () => {
    const empty = buildPlatformRollup(null);
    expect(empty.ganchrow.tickets).toBe(0);
    expect(empty.fantasy402.wagers).toBe(0);
    expect(empty.grandTotal.players).toBe(0);
    expect(empty.grandTotal.flaggedRateBps).toBeNull();
    expect(empty.overlap.gsLiveAndGsBuilderFlagged).toBeNull();
  });
});
