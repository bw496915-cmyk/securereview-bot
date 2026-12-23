import { describe, expect, test } from 'bun:test';

import {
  normalizeFixedOddsParlay,
  parseIntStrict,
  resolveFixedOddsLeagueRule,
} from './fixed-odds-parlays.ts';

describe('fixedOddsParlays normalizer (sport-scoped merge key + precedence)', () => {
  test('fixedOddsParlays normalizes -1 and "-1" wildcard sentinels consistently', () => {
    const a = normalizeFixedOddsParlay({
      fixedParlayId: 1,
      name: 'Wildcard num',
      enabled: true,
      type: 'teaser',
      leagues: [{ sportId: -1, leagueId: -1, periodId: -1, marketId: -1 }],
    });
    const b = normalizeFixedOddsParlay({
      fixedParlayId: '1',
      name: 'Wildcard str',
      enabled: true,
      type: 'teaser',
      leagues: [{ sportId: '-1', leagueId: '-1', periodId: '-1', marketId: '-1' }],
    });

    expect(a?.leagues).toHaveLength(1);
    expect(b?.leagues).toHaveLength(1);
    expect(a?.leagues[0]?.key).toBe('-1|-1|-1|');
    expect(b?.leagues[0]?.key).toBe(a?.leagues[0]?.key);
    expect(a?.leagues[0]?.marketIds).toEqual({ wildcard: true, ids: [] });
    expect(b?.leagues[0]?.marketIds).toEqual({ wildcard: true, ids: [] });
  });

  test('fixedOddsParlays normalizes null leagueId and null sportId to a single wildcard bucket', () => {
    const parsed = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [
        { sportId: null, leagueId: null, periodId: -1, marketId: 12 },
        { sportId: undefined, leagueId: undefined, periodId: '-1', marketId: 40 },
      ],
    });

    expect(parsed?.droppedRows).toBe(0);
    expect(parsed?.leagues).toHaveLength(1);
    expect(parsed?.leagues[0]?.key).toBe('-1|-1|-1|');
    expect(parsed?.leagues[0]?.marketIds).toEqual({ wildcard: false, ids: [12, 40] });
  });

  test('fixedOddsParlays null leagueId with non-null sportId maps to sport-scoped tier, not global', () => {
    const parsed = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [{ sportId: 3, leagueId: null, periodId: -1, marketId: -1 }],
    });

    expect(parsed?.leagues[0]?.key).toBe('3|-1|-1|');
    const matchSport3 = resolveFixedOddsLeagueRule(parsed!.leagues, {
      sportId: 3,
      leagueId: 99,
      periodId: 0,
      marketId: 1,
    });
    const matchSport7 = resolveFixedOddsLeagueRule(parsed!.leagues, {
      sportId: 7,
      leagueId: 99,
      periodId: 0,
      marketId: 1,
    });

    expect(matchSport3?.tier).toBe(4);
    expect(matchSport7).toBeNull();
  });

  test('fixedOddsParlays keeps sport-scoped leagueId=-1 entries separate by sportId', () => {
    // Diverges intentionally from upstream hun() which omits sportId from the merge key.
    const parsed = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [
        { sportId: 1, leagueId: -1, periodId: 0, points: 6, marketId: 10 },
        { sportId: 2, leagueId: -1, periodId: 0, points: 6, marketId: 20 },
      ],
    });

    expect(parsed?.leagues).toHaveLength(2);
    expect(parsed?.leaguesByKey.get('1|-1|0|6')?.marketIds.ids).toEqual([10]);
    expect(parsed?.leaguesByKey.get('2|-1|0|6')?.marketIds.ids).toEqual([20]);
  });

  test('fixedOddsParlays preserves concrete marketIds alongside wildcard: true when -1 merges', () => {
    const parsed = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [
        { sportId: 1, leagueId: 42, periodId: 0, marketId: [12, 40] },
        { sportId: 1, leagueId: 42, periodId: 0, marketId: -1 },
      ],
    });

    expect(parsed?.leagues).toHaveLength(1);
    expect(parsed?.leagues[0]?.marketIds).toEqual({ wildcard: true, ids: [12, 40] });
  });

  test('fixedOddsParlays expands scalar and array marketId and lets -1 win over concrete ids', () => {
    const parsed = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [
        { sportId: 1, leagueId: 42, periodId: 0, marketId: '12' },
        { sportId: 1, leagueId: 42, periodId: 0, marketId: [40, -1] },
      ],
    });

    expect(parsed?.leagues).toHaveLength(1);
    expect(parsed?.leagues[0]?.marketIds.wildcard).toBe(true);
    expect(parsed?.leagues[0]?.marketIds.ids).toEqual([12, 40]);

    const matchUnlistedMarket = resolveFixedOddsLeagueRule(parsed!.leagues, {
      sportId: 1,
      leagueId: 42,
      periodId: 0,
      marketId: 999,
    });
    expect(matchUnlistedMarket?.tier).toBe(2);
  });

  test('fixedOddsParlays concrete leagueId wins over wildcard for same periodId and points regardless of order', () => {
    const wildcardFirst = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [
        { sportId: -1, leagueId: -1, periodId: 0, points: 6, marketId: -1 },
        { sportId: 1, leagueId: -1, periodId: 0, points: 6, marketId: -1 },
        { sportId: 1, leagueId: 42, periodId: -1, points: 6, marketId: -1 },
        { sportId: 1, leagueId: 42, periodId: 0, points: 6, marketId: -1 },
        { sportId: 1, leagueId: 42, periodId: 0, points: 6, marketId: 12 },
      ],
    });
    const concreteFirst = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [...wildcardFirst!.leagues].reverse().map((r) => ({
        sportId: r.sportId,
        leagueId: r.leagueId,
        periodId: r.periodId,
        points: r.points,
        marketId: r.marketIds.wildcard ? [...r.marketIds.ids, -1] : [...r.marketIds.ids],
      })),
    });

    const query = { sportId: 1, leagueId: 42, periodId: 0, marketId: 12, points: 6 };
    const m1 = resolveFixedOddsLeagueRule(wildcardFirst!.leagues, query);
    const m2 = resolveFixedOddsLeagueRule(concreteFirst!.leagues, query);
    expect(m1?.tier).toBe(1);
    expect(m2?.tier).toBe(1);
    expect(m1?.rule.key).toBe('1|42|0|6');
    expect(m2?.rule.key).toBe('1|42|0|6');
  });

  test('fixedOddsParlays resolves global wildcard (-1, -1) only when no sport- or league-scoped match exists', () => {
    const parsed = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [
        { sportId: -1, leagueId: -1, periodId: -1, marketId: -1 },
        { sportId: 1, leagueId: -1, periodId: -1, marketId: -1 },
      ],
    });

    const sportScoped = resolveFixedOddsLeagueRule(parsed!.leagues, {
      sportId: 1,
      leagueId: 50,
      periodId: 0,
      marketId: 12,
    });
    const fallbackGlobal = resolveFixedOddsLeagueRule(parsed!.leagues, {
      sportId: 9,
      leagueId: 50,
      periodId: 0,
      marketId: 12,
    });

    expect(sportScoped?.tier).toBe(4);
    expect(fallbackGlobal?.tier).toBe(5);
    expect(fallbackGlobal?.rule.key).toBe('-1|-1|-1|');
  });

  test('fixedOddsParlays treats points: 0 as concrete, not wildcard', () => {
    const parsed = normalizeFixedOddsParlay({
      type: 'teaser',
      leagues: [
        { sportId: 1, leagueId: 42, periodId: 0, points: 0, marketId: 12 },
        { sportId: 1, leagueId: 42, periodId: 0, points: null, marketId: 40 },
      ],
    });

    expect(parsed?.leagues).toHaveLength(2);
    expect(parsed?.leaguesByKey.has('1|42|0|0')).toBe(true);
    expect(parsed?.leaguesByKey.has('1|42|0|')).toBe(true);

    const zeroMatch = resolveFixedOddsLeagueRule(parsed!.leagues, {
      sportId: 1,
      leagueId: 42,
      periodId: 0,
      marketId: 12,
      points: 0,
    });
    const nullMatch = resolveFixedOddsLeagueRule(parsed!.leagues, {
      sportId: 1,
      leagueId: 42,
      periodId: 0,
      marketId: 40,
      points: null,
    });
    expect(zeroMatch?.rule.points).toBe(0);
    expect(nullMatch?.rule.points).toBeNull();
  });

  test('fixedOddsParlays rejects non-integer leagueId strings like "12abc" and "12.5"', () => {
    expect(parseIntStrict('12abc')).toBeNull();
    expect(parseIntStrict('12.5')).toBeNull();
    expect(parseIntStrict(12.5)).toBeNull();
    expect(parseIntStrict('')).toBeNull();
    expect(parseIntStrict(Number.NaN)).toBeNull();
    expect(parseIntStrict('-1')).toBe(-1);
    expect(parseIntStrict(42)).toBe(42);
  });

  test('fixedOddsParlays droppedRows increments for each rejected entry and does not affect valid rows', () => {
    const parsed = normalizeFixedOddsParlay({
      type: 'parlay',
      legs: [
        { count: 2, price: 2.6 },
        { count: '2.5', price: 3.1 },
      ],
      leagues: [
        { sportId: 1, leagueId: '12abc', periodId: 0, marketId: 1 },
        { sportId: 1, leagueId: '12.5', periodId: 0, marketId: 1 },
        { sportId: 1, leagueId: 42, periodId: 0, marketId: '12,40' },
        { sportId: 1, leagueId: 42, periodId: 0, marketId: 12 },
      ],
    });

    expect(parsed?.droppedRows).toBe(4);
    expect(parsed?.legs).toEqual([{ count: 2, price: 2.6 }]);
    expect(parsed?.leagues).toHaveLength(1);
    expect(parsed?.leagues[0]?.key).toBe('1|42|0|');
  });

  test('fixedOddsParlays isolates points mismatch, dedupes groups, and scopes onPush to teasers', () => {
    const teaser = normalizeFixedOddsParlay({
      type: 'teaser',
      onPush: 'tie',
      blockedGroups: [9, '3', 9, 'bad'],
      allowedGroups: ['5', 2, 5],
      leagues: [{ sportId: 1, leagueId: 42, periodId: 0, points: 6, marketId: 12 }],
    });
    const parlay = normalizeFixedOddsParlay({
      type: 'parlay',
      onPush: 'tie',
      leagues: [],
    });

    expect(teaser?.onPush).toBe('tie');
    expect(teaser?.blockedGroups).toEqual([3, 9]);
    expect(teaser?.allowedGroups).toEqual([2, 5]);
    expect(parlay?.onPush).toBeNull();
    expect(
      resolveFixedOddsLeagueRule(teaser!.leagues, {
        sportId: 1,
        leagueId: 42,
        periodId: 0,
        marketId: 12,
        points: 7,
      }),
    ).toBeNull();
  });
});
