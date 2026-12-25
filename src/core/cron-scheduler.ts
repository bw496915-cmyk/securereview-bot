import { mkdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { type CooldownGate, extractHttpStatusFromError } from './api-rate-limit.ts';
import type { DiagnosticsSnapshot } from './diagnostics-telemetry.ts';

export interface CronJobLedgerEntry {
  id: string;
  cronExpr: string;
  running: boolean;
  runs: number;
  skippedOverlaps: number;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  lastRunAt: string | null;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastDurationMs: number | null;
  lastError: string | null;
  /** ISO timestamp until which scheduled runs are paused, or `null` when active. */
  coolingDownUntil: string | null;
  /** Cumulative process-lifetime count of HTTP 429 rate-limit hits (persists across recoveries; resets on restart). */
  rateLimitedCount: number;
}

export interface RuntimeTelemetryFile {
  schemaVersion: 1;
  updatedAt: string;
  pid: number;
  source: string;
  diagnostics: DiagnosticsSnapshot;
  crons: CronJobLedgerEntry[];
  memory: { rssMb: number; heapUsedMb: number };
}

export interface TrackedCronRegistryOptions {
  /** Consecutive failures before invoking `onFailureStreak` (default 3). */
  failureThreshold?: number;
  onUpdate?: (snapshot: CronJobLedgerEntry[]) => void;
  onFailureStreak?: (entry: CronJobLedgerEntry) => void;
  now?: () => string;
}

export interface RegisterCronOptions {
  /** Optional cooldown gate whose active `blockedUntilMs` mirrors into `coolingDownUntil`. */
  cooldownGate?: CooldownGate;
}

export interface TrackedCronRegistry {
  register(
    id: string,
    cronExpr: string,
    task: () => Promise<void>,
    registerOptions?: RegisterCronOptions,
  ): () => Promise<void>;
  snapshot(): CronJobLedgerEntry[];
}

export const RUNTIME_TELEMETRY_FILENAME = '.runtime-telemetry.json';

function roundMs(ms: number): number {
  return Math.round(ms * 10) / 10;
}

/** Converts a millisecond polling interval to a bounded 5-field cron expression. */
export function msToCron(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 60_000) return '* * * * *';
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) {
    return mins === 1 ? '* * * * *' : `*/${mins} * * * *`;
  }
  if (mins < 1440) {
    const hours = Math.max(1, Math.min(23, Math.round(mins / 60)));
    return hours === 1 ? '0 * * * *' : `0 */${hours} * * *`;
  }
  const days = Math.max(1, Math.min(28, Math.round(mins / 1440)));
  return days === 1 ? '0 0 * * *' : `0 0 */${days} * *`;
}

export function createTrackedCronRegistry(
  options: TrackedCronRegistryOptions = {},
): TrackedCronRegistry {
  const failureThreshold = Math.max(1, Math.trunc(options.failureThreshold ?? 3));
  const now = options.now ?? (() => new Date().toISOString());
  const entries = new Map<string, CronJobLedgerEntry>();

  const snapshot = (): CronJobLedgerEntry[] => {
    const out: CronJobLedgerEntry[] = [];
    for (const entry of entries.values()) {
      out.push({ ...entry });
    }
    return out;
  };

  const nowMsFromClock = (): number => {
    const parsed = Date.parse(now());
    return Number.isFinite(parsed) ? parsed : Date.now();
  };

  const register = (
    id: string,
    cronExpr: string,
    task: () => Promise<void>,
    registerOptions?: RegisterCronOptions,
  ) => {
    const cooldownGate = registerOptions?.cooldownGate;
    const entry: CronJobLedgerEntry = {
      id,
      cronExpr,
      running: false,
      runs: 0,
      skippedOverlaps: 0,
      successes: 0,
      failures: 0,
      consecutiveFailures: 0,
      lastRunAt: null,
      lastOkAt: null,
      lastErrorAt: null,
      lastDurationMs: null,
      lastError: null,
      coolingDownUntil: null,
      rateLimitedCount: 0,
    };
    entries.set(id, entry);

    const syncCooldown = (nowMs: number, fallbackCooldownMs: number | null): void => {
      if (cooldownGate) {
        const snap = cooldownGate.snapshot(nowMs);
        entry.coolingDownUntil = snap.coolingDown
          ? new Date(snap.blockedUntilMs).toISOString()
          : null;
        return;
      }
      if (fallbackCooldownMs !== null) {
        entry.coolingDownUntil = new Date(nowMs + fallbackCooldownMs).toISOString();
      }
    };

    return async (): Promise<void> => {
      if (entry.running) {
        entry.skippedOverlaps += 1;
        options.onUpdate?.(snapshot());
        return;
      }
      entry.running = true;
      entry.runs += 1;
      entry.lastRunAt = now();
      const t0 = performance.now();
      try {
        await task();
        entry.successes += 1;
        entry.consecutiveFailures = 0;
        entry.lastOkAt = now();
        entry.lastError = null;
        const doneMs = nowMsFromClock();
        if (cooldownGate) {
          syncCooldown(doneMs, null);
        } else {
          entry.coolingDownUntil = null;
        }
      } catch (err) {
        entry.failures += 1;
        entry.consecutiveFailures += 1;
        const errIso = now();
        const parsedErrMs = Date.parse(errIso);
        const errMs = Number.isFinite(parsedErrMs) ? parsedErrMs : Date.now();
        entry.lastErrorAt = errIso;
        entry.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 240);
        const { status, retryAfterMs } = extractHttpStatusFromError(err);
        if (status === 429) {
          entry.rateLimitedCount += 1;
        }
        syncCooldown(errMs, status === 429 ? (retryAfterMs ?? 300_000) : null);
        if (entry.consecutiveFailures >= failureThreshold) {
          options.onFailureStreak?.({ ...entry });
        }
      } finally {
        entry.running = false;
        entry.lastDurationMs = roundMs(performance.now() - t0);
        options.onUpdate?.(snapshot());
      }
    };
  };

  return { register, snapshot };
}

export function runtimeTelemetryPath(outDir: string): string {
  return join(outDir, RUNTIME_TELEMETRY_FILENAME);
}

export async function writeRuntimeTelemetrySnapshot(
  outDir: string,
  snapshot: RuntimeTelemetryFile,
): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const target = runtimeTelemetryPath(outDir);
  const tmp = join(
    outDir,
    `${RUNTIME_TELEMETRY_FILENAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  const payload = JSON.stringify(snapshot, null, 2) + '\n';
  try {
    await Bun.write(tmp, payload);
    await rename(tmp, target);
    return target;
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function readRuntimeTelemetrySnapshot(
  outDir: string,
): Promise<RuntimeTelemetryFile | null> {
  try {
    const file = Bun.file(runtimeTelemetryPath(outDir));
    if (!(await file.exists())) return null;
    const parsed = (await file.json()) as Partial<RuntimeTelemetryFile> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.updatedAt !== 'string' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.source !== 'string' ||
      !parsed.diagnostics ||
      typeof parsed.diagnostics !== 'object' ||
      !Array.isArray(parsed.crons) ||
      !parsed.memory ||
      typeof parsed.memory !== 'object'
    ) {
      return null;
    }
    return parsed as RuntimeTelemetryFile;
  } catch {
    return null;
  }
}
