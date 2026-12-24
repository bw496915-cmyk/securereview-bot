import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { runRefreshAuditSnapshot } from '../../scripts/refresh-audit-snapshot.ts';
import {
  normalizeSourceCoverageReport,
  type SourceCoverageFeed,
  type SourceCoverageReport,
  type SourceCoverageStatus,
} from '../audit/source-coverage.ts';
import { ppmDirEnvWarning, resolvePpmDirEnv } from '../core/env-aliases.ts';

export interface DataCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface DataCliOptions {
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  io?: DataCliIo;
}

export interface CliPaths {
  cwd: string;
  outDir: string;
  dataDir?: string;
  ppmDir?: string;
  /** Directory used by `collect` (created if needed). */
  f402Dir: string;
  /** Only pass to the refresh script when explicitly configured or already present. */
  f402DirForRefresh?: string;
}

export interface LoadedCoverage {
  report: SourceCoverageReport;
  runGeneratedAt: string | null;
  outDir: string;
}

export interface CoverageVerifyResult {
  ok: boolean;
  failures: string[];
  warnings: string[];
}

export interface CoverageVerifyOptions {
  /** Require every core feed, CLV availability and allowed scoring (not just the three required feeds). */
  strict?: boolean;
  /** Clock used for the stored-snapshot age check (tests pass a fixed timestamp). */
  nowMs?: number;
}

export interface CollectCliArgs {
  target: 'f402' | 'r2';
  /** All arguments except the target, preserving flag values such as `--out-dir <path>`. */
  flagArgs: string[];
  noRebuild: boolean;
}

export function parseCollectArgs(args: readonly string[]): CollectCliArgs | null {
  const targetIndex = args.findIndex((arg) => arg === 'f402' || arg === 'r2');
  if (targetIndex < 0) return null;
  return {
    target: args[targetIndex] as 'f402' | 'r2',
    flagArgs: args.filter((_, index) => index !== targetIndex),
    noRebuild: args.includes('--no-rebuild'),
  };
}

export const REQUIRED_COVERAGE_FEEDS = [
  'gsLive.bets',
  'gsBuilder.bets',
  'customerPatterns',
] as const;

const DEFAULT_IO: DataCliIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};
const CORE_FEED_IDS = [
  'gsLive.bets',
  'gsBuilder.bets',
  'customerPatterns',
  'customerProfiles',
  'fantasy402.live',
  'wagersByState',
] as const;

export function readFlag(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === name) {
      const next = args[i + 1];
      return next !== undefined && !next.startsWith('--') ? next : undefined;
    }
    if (arg.startsWith(name + '=')) {
      const value = arg.slice(name.length + 1);
      return value || undefined;
    }
  }
  return undefined;
}

export function hasFlag(args: readonly string[], name: string): boolean {
  return args.some((arg) => arg === name || arg.startsWith(name + '='));
}

function firstExistingDir(candidates: readonly (string | undefined)[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return resolve(candidate);
  }
  return undefined;
}

export function resolveCliPaths(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): CliPaths {
  const outFlag = readFlag(args, '--out-dir') ?? readFlag(args, '--reports-dir');
  const outDir = resolve(
    outFlag ?? env.AUDIT_OUT_DIR?.trim() ?? join(cwd, 'reports', 'audit', 'latest'),
  );
  const dataFlag = readFlag(args, '--data-dir');
  const dataEnv = env.AUDIT_DATA_DIR?.trim();
  const dataDir =
    dataFlag || dataEnv
      ? resolve(dataFlag ?? dataEnv!)
      : firstExistingDir([join(cwd, 'data', 'gslive'), join(cwd, 'data', 'raw')]);
  const ppmFlag = readFlag(args, '--ppm-dir') ?? readFlag(args, '--gsbuilder-dir');
  const ppmEnv = resolvePpmDirEnv(env).dir;
  const ppmDir =
    ppmFlag || ppmEnv
      ? resolve(ppmFlag ?? ppmEnv!)
      : firstExistingDir([join(cwd, 'data', 'ppm'), join(cwd, 'data', 'gsbuilder')]);
  const f402Flag = readFlag(args, '--f402-dir') ?? readFlag(args, '--fantasy402-dir');
  const f402Env = env.AUDIT_FANTASY402_DIR?.trim() ?? env.FANTASY402_DIR?.trim();
  const f402Dir = resolve(f402Flag ?? f402Env ?? join(cwd, 'data', 'fantasy402'));
  const f402DirForRefresh =
    f402Flag || f402Env ? f402Dir : existsSync(f402Dir) ? f402Dir : undefined;
  return { cwd, outDir, dataDir, ppmDir, f402Dir, f402DirForRefresh };
}

