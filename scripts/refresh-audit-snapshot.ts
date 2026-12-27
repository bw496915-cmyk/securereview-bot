#!/usr/bin/env bun
/**
 * Refresh reports/audit/latest from the active gsLive export directory and verify that PPM
 * (gsBuilder) results were preserved across the run.
 *
 * Usage:
 *   bun scripts/refresh-audit-snapshot.ts [options]
 *   bun run audit:refresh
 *
 * Options:
 *   --data-dir <path>        gsLive export directory (default: AUDIT_GSLIVE_DIR, legacy AUDIT_DATA_DIR, else first candidate with inputs)
 *   --out-dir <path>         Report output directory (default: reports/audit/latest)
 *   --ppm-dir <path>         gsBuilder/PPM directory (default: AUDIT_PPM_DIR, legacy AUDIT_GSBUILDER_DIR, data/ppm)
 *   --f402-dir <path>        Fantasy402 directory (default: AUDIT_FANTASY402_DIR / FANTASY402_DIR / data/fantasy402)
 *   --strict-ppm             Exit non-zero if any tracked PPM metric differs from the previous snapshot
 *   --json                   Print machine-readable JSON instead of human text
 *   --help, -h               Show help
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { createAuditOptions } from '../src/audit/config.ts';
import { snapshotPreviousRunSummary } from '../src/audit/run-summary-diff.ts';
import { runAudit } from '../src/audit/run.ts';
import { resolveAuditPaths } from '../src/core/audit-paths.ts';
import { isPlainRecord } from '../src/core/coerce.ts';
import {
  gsLiveDirEnvWarning,
  ppmDirEnvWarning,
  resolveGsLiveDirEnv,
} from '../src/core/env-aliases.ts';
import { elapsedMsSince, startMonotonicTimer } from '../src/core/monotonic-timer.ts';

export const PPM_PRESERVATION_FIELDS = [
  'legs',
  'tickets',
  'players',
  'positiveEvLegs',
  'sharpCandidates',
  'issues',
  'coBetLinks',
  'dedicatedIpLinks',
  'enriched50ColLegs',
  'canceledLegs',
  'rejectedLegs',
  'reversedCreditLegs',
] as const;

export type PpmPreservationField = (typeof PPM_PRESERVATION_FIELDS)[number];
export type PpmSnapshot = Partial<Record<PpmPreservationField, number>>;

export interface PpmPreservationComparison {
  status: 'no_prior_snapshot' | 'preserved' | 'changed';
  preserved: boolean;
  before: PpmSnapshot | null;
  after: PpmSnapshot;
  changedFields: Array<{ field: PpmPreservationField; before: number; after: number }>;
  regressedFields: PpmPreservationField[];
}

export function extractPpmSnapshot(summary: unknown): PpmSnapshot {
  if (!isPlainRecord(summary)) return {};
  const out: PpmSnapshot = {};
  for (const field of PPM_PRESERVATION_FIELDS) {
    const value = summary[field];
    if (typeof value === 'number' && Number.isFinite(value)) out[field] = value;
  }
  return out;
}

export function comparePpmSnapshots(
  before: PpmSnapshot | null,
  after: PpmSnapshot,
): PpmPreservationComparison {
  if (!before) {
    return {
      status: 'no_prior_snapshot',
      preserved: true,
      before: null,
      after,
      changedFields: [],
      regressedFields: [],
    };
  }
  const changedFields: PpmPreservationComparison['changedFields'] = [];
  const regressedFields: PpmPreservationField[] = [];
  for (const field of PPM_PRESERVATION_FIELDS) {
    const prev = before[field];
    const next = after[field];
    if (prev === undefined && next === undefined) continue;
    const prevValue = prev ?? 0;
    const nextValue = next ?? 0;
    if (prevValue !== nextValue) {
      changedFields.push({ field, before: prevValue, after: nextValue });
    }
    if (prevValue > 0 && nextValue === 0) regressedFields.push(field);
  }
  return {
    status: changedFields.length === 0 ? 'preserved' : 'changed',
    preserved: changedFields.length === 0,
    before,
    after,
    changedFields,
    regressedFields,
  };
}

export function resolveRefreshDataDir(
  options: {
    explicit?: string;
    env?: Record<string, string | undefined>;
    rootDir?: string;
    homeDir?: string;
  } = {},
): string {
  const explicit = options.explicit?.trim();
  if (explicit) return resolve(explicit);
  const env = options.env ?? process.env;
  const root = options.rootDir ?? resolve(import.meta.dirname, '..');
  const fromEnv = resolveGsLiveDirEnv(env).dir;
  if (fromEnv) return resolve(root, fromEnv);
  const candidates = [join(root, 'data', 'gslive'), join(root, 'data', 'raw')];
  for (const candidate of candidates) {
    if (hasAuditInputs(candidate)) return resolve(candidate);
  }
  return resolve(candidates[0]!);
}

function hasAuditInputs(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    const names = readdirSync(dir);
    return names.some(
      (name) =>
        /^bets-.*\.json$/i.test(name) ||
        /^events-.*\.json$/i.test(name) ||
        /bundle.*\.json$/i.test(name),
    );
  } catch {
    return false;
  }
}

async function readSnapshotJsonObject(path: string): Promise<Record<string, unknown> | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  let parsed: unknown;
  try {
    parsed = await file.json();
  } catch (error) {
    throw new Error(
      `Invalid JSON at ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return isPlainRecord(parsed) ? parsed : null;
}

export interface RefreshAuditSnapshotOptions {
  dataDir?: string;
  outDir?: string;
  ppmDir?: string;
  f402Dir?: string;
  r2Dir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  rootDir?: string;
  homeDir?: string;
  json?: boolean;
  strictPpm?: boolean;
}

export interface RefreshAuditSnapshotResult {
  dataDir: string;
  outDir: string;
  ppmDir: string | null;
  f402Dir: string | null;
  r2Dir: string | null;
  summary: Record<string, unknown>;
  ppm: PpmPreservationComparison;
  durationMs: number;
  exitCode: number;
}

export async function refreshAuditSnapshot(
  options: RefreshAuditSnapshotOptions = {},
): Promise<RefreshAuditSnapshotResult> {
  const timerStart = startMonotonicTimer();
  const env = options.env ?? process.env;
  const rootDir = options.rootDir ?? resolve(import.meta.dirname, '..');
  const dataDir = resolveRefreshDataDir({
    explicit: options.dataDir,
    env,
    rootDir,
    homeDir: options.homeDir,
  });
  const resolvedPaths = resolveAuditPaths({
    rootDir,
    env,
    flags: {
      outDir: options.outDir,
      ppmDir: options.ppmDir,
      fantasy402Dir: options.f402Dir,
      r2Dir: options.r2Dir,
    },
  });
  const outDir = resolvedPaths.outDir;
  const ppmDirRaw =
    resolvedPaths.sources.ppm === 'flag' ||
    resolvedPaths.sources.ppm === 'env' ||
    resolvedPaths.sources.ppm === 'legacy-env' ||
    existsSync(resolvedPaths.ppmDir)
      ? resolvedPaths.ppmDir
      : undefined;
  const f402DirRaw =
    resolvedPaths.sources.fantasy402 === 'flag' ||
    resolvedPaths.sources.fantasy402 === 'env' ||
    resolvedPaths.sources.fantasy402 === 'legacy-env' ||
    existsSync(resolvedPaths.fantasy402Dir)
      ? resolvedPaths.fantasy402Dir
      : undefined;
  const r2DirRaw =
    resolvedPaths.sources.r2 === 'flag' ||
    resolvedPaths.sources.r2 === 'env' ||
    existsSync(resolvedPaths.r2Dir)
      ? resolvedPaths.r2Dir
      : undefined;
  const ppmDir = ppmDirRaw ? resolve(ppmDirRaw) : null;
  const f402Dir = f402DirRaw ? resolve(f402DirRaw) : null;
  const r2Dir = r2DirRaw ? resolve(r2DirRaw) : null;

  const beforePpmSummary = await readSnapshotJsonObject(join(outDir, 'ppm_summary.json'));
  const before = beforePpmSummary ? extractPpmSnapshot(beforePpmSummary) : null;

  await snapshotPreviousRunSummary(outDir);
  const outputs = await runAudit(
    createAuditOptions({
      dataDir,
      outDir,
      ...(ppmDir ? { gsBuilderDir: ppmDir, ppmDir } : {}),
      ...(f402Dir ? { fantasy402Dir: f402Dir } : {}),
      ...(r2Dir ? { r2Dir } : {}),
    }),
  );

  const afterPpmSummary = await readSnapshotJsonObject(join(outDir, 'ppm_summary.json'));
  const after = afterPpmSummary
    ? extractPpmSnapshot(afterPpmSummary)
    : extractPpmSnapshot(outputs.ppmReport?.summary);
  const ppm = comparePpmSnapshots(before, after);
  const hardRegression = ppm.regressedFields.length > 0;
  const exitCode = hardRegression || (options.strictPpm && !ppm.preserved) ? 1 : 0;
  const durationMs = Math.round(elapsedMsSince(timerStart));

  return {
    dataDir,
    outDir,
    ppmDir,
    f402Dir,
    r2Dir,
    summary: outputs.summary as unknown as Record<string, unknown>,
    ppm,
    durationMs,
    exitCode,
  };
}

export function formatRefreshResult(result: RefreshAuditSnapshotResult): string {
  const lines: string[] = [];
  lines.push('Audit snapshot refreshed');
  lines.push('  dataDir: ' + result.dataDir);
  lines.push('  outDir: ' + result.outDir);
  lines.push('  durationMs: ' + result.durationMs);
  const s = result.summary;
  const num = (key: string) => (typeof s[key] === 'number' ? String(s[key]) : 'n/a');
  lines.push(
    '  tickets: ' +
      num('tickets') +
      ' | settled: ' +
      num('settledTickets') +
      ' | scored: ' +
      num('scoredTickets') +
      ' | issues: ' +
      num('deterministicIssues'),
  );
  const ppm = result.ppm;
  lines.push(
    '  PPM preservation: ' +
      ppm.status +
      (ppm.preserved ? '' : ' (changed)') +
      ' | sharpCandidates=' +
      (ppm.after.sharpCandidates ?? 'n/a') +
      ' coBetLinks=' +
      (ppm.after.coBetLinks ?? 'n/a') +
      ' issues=' +
      (ppm.after.issues ?? 'n/a') +
      ' legs=' +
      (ppm.after.legs ?? 'n/a'),
  );
  if (ppm.before) {
    lines.push(
      '  PPM before: sharpCandidates=' +
        (ppm.before.sharpCandidates ?? 'n/a') +
        ' coBetLinks=' +
        (ppm.before.coBetLinks ?? 'n/a') +
        ' issues=' +
        (ppm.before.issues ?? 'n/a') +
        ' legs=' +
        (ppm.before.legs ?? 'n/a'),
    );
  }
  for (const change of ppm.changedFields) {
    lines.push(`  PPM changed: ${change.field} ${change.before} -> ${change.after}`);
  }
  if (ppm.regressedFields.length > 0) {
    lines.push('  PPM regression: ' + ppm.regressedFields.join(', '));
  }
  return lines.join('\n');
}

function argValue(argv: readonly string[], flag: string): string | undefined {
  const eq = argv.find((arg) => arg.startsWith(flag + '='));
  if (eq) return eq.slice(flag.length + 1);
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

export function refreshHelpText(): string {
  return [
    'Usage: bun scripts/refresh-audit-snapshot.ts [options]',
    '       bun run audit:refresh',
    '',
    'Options:',
    '  --data-dir <path>   gsLive export directory (default: AUDIT_GSLIVE_DIR, legacy AUDIT_DATA_DIR, else first candidate with inputs)',
    '  --out-dir <path>    Report output directory (default: reports/audit/latest)',
    '  --ppm-dir <path>    gsBuilder/PPM directory (default: AUDIT_PPM_DIR, legacy AUDIT_GSBUILDER_DIR, data/ppm)',
    '  --f402-dir <path>   Fantasy402 directory (default: AUDIT_FANTASY402_DIR / FANTASY402_DIR / data/fantasy402)',
    '  --r2-dir <path>     R2 sidecar directory (default: AUDIT_R2_DIR / data/r2)',
    '  --strict-ppm        Exit non-zero if any tracked PPM metric differs from the previous snapshot',
    '  --json              Print machine-readable JSON',
    '  --help, -h          Show help',
  ].join('\n');
}

export interface RefreshCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface RefreshCliOptions {
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  /** Default-root override for relative/env data paths; defaults to cwd. */
  rootDir?: string;
  io?: RefreshCliIo;
}

