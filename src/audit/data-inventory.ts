import { readdir, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';

import { buildDataCompletenessAudit, type DataCompletenessReport } from './data-completeness.ts';
import { computeSnapshotFreshness, type SnapshotFreshness } from './freshness.ts';
import { type BuckeyePlatformRollup, buildPlatformRollup } from './platform-rollup.ts';
import { normalizeSourceCoverageReport, type SourceCoverageReport } from './source-coverage.ts';

export const DATA_INVENTORY_SCHEMA_VERSION = 1 as const;

export type InventoryDirectoryKind = 'intake' | 'reports';

export interface DirectoryInventoryRow {
  readonly id: string;
  readonly label: string;
  readonly kind: InventoryDirectoryKind;
  readonly path: string;
  readonly exists: boolean;
  readonly fileCount: number;
  readonly dirCount: number;
  readonly totalBytes: number;
  readonly newestFile: string | null;
  readonly newestMtimeIso: string | null;
  readonly ageSec: number | null;
  readonly stale: boolean;
  readonly byExtension: Record<string, number>;
}

export interface DataInventoryTotals {
  readonly directoriesPresent: number;
  readonly directoriesTotal: number;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly staleDirectories: number;
}

export interface DataInventoryOptions {
  readonly rootDir?: string;
  readonly dataDir?: string;
  /** Explicit gsLive export directory (e.g. AUDIT_GSLIVE_DIR, legacy AUDIT_DATA_DIR, / runSummary.dataDir). Defaults to <dataDir>/gslive. */
  readonly gsLiveDir?: string;
  /** Explicit gsBuilder/PPM export directory (e.g. AUDIT_PPM_DIR, legacy AUDIT_GSBUILDER_DIR, / runSummary.ppmDir). Defaults to <dataDir>/ppm. */
  readonly ppmDir?: string;
  /** Backward-compatible alias for `ppmDir`. */
  readonly gsBuilderDir?: string;
  /** Explicit R2 sidecar directory (customer-patterns, wagers-by-state, customer-profiles-harvest). Defaults to <dataDir>/r2. */
  readonly r2Dir?: string;
  readonly reportsDir?: string;
  readonly nowMs?: number;
  readonly staleAfterSec?: number;
  readonly maxDepth?: number;
  readonly includeRollup?: boolean;
  readonly runSummary?: Record<string, unknown> | null;
}

export interface DataInventoryReport {
  readonly schemaVersion: typeof DATA_INVENTORY_SCHEMA_VERSION;
  readonly generatedAt: string;
  readonly rootDir: string;
  readonly dataDir: string;
  readonly reportsDir: string;
  readonly staleAfterSec: number;
  readonly totals: DataInventoryTotals;
  readonly intake: DirectoryInventoryRow[];
  readonly reports: DirectoryInventoryRow;
  /** Artifact mtimes only: detects mixed rebuilds. NOT source freshness. */
  readonly artifactCoherence: SnapshotFreshness;
  /** Source-record coverage computed during the audit run (latest actual records). */
  readonly sourceCoverage: SourceCoverageReport | null;
  /** @deprecated alias of artifactCoherence; do not use as source freshness. */
  readonly freshness: SnapshotFreshness;
  readonly platformRollup: BuckeyePlatformRollup | null;
  readonly dataCompleteness: DataCompletenessReport | null;
  readonly warnings: string[];
}

interface ScanAccumulator {
  fileCount: number;
  dirCount: number;
  totalBytes: number;
  newestFile: string | null;
  newestMtimeMs: number | null;
  byExtension: Map<string, number>;
}

const DEFAULT_STALE_AFTER_SEC = 24 * 60 * 60;
const DEFAULT_MAX_DEPTH = 4;

const INTAKE_DIRECTORY_SPECS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly subDir: string;
}> = [
  { id: 'gslive', label: 'gsLive Intake', subDir: 'gslive' },
  { id: 'ppm', label: 'gsBuilder (PPM) Intake', subDir: 'ppm' },
  { id: 'fantasy402', label: 'Fantasy402 Intake', subDir: 'fantasy402' },
  { id: 'r2', label: 'R2 Sidecar Snapshots', subDir: 'r2' },
  { id: 'brand', label: 'Brand Assets', subDir: 'brand' },
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extensionKey(filename: string): string {
  const ext = extname(filename).toLowerCase();
  return ext || '(none)';
}

function sortExtensionCounts(counts: Map<string, number>): Record<string, number> {
  const sorted = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });
  const out: Record<string, number> = {};
  for (const [ext, count] of sorted) {
    out[ext] = count;
  }
  return out;
}

