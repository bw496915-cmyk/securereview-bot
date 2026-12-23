import { describe, expect, test } from 'bun:test';

import {
  buildCodebaseInsightsRuntimeBlock,
  evaluateRuntimeHealth,
  formatCliLatencyBlock,
  formatDurationUs,
  formatTelegramLatencyBlock,
} from './diagnostics-telemetry-format.ts';
import type { TelemetrySnapshot } from './diagnostics-telemetry.ts';

function metric(count: number, p50Us: number, p95Us: number, p99Us: number, maxUs: number) {
  return { count, window: count, maxUs, slowCount: 0, p50Us, p95Us, p99Us };
}

function snapshot(overrides: Partial<TelemetrySnapshot> = {}): TelemetrySnapshot {
  return {
    fetchStatus: { s1xx: 0, s2xx: 10, s3xx: 0, s4xx: 0, s5xx: 0, errors: 0 },
    fetchTtfb: metric(10, 18_400, 42_100, 60_000, 88_000),
    fetchTotal: metric(10, 24_000, 58_300, 80_000, 112_600),
    sqliteQuery: metric(20, 140, 620, 1_100, 2_100),
    ...overrides,
  };
}

describe('diagnostics-telemetry-format', () => {
  test('formats durations across us/ms/s', () => {
    expect(formatDurationUs(0)).toBe('0µs');
    expect(formatDurationUs(140)).toBe('140µs');
    expect(formatDurationUs(18_400)).toBe('18.4ms');
    expect(formatDurationUs(1_250_000)).toBe('1.25s');
  });

  test('evaluates runtime health budgets', () => {
    expect(evaluateRuntimeHealth(snapshot())).toBe('ok');
    const s5xx = snapshot({
      fetchStatus: { s1xx: 0, s2xx: 9, s3xx: 0, s4xx: 0, s5xx: 1, errors: 0 },
    });
    expect(evaluateRuntimeHealth(s5xx)).toBe('warn');
    const errors = snapshot({
      fetchStatus: { s1xx: 0, s2xx: 9, s3xx: 0, s4xx: 0, s5xx: 1, errors: 1 },
    });
    expect(evaluateRuntimeHealth(errors)).toBe('degraded');
  });

  test('builds zero-PII runtime JSON block with numeric percentiles', () => {
    const block = buildCodebaseInsightsRuntimeBlock(snapshot());
    expect(block.status).toBe('ok');
    expect(block.fetch.count).toBe(10);
    expect(block.fetch.totalUs.p95).toBe(58_300);
    expect(block.sqlite.queryUs.p99).toBe(1_100);
    expect(block.fetch.status.s2xx).toBe(10);
    expect(JSON.stringify(block)).not.toContain('SELECT');
  });

  test('formats compact Telegram and plain CLI blocks', () => {
    const tg = formatTelegramLatencyBlock(snapshot());
    expect(tg).toContain('<b>Runtime Latency</b>');
    expect(tg).toContain('<pre>');
    expect(tg).toContain('18.4ms');
    const idle = formatTelegramLatencyBlock({
      ...snapshot(),
      fetchTtfb: metric(0, 0, 0, 0, 0),
    });
    expect(idle).toContain('idle (n=0)');
    const cli = formatCliLatencyBlock(snapshot());
    expect(cli.split('\n')[0]).toBe('Runtime Latency [OK]');
    expect(cli).toContain('http');
    expect(cli).not.toContain('<');
  });
});
