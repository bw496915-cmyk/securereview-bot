import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createCooldownGate, UpstreamRateLimitError } from './api-rate-limit.ts';
import {
  createTrackedCronRegistry,
  type CronJobLedgerEntry,
  msToCron,
  readRuntimeTelemetrySnapshot,
  RUNTIME_TELEMETRY_FILENAME,
  type RuntimeTelemetryFile,
  runtimeTelemetryPath,
  writeRuntimeTelemetrySnapshot,
} from './cron-scheduler.ts';
import { createEmptyTelemetrySnapshot } from './runtime-telemetry.ts';

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cron-telemetry-'));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('msToCron', () => {
  test('clamps invalid, non-positive, and sub-minute intervals to every minute', () => {
    expect(msToCron(Number.NaN)).toBe('* * * * *');
    expect(msToCron(Number.POSITIVE_INFINITY)).toBe('* * * * *');
    expect(msToCron(-1000)).toBe('* * * * *');
    expect(msToCron(0)).toBe('* * * * *');
    expect(msToCron(15_000)).toBe('* * * * *');
    expect(msToCron(60_000)).toBe('* * * * *');
  });

  test('formats minute, hour, and day cadences', () => {
    expect(msToCron(120_000)).toBe('*/2 * * * *');
    expect(msToCron(600_000)).toBe('*/10 * * * *');
    expect(msToCron(3_540_000)).toBe('*/59 * * * *');
    expect(msToCron(3_600_000)).toBe('0 * * * *');
    expect(msToCron(7_200_000)).toBe('0 */2 * * *');
    expect(msToCron(23 * 3_600_000)).toBe('0 */23 * * *');
    expect(msToCron(86_400_000)).toBe('0 0 * * *');
    expect(msToCron(3 * 86_400_000)).toBe('0 0 */3 * *');
    expect(msToCron(60 * 86_400_000)).toBe('0 0 */28 * *');
  });
});