async function walkDirectory(
  baseDir: string,
  currentDir: string,
  depth: number,
  maxDepth: number,
  acc: ScanAccumulator,
): Promise<void> {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  const childDirs: string[] = [];
  const childFiles: Array<{ name: string; fullPath: string }> = [];
  for (const entry of entries) {
    // Skip dotfiles/hidden entries (.git, .env*, .secret*, etc.) without opening them.
    if (entry.name.startsWith('.')) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      acc.dirCount += 1;
      if (depth < maxDepth) childDirs.push(fullPath);
      continue;
    }
    if (entry.isFile()) childFiles.push({ name: entry.name, fullPath });
  }
  await Promise.all([
    ...childDirs.map((dir) => walkDirectory(baseDir, dir, depth + 1, maxDepth, acc)),
    ...childFiles.map(async ({ name, fullPath }) => {
      const info = await stat(fullPath).catch(() => null);
      if (!info) return;
      acc.fileCount += 1;
      acc.totalBytes += info.size;
      const ext = extensionKey(name);
      acc.byExtension.set(ext, (acc.byExtension.get(ext) ?? 0) + 1);
      const rel = relative(baseDir, fullPath).replace(/\\/g, '/');
      if (
        acc.newestMtimeMs === null ||
        info.mtimeMs > acc.newestMtimeMs ||
        (info.mtimeMs === acc.newestMtimeMs && rel < (acc.newestFile ?? ''))
      ) {
        acc.newestMtimeMs = info.mtimeMs;
        acc.newestFile = rel;
      }
    }),
  ]);
}

export async function scanDirectoryInventory(input: {
  readonly id: string;
  readonly label: string;
  readonly kind: InventoryDirectoryKind;
  readonly path: string;
  readonly nowMs: number;
  readonly staleAfterSec: number;
  readonly maxDepth: number;
}): Promise<DirectoryInventoryRow> {
  const dirPath = resolve(input.path);
  let exists: boolean;
  try {
    const info = await stat(dirPath);
    exists = info.isDirectory();
  } catch {
    exists = false;
  }

  if (!exists) {
    return {
      id: input.id,
      label: input.label,
      kind: input.kind,
      path: dirPath,
      exists: false,
      fileCount: 0,
      dirCount: 0,
      totalBytes: 0,
      newestFile: null,
      newestMtimeIso: null,
      ageSec: null,
      stale: false,
      byExtension: {},
    };
  }

  const acc: ScanAccumulator = {
    fileCount: 0,
    dirCount: 0,
    totalBytes: 0,
    newestFile: null,
    newestMtimeMs: null,
    byExtension: new Map<string, number>(),
  };
  await walkDirectory(dirPath, dirPath, 0, input.maxDepth, acc);
  const ageSec =
    acc.newestMtimeMs !== null
      ? Math.max(0, Math.round((input.nowMs - acc.newestMtimeMs) / 1000))
      : null;

  return {
    id: input.id,
    label: input.label,
    kind: input.kind,
    path: dirPath,
    exists: true,
    fileCount: acc.fileCount,
    dirCount: acc.dirCount,
    totalBytes: acc.totalBytes,
    newestFile: acc.newestFile,
    newestMtimeIso: acc.newestMtimeMs !== null ? new Date(acc.newestMtimeMs).toISOString() : null,
    ageSec,
    stale: ageSec !== null && ageSec > input.staleAfterSec,
    byExtension: sortExtensionCounts(acc.byExtension),
  };
}