export async function loadCoverage(outDir: string): Promise<LoadedCoverage> {
  const file = join(outDir, 'run_summary.json');
  if (!(await Bun.file(file).exists())) {
    throw new Error(
      `No run_summary.json at ${outDir}. Run an audit first or set AUDIT_OUT_DIR / --out-dir.`,
    );
  }
  const parsed = (await Bun.file(file).json()) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid run_summary.json at ${file}`);
  }
  const record = parsed as Record<string, unknown>;
  const report = normalizeSourceCoverageReport(record.sourceCoverage);
  if (!report) {
    throw new Error(
      `run_summary.json at ${file} has no sourceCoverage. Rebuild the audit with \`securereview data rebuild\` first.`,
    );
  }
  return {
    report,
    runGeneratedAt: typeof record.generatedAt === 'string' ? record.generatedAt : null,
    outDir,
  };
}

export function verifyCoverage(
  report: SourceCoverageReport,
  required: readonly string[] = REQUIRED_COVERAGE_FEEDS,
  options: CoverageVerifyOptions = {},
): CoverageVerifyResult {
  const strict = options.strict === true;
  const requiredIds = strict ? [...CORE_FEED_IDS] : [...required];
  const failures: string[] = [];
  const warnings: string[] = [];
  const nowMs = options.nowMs ?? Date.now();
  const feedById = new Map(report.feeds.map((feed) => [feed.id, feed]));
  for (const id of requiredIds) {
    const feed = feedById.get(id);
    if (!feed) {
      failures.push(`${id}: missing from sourceCoverage`);
      continue;
    }
    if (feed.status !== 'fresh') {
      failures.push(
        `${id}: ${feed.status}, latest=${feed.latestRecordAt ?? '—'}, age=${feed.ageHours?.toFixed(1) ?? '—'}h`,
      );
      continue;
    }
    if (feed.coversReportWindow === false) {
      failures.push(
        `${id}: fresh but window ends ${feed.windowTo ?? '—'} before report window end ${report.reportWindow.to ?? '—'}`,
      );
    }
  }
  // A fresh-looking feed table is only as current as the stored run_summary snapshot.
  // Clamp to the tightest required threshold so a cron calling plain `verify` cannot read
  // green from an hours-old snapshot.
  const snapshotMs = Date.parse(report.generatedAt);
  const requiredThresholds = requiredIds
    .map((id) => feedById.get(id)?.staleThresholdHours)
    .filter((hours): hours is number => typeof hours === 'number' && Number.isFinite(hours));
  if (!Number.isFinite(snapshotMs)) {
    failures.push(`sourceCoverage snapshot has invalid generatedAt: ${report.generatedAt}`);
  } else if (requiredThresholds.length > 0) {
    const tightestHours = Math.min(...requiredThresholds);
    const snapshotAgeHours = Math.max(0, (nowMs - snapshotMs) / 3_600_000);
    if (snapshotAgeHours > tightestHours) {
      failures.push(
        `sourceCoverage snapshot is ${snapshotAgeHours.toFixed(1)}h old (generated ${report.generatedAt}), ` +
          `exceeding the tightest required threshold ${tightestHours}h — rebuild the audit to refresh coverage`,
      );
    }
  }
  for (const id of CORE_FEED_IDS) {
    if (requiredIds.includes(id)) continue;
    const feed = feedById.get(id);
    if (feed && feed.status !== 'fresh') {
      warnings.push(`${id}: ${feed.status}`);
    }
  }
  if (report.clv && report.clv.available === false) {
    const message = `CLV unavailable (${report.clv.message})`;
    if (strict) failures.push(message);
    else warnings.push(message);
  }
  if (strict && report.scoring.status !== 'allowed') {
    failures.push(
      `scoring suppressed: ${
        report.scoring.suppressedRules.length > 0
          ? report.scoring.suppressedRules.join(', ')
          : report.scoring.reasons.join('; ')
      }`,
    );
  }
  return { ok: failures.length === 0, failures, warnings };
}

