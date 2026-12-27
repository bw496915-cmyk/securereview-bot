import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { runRefreshAuditSnapshot } from '../../scripts/refresh-audit-snapshot.ts';
import { isGsLiveBundleFile } from '../audit/domains.ts';
import {
  isFantasy402LivePaused,
  loadFantasy402ManualExports,
  summarizeFantasy402ManualExports,
} from '../audit/fantasy402.ts';
import { buildGroundingAccounting } from '../audit/grounding.ts';
import { computeLiveSourceCoverage } from '../audit/live-coverage.ts';
import { isGsBuilderBundleFile } from '../audit/ppm.ts';
import {
  FEED_THRESHOLDS,
  type FeedKey,
  normalizeSourceCoverageReport,
  resolveFeedThresholds,
  type SourceCoverageFeed,
  type SourceCoverageReport,
  type SourceCoverageStatus,
} from '../audit/source-coverage.ts';
import {
  createCooldownGate,
  extractHttpStatusFromError,
  isEnvLiveNetworkDisabled,
} from '../core/api-rate-limit.ts';
import { resolveAuditPaths } from '../core/audit-paths.ts';
import { gsLiveDirEnvWarning, ppmDirEnvWarning } from '../core/env-aliases.ts';

export interface DataCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface DataCliOptions {
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  io?: DataCliIo;
  /** Clock override for deterministic tests and diagnostics. */
  nowMs?: number;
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
  runSummary?: Readonly<Record<string, unknown>> | null;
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
  /** Stored snapshot whose age is checked; defaults to `report`. */
  snapshot?: SourceCoverageReport | null;
  /** Environment for threshold resolution (tests pass explicit env). */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface CoverageDiffFeed {
  feedKey: string;
  storedStatus: SourceCoverageStatus | 'absent';
  liveStatus: SourceCoverageStatus;
  storedLatest: string | null;
  liveLatest: string | null;
}

export interface CoverageDiff {
  snapshotGeneratedAt: string | null;
  snapshotAgeHours: number | null;
  snapshotTooOld: boolean;
  feedsDiffering: CoverageDiffFeed[];
}

export type CollectTarget = 'f402' | 'r2' | 'gslive' | 'gsbuilder';

export interface CollectCliArgs {
  target: CollectTarget;
  /** All arguments except the target, preserving flag values such as `--out-dir <path>`. */
  flagArgs: string[];
  noRebuild: boolean;
}

function isCollectTarget(value: string): value is CollectTarget {
  return value === 'f402' || value === 'r2' || value === 'gslive' || value === 'gsbuilder';
}

const COLLECT_VALUE_FLAGS = new Set([
  '--out-dir',
  '--data-dir',
  '--ppm-dir',
  '--gsbuilder-dir',
  '--fantasy402-dir',
  '--f402-dir',
  '--from',
  '--to',
  '--partner-id',
  '--max-log-bets',
  '--max-event-logs',
]);

export function parseCollectArgs(args: readonly string[]): CollectCliArgs | null {
  let target: CollectTarget | undefined;
  let targetIndex = -1;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--no-rebuild') continue;
    if (COLLECT_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) continue;
    if (!isCollectTarget(arg) || target !== undefined) return null;
    target = arg;
    targetIndex = i;
  }
  if (target === undefined || targetIndex < 0) return null;
  return {
    target,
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

export function resolveCliPaths(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): CliPaths {
  const paths = resolveAuditPaths({
    rootDir: cwd,
    env,
    flags: {
      outDir: readFlag(args, '--out-dir'),
      reportsDir: readFlag(args, '--reports-dir'),
      dataDir: readFlag(args, '--data-dir'),
      ppmDir: readFlag(args, '--ppm-dir'),
      gsBuilderDir: readFlag(args, '--gsbuilder-dir'),
      fantasy402Dir: readFlag(args, '--fantasy402-dir'),
      f402Dir: readFlag(args, '--f402-dir'),
    },
  });
  const dataDir =
    paths.sources.gsLive === 'flag' ||
    paths.sources.gsLive === 'env' ||
    paths.sources.gsLive === 'legacy-env' ||
    existsSync(paths.gsLiveDir)
      ? paths.gsLiveDir
      : undefined;
  const ppmDir =
    paths.sources.ppm === 'flag' ||
    paths.sources.ppm === 'env' ||
    paths.sources.ppm === 'legacy-env' ||
    existsSync(paths.ppmDir)
      ? paths.ppmDir
      : undefined;
  const f402Dir = paths.fantasy402Dir;
  const f402DirForRefresh =
    paths.sources.fantasy402 === 'flag' ||
    paths.sources.fantasy402 === 'env' ||
    paths.sources.fantasy402 === 'legacy-env' ||
    existsSync(f402Dir)
      ? f402Dir
      : undefined;
  return { cwd, outDir: paths.outDir, dataDir, ppmDir, f402Dir, f402DirForRefresh };
}

export async function loadCoverage(outDir: string): Promise<LoadedCoverage> {
  const file = join(outDir, 'run_summary.json');
  if (!(await Bun.file(file).exists())) {
    throw new Error(
      `No run_summary.json at ${outDir}. Run an audit first or set AUDIT_OUT_DIR / --out-dir.`,
    );
  }
  const parsed: unknown = await Bun.file(file).json();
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
    runSummary: record,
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
  for (const [key, feed] of Object.entries(report.feedMap ?? {})) {
    if (!feedById.has(feed.id)) feedById.set(key, feed);
  }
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
  const snapshotReport = options.snapshot ?? report;
  const snapshotGeneratedAt = snapshotReport.generatedAt;
  const snapshotMs = Date.parse(snapshotGeneratedAt);
  const requiredThresholds = requiredIds
    .map((id) => feedById.get(id)?.staleThresholdHours)
    .filter((hours): hours is number => typeof hours === 'number' && Number.isFinite(hours));
  if (!Number.isFinite(snapshotMs)) {
    failures.push(`sourceCoverage snapshot has invalid generatedAt: ${snapshotGeneratedAt}`);
  } else if (requiredThresholds.length > 0) {
    const tightestHours = Math.min(...requiredThresholds);
    const snapshotAgeHours = Math.max(0, (nowMs - snapshotMs) / 3_600_000);
    if (snapshotAgeHours > tightestHours) {
      failures.push(
        `sourceCoverage snapshot is ${snapshotAgeHours.toFixed(1)}h old (generated ${snapshotGeneratedAt}), ` +
          `exceeding the tightest required threshold ${tightestHours}h - rebuild the audit to refresh coverage`,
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

function formatCadence(seconds: number | null): string {
  if (seconds === null) return 'manual';
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}min`;
  return `${seconds}s`;
}

export function formatThresholdRationaleLines(
  report: SourceCoverageReport,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  const configs = resolveFeedThresholds(env);
  const lines = ['  Feed              Status   Threshold  Cadence  Missed  Rationale'];
  for (const feedKey of Object.keys(FEED_THRESHOLDS) as FeedKey[]) {
    const config = configs[feedKey];
    const feed = report.feedMap?.[feedKey] ?? report.feeds.find((item) => item.feedKey === feedKey);
    const threshold = feed?.staleThresholdHours ?? config.staleThresholdHours;
    const status = (feed?.status ?? 'missing').toUpperCase();
    const cadence = formatCadence(config.upstreamCadenceSec);
    const missed =
      config.upstreamCadenceSec === null ? '-' : String(config.missedRefreshesBeforeStale);
    lines.push(
      `  ${feedKey.padEnd(17)} ${status.padEnd(8)} ${`${threshold.toFixed(1)}h`.padEnd(10)} ` +
        `${cadence.padEnd(8)} ${missed.padEnd(6)} ${config.rationale}`,
    );
  }
  return lines;
}

export function diffCoverageReports(
  live: SourceCoverageReport,
  stored: SourceCoverageReport | null,
  options: { nowMs?: number; env?: Readonly<Record<string, string | undefined>> } = {},
): CoverageDiff {
  const nowMs = options.nowMs ?? Date.now();
  const env = options.env ?? process.env;
  const configs = resolveFeedThresholds(env);
  const minThreshold = Math.min(
    ...Object.values(configs).map((config) => config.staleThresholdHours),
  );
  const storedGeneratedAt = stored?.generatedAt ?? null;
  const storedAt = storedGeneratedAt ? Date.parse(storedGeneratedAt) : Number.NaN;
  const snapshotAgeHours = Number.isFinite(storedAt)
    ? Math.max(0, (nowMs - storedAt) / 3_600_000)
    : null;
  const snapshotTooOld =
    !stored || !Number.isFinite(storedAt) || snapshotAgeHours === null
      ? true
      : snapshotAgeHours > minThreshold;
  const feedsDiffering: CoverageDiffFeed[] = [];
  if (stored) {
    for (const key of Object.keys(FEED_THRESHOLDS) as FeedKey[]) {
      const liveFeed = live.feedMap?.[key] ?? live.feeds.find((feed) => feed.feedKey === key);
      const storedFeed = stored.feedMap?.[key] ?? stored.feeds.find((feed) => feed.feedKey === key);
      const storedStatus = storedFeed?.status ?? 'absent';
      const liveStatus = liveFeed?.status ?? 'missing';
      if (storedStatus === liveStatus) continue;
      feedsDiffering.push({
        feedKey: key,
        storedStatus,
        liveStatus,
        storedLatest: storedFeed?.latestRecordAt ?? null,
        liveLatest: liveFeed?.latestRecordAt ?? null,
      });
    }
  }
  return {
    snapshotGeneratedAt: storedGeneratedAt,
    snapshotAgeHours,
    snapshotTooOld,
    feedsDiffering,
  };
}

async function computeLiveForCli(
  paths: CliPaths,
  stored: SourceCoverageReport,
  env: Readonly<Record<string, string | undefined>>,
  nowMs?: number,
): Promise<SourceCoverageReport> {
  return computeLiveSourceCoverage({
    dataDir: paths.dataDir,
    ppmDir: paths.ppmDir,
    fantasy402Dir: paths.f402DirForRefresh,
    outDir: paths.outDir,
    reportWindow: stored.reportWindow,
    env,
    nowMs,
    profileFallback: stored.profiles,
  });
}

export function formatCoverageLines(
  report: SourceCoverageReport,
  meta: {
    runGeneratedAt?: string | null;
    outDir?: string;
    verbose?: boolean;
    env?: Readonly<Record<string, string | undefined>>;
    runSummary?: Readonly<Record<string, unknown>> | null;
  } = {},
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
  const grounding = buildGroundingAccounting({
    runSummary: meta.runSummary ?? null,
    sourceCoverage: report,
  });
  if (meta.runSummary) {
    lines.push(
      `  Grounding (D/C/M): Determination=${grounding.faces.determination.status} (witness) · ` +
        `Certifiability=${grounding.faces.certifiability.status} (voucher) · ` +
        `Monotonicity=${grounding.faces.monotonicity.status} (watcher)`,
    );
  } else {
    lines.push(
      `  Grounding (D/M; pass runSummary or run \`securereview data status\` with run_summary.json for C): Determination=${grounding.faces.determination.status} (witness) · ` +
        `Monotonicity=${grounding.faces.monotonicity.status} (watcher)`,
    );
  }
  if (report.warnings.length > 0) {
    lines.push('  Warnings:');
    for (const warning of report.warnings) lines.push(`    - ${warning}`);
  }
  if (meta.verbose) {
    lines.push(...formatThresholdRationaleLines(report, meta.env ?? process.env));
  }
  return lines;
}

function printUsage(io: DataCliIo): void {
  io.out(`securereview data <subcommand>

  status [--json] [--verbose] [--out-dir <path>]
                                        Show live source coverage vs the stored run_summary snapshot
  verify [--json] [--strict] [--out-dir <path>]
                                        Exit 0 only when all live core feeds are fresh and the stored
                                        snapshot is current; --strict also requires CLV and allowed scoring
  rebuild [refresh flags]              Refresh reports/audit/latest from local inputs
  collect f402 [--no-rebuild]          Fetch the Fantasy402 live bundle, then rebuild
  collect r2 [--no-rebuild]            Fetch R2 customer-patterns/wagers-by-state (+profiles), then rebuild
  collect gslive [--from <ts>] [--to <ts>] [--partner-id <n>] [--max-log-bets <n>] [--max-event-logs <n>] [--no-rebuild]
                                        Fetch agent-safe gsLive Manager Tools bundle, then rebuild
  collect gsbuilder [--from <ts>] [--to <ts>] [--partner-id <n>] [--max-log-bets <n>] [--max-event-logs <n>] [--no-rebuild]
                                        Fetch agent-safe gsBuilder/PPM Manager Tools bundle, then rebuild
  f402-exports [--json] [--dir <path>]  Inspect local Fantasy402 v43.0.27 manual exports (§12/§13/§14/§17)
  watch [--interval-min <n>] [--once] [--collect f402|r2|gslive|gsbuilder]
                                        Rebuild when local input files are newer; with --collect
                                        also refresh that external feed each tick
  where                                Print gsLive/PPM export steps and environment variables`);
}

async function cmdStatus(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  nowMs?: number,
): Promise<number> {
  const paths = resolveCliPaths(args, env, cwd);
  try {
    const loaded = await loadCoverage(paths.outDir);
    const live = await computeLiveForCli(paths, loaded.report, env, nowMs);
    const diff = diffCoverageReports(live, loaded.report, { env, nowMs });
    if (hasFlag(args, '--json')) {
      io.out(
        JSON.stringify(
          {
            schemaVersion: live.schemaVersion,
            live,
            diff,
            stored: loaded.report,
          },
          null,
          2,
        ),
      );
      return 0;
    }
    for (const line of formatCoverageLines(live, {
      outDir: loaded.outDir,
      verbose: hasFlag(args, '--verbose') || hasFlag(args, '-v'),
      env,
      runSummary: loaded.runSummary,
    })) {
      io.out(line);
    }
    io.out('\nStored snapshot vs live:');
    if (diff.snapshotGeneratedAt) {
      io.out(
        `  Stored snapshot: ${diff.snapshotGeneratedAt}` +
          (diff.snapshotAgeHours !== null ? ` (${ageText(diff.snapshotAgeHours)} old)` : ''),
      );
    }
    if (diff.snapshotTooOld) {
      io.out(
        `  WARNING: run_summary.sourceCoverage is ${
          diff.snapshotAgeHours?.toFixed(1) ?? '?'
        }h old (tightest threshold ${Math.min(
          ...Object.values(resolveFeedThresholds(env)).map((config) => config.staleThresholdHours),
        )}h); rerun \`securereview data rebuild\`.`,
      );
    }
    if (diff.feedsDiffering.length === 0) {
      io.out('  No feed status differs from stored snapshot.');
    } else {
      for (const row of diff.feedsDiffering) {
        io.out(
          `  ${row.feedKey}: stored=${row.storedStatus} (${row.storedLatest ?? '-'}) -> ` +
            `live=${row.liveStatus} (${row.liveLatest ?? '-'})`,
        );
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
  nowMs?: number,
): Promise<number> {
  const paths = resolveCliPaths(args, env, cwd);
  try {
    const loaded = await loadCoverage(paths.outDir);
    const live = await computeLiveForCli(paths, loaded.report, env, nowMs);
    const diff = diffCoverageReports(live, loaded.report, { env, nowMs });
    const strict = hasFlag(args, '--strict');
    const result = verifyCoverage(live, CORE_FEED_IDS, {
      strict,
      snapshot: loaded.report,
      env,
      nowMs,
    });
    if (hasFlag(args, '--json')) {
      io.out(JSON.stringify({ ...result, strict, outDir: loaded.outDir, live, diff }, null, 2));
    } else {
      for (const warning of result.warnings) io.err(`warning: ${warning}`);
      if (result.ok) {
        io.out(
          strict
            ? `Strict verify passed: all core feeds fresh, CLV available, scoring allowed (snapshot ${loaded.runGeneratedAt ?? '-'})`
            : `All core feeds fresh: ${CORE_FEED_IDS.join(', ')} (snapshot ${loaded.runGeneratedAt ?? '-'})`,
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
  if (!hasFlag(args, '--ppm-dir') && paths.ppmDir) {
    args.push('--ppm-dir', paths.ppmDir);
  }
  if (!hasFlag(args, '--f402-dir') && paths.f402DirForRefresh) {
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

function parseTimestampFlag(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.floor(Number(trimmed));
  const millis = Date.parse(trimmed);
  if (!Number.isFinite(millis)) {
    throw new TypeError(`Invalid ${label} timestamp: ${raw}`);
  }
  return Math.floor(millis / 1000);
}

function parseNonNegIntFlag(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer (got ${raw})`);
  }
  return value;
}

function parsePositiveIntFlag(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer (got ${raw})`);
  }
  return value;
}

async function cmdCollect(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<number> {
  const parsed = parseCollectArgs(args);
  if (!parsed) {
    io.err('Usage: securereview data collect <f402|r2|gslive|gsbuilder> [--no-rebuild]');
    return 1;
  }
  const { target, flagArgs, noRebuild } = parsed;
  if (target === 'f402' && isFantasy402LivePaused(env)) {
    io.err(
      '[PAUSED] Fantasy402 live collection is paused. Set FANTASY402_ALLOW_LIVE=1 to re-enable.',
    );
    return 1;
  }
  if (isEnvLiveNetworkDisabled(env)) {
    io.err(
      `Live network access is disabled by default (AUDIT_TOOLS_LIVE_NETWORK); refusing to run "data collect ${target}".`,
    );
    return 1;
  }
  const paths = resolveCliPaths(flagArgs, env, cwd);
  let refreshPaths = paths;
  try {
    if (target === 'f402') {
      const { fetchFantasy402Bundle, inspectFantasy402BridgeHealth, saveFantasy402Bundle } =
        await import('../audit/fantasy402.ts');
      io.out('Fetching Fantasy402 bridge bundle...');
      const bundle = await fetchFantasy402Bundle({ env, timeoutMs: 15_000 });
      const saved = await saveFantasy402Bundle(paths.f402Dir, bundle);
      io.out(`Saved Fantasy402 bundle: ${saved}`);
      const health = inspectFantasy402BridgeHealth(bundle);
      if (health.degraded) {
        io.err(
          `warning: Fantasy402 bridge upstream degraded (${health.diagnosticCode ?? health.liveStatus ?? 'unavailable'}); saved cached fallback snapshot`,
        );
      }
    } else if (target === 'r2') {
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
    } else {
      const fromUnix = parseTimestampFlag(readFlag(flagArgs, '--from'), '--from');
      const toUnix = parseTimestampFlag(readFlag(flagArgs, '--to'), '--to');
      const maxLogBets = parseNonNegIntFlag(readFlag(flagArgs, '--max-log-bets'), '--max-log-bets');
      const maxEventLogs = parseNonNegIntFlag(
        readFlag(flagArgs, '--max-event-logs'),
        '--max-event-logs',
      );
      const partnerId = parsePositiveIntFlag(readFlag(flagArgs, '--partner-id'), '--partner-id');
      const resolvedDefaults = resolveAuditPaths({ rootDir: cwd, env });
      const targetDir =
        target === 'gslive'
          ? (paths.dataDir ?? resolvedDefaults.gsLiveDir)
          : (paths.ppmDir ?? resolvedDefaults.ppmDir);
      const { collectManagerToolsDomain, saveManagerToolsBundle } =
        await import('../audit/mt-collector.ts');
      io.out(`Fetching ${target} Manager Tools bundle (agent-ok endpoints only)...`);
      const bundle = await collectManagerToolsDomain(target, {
        env,
        timeoutMs: 20_000,
        fromUnix,
        toUnix,
        partnerId,
        maxLogBets,
        maxEventLogs,
        onProgress: (msg) => io.out(`  ${msg}`),
      });
      const saved = await saveManagerToolsBundle(
        targetDir,
        target,
        bundle,
        bundle.source.collectedAt,
      );
      const errorCount = Object.keys(bundle.reportErrors).length;
      io.out(
        `Saved ${target} bundle: ${saved} ` +
          `(bets=${bundle.bets.length}, betLogs=${Object.keys(bundle.betLogs).length}, ` +
          `eventLogs=${Object.keys(bundle.eventLogs).length}, reportErrors=${errorCount})`,
      );
      refreshPaths =
        target === 'gslive' ? { ...paths, dataDir: targetDir } : { ...paths, ppmDir: targetDir };
    }
    if (noRebuild) return 0;
    io.out('Refreshing audit snapshot...');
    return runRefresh(refreshPaths, [], io, env);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function newestInputMtime(paths: CliPaths): Promise<number> {
  let newest = 0;
  const dirs: Array<{ dir: string | undefined; matches: (name: string) => boolean }> = [
    {
      dir: paths.dataDir,
      matches: (name) =>
        isGsLiveBundleFile(name) ||
        /^(bets-.*\.json|events(?:-.*)?\.json|users(?:-.*)?\.json|summary(?:-.*)?\.json|mt-meta\.json|metadata\.json|price-snapshots.*\.json|bet-?logs?(?:-.*)?\.json|event-?logs?(?:-.*)?\.json|activity-?logs?(?:-.*)?\.json|system-?players?(?:-.*)?\.json)$/i.test(
          name,
        ),
    },
    {
      dir: paths.ppmDir,
      matches: (name) => /\.csv$/i.test(name) || isGsBuilderBundleFile(name),
    },
    { dir: paths.f402Dir, matches: (name) => /\.json$/i.test(name) },
    {
      dir: paths.outDir,
      matches: (name) => /^customer[-_]profiles[-_]harvest\.json$/i.test(name),
    },
  ];
  for (const { dir, matches } of dirs) {
    if (!dir) continue;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!matches(entry)) continue;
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
  const hasCollect = hasFlag(args, '--collect');
  const collectTarget = readFlag(args, '--collect');
  if (hasCollect && (collectTarget === undefined || !isCollectTarget(collectTarget))) {
    io.err('--collect must be f402, r2, gslive, or gsbuilder');
    return 1;
  }
  if (collectTarget === 'f402' && isFantasy402LivePaused(env)) {
    io.err(
      '[PAUSED] Fantasy402 live collection is paused. Set FANTASY402_ALLOW_LIVE=1 to re-enable.',
    );
    return 1;
  }
  if (collectTarget && isEnvLiveNetworkDisabled(env)) {
    io.err(
      `Live network access is disabled by default (AUDIT_TOOLS_LIVE_NETWORK); refusing to run "data watch --collect ${collectTarget}".`,
    );
    return 1;
  }
  const once = hasFlag(args, '--once');
  const collectCooldown = createCooldownGate({
    baseFailureMs: 120_000,
    minRateLimitMs: 300_000,
    maxCooldownMs: 1_800_000,
  });
  let stopping = false;
  let lastErrorCode = 0;
  const stop = (): void => {
    stopping = true;
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    while (!stopping) {
      if (collectTarget) {
        if (collectCooldown.isCoolingDown()) {
          io.out(
            `Skipping collect ${collectTarget} (${Math.ceil(collectCooldown.remainingMs() / 1000)}s cooldown remaining)...`,
          );
        } else {
          io.out(`Collecting ${collectTarget} before checking source coverage...`);
          const collectArgs = [
            collectTarget,
            '--out-dir',
            paths.outDir,
            '--f402-dir',
            paths.f402Dir,
            '--no-rebuild',
          ];
          if (paths.dataDir) collectArgs.push('--data-dir', paths.dataDir);
          if (paths.ppmDir) collectArgs.push('--ppm-dir', paths.ppmDir);
          const errLines: string[] = [];
          const teeIo: DataCliIo = {
            out: (line) => io.out(line),
            err: (line) => {
              errLines.push(line);
              io.err(line);
            },
          };
          const collectCode = await cmdCollect(collectArgs, teeIo, env, cwd);
          const combinedErr = errLines.join('\n');
          if (collectCode !== 0) {
            io.err(`collect ${collectTarget} exited with code ${collectCode}`);
            lastErrorCode = collectCode;
            const { status, retryAfterMs } = extractHttpStatusFromError(combinedErr);
            if (status === 429) {
              const waitMs = collectCooldown.recordRateLimit(retryAfterMs, combinedErr);
              io.err(
                `collect ${collectTarget} hit HTTP 429; cooling down ${Math.round(waitMs / 1000)}s`,
              );
            } else {
              const waitMs = collectCooldown.recordFailure(combinedErr || `exit_${collectCode}`);
              io.err(`collect ${collectTarget} failed; cooling down ${Math.round(waitMs / 1000)}s`);
            }
          } else if (combinedErr.includes('bridge upstream degraded')) {
            const waitMs = collectCooldown.recordFailure('bridge_degraded', Date.now(), 300_000);
            io.err(
              `collect ${collectTarget} saw degraded bridge upstream; cooling down ${Math.round(waitMs / 1000)}s`,
            );
          } else {
            collectCooldown.recordSuccess();
          }
        }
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
        if (code !== 0) {
          io.err(`Refresh exited with code ${code}`);
          lastErrorCode = code;
        }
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
    return once ? lastErrorCode : 0;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

async function cmdF402Exports(
  args: readonly string[],
  io: DataCliIo,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<number> {
  const jsonMode = args.includes('--json');
  let dirOverride: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--dir' && args[i + 1]) {
      dirOverride = args[i + 1];
      i += 1;
    }
  }
  const paths = resolveCliPaths(args, env, cwd);
  const dir = dirOverride ?? paths.f402Dir;
  const bundle = await loadFantasy402ManualExports(dir);
  const summary = summarizeFantasy402ManualExports(bundle);
  if (jsonMode) {
    io.out(JSON.stringify({ dir, loaded: summary !== null, exports: summary }, null, 2));
    return 0;
  }
  if (!summary) {
    io.out(
      [
        `No Fantasy402 v43.0.27 manual exports found in ${dir}`,
        'Drop CSV/TSV/JSON exports matching:',
        '  - customer-performance*.csv  (§12 Agent Performance / settled W/L)',
        '  - closing-line*.csv          (§13 14-day Closing Line Analysis)',
        '  - ip-tracker*.csv            (§14 IP Tracker / blocked attempts)',
        '  - deleted-wagers*.csv        (§17 Deleted Wagers / red "i" post-start)',
      ].join('\n'),
    );
    return 0;
  }
  const lines = [`Fantasy402 manual exports (v43.0.27) — ${dir}`];
  if (summary.customerPerformance) {
    const cp = summary.customerPerformance;
    lines.push(
      `  §12 Customer Performance (${summary.loadedFiles.customerPerformance}): ${cp.players} players · net $${cp.totalNetUsd} · vol $${cp.totalVolumeUsd} · hold ${cp.overallHoldPct ?? 'n/a'}% · live-only ${cp.liveBettingOnlyPlayers}`,
    );
  }
  if (summary.closingLineAnalysis) {
    const clv = summary.closingLineAnalysis;
    lines.push(
      `  §13 Closing Line Analysis (${summary.loadedFiles.closingLineAnalysis}): ${clv.players} players · ${clv.totalBets} bets · sharp CLV ${clv.sharpClvPlayers} · avg beat ${clv.avgBeatLinePct}%`,
    );
  }
  if (summary.ipTracker) {
    const ip = summary.ipTracker;
    lines.push(
      `  §14 IP Tracker (${summary.loadedFiles.ipTracker}): ${ip.totalEvents} events · ${ip.sharedIpCount} shared IPs · ${ip.totalBlockedAttempts} blocked attempts (changed line ${ip.changedLineAttempts}, over limit ${ip.overLimitAttempts})`,
    );
  }
  if (summary.deletedWagers) {
    const dw = summary.deletedWagers;
    lines.push(
      `  §17 Deleted Wagers (${summary.loadedFiles.deletedWagers}): ${dw.totalDeleted} deleted (${dw.buyoutDeleted} buyouts) · ${dw.postStartDeleted} post-start ($${dw.postStartRiskUsd} risk)`,
    );
  }
  io.out(lines.join('\n'));
  return 0;
}

function cmdWhere(io: DataCliIo): number {
  io.out(`gsLive (headless agent-ok collector OR authenticated Manager Tools browser tab):
  Headless (requires AUDIT_TOOLS_LIVE_NETWORK=1 + stored session or cookie env):
    securereview data collect gslive
  Browser (full deep pull including metadata/admin tabs):
    1. Open the gsLive Manager Tools page while logged in.
    2. Paste scripts/gslive-collect.browser.js into DevTools Console and run it.
    3. Save the downloaded gslive-audit-bundle-*.json (or bets-*.json) into AUDIT_GSLIVE_DIR
       (default: data/gslive; legacy AUDIT_DATA_DIR still accepted).
  4. Rebuild and check: securereview data rebuild && securereview data status --json

gsBuilder / PPM (prefers JSON collector bundles; falls back to CSV exports):
  Headless (requires AUDIT_TOOLS_LIVE_NETWORK=1 + stored session or cookie env):
    securereview data collect gsbuilder   (writes gsbuilder-audit-bundle-*.json)
  Browser bundle:
    Save gsbuilder-audit-bundle-*.json (legacy ppm-audit-bundle-*.json) into AUDIT_PPM_DIR.
  CSV fallback (Manager Tools → Reports → Bet Report):
    1. Export the 7-day files as bet-report*.csv.
    2. Export full-history/state files as ppm-bets-*.csv, plus ppm-players-*.csv,
       ppm-summary-*.csv and ppm-events-*.csv.
    3. Save them into AUDIT_PPM_DIR (default: data/ppm; legacy AUDIT_GSBUILDER_DIR still accepted).
  4. Rebuild and check: securereview data rebuild && securereview data status --json

R2 feeds (customer-patterns, wagers-by-state, customer-profiles):
  securereview data collect r2   (BookDeskOps MCP auth required; customer-patterns is
  produced upstream by the Sports-desk-ops launchd job — this repo only reads it.)

Fantasy402 live ticker:
  securereview data collect f402

Fantasy402 v43.0.27 manual exports (optional CSV/TSV/JSON in AUDIT_FANTASY402_DIR):
  - customer-performance*.csv | agent-performance*.csv  (§12 settled W/L & hold)
  - closing-line*.csv | clv*.csv | analysis*.csv        (§13 14-day CLV)
  - ip-tracker*.csv                                     (§14 shared IPs & blocked attempts)
  - deleted-wagers*.csv                                 (§17 post-start red "i" deletions)
  Inspect locally: securereview data f402-exports [--json] [--dir <path>]

Environment (never commit secrets):
  AUDIT_GSLIVE_DIR (legacy: AUDIT_DATA_DIR), AUDIT_PPM_DIR (legacy: AUDIT_GSBUILDER_DIR),
  AUDIT_FANTASY402_DIR, AUDIT_OUT_DIR`);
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
  for (const envWarning of [gsLiveDirEnvWarning(env), ppmDirEnvWarning(env)]) {
    if (envWarning) io.err(`warning: ${envWarning}`);
  }
  switch (sub) {
    case 'status':
      return cmdStatus(rest, io, env, cwd, options.nowMs);
    case 'verify':
      return cmdVerify(rest, io, env, cwd, options.nowMs);
    case 'rebuild':
      return cmdRebuild(rest, io, env, cwd);
    case 'collect':
      return cmdCollect(rest, io, env, cwd);
    case 'f402-exports':
      return cmdF402Exports(rest, io, env, cwd);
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