async function readRunSummaryFromDisk(reportsDir: string): Promise<Record<string, unknown> | null> {
  try {
    const file = Bun.file(join(reportsDir, 'run_summary.json'));
    if (!(await file.exists())) return null;
    const parsed: unknown = await file.json();
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function embeddedSnapshotWarnings(
  r2Dir: string,
  fantasy402Dir: string,
  reportsDir: string,
  nowMs: number,
  staleAfterSec: number,
): Promise<string[]> {
  const specs: ReadonlyArray<{
    readonly file: string;
    readonly legacyDir: string;
    readonly fieldLabel: string;
  }> = [
    { file: 'customer-patterns.json', legacyDir: fantasy402Dir, fieldLabel: 'generatedAt' },
    { file: 'wagers-by-state.json', legacyDir: fantasy402Dir, fieldLabel: 'capturedAt' },
    { file: 'customer-profiles-harvest.json', legacyDir: reportsDir, fieldLabel: 'generatedAt' },
  ];
  const warnings: string[] = [];
  for (const spec of specs) {
    const primaryPath = join(r2Dir, spec.file);
    const legacyPath = join(spec.legacyDir, spec.file);
    let chosenPath: string | null = null;
    try {
      if (await Bun.file(primaryPath).exists()) {
        chosenPath = primaryPath;
      } else if (legacyPath !== primaryPath && (await Bun.file(legacyPath).exists())) {
        chosenPath = legacyPath;
        warnings.push(
          `Misplaced R2 sidecar: ${spec.file} is in ${spec.legacyDir} instead of ${r2Dir} — run \`securereview data migrate-r2 --dry-run\`.`,
        );
      }
    } catch {
      continue;
    }
    if (!chosenPath) continue;
    try {
      const parsed: unknown = await Bun.file(chosenPath).json();
      if (!isPlainRecord(parsed)) continue;
      const tsRaw = parsed.generatedAt ?? parsed.capturedAt ?? parsed.uploadedAt ?? parsed.asOf;
      const tsMs = typeof tsRaw === 'string' ? Date.parse(tsRaw) : Number.NaN;
      if (!Number.isFinite(tsMs)) continue;
      const ageSec = Math.max(0, Math.round((nowMs - tsMs) / 1000));
      if (ageSec > staleAfterSec) {
        warnings.push(
          `Stale embedded snapshot: ${spec.file} ${spec.fieldLabel} ${new Date(tsMs).toISOString()} (${(ageSec / 3600).toFixed(1)}h old) — file mtime can look fresh while payload is stale.`,
        );
      }
    } catch {
      // Optional sidecar snapshot; absence or parse failure is handled by the caller's directory scan.
    }
  }
  return warnings;
}

export async function buildDataInventory(
  options: DataInventoryOptions = {},
): Promise<DataInventoryReport> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const dataDir = resolve(options.dataDir ?? join(rootDir, 'data'));
  const gsLiveDir = resolve(options.gsLiveDir ?? join(dataDir, 'gslive'));
  const ppmDir = resolve(options.ppmDir ?? options.gsBuilderDir ?? join(dataDir, 'ppm'));
  const r2Dir = resolve(options.r2Dir ?? join(dataDir, 'r2'));
  const reportsDir = resolve(options.reportsDir ?? join(rootDir, 'reports', 'audit', 'latest'));
  const nowMs = options.nowMs ?? Date.now();
  const staleAfterSec =
    typeof options.staleAfterSec === 'number' &&
    Number.isFinite(options.staleAfterSec) &&
    options.staleAfterSec > 0
      ? Math.round(options.staleAfterSec)
      : DEFAULT_STALE_AFTER_SEC;
  const maxDepth =
    typeof options.maxDepth === 'number' && Number.isFinite(options.maxDepth)
      ? Math.min(8, Math.max(0, Math.floor(options.maxDepth)))
      : DEFAULT_MAX_DEPTH;
  const includeRollup = options.includeRollup !== false;

  const { intake, reports } = await Promise.allKeyed({
    intake: Promise.all(
      INTAKE_DIRECTORY_SPECS.map((spec) =>
        scanDirectoryInventory({
          id: spec.id,
          label: spec.label,
          kind: 'intake',
          path:
            spec.id === 'gslive'
              ? gsLiveDir
              : spec.id === 'ppm'
                ? ppmDir
                : spec.id === 'r2'
                  ? r2Dir
                  : join(dataDir, spec.subDir),
          nowMs,
          staleAfterSec,
          maxDepth,
        }),
      ),
    ),
    reports: scanDirectoryInventory({
      id: 'reports',
      label: 'Latest Reports',
      kind: 'reports',
      path: reportsDir,
      nowMs,
      staleAfterSec,
      maxDepth,
    }),
  });

  const freshness = computeSnapshotFreshness(reportsDir, { nowMs });

  let platformRollup: BuckeyePlatformRollup | null = null;
  let dataCompleteness: DataCompletenessReport | null = null;
  let summary: Record<string, unknown> | null = null;
  if (includeRollup) {
    const provided =
      options.runSummary && Object.keys(options.runSummary).length > 0 ? options.runSummary : null;
    summary = provided ?? (await readRunSummaryFromDisk(reportsDir));
    if (summary && Object.keys(summary).length > 0) {
      platformRollup = buildPlatformRollup(summary);
      dataCompleteness = buildDataCompletenessAudit({
        runSummary: summary,
        nowIso: new Date(nowMs).toISOString(),
      });
    }
  } else if (options.runSummary && Object.keys(options.runSummary).length > 0) {
    summary = options.runSummary;
  }

  const allDirs = [...intake, reports];
  const warnings: string[] = [];
  for (const row of allDirs) {
    if (!row.exists) {
      warnings.push(`Missing directory: ${row.label} (${row.path})`);
    } else if (row.fileCount === 0) {
      warnings.push(`Empty directory: ${row.label} (${row.path})`);
    }
  }
  const runSummaryDataDir =
    summary && typeof summary.dataDir === 'string' && summary.dataDir.trim()
      ? resolve(summary.dataDir.trim())
      : null;
  if (runSummaryDataDir && runSummaryDataDir !== gsLiveDir) {
    warnings.push(
      `Inventory gsLive directory (${gsLiveDir}) differs from last run dataDir (${runSummaryDataDir}) — intake counts may not reflect the audited snapshot.`,
    );
  }
  const runSummaryPpmDir =
    summary && typeof summary.ppmDir === 'string' && summary.ppmDir.trim()
      ? resolve(summary.ppmDir.trim())
      : null;
  if (runSummaryPpmDir && runSummaryPpmDir !== ppmDir) {
    warnings.push(
      `Inventory gsBuilder (PPM) directory (${ppmDir}) differs from last run ppmDir (${runSummaryPpmDir}) — intake counts may not reflect the audited snapshot.`,
    );
  }
  const fantasy402Row = intake.find((row) => row.id === 'fantasy402');
  const r2Row = intake.find((row) => row.id === 'r2');
  if (r2Row?.exists || fantasy402Row?.exists || reports.exists) {
    warnings.push(
      ...(await embeddedSnapshotWarnings(
        r2Dir,
        fantasy402Row?.path ?? join(dataDir, 'fantasy402'),
        reportsDir,
        nowMs,
        staleAfterSec,
      )),
    );
  }
  if (!freshness.coherent) {
    warnings.push(
      freshness.batchUpdatedAt === null
        ? 'Artifact rebuild coherence: run_summary.json is missing'
        : `Artifact rebuild coherence: max skew ${freshness.maxSkewSec}s exceeds ${freshness.thresholdSec}s or the batch was built more than ${freshness.thresholdSec}s ago — this measures rebuild mtimes only, not source data freshness`,
    );
  }

  const sourceCoverage = normalizeSourceCoverageReport(summary?.sourceCoverage);
  if (sourceCoverage) {
    for (const warning of sourceCoverage.warnings) warnings.push(`Source coverage: ${warning}`);
  } else {
    warnings.push(
      'Source coverage unavailable: run_summary.json has no sourceCoverage; rerun the audit to compute it from raw records',
    );
  }

  return {
    schemaVersion: DATA_INVENTORY_SCHEMA_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    rootDir,
    dataDir,
    reportsDir,
    staleAfterSec,
    totals: {
      directoriesPresent: allDirs.filter((d) => d.exists).length,
      directoriesTotal: allDirs.length,
      fileCount: allDirs.reduce((sum, d) => sum + d.fileCount, 0),
      totalBytes: allDirs.reduce((sum, d) => sum + d.totalBytes, 0),
      staleDirectories: allDirs.filter((d) => d.stale).length,
    },
    intake,
    reports,
    artifactCoherence: freshness,
    sourceCoverage,
    freshness,
    platformRollup,
    dataCompleteness,
    warnings,
  };
}