function ageText(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return '—';
  if (hours >= 48) return `${(hours / 24).toFixed(1)}d`;
  return `${hours.toFixed(1)}h`;
}

function statusLabel(status: SourceCoverageStatus): string {
  return status.toUpperCase();
}

function coreFeeds(report: SourceCoverageReport): SourceCoverageFeed[] {
  return report.feeds.filter((feed) => (CORE_FEED_IDS as readonly string[]).includes(feed.id));
}

export function formatCoverageLines(
  report: SourceCoverageReport,
  meta: { runGeneratedAt?: string | null; outDir?: string } = {},
): string[] {
  const lines: string[] = [];
  lines.push(
    `Source coverage: ${report.status.toUpperCase()}` +
      (meta.runGeneratedAt ? ` — audit snapshot ${meta.runGeneratedAt}` : '') +
      (meta.outDir ? ` (${meta.outDir})` : ''),
  );
  if (report.reportWindow.from || report.reportWindow.to) {
    lines.push(
      `  Report window: ${report.reportWindow.from ?? '—'} → ${report.reportWindow.to ?? '—'}`,
    );
  }
  for (const feed of coreFeeds(report)) {
    const shortfall =
      feed.coversReportWindow === false ? ' · does not reach report window end' : '';
    lines.push(
      `  [${statusLabel(feed.status).padEnd(7)}] ${feed.label.padEnd(24)} latest ${feed.latestRecordAt ?? '—'} ` +
        `· age ${ageText(feed.ageHours)} · threshold ${feed.staleThresholdHours}h · ${feed.coverageSource}${shortfall}`,
    );
  }
  if (report.sourceWindowShortfalls.length > 0) {
    lines.push(`  Window shortfalls: ${report.sourceWindowShortfalls.join(', ')}`);
  }
  const p = report.profiles;
  lines.push(
    `  Profiles: ${p.profilesMatched}/${p.auditUniverse} matched` +
      (p.matchRatePct !== null ? ` (${p.matchRatePct}%)` : '') +
      ` · lifetimeNet fill ${p.lifetimeNetNonZero}/${p.harvestProfiles}` +
      ` · lifetimeVolume ${p.lifetimeVolumeNonZero}/${p.harvestProfiles}` +
      ` · measuredClv ${p.measuredClvBpsNonZero}/${p.harvestProfiles}` +
      ` · delay ${p.measuredDelaySecNonZero}/${p.harvestProfiles}` +
      ` · wagerLimit ${p.wagerLimitUsdNonZero}/${p.harvestProfiles}` +
      ' · zero lifetime fields = unmeasured placeholders, not $0',
  );
  const clv = report.clv;
  lines.push(
    `  CLV: ${clv.available ? 'available' : 'UNAVAILABLE — ' + clv.message} ` +
      `(priceSnapshots=${clv.priceSnapshots}, eventLogs=${clv.eventLogs})`,
  );
  lines.push(
    `  Missing streams: ${report.missingStreams.missing.length > 0 ? report.missingStreams.missing.join(', ') : 'none'}`,
  );
  lines.push(
    `  Scoring: ${report.scoring.status}` +
      (report.scoring.suppressedRules.length > 0
        ? ` — suppressed: ${report.scoring.suppressedRules.join(', ')}`
        : ''),
  );
  if (report.warnings.length > 0) {
    lines.push('  Warnings:');
    for (const warning of report.warnings) lines.push(`    - ${warning}`);
  }
  return lines;
}

