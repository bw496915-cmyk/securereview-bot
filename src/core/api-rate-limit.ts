/**
 * Shared, zero-dependency HTTP rate-limit, Retry-After parsing, cooldown gate,
 * and offline env-policy helpers for outbound API callers.
 */

const MIN_RETRY_AFTER_MS = 0;
const MAX_RETRY_AFTER_MS = 3_600_000;

const LIVE_NETWORK_ON_VALUES = new Set(['1', 'true', 'on', 'yes', 'allow']);

/**
 * Parses an HTTP `Retry-After` header value (delta-seconds or RFC 9110 HTTP-date)
 * into milliseconds clamped to `[0, 3_600_000]`. Returns `null` when absent or invalid.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (typeof headerValue !== 'string') return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return null;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(seconds * 1000)));
  }

  // Reject negative numeric strings before Date.parse, since JS Date.parse('-5') parses as a year.
  if (/^-\d+(?:\.\d+)?$/.test(trimmed)) return null;

  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedDateMs)) return null;
  const deltaMs = parsedDateMs - nowMs;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(deltaMs)));
}

/**
 * Typed error raised when an upstream HTTP endpoint responds with status 429.
 */
export class UpstreamRateLimitError extends Error {
  readonly status = 429 as const;
  readonly endpoint: string;
  readonly retryAfterMs: number | null;

