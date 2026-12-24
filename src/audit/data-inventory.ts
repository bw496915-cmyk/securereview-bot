import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';

import { computeSnapshotFreshness, type SnapshotFreshness } from './freshness.ts';
import { type BuckeyePlatformRollup, buildPlatformRollup } from './platform-rollup.ts';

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
  readonly reportsDir?: string;
  readonly nowMs?: number;
  readonly staleAfterSec?: number;
  readonly maxDepth?: number;
  readonly includeRollup?: boolean;
  readonly runSummary?: Record<string, unknown> | null;
}

export interface DataInventoryReport {
  readonly generatedAt: string;
  readonly rootDir: string;
  readonly dataDir: string;
  readonly reportsDir: string;
  readonly staleAfterSec: number;
  readonly totals: DataInventoryTotals;
  readonly intake: DirectoryInventoryRow[];
  readonly reports: DirectoryInventoryRow;
  readonly freshness: SnapshotFreshness;
  readonly platformRollup: BuckeyePlatformRollup | null;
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
  for (const entry of entries) {
    // Skip dotfiles/hidden entries (.git, .env*, .secret*, etc.) without opening them.
    if (entry.name.startsWith('.')) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      acc.dirCount += 1;
      if (depth < maxDepth) {
        await walkDirectory(baseDir, fullPath, depth + 1, maxDepth, acc);
      }
      continue;
    }
    if (!entry.isFile()) continue;
    let info;
    try {
      info = await stat(fullPath);
    } catch {
      continue;
    }
    acc.fileCount += 1;
    acc.totalBytes += info.size;
    const ext = extensionKey(entry.name);
    acc.byExtension.set(ext, (acc.byExtension.get(ext) ?? 0) + 1);
    if (acc.newestMtimeMs === null || info.mtimeMs > acc.newestMtimeMs) {
      acc.newestMtimeMs = info.mtimeMs;
      acc.newestFile = relative(baseDir, fullPath).replace(/\\/g, '/');
    }
  }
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
    const raw = await readFile(join(reportsDir, 'run_summary.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function buildDataInventory(
  options: DataInventoryOptions = {},
): Promise<DataInventoryReport> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const dataDir = resolve(options.dataDir ?? join(rootDir, 'data'));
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

  const [intake, reports] = await Promise.all([
    Promise.all(
      INTAKE_DIRECTORY_SPECS.map((spec) =>
        scanDirectoryInventory({
          id: spec.id,
          label: spec.label,
          kind: 'intake',
          path: join(dataDir, spec.subDir),
          nowMs,
          staleAfterSec,
          maxDepth,
        }),
      ),
    ),
    scanDirectoryInventory({
      id: 'reports',
      label: 'Latest Reports',
      kind: 'reports',
      path: reportsDir,
      nowMs,
      staleAfterSec,
      maxDepth,
    }),
  ]);

  const freshness = computeSnapshotFreshness(reportsDir, { nowMs });

  let platformRollup: BuckeyePlatformRollup | null = null;
  if (includeRollup) {
    const provided =
      options.runSummary && Object.keys(options.runSummary).length > 0 ? options.runSummary : null;
    const summary = provided ?? (await readRunSummaryFromDisk(reportsDir));
    if (summary && Object.keys(summary).length > 0) {
      platformRollup = buildPlatformRollup(summary);
    }
  }

  const allDirs = [...intake, reports];
  const warnings: string[] = [];
  for (const row of allDirs) {
    if (!row.exists) {
      warnings.push(`Missing directory: ${row.label} (${row.path})`);
    } else if (row.stale && row.ageSec !== null) {
      const ageHours = (row.ageSec / 3600).toFixed(1);
      warnings.push(`Stale directory: ${row.label} (newest file ${ageHours}h old)`);
    }
  }
  if (!freshness.coherent) {
    warnings.push(
      freshness.batchUpdatedAt === null
        ? 'Report snapshot freshness is incoherent: run_summary.json is missing'
        : `Report snapshot freshness is incoherent: max skew ${freshness.maxSkewSec}s exceeds ${freshness.thresholdSec}s`,
    );
  }

  return {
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
    freshness,
    platformRollup,
    warnings,
  };
}
