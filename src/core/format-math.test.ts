import { describe, expect, test } from 'bun:test';

import {
  formatEpochSecIso,
  formatMoney as money,
  formatPct as pct,
  formatSignedMoney,
  median,
} from './format-math.ts';

describe('format-math leaf module', () => {
  test('money formats positive, negative, -0, NaN, Infinity, commas, signed, and decimals', () => {
    expect(money(0)).toBe('$0');
    expect(money(-0)).toBe('$0');
    expect(money(-0.4)).toBe('$0');
    expect(money(0.4, { signed: true })).toBe('$0');
    expect(money(1234.6)).toBe('$1,235');
    expect(money(-1234.6)).toBe('-$1,235');
    expect(money(1234.6, { signed: true })).toBe('+$1,235');
    expect(money(-12.5, { decimals: 2 })).toBe('-$12.50');
    expect(money(12.5, { decimals: 2, signed: true })).toBe('+$12.50');
    expect(money(-0, { decimals: 2 })).toBe('$0.00');
    expect(money(Number.NaN)).toBe('—');
    expect(money(Number.POSITIVE_INFINITY)).toBe('—');
  });

  test('formatSignedMoney delegates to formatMoney signed semantics', () => {
    expect(formatSignedMoney(12)).toBe('+$12');
    expect(formatSignedMoney(-12)).toBe('-$12');
    expect(formatSignedMoney(0)).toBe('$0');
    expect(formatSignedMoney(-0)).toBe('$0');
    expect(formatSignedMoney(Number.NaN)).toBe('—');
  });

  test('formatEpochSecIso converts epoch seconds to UTC ISO strings', () => {
    expect(formatEpochSecIso(0)).toBe('1970-01-01T00:00:00.000Z');
    expect(formatEpochSecIso(1_700_000_000)).toBe('2023-11-14T22:13:20.000Z');
    expect(formatEpochSecIso(null)).toBe('');
    expect(formatEpochSecIso(undefined)).toBe('');
    expect(formatEpochSecIso(Number.NaN)).toBe('');
    expect(formatEpochSecIso(Number.POSITIVE_INFINITY)).toBe('');
  });

  test('pct handles ratio/points, signed, -0, precision, null, and non-finite inputs', () => {
    expect(pct(0)).toBe('0.0%');
    expect(pct(-0)).toBe('0.0%');
    expect(pct(-0.0001)).toBe('0.0%');
    expect(pct(0.125)).toBe('12.5%');
    expect(pct(-0.125)).toBe('-12.5%');
    expect(pct(0.125, { signed: true })).toBe('+12.5%');
    expect(pct(1)).toBe('100.0%');
    expect(pct(12.5, { isRatio: false, decimals: 2 })).toBe('12.50%');
    expect(pct(null)).toBe('—');
    expect(pct(undefined)).toBe('—');
    expect(pct(Number.NaN)).toBe('—');
    expect(pct(Number.NEGATIVE_INFINITY)).toBe('—');
  });

  test('median handles empty, odd, even, unsorted, and never mutates caller array', () => {
    expect(median([])).toBe(0);
    expect(median([42])).toBe(42);
    expect(median([10, 2, 30])).toBe(10);
    expect(median([10, 2, 30, 4])).toBe(7);

    const input = [9, 1, 5, 3];
    const snapshot = [...input];
    expect(median(input)).toBe(4);
    expect(input).toEqual(snapshot);
  });
});