const DEFAULT_REFRESH_IO: RefreshCliIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

function resolveCliPath(cwd: string, value: string | undefined): string | undefined {
  return value === undefined ? undefined : resolve(cwd, value);
}

export async function runRefreshAuditSnapshot(
  argv: readonly string[] = process.argv.slice(2),
  options: RefreshCliOptions = {},
): Promise<number> {
  const io = options.io ?? DEFAULT_REFRESH_IO;
  if (argv.includes('--help') || argv.includes('-h')) {
    io.out(refreshHelpText());
    return 0;
  }
  const cwd = options.cwd ?? process.cwd();
  const rootDir = options.rootDir ?? cwd;
  for (const envWarning of [
    gsLiveDirEnvWarning(options.env ?? process.env),
    ppmDirEnvWarning(options.env ?? process.env),
  ]) {
    if (envWarning) io.err(`warning: ${envWarning}`);
  }
  try {
    const result = await refreshAuditSnapshot({
      dataDir: resolveCliPath(cwd, argValue(argv, '--data-dir')),
      outDir: resolveCliPath(cwd, argValue(argv, '--out-dir')),
      ppmDir: resolveCliPath(cwd, argValue(argv, '--ppm-dir') ?? argValue(argv, '--gsbuilder-dir')),
      f402Dir: resolveCliPath(
        cwd,
        argValue(argv, '--f402-dir') ?? argValue(argv, '--fantasy402-dir'),
      ),
      r2Dir: resolveCliPath(cwd, argValue(argv, '--r2-dir')),
      env: options.env,
      rootDir,
      strictPpm: argv.includes('--strict-ppm'),
      json: argv.includes('--json'),
    });
    if (argv.includes('--json')) {
      io.out(JSON.stringify(result, null, 2));
    } else {
      io.out(formatRefreshResult(result));
    }
    return result.exitCode;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export async function runRefreshCli(
  argv: readonly string[] = process.argv.slice(2),
  options: RefreshCliOptions = {},
): Promise<number> {
  return runRefreshAuditSnapshot(argv, options);
}

if (import.meta.main) {
  runRefreshCli().then(
    (code) => {
      if (code !== 0) process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
