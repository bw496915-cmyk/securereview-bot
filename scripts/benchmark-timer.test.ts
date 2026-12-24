import { describe, expect, test } from 'bun:test';

import { elapsedMsSince, startMonotonicTimer } from './benchmark.ts';

describe('benchmark monotonic timer', () => {
  test('uses Bun.nanoseconds deltas inside the exact-integer window', () => {
    const start = startMonotonicTimer(
      () => 1_000_000,
      () => 100n,
    );
    const ms = elapsedMsSince(
      start,
      () => 4_000_000,
      () => {
        throw new Error('hrtime fallback should not run inside safe window');
      },
    );
    expect(ms).toBeCloseTo(3, 10);
  });

  test('falls back to hrtime.bigint when Bun.nanoseconds exceeds MAX_SAFE_INTEGER', () => {
    const start = startMonotonicTimer(
      () => Number.MAX_SAFE_INTEGER - 10,
      () => 100n,
    );
    const ms = elapsedMsSince(
      start,
      () => Number.MAX_SAFE_INTEGER + 10,
      () => 3_000_100n,
    );
    expect(ms).toBeCloseTo(3, 10);
  });

  test('falls back if the elapsed window crosses into unsafe nanoseconds', () => {
    const start = startMonotonicTimer(
      () => Number.MAX_SAFE_INTEGER,
      () => 5_000n,
    );
    expect(
      elapsedMsSince(
        start,
        () => Number.MAX_SAFE_INTEGER,
        () => 999n,
      ),
    ).toBe(0);
    const crossed = elapsedMsSince(
      start,
      () => Number.MAX_SAFE_INTEGER + 2,
      () => 12_000n,
    );
    expect(crossed).toBeCloseTo(0.007, 10);
  });
});