  constructor(endpoint: string, retryAfterMs: number | null, message?: string) {
    const retryNote =
      retryAfterMs !== null ? ` (Retry-After: ${Math.ceil(retryAfterMs / 1000)}s)` : '';
    super(message ?? `Rate limited (HTTP 429) on ${endpoint}${retryNote}`);
    this.name = 'UpstreamRateLimitError';
    this.endpoint = endpoint;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface CooldownGateOptions {
  /** Base backoff after a non-429 failure (default 120_000 ms). */
  baseFailureMs?: number;
  /** Minimum cooldown applied on HTTP 429 even if Retry-After is missing or short (default 300_000 ms). */
  minRateLimitMs?: number;
  /** Maximum cooldown cap for both failures and 429s (default 1_800_000 ms). */
  maxCooldownMs?: number;
}

export interface CooldownGateSnapshot {
  readonly coolingDown: boolean;
  readonly remainingMs: number;
  readonly blockedUntilMs: number;
  readonly consecutiveFailures: number;
  readonly lastReason: string | null;
}

export interface CooldownGate {
  isCoolingDown(nowMs?: number): boolean;
  remainingMs(nowMs?: number): number;
  snapshot(nowMs?: number): CooldownGateSnapshot;
  recordSuccess(): void;
  recordRateLimit(retryAfterMs: number | null, reason: string, nowMs?: number): number;
  recordFailure(reason: string, nowMs?: number, minOverrideMs?: number): number;
}

/**
 * Creates a monotonic-clock-free cooldown gate that applies minimum pauses on HTTP 429
 * and exponential backoff on consecutive upstream failures, resetting on success.
 */
export function createCooldownGate(options: CooldownGateOptions = {}): CooldownGate {
  const baseFailureMs = Math.max(0, Math.floor(options.baseFailureMs ?? 120_000));
  const minRateLimitMs = Math.max(0, Math.floor(options.minRateLimitMs ?? 300_000));
  const maxCooldownMs = Math.max(
    minRateLimitMs,
    baseFailureMs,
    Math.floor(options.maxCooldownMs ?? 1_800_000),
  );

  let blockedUntilMs = 0;
  let consecutiveFailures = 0;
  let lastReason: string | null = null;

  const remainingMs = (nowMs: number = Date.now()): number =>
    blockedUntilMs > nowMs ? blockedUntilMs - nowMs : 0;

  return {
    isCoolingDown(nowMs: number = Date.now()): boolean {
      return remainingMs(nowMs) > 0;
    },
    remainingMs,
    snapshot(nowMs: number = Date.now()): CooldownGateSnapshot {
      const rem = remainingMs(nowMs);
      return {
        coolingDown: rem > 0,
        remainingMs: rem,
        blockedUntilMs,
        consecutiveFailures,
        lastReason,
      };
    },
    recordSuccess(): void {
      blockedUntilMs = 0;
      consecutiveFailures = 0;
      lastReason = null;
    },
    recordRateLimit(
      retryAfterMs: number | null,
      reason: string,
      nowMs: number = Date.now(),
    ): number {
      consecutiveFailures += 1;
      lastReason = reason;
      const requested = retryAfterMs !== null && Number.isFinite(retryAfterMs) ? retryAfterMs : 0;
      const cooldownMs = Math.min(maxCooldownMs, Math.max(minRateLimitMs, Math.round(requested)));
      blockedUntilMs = Math.max(blockedUntilMs, nowMs + cooldownMs);
      return blockedUntilMs - nowMs;
    },
    recordFailure(reason: string, nowMs: number = Date.now(), minOverrideMs?: number): number {
      consecutiveFailures += 1;
      lastReason = reason;
      const exponent = Math.min(10, Math.max(0, consecutiveFailures - 1));
      const exponentialMs = baseFailureMs * 2 ** exponent;
      const floorMs =
        minOverrideMs !== undefined && Number.isFinite(minOverrideMs) && minOverrideMs > 0
          ? Math.floor(minOverrideMs)
          : 0;
      const cooldownMs = Math.min(maxCooldownMs, Math.max(floorMs, exponentialMs));
      blockedUntilMs = Math.max(blockedUntilMs, nowMs + cooldownMs);
      return blockedUntilMs - nowMs;
    },
  };
}

/**
 * Extracts HTTP status code and optional `Retry-After` duration from typed errors
 * (`UpstreamRateLimitError`, `McpError`, `TelegramApiError`, etc.) or error messages.
 */
export function extractHttpStatusFromError(err: unknown): {
  status: number | null;
  retryAfterMs: number | null;
} {
  if (err instanceof UpstreamRateLimitError) {
    return { status: err.status, retryAfterMs: err.retryAfterMs };
  }

  let status: number | null = null;
  let retryAfterMs: number | null = null;

  if (typeof err === 'object' && err !== null) {
    const rec = err as Record<string, unknown>;
    if (typeof rec.status === 'number' && Number.isFinite(rec.status)) {
      status = rec.status;
    } else if (typeof rec.code === 'number' && Number.isFinite(rec.code)) {
      status = rec.code;
    } else if (typeof rec.httpStatus === 'number' && Number.isFinite(rec.httpStatus)) {
      status = rec.httpStatus;
    }

    if (typeof rec.retryAfterMs === 'number' && Number.isFinite(rec.retryAfterMs)) {
      retryAfterMs = Math.min(
        MAX_RETRY_AFTER_MS,
        Math.max(MIN_RETRY_AFTER_MS, Math.round(rec.retryAfterMs)),
      );
    } else if (typeof rec.retryAfter === 'number' && Number.isFinite(rec.retryAfter)) {
      retryAfterMs = Math.min(
        MAX_RETRY_AFTER_MS,
        Math.max(MIN_RETRY_AFTER_MS, Math.round(rec.retryAfter * 1000)),
      );
    }
  }

  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (msg) {
    if (status === null) {
      const httpMatch = /\bHTTP\s+(\d{3})\b/i.exec(msg);
      if (httpMatch) status = Number(httpMatch[1]);
    }
    if (retryAfterMs === null) {
      const retryMatch = /Retry-After:\s*([^);\n]+)/i.exec(msg);
      if (retryMatch?.[1]) {
        retryAfterMs = parseRetryAfterMs(retryMatch[1]);
      }
    }
  }

  return { status, retryAfterMs };
}

/**
 * Returns `true` when `AUDIT_TOOLS_LIVE_NETWORK` does not explicitly opt in to
 * live network access (fail-closed by default).
 * Uses a distinct name from `src/tools/live-network-policy.ts`'s `isLiveNetworkAllowed`.
 */
export function isEnvLiveNetworkDisabled(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const raw = env.AUDIT_TOOLS_LIVE_NETWORK?.trim().toLowerCase();
  return !(raw !== undefined && LIVE_NETWORK_ON_VALUES.has(raw));
}

export interface ScheduledRefreshCheck {
  readonly lastSuccessMs: number;
  readonly nowMs: number;
  readonly refreshMs: number;
  readonly coolingDownUntilMs: number | null;
  readonly force?: boolean;
}

/**
 * Pure gate for scheduled refreshes: honors an active cooldown deadline first,
 * then skips duplicate ticks within half the configured refresh interval unless forced.
 */
export function shouldRunScheduledRefresh(options: ScheduledRefreshCheck): boolean {
  if (options.force === true) return true;
  if (options.coolingDownUntilMs !== null && options.nowMs < options.coolingDownUntilMs) {
    return false;
  }
  if (options.lastSuccessMs <= 0 || !Number.isFinite(options.refreshMs) || options.refreshMs <= 0) {
    return true;
  }
  return options.nowMs - options.lastSuccessMs >= Math.floor(options.refreshMs * 0.5);
}

export interface BroadcastPacedOptions<T> {
  /** Injectable sleep function (defaults to `Bun.sleep`). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Inter-message delay in ms when sending to multiple items (default 50ms). */
  readonly paceMs?: number;
  /** Maximum Retry-After pause in seconds on rate limit (default 30s). */
  readonly maxRetryAfterSec?: number;
  /** Returns retry-after seconds when `err` represents a rate limit, else `null`. */
  readonly retryAfterSecOf?: (err: unknown) => number | null;
  readonly onRateLimit?: (waitSec: number, item: T, err: unknown) => void;
  readonly onError?: (err: unknown, item: T) => void;
}

export interface BroadcastPacedResult {
  readonly sent: number;
  readonly failed: number;
  readonly rateLimited: boolean;
  readonly abortedAfterIndex: number | null;
}

function defaultRetryAfterSecOf(err: unknown): number | null {
  const { status, retryAfterMs } = extractHttpStatusFromError(err);
  if (status === 429) {
    return retryAfterMs !== null ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 5;
  }
  return null;
}

/**
 * Sends items sequentially with bounded pacing between messages. On rate limit,
 * waits the bounded `Retry-After` duration once and stops remaining sends.
 */
export async function broadcastPaced<T>(
  items: readonly T[],
  send: (item: T) => Promise<void>,
  options: BroadcastPacedOptions<T> = {},
): Promise<BroadcastPacedResult> {
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const paceMs = Math.max(0, Math.floor(options.paceMs ?? 50));
  const maxRetryAfterSec = Math.max(1, Math.floor(options.maxRetryAfterSec ?? 30));
  const retryAfterSecOf = options.retryAfterSecOf ?? defaultRetryAfterSecOf;

  let sent = 0;
  let failed = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    try {
      await send(item);
      sent += 1;
    } catch (err) {
      failed += 1;
      const rawWaitSec = retryAfterSecOf(err);
      if (rawWaitSec !== null) {
        const waitSec = Math.min(maxRetryAfterSec, Math.max(1, Math.ceil(rawWaitSec)));
        options.onRateLimit?.(waitSec, item, err);
        await sleep(waitSec * 1000);
        return { sent, failed, rateLimited: true, abortedAfterIndex: i };
      }
      options.onError?.(err, item);
    }
    if (items.length > 1 && i < items.length - 1 && paceMs > 0) {
      await sleep(paceMs);
    }
  }

  return { sent, failed, rateLimited: false, abortedAfterIndex: null };
}
