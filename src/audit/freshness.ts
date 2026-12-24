import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface ArtifactFreshness {
  file: string;
  present: boolean;
  updatedAt: string | null;
  mtimeMs: number | null;
  ageSec: number | null;
  skewVsBatchSec: number | null;
}

export interface SnapshotFreshness {
  /** Difference between newest and oldest tracked artifact timestamps (seconds). */
  maxSkewSec: number;
  /** True when run_summary.json exists and all present tracked artifacts are within thresholdSec. */
  coherent: boolean;
  thresholdSec: number;
  batchUpdatedAt: string | null;
  batchAgeSec: number | null;
  artifacts: ArtifactFreshness[];
}

export const TRACKED_REPORT_FILES = [
  'run_summary.json',
  'player_scores.csv',
  'fantasy402_summary.json',
  'customer-audit-summary.json',
] as const;

const LEGACY_REPORT_FILE_ALIASES: Readonly<Record<string, string>> = {
  'customer-audit-summary.json': 'customer_audit_summary.json',
};

export function computeSnapshotFreshness(
  outDir: string,
  options: { nowMs?: number; thresholdSec?: number } = {},
): SnapshotFreshness {
  const nowMs = options.nowMs ?? Date.now();
  const thresholdSec = options.thresholdSec ?? 1800;
  const raw = TRACKED_REPORT_FILES.map((file) => {
    if (!outDir) return { file, mtimeMs: null as number | null };
    const canonical = join(outDir, file);
    const legacy = LEGACY_REPORT_FILE_ALIASES[file];
    const full = !existsSync(canonical) && legacy ? join(outDir, legacy) : canonical;
    if (!existsSync(full)) return { file, mtimeMs: null as number | null };
    try {
      return { file, mtimeMs: statSync(full).mtimeMs };
    } catch {
      return { file, mtimeMs: null as number | null };
    }
  });
  const batchMtime = raw.find((r) => r.file === 'run_summary.json')?.mtimeMs ?? null;
  const presentTimes = raw.map((r) => r.mtimeMs).filter((t): t is number => t !== null);
  const maxSkewSec =
    presentTimes.length >= 2
      ? Math.round((Math.max(...presentTimes) - Math.min(...presentTimes)) / 1000)
      : 0;

  const artifacts: ArtifactFreshness[] = raw.map(({ file, mtimeMs }) => ({
    file,
    present: mtimeMs !== null,
    updatedAt: mtimeMs !== null ? new Date(mtimeMs).toISOString() : null,
    mtimeMs,
    ageSec: mtimeMs !== null ? Math.max(0, Math.round((nowMs - mtimeMs) / 1000)) : null,
    skewVsBatchSec:
      mtimeMs !== null && batchMtime !== null ? Math.round((mtimeMs - batchMtime) / 1000) : null,
  }));

  const batchAgeSec =
    batchMtime !== null ? Math.max(0, Math.round((nowMs - batchMtime) / 1000)) : null;
  return {
    maxSkewSec,
    coherent:
      batchMtime !== null &&
      maxSkewSec <= thresholdSec &&
      batchAgeSec !== null &&
      batchAgeSec <= thresholdSec,
    thresholdSec,
    batchUpdatedAt: batchMtime !== null ? new Date(batchMtime).toISOString() : null,
    batchAgeSec,
    artifacts,
  };
}

export interface DomainSnapshotSkewInput {
  domain: string;
  capturedAt?: string | number | null;
  source?: string;
}

export type DomainSnapshotSkewSource =
  readonly DomainSnapshotSkewInput[] | Readonly<Record<string, string | number | null | undefined>>;

export interface DomainSnapshotSkewRow {
  domain: string;
  source: string;
  capturedAt: string | null;
  capturedAtMs: number | null;
  ageSec: number | null;
  skewVsNewestSec: number | null;
  skewVsOldestSec: number | null;
  stale: boolean;
}

export interface DomainSnapshotSkewReport {
  domains: DomainSnapshotSkewRow[];
  expectedDomains: string[];
  missingDomains: string[];
  invalidDomains: string[];
  staleDomains: string[];
  newestAt: string | null;
  oldestAt: string | null;
  maxSkewSec: number;
  thresholdSec: number;
  staleAfterSec: number;
  skewed: boolean;
  coherent: boolean;
}

