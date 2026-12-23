import { describe, expect, test } from 'bun:test';

import { profileRowToJson } from './profiling-cli.ts';
import {
  fmtBps,
  fmtPct,
  fmtSec,
  parseProfileNumber,
  PROFILE_STRING_FIELDS,
} from './profiling-format.ts';

describe('profiling formatting and parsing helpers', () => {
  test('formats percentages, bps and seconds with tenths rounding and -0 normalization', () => {
    expect(fmtPct(0.12345)).toBe('12.3%');
    expect(fmtPct(-0.0001)).toBe('0.0%');
    expect(fmtPct(null)).toBe('-');
    expect(fmtPct(Number.NaN)).toBe('-');
    expect(fmtBps(1.25)).toBe('+1.3bps');
    expect(fmtBps(-1.26)).toBe('-1.3bps');
    expect(fmtBps(-0.04)).toBe('0.0bps');
    expect(fmtBps(Number.POSITIVE_INFINITY)).toBe('-');
    expect(fmtSec(1.25)).toBe('1.3s');
    expect(fmtSec(null)).toBe('-');
  });

  test('parseProfileNumber handles blanks, strict errors and profileRowToJson conversion', () => {
    expect(parseProfileNumber(undefined, 'legs')).toBeNull();
    expect(parseProfileNumber('   ', 'legs')).toBeNull();
    expect(parseProfileNumber(' 12.5 ', 'legs')).toBe(12.5);
    expect(parseProfileNumber('N/A', 'legs')).toBeNull();
    expect(() => parseProfileNumber('N/A', 'legs', true)).toThrow(
      'Non-numeric profile metric (legs): "N/A"',
    );
    expect(PROFILE_STRING_FIELDS.has('playerId')).toBe(true);
    expect(PROFILE_STRING_FIELDS.has('legs')).toBe(false);

    expect(
      profileRowToJson({ playerId: 'P1', legs: '5', profit: '', bad: 'N/A', topSport: 'NBA' }),
    ).toEqual({ playerId: 'P1', legs: 5, profit: null, bad: null, topSport: 'NBA' });
  });
});