function printUsage(io: DataCliIo): void {
  io.out(`securereview data <subcommand>

  status [--json] [--out-dir <path>]   Show source coverage from the latest run_summary
  verify [--json] [--strict] [--out-dir <path>]
                                        Exit 0 only when required feeds are fresh;
                                        --strict requires all core feeds, CLV and allowed scoring
  rebuild [refresh flags]              Refresh reports/audit/latest from local inputs
  collect f402 [--no-rebuild]          Fetch the Fantasy402 live bundle, then rebuild
  collect r2 [--no-rebuild]            Fetch R2 customer-patterns/wagers-by-state (+profiles), then rebuild
  watch [--interval-min <n>] [--once] [--collect f402|r2]
                                        Rebuild when local input files are newer; with --collect
                                        also refresh that external feed each tick
  where                                Print gsLive/PPM export steps and environment variables`);
}

async function cmdStatus(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<number> {
  const paths = resolveCliPaths(args, env, cwd);
  try {
    const loaded = await loadCoverage(paths.outDir);
    if (hasFlag(args, '--json')) {
      io.out(JSON.stringify(loaded.report, null, 2));
    } else {
      for (const line of formatCoverageLines(loaded.report, {
        runGeneratedAt: loaded.runGeneratedAt,
        outDir: loaded.outDir,
      })) {
        io.out(line);
      }
    }
    return 0;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function cmdVerify(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<number> {
  const paths = resolveCliPaths(args, env, cwd);
  try {
    const loaded = await loadCoverage(paths.outDir);
    const strict = hasFlag(args, '--strict');
    const result = verifyCoverage(loaded.report, REQUIRED_COVERAGE_FEEDS, { strict });
    if (hasFlag(args, '--json')) {
      io.out(JSON.stringify({ ...result, strict, outDir: loaded.outDir }, null, 2));
    } else {
      for (const warning of result.warnings) io.err(`warning: ${warning}`);
      if (result.ok) {
        io.out(
          strict
            ? `Strict verify passed: all core feeds fresh, CLV available, scoring allowed (snapshot ${loaded.runGeneratedAt ?? '—'})`
            : `All required feeds fresh: ${REQUIRED_COVERAGE_FEEDS.join(', ')} (snapshot ${loaded.runGeneratedAt ?? '—'})`,
        );
      } else {
        io.err(`Verify failed (${loaded.outDir}):`);
        for (const failure of result.failures) io.err(`  ${failure}`);
      }
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

function appendRefreshFlags(args: string[], paths: CliPaths): void {
  if (!hasFlag(args, '--out-dir')) args.push('--out-dir', paths.outDir);
  if (!hasFlag(args, '--data-dir') && paths.dataDir) args.push('--data-dir', paths.dataDir);
  if (!hasFlag(args, '--ppm-dir') && !hasFlag(args, '--gsbuilder-dir') && paths.ppmDir) {
    args.push('--ppm-dir', paths.ppmDir);
  }
  if (
    !hasFlag(args, '--f402-dir') &&
    !hasFlag(args, '--fantasy402-dir') &&
    paths.f402DirForRefresh
  ) {
    args.push('--f402-dir', paths.f402DirForRefresh);
  }
}

async function runRefresh(
  paths: CliPaths,
  extraArgs: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  const args = [...extraArgs];
  appendRefreshFlags(args, paths);
  return runRefreshAuditSnapshot(args, { cwd: paths.cwd, env, io });
}

async function cmdRebuild(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<number> {
  const paths = resolveCliPaths(args, env, cwd);
  return runRefresh(paths, args, io, env);
}

async function cmdCollect(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<number> {
  const parsed = parseCollectArgs(args);
  if (!parsed) {
    io.err('Usage: securereview data collect <f402|r2> [--no-rebuild]');
    return 1;
  }
  const { target, flagArgs, noRebuild } = parsed;
  const paths = resolveCliPaths(flagArgs, env, cwd);
  try {
    if (target === 'f402') {
      const { fetchFantasy402Bundle, saveFantasy402Bundle } =
        await import('../audit/fantasy402.ts');
      io.out('Fetching Fantasy402 live bundle...');
      const bundle = await fetchFantasy402Bundle({ env, timeoutMs: 15_000 });
      const saved = await saveFantasy402Bundle(paths.f402Dir, bundle);
      io.out(`Saved Fantasy402 bundle: ${saved}`);
    } else {
      const { fetchCustomerAuditCachesFromMcp, saveCustomerAuditCaches } =
        await import('../audit/customer-audit.ts');
      const { fetchCustomerProfilesHarvest } = await import('../audit/profiling-engine.ts');
      const { writeCachedHarvest } = await import('../audit/profiling-data.ts');
      io.out('Fetching R2 customer-patterns and wagers-by-state via BookDeskOps MCP...');
      const caches = await fetchCustomerAuditCachesFromMcp({ env, timeoutMs: 30_000 });
      await saveCustomerAuditCaches(paths.f402Dir, caches.customerPatterns, caches.wagersByState);
      io.out(
        `Saved R2 caches: customer-patterns=${caches.customerPatterns ? 'yes' : 'no'}, wagers-by-state=${caches.wagersByState ? 'yes' : 'no'}`,
      );
      try {
        const harvested = await fetchCustomerProfilesHarvest({ env, timeoutMs: 30_000 });
        await writeCachedHarvest(paths.outDir, {
          fetchedAt: new Date().toISOString(),
          generatedAt: harvested.generatedAt,
          sourceKey: 'customer-profiles/latest.json',
          rows: harvested.rows,
        });
        io.out(`Saved customer-profiles harvest: ${harvested.rows.length} profiles`);
      } catch (error) {
        io.err(
          `warning: customer-profiles harvest unavailable (${
            error instanceof Error ? error.message : String(error)
          }); continuing with patterns/wagers caches`,
        );
      }
    }
    if (noRebuild) return 0;
    io.out('Refreshing audit snapshot...');
    return runRefresh(paths, [], io, env);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function newestInputMtime(paths: CliPaths): Promise<number> {
  let newest = 0;
  const dirs: Array<{ dir: string | undefined; pattern: RegExp }> = [
    {
      dir: paths.dataDir,
      pattern:
        /^(bets-.*\.json|events-.*\.json|users-.*\.json|summary-.*\.json|gslive-audit-bundle-.*\.json|mt-meta\.json|metadata\.json|price-snapshots.*\.json)$/i,
    },
    { dir: paths.ppmDir, pattern: /\.csv$/i },
    { dir: paths.f402Dir, pattern: /\.json$/i },
  ];
  for (const { dir, pattern } of dirs) {
    if (!dir) continue;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!pattern.test(entry)) continue;
      try {
        const info = await stat(join(dir, entry));
        if (info.isFile() && info.mtimeMs > newest) newest = info.mtimeMs;
      } catch {
        // Ignore files disappearing between readdir and stat.
      }
    }
  }
  return newest;
}

async function cmdWatch(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<number> {
  const paths = resolveCliPaths(args, env, cwd);
  const intervalRaw = readFlag(args, '--interval-min');
  const intervalMin = intervalRaw === undefined ? 5 : Number(intervalRaw);
  if (!Number.isFinite(intervalMin) || intervalMin <= 0) {
    io.err('--interval-min must be a positive number');
    return 1;
  }
  const collectTarget = readFlag(args, '--collect');
  if (collectTarget !== undefined && collectTarget !== 'f402' && collectTarget !== 'r2') {
    io.err('--collect must be f402 or r2');
    return 1;
  }
  const once = hasFlag(args, '--once');
  let stopping = false;
  const stop = (): void => {
    stopping = true;
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    while (!stopping) {
      if (collectTarget) {
        io.out(`Collecting ${collectTarget} before checking source coverage...`);
        const collectCode = await cmdCollect(
          [collectTarget, '--out-dir', paths.outDir, '--f402-dir', paths.f402Dir],
          io,
          env,
          cwd,
        );
        if (collectCode !== 0) io.err(`collect ${collectTarget} exited with code ${collectCode}`);
      }
      let report: SourceCoverageReport | null = null;
      try {
        report = (await loadCoverage(paths.outDir)).report;
      } catch (error) {
        io.err(error instanceof Error ? error.message : String(error));
      }
      if (report) {
        io.out(
          `Source coverage: ${report.status.toUpperCase()} — snapshot ${report.generatedAt}${
            report.sourceWindowShortfalls.length
              ? ` · shortfalls: ${report.sourceWindowShortfalls.join(', ')}`
              : ''
          }`,
        );
      }
      const summaryFile = join(paths.outDir, 'run_summary.json');
      const summaryMtime = (await stat(summaryFile).catch(() => null))?.mtimeMs ?? 0;
      const inputMtime = await newestInputMtime(paths);
      if (inputMtime > summaryMtime) {
        io.out('Newer input files detected - rebuilding audit snapshot...');
        const code = await runRefresh(paths, [], io, env);
        if (code !== 0) io.err(`Refresh exited with code ${code}`);
      } else {
        io.out(
          'No newer local input files. Stale upstream feeds need their collectors (data where); this watcher only rebuilds.',
        );
      }
      if (once || stopping) break;
      const waitUntil = Date.now() + intervalMin * 60_000;
      while (!stopping && Date.now() < waitUntil) {
        await Bun.sleep(Math.min(500, waitUntil - Date.now()));
      }
    }
    return 0;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

function cmdWhere(io: DataCliIo): number {
  io.out(`gsLive (requires an authenticated Manager Tools browser tab — no headless collector):
  1. Open the gsLive Manager Tools page while logged in.
  2. Paste scripts/gslive-collect.browser.js into DevTools Console and run it.
  3. Save the downloaded gslive-audit-bundle-*.json (or bets-*.json) into AUDIT_DATA_DIR.
  4. Rebuild and check: securereview data rebuild && securereview data status --json

gsBuilder / PPM (Manager Tools exports — CSV, not JSON):
  1. Manager Tools → Reports → Bet Report: export the 7-day files as bet-report*.csv.
  2. Export the full-history/state files as ppm-bets-*.csv, plus ppm-players-*.csv,
     ppm-summary-*.csv and ppm-events-*.csv.
 3. Save them into AUDIT_PPM_DIR (default: data/ppm; legacy AUDIT_GSBUILDER_DIR still accepted).
  4. Rebuild and check: securereview data rebuild && securereview data status --json

R2 feeds (customer-patterns, wagers-by-state, customer-profiles):
  securereview data collect r2   (BookDeskOps MCP auth required; customer-patterns is
  produced upstream by the Sports-desk-ops launchd job — this repo only reads it.)

Fantasy402 live ticker:
  securereview data collect f402

Environment (never commit secrets):
  AUDIT_DATA_DIR, AUDIT_PPM_DIR (legacy: AUDIT_GSBUILDER_DIR), AUDIT_FANTASY402_DIR, AUDIT_OUT_DIR`);
  return 0;
}

export async function runDataCommand(
  args: readonly string[],
  options: DataCliOptions = {},
): Promise<number> {
  const io = options.io ?? DEFAULT_IO;
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const sub = args[0];
  const rest = args.slice(1);
  const envWarning = ppmDirEnvWarning(env);
  if (envWarning) io.err(`warning: ${envWarning}`);
  switch (sub) {
    case 'status':
      return cmdStatus(rest, io, env, cwd);
    case 'verify':
      return cmdVerify(rest, io, env, cwd);
    case 'rebuild':
      return cmdRebuild(rest, io, env, cwd);
    case 'collect':
      return cmdCollect(rest, io, env, cwd);
    case 'watch':
      return cmdWatch(rest, io, env, cwd);
    case 'where':
      return cmdWhere(io);
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      printUsage(io);
      return 0;
    default:
      io.err(`Unknown data subcommand: ${sub}\n`);
      printUsage(io);
      return 1;
  }
}
