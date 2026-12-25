import { TelegramApiError } from './telegram-transport.ts';

export interface PollBackoffResult {
  delayMs: number;
  reason: 'rate_limit' | 'backoff';
}

const BASE_BACKOFF_MS = 3_000;
const MAX_BACKOFF_MS = 60_000;
const DEFAULT_RATE_LIMIT_SEC = 30;
const MIN_RATE_LIMIT_MS = 1_000;
const MAX_RATE_LIMIT_MS = 300_000;

/**
 * Computes the next retry delay after a Telegram `getUpdates` failure.
 * - Honors `TelegramApiError` 429 / `retryAfter` (default 30s, clamped [1s, 300s]).
 * - Otherwise applies exponential backoff: 3s -> 6s -> 12s -> 24s -> 48s -> 60s.
 */
export function computePollErrorBackoffMs(
  err: unknown,
  consecutiveErrors: number,
): PollBackoffResult {
  if (err instanceof TelegramApiError && (err.code === 429 || err.retryAfter !== undefined)) {
    const waitSec = err.retryAfter ?? DEFAULT_RATE_LIMIT_SEC;
    const delayMs = Math.max(MIN_RATE_LIMIT_MS, Math.min(MAX_RATE_LIMIT_MS, waitSec * 1_000));
    return { delayMs, reason: 'rate_limit' };
  }
  const exp = Math.max(0, Math.min(5, Math.floor(consecutiveErrors) - 1));
  return {
    delayMs: Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** exp),
    reason: 'backoff',
  };
}

/**
 * Sleeps for `delayMs` unless `signal` aborts first.
 * Resolves `true` after completing the full delay, or `false` if aborted.
 */
export function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (delayMs <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, delayMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