describe('createTrackedCronRegistry', () => {
  test('enforces single-flight overlap skipping and records successes', async () => {
    let tick = 0;
    const updates: CronJobLedgerEntry[][] = [];
    const registry = createTrackedCronRegistry({
      now: () => `2026-01-01T00:00:0${++tick}.000Z`,
      onUpdate: (snap) => updates.push(snap),
    });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const run = registry.register('cron:test', '*/5 * * * *', async () => {
      await gate;
    });

    const first = run();
    await run(); // overlap
    expect(registry.snapshot()[0]?.running).toBe(true);
    expect(registry.snapshot()[0]?.skippedOverlaps).toBe(1);

    release();
    await first;

    const snap = registry.snapshot();
    expect(snap).toHaveLength(1);
    const entry = snap[0]!;
    expect(entry.id).toBe('cron:test');
    expect(entry.cronExpr).toBe('*/5 * * * *');
    expect(entry.running).toBe(false);
    expect(entry.runs).toBe(1);
    expect(entry.skippedOverlaps).toBe(1);
    expect(entry.successes).toBe(1);
    expect(entry.failures).toBe(0);
    expect(entry.consecutiveFailures).toBe(0);
    expect(entry.lastRunAt).toBe('2026-01-01T00:00:01.000Z');
    expect(entry.lastOkAt).toBe('2026-01-01T00:00:02.000Z');
    expect(entry.lastErrorAt).toBeNull();
    expect(entry.lastError).toBeNull();
    expect(entry.lastDurationMs).toBeGreaterThanOrEqual(0);
    expect(updates.length).toBe(2);

    // Defensive snapshot copies
    entry.runs = 999;
    expect(registry.snapshot()[0]?.runs).toBe(1);
  });

  test('tracks failures, truncates errors, fires streak callback, and resets on success', async () => {
    const streaks: CronJobLedgerEntry[] = [];
    const registry = createTrackedCronRegistry({
      failureThreshold: 3,
      onFailureStreak: (entry) => streaks.push(entry),
    });

    const longMsg = 'x'.repeat(300);
    let shouldFail = true;
    const run = registry.register('cron:flaky', '* * * * *', () => {
      if (shouldFail) return Promise.reject(new Error(longMsg));
      return Promise.resolve();
    });

    await run();
    await run();
    expect(streaks).toHaveLength(0);
    await run();
    expect(streaks).toHaveLength(1);
    expect(streaks[0]?.consecutiveFailures).toBe(3);
    expect(streaks[0]?.lastError?.length).toBe(240);

    shouldFail = false;
    await run();
    const afterRecovery = registry.snapshot()[0]!;
    expect(afterRecovery.successes).toBe(1);
    expect(afterRecovery.failures).toBe(3);
    expect(afterRecovery.consecutiveFailures).toBe(0);
    expect(afterRecovery.lastError).toBeNull();
    expect(afterRecovery.lastErrorAt).not.toBeNull();
  });

  test('records coolingDownUntil and cumulative rateLimitedCount across 429, degraded success, and recovery', async () => {
    let currentMs = Date.parse('2026-12-24T12:00:00.000Z');
    const registry = createTrackedCronRegistry({
      now: () => new Date(currentMs).toISOString(),
    });
    const gate = createCooldownGate({
      baseFailureMs: 60_000,
      minRateLimitMs: 300_000,
      maxCooldownMs: 600_000,
    });

    let mode: '429' | 'degraded' | 'ok' = '429';
    const run = registry.register(
      'cron:f402',
      '*/5 * * * *',
      () => {
        if (mode === '429') {
          gate.recordRateLimit(420_000, 'http_429', currentMs);
          return Promise.reject(new UpstreamRateLimitError('/api/live-wagers', 420_000));
        }
        if (mode === 'degraded') {
          gate.recordFailure('transport_unavailable', currentMs, 300_000);
          return Promise.resolve();
        }
        gate.recordSuccess();
        return Promise.resolve();
      },
      { cooldownGate: gate },
    );

    await run();
    let entry = registry.snapshot()[0]!;
    expect(entry.rateLimitedCount).toBe(1);
    expect(entry.coolingDownUntil).toBe(new Date(currentMs + 420_000).toISOString());

    // Degraded task resolves without throwing, yet coolingDownUntil still reflects active gate.
    currentMs += 600_000;
    mode = 'degraded';
    await run();
    entry = registry.snapshot()[0]!;
    expect(entry.rateLimitedCount).toBe(1);
    expect(entry.coolingDownUntil).toBe(new Date(currentMs + 300_000).toISOString());

    // Recovery clears coolingDownUntil while keeping cumulative rateLimitedCount.
    currentMs += 400_000;
    mode = 'ok';
    await run();
    entry = registry.snapshot()[0]!;
    expect(entry.rateLimitedCount).toBe(1);
    expect(entry.coolingDownUntil).toBeNull();
  });

  test('preserves registration order across multiple jobs', () => {
    const registry = createTrackedCronRegistry();
    registry.register('cron:a', '* * * * *', () => Promise.resolve());
    registry.register('cron:b', '*/10 * * * *', () => Promise.resolve());
    registry.register('cron:c', '0 * * * *', () => Promise.resolve());
    expect(registry.snapshot().map((e) => e.id)).toEqual(['cron:a', 'cron:b', 'cron:c']);
  });
});

describe('runtime telemetry persistence', () => {
  test('writes atomically and reads valid schemaVersion 1 snapshots', async () => {
    const dir = await makeTempDir();
    const sample: RuntimeTelemetryFile = {
      schemaVersion: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      pid: process.pid,
      source: 'test',
      diagnostics: createEmptyTelemetrySnapshot(),
      crons: [],
      memory: { rssMb: 12.3, heapUsedMb: 4.5 },
    };

    const writtenPath = await writeRuntimeTelemetrySnapshot(dir, sample);
    expect(writtenPath).toBe(runtimeTelemetryPath(dir));
    expect(await readdir(dir)).toEqual([RUNTIME_TELEMETRY_FILENAME]);
    expect(await readRuntimeTelemetrySnapshot(dir)).toEqual(sample);
  });

  test('returns null for missing, malformed, or wrong-schemaVersion files', async () => {
    const dir = await makeTempDir();
    expect(await readRuntimeTelemetrySnapshot(join(dir, 'missing'))).toBeNull();

    await writeFile(runtimeTelemetryPath(dir), '{not json', 'utf8');
    expect(await readRuntimeTelemetrySnapshot(dir)).toBeNull();

    await writeFile(
      runtimeTelemetryPath(dir),
      JSON.stringify({ schemaVersion: 2, updatedAt: '2026-01-01T00:00:00.000Z' }),
      'utf8',
    );
    expect(await readRuntimeTelemetrySnapshot(dir)).toBeNull();
  });
});