function snapshotTimestampMs(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  const text = value.trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const n = Number(text);
    if (!Number.isFinite(n)) return null;
    return n < 1_000_000_000_000 ? n * 1000 : n;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Detects timestamp skew across per-domain snapshots (gsLive, gsBuilder/PPM,
 * Fantasy402, etc.). A domain absent from the input and expectedDomains is
 * reported as missing; an unparseable timestamp is reported as invalid.
 */
export function detectPerDomainSnapshotSkew(
  snapshots: DomainSnapshotSkewSource,
  options: {
    nowMs?: number;
    thresholdSec?: number;
    staleAfterSec?: number;
    expectedDomains?: readonly string[];
  } = {},
): DomainSnapshotSkewReport {
  const nowMs = options.nowMs ?? Date.now();
  const thresholdSec = options.thresholdSec ?? 1800;
  const staleAfterSec = options.staleAfterSec ?? thresholdSec;

  const inputEntries: DomainSnapshotSkewInput[] = Array.isArray(snapshots)
    ? [...(snapshots as readonly DomainSnapshotSkewInput[])]
    : Object.entries(snapshots as Readonly<Record<string, string | number | null | undefined>>).map(
        ([domain, capturedAt]) => ({ domain, capturedAt }),
      );

  const byDomain = new Map<string, DomainSnapshotSkewInput>();
  for (const entry of inputEntries) {
    const domain = String(entry.domain ?? '')
      .trim()
      .toLowerCase();
    if (!domain) continue;
    byDomain.set(domain, { ...entry, domain });
  }

  const expectedDomains = [
    ...new Set(
      (options.expectedDomains ?? [...byDomain.keys()]).map((d) => d.trim().toLowerCase()),
    ),
  ].filter(Boolean);

  const raw = [...byDomain.values()].map((entry) => {
    const ms = snapshotTimestampMs(entry.capturedAt);
    return {
      domain: entry.domain,
      source: entry.source ?? '',
      capturedAtMs: ms,
      capturedAt: ms !== null ? new Date(ms).toISOString() : null,
    };
  });

  const validTimes = raw.map((row) => row.capturedAtMs).filter((ms): ms is number => ms !== null);
  const newestMs = validTimes.length > 0 ? Math.max(...validTimes) : null;
  const oldestMs = validTimes.length > 0 ? Math.min(...validTimes) : null;
  const maxSkewSec =
    validTimes.length >= 2 && newestMs !== null && oldestMs !== null
      ? Math.round((newestMs - oldestMs) / 1000)
      : 0;

  const domains: DomainSnapshotSkewRow[] = raw.map((row) => {
    const ageSec =
      row.capturedAtMs !== null ? Math.max(0, Math.round((nowMs - row.capturedAtMs) / 1000)) : null;
    return {
      ...row,
      ageSec,
      skewVsNewestSec:
        row.capturedAtMs !== null && newestMs !== null
          ? Math.round((row.capturedAtMs - newestMs) / 1000)
          : null,
      skewVsOldestSec:
        row.capturedAtMs !== null && oldestMs !== null
          ? Math.round((row.capturedAtMs - oldestMs) / 1000)
          : null,
      stale: ageSec !== null && ageSec > staleAfterSec,
    };
  });

  const missingDomains = expectedDomains.filter((domain) => !byDomain.has(domain));
  const invalidDomains = domains
    .filter((row) => row.capturedAtMs === null)
    .map((row) => row.domain);
  const staleDomains = domains.filter((row) => row.stale).map((row) => row.domain);
  const skewed =
    maxSkewSec > thresholdSec || missingDomains.length > 0 || invalidDomains.length > 0;

  return {
    domains,
    expectedDomains,
    missingDomains,
    invalidDomains,
    staleDomains,
    newestAt: newestMs !== null ? new Date(newestMs).toISOString() : null,
    oldestAt: oldestMs !== null ? new Date(oldestMs).toISOString() : null,
    maxSkewSec,
    thresholdSec,
    staleAfterSec,
    skewed,
    coherent: !skewed && staleDomains.length === 0,
  };
}

export const computePerDomainSnapshotSkew = detectPerDomainSnapshotSkew;
