import { describe, expect, test } from 'bun:test';

import { computePollErrorBackoffMs, sleepWithAbort } from './poll-backoff.ts';
import { TelegramApiError } from './telegram-transport.ts';

describe('computePollErrorBackoffMs', () => {
  test('applies exponential backoff from 3s up to 60s cap for normal errors', () => {
    const err = new Error('network reset');
    const delays = [1, 2, 3, 4, 5, 6].map((n) => computePollErrorBackoffMs(err, n));
    expect(delays).toEqual([
      { delayMs: 3_000, reason: 'backoff' },
      { delayMs: 6_000, reason: 'backoff' },
      { delayMs: 12_000, reason: 'backoff' },
      { delayMs: 24_000, reason: 'backoff' },
      { delayMs: 48_000, reason: 'backoff' },
      { delayMs: 60_000, reason: 'backoff' },
    ]);
  });

  test('honors TelegramApiError 429 retryAfter with default 30s and [1s, 300s] clamping', () => {
    expect(
      computePollErrorBackoffMs(new TelegramApiError('getUpdates', 'too many', 429, 45), 1),
    ).toEqual({
      delayMs: 45_000,
      reason: 'rate_limit',
    });
    expect(
      computePollErrorBackoffMs(new TelegramApiError('getUpdates', 'too many', 429), 1),
    ).toEqual({
      delayMs: 30_000,
      reason: 'rate_limit',
    });
    expect(
      computePollErrorBackoffMs(new TelegramApiError('getUpdates', 'too many', 429, 999), 1),
    ).toEqual({
      delayMs: 300_000,
      reason: 'rate_limit',
    });
    expect(
      computePollErrorBackoffMs(new TelegramApiError('getUpdates', 'too many', 429, 0), 1),
    ).toEqual({
      delayMs: 1_000,
      reason: 'rate_limit',
    });
  });

  test('sleepWithAbort resolves true normally and false immediately when aborted', async () => {
    expect(await sleepWithAbort(10)).toBe(true);

    const already = new AbortController();
    already.abort();
    expect(await sleepWithAbort(10_000, already.signal)).toBe(false);

    const start = Date.now();
    const completed = await sleepWithAbort(5_000, AbortSignal.timeout(15));
    expect(completed).toBe(false);
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});
