import { describe, expect, test } from 'bun:test';

import {
  createCooldownGate,
  extractHttpStatusFromError,
  isEnvLiveNetworkDisabled,
  parseRetryAfterMs,
  UpstreamRateLimitError,
} from './api-rate-limit.ts';

describe('api-rate-limit helpers', () => {
  test('parseRetryAfterMs handles delta-seconds, HTTP-date, clamping, and invalid input', () => {
    const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
    expect(parseRetryAfterMs(null, nowMs)).toBeNull();
    expect(parseRetryAfterMs('', nowMs)).toBeNull();
    expect(parseRetryAfterMs('   ', nowMs)).toBeNull();
    expect(parseRetryAfterMs('not-a-date', nowMs)).toBeNull();
    expect(parseRetryAfterMs('-5', nowMs)).toBeNull();

    expect(parseRetryAfterMs('0', nowMs)).toBe(0);
    expect(parseRetryAfterMs('12', nowMs)).toBe(12_000);
    expect(parseRetryAfterMs('1.5', nowMs)).toBe(1_500);
    expect(parseRetryAfterMs('99999', nowMs)).toBe(3_600_000);

    expect(parseRetryAfterMs('Thu, 24 Dec 2026 12:01:30 GMT', nowMs)).toBe(90_000);
    expect(parseRetryAfterMs('Thu, 24 Dec 2026 11:59:00 GMT', nowMs)).toBe(0);
    expect(parseRetryAfterMs('Thu, 24 Dec 2026 15:00:00 GMT', nowMs)).toBe(3_600_000);
  });

  test('UpstreamRateLimitError records status 429, endpoint, and retryAfterMs', () => {
    const err = new UpstreamRateLimitError('/api/live-wagers', 45_000);
    expect(err.name).toBe('UpstreamRateLimitError');
    expect(err.status).toBe(429);
    expect(err.endpoint).toBe('/api/live-wagers');
    expect(err.retryAfterMs).toBe(45_000);
    expect(err.message).toContain('HTTP 429');
    expect(err.message).toContain('Retry-After: 45s');

    const custom = new UpstreamRateLimitError('/x', null, 'custom limit msg');
    expect(custom.message).toBe('custom limit msg');
    expect(custom.retryAfterMs).toBeNull();
  });

  test('createCooldownGate enforces rate-limit floor, honors Retry-After, backs off failures, caps, and resets', () => {
    const gate = createCooldownGate({
      baseFailureMs: 60_000,
      minRateLimitMs: 300_000,
      maxCooldownMs: 600_000,
    });
    const t0 = 1_000_000;
    expect(gate.isCoolingDown(t0)).toBe(false);
    expect(gate.remainingMs(t0)).toBe(0);

    // Rate limit without Retry-After uses minRateLimitMs floor.
    expect(gate.recordRateLimit(null, 'http_429', t0)).toBe(300_000);
    expect(gate.isCoolingDown(t0 + 299_999)).toBe(true);
    expect(gate.isCoolingDown(t0 + 300_000)).toBe(false);
    expect(gate.snapshot(t0).consecutiveFailures).toBe(1);
    expect(gate.snapshot(t0).lastReason).toBe('http_429');

    // Longer Retry-After is honored up to maxCooldownMs.
    expect(gate.recordRateLimit(450_000, 'retry_after', t0)).toBe(450_000);
    expect(gate.recordRateLimit(9_000_000, 'capped', t0)).toBe(600_000);

    // Reset clears everything.
    gate.recordSuccess();
    expect(gate.snapshot(t0)).toEqual({
      coolingDown: false,
      remainingMs: 0,
      blockedUntilMs: 0,
      consecutiveFailures: 0,
      lastReason: null,
    });

    // Consecutive failures use exponential backoff with cap and optional min override.
    expect(gate.recordFailure('f1', t0)).toBe(60_000);
    expect(gate.recordFailure('f2', t0)).toBe(120_000);
    expect(gate.recordFailure('f3', t0)).toBe(240_000);
    expect(gate.recordFailure('f4', t0)).toBe(480_000);
    expect(gate.recordFailure('f5', t0)).toBe(600_000);

    gate.recordSuccess();
    expect(gate.recordFailure('degraded', t0, 300_000)).toBe(300_000);
  });

  test('extractHttpStatusFromError inspects typed errors, status objects, and message fallbacks', () => {
    expect(extractHttpStatusFromError(new UpstreamRateLimitError('/a', 12_000))).toEqual({
      status: 429,
      retryAfterMs: 12_000,
    });
    expect(extractHttpStatusFromError({ status: 503, retryAfterMs: 5_000 })).toEqual({
      status: 503,
      retryAfterMs: 5_000,
    });
    expect(extractHttpStatusFromError({ code: 429, retryAfter: 7 })).toEqual({
      status: 429,
      retryAfterMs: 7_000,
    });
    expect(
      extractHttpStatusFromError(new Error('MCP foo rate limited (HTTP 429) (Retry-After: 30)')),
    ).toEqual({
      status: 429,
      retryAfterMs: 30_000,
    });
    expect(extractHttpStatusFromError('unexpected failure')).toEqual({
      status: null,
      retryAfterMs: null,
    });
  });

  test('isEnvLiveNetworkDisabled recognizes explicit off values only', () => {
    expect(isEnvLiveNetworkDisabled({})).toBe(false);
    expect(isEnvLiveNetworkDisabled({ AUDIT_TOOLS_LIVE_NETWORK: 'on' })).toBe(false);
    expect(isEnvLiveNetworkDisabled({ AUDIT_TOOLS_LIVE_NETWORK: '1' })).toBe(false);
    for (const value of ['0', 'false', 'FALSE', ' off ', 'no', 'deny']) {
      expect(isEnvLiveNetworkDisabled({ AUDIT_TOOLS_LIVE_NETWORK: value })).toBe(true);
    }
  });
});
