#!/usr/bin/env bun
import { resolve } from 'node:path';

import { buildDataInventory, type DataInventoryReport } from '../src/audit/data-inventory.ts';
import { resolveAuditPaths } from '../src/core/audit-paths.ts';
import {
  getManagerToolsAuthStatusAsync,
  type ManagerToolsAuthStatus,
} from '../src/mcp/manager-tools-session.ts';

interface CliArgs {
  readonly json: boolean;
  readonly staleAfterHours: number;
  readonly includeSessions: boolean;
  readonly includeRollup: boolean;
  readonly reportsDir?: string;
  readonly dataDir?: string;
}

interface SafeSessionSummary {
  readonly domain: ManagerToolsAuthStatus['domain'];
  readonly channel: ManagerToolsAuthStatus['channel'];
  readonly host: ManagerToolsAuthStatus['host'];
  readonly status: ManagerToolsAuthStatus['status'];
  readonly authMode: ManagerToolsAuthStatus['authMode'];
  readonly hasCredentials: boolean;
  readonly hasStoredSession: boolean;
  readonly partner: string | null;
  readonly permissionCount: number | null;
  readonly sessionUpdatedAt: string | null;
}

interface CliOutput extends DataInventoryReport {
  readonly sessions: SafeSessionSummary[] | null;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let json = false;
  let staleAfterHours = 24;
  let includeSessions = true;
  let includeRollup = true;
  let reportsDir: string | undefined;
  let dataDir: string | undefined;

  for (const arg of argv) {
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--no-sessions') {
      includeSessions = false;
      continue;
    }
    if (arg === '--no-rollup') {
      includeRollup = false;
      continue;
    }
    if (arg.startsWith('--stale-hours=')) {
      const n = Number(arg.slice('--stale-hours='.length));
      if (!Number.isFinite(n) || n < 0.1 || n > 720) {
        throw new Error('--stale-hours must be a number between 0.1 and 720');
      }
      staleAfterHours = n;
      continue;
    }
    if (arg.startsWith('--reports-dir=')) {
      const val = arg.slice('--reports-dir='.length).trim();
      if (!val) throw new Error('--reports-dir requires a non-empty path');
      reportsDir = resolve(val);
      continue;
    }
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (!val) throw new Error('--data-dir requires a non-empty path');
      dataDir = resolve(val);
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { json, staleAfterHours, includeSessions, includeRollup, reportsDir, dataDir };
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatAge(ageSec: number | null): string {
  if (ageSec === null) return '-';
  if (ageSec < 60) return `${ageSec}s`;
  if (ageSec < 3600) return `${Math.round(ageSec / 60)}m`;
  if (ageSec < 86400) return `${(ageSec / 3600).toFixed(1)}h`;
  return `${(ageSec / 86400).toFixed(1)}d`;
}

function printTextReport(output: CliOutput): void {
  console.log(`Data & Report Inventory — ${output.generatedAt}`);
  console.log(
    `Totals: ${output.totals.directoriesPresent}/${output.totals.directoriesTotal} dirs, ` +
      `${output.totals.fileCount} files, ${formatBytes(output.totals.totalBytes)}`,
  );
  console.log(
    `Artifact rebuild: ${output.artifactCoherence.coherent ? 'COHERENT' : 'INCOHERENT'} ` +
      `(mtime only, max skew ${output.artifactCoherence.maxSkewSec}s, ` +
      `threshold ${output.artifactCoherence.thresholdSec}s)`,
  );
  const coverage = output.sourceCoverage;
  if (coverage) {
    console.log(
      `Source coverage: ${coverage.status.toUpperCase()} — ${coverage.staleFeeds.length} stale, ` +
        `${coverage.missingFeeds.length} missing ` +
        `(computed from raw record timestamps, not artifact mtimes)`,
    );
    for (const feed of coverage.feeds) {
      if (feed.id.startsWith('stream.') || feed.id === 'clv') continue;
      const latest = feed.latestRecordAt
        ? feed.latestRecordAt.replace('T', ' ').slice(0, 19) + 'Z'
        : '-';
      const age = feed.ageHours === null ? '-' : formatAge(Math.round(feed.ageHours * 3600));
      console.log(
        `  [${feed.status.toUpperCase().padEnd(7)}] ${feed.label.padEnd(24)} latest ${latest.padEnd(21)} ` +
          `snap age ${age.padStart(6)}  threshold ${String(feed.staleThresholdHours).padStart(2)}h  ` +
          feed.coverageSource,
      );
    }
    if (coverage.sourceWindowShortfalls.length > 0) {
      console.log(
        `  Window shortfalls: ${coverage.sourceWindowShortfalls.join(', ')} ` +
          `(report window ends ${coverage.reportWindow.to ?? '-'})`,
      );
    }
    const p = coverage.profiles;
    console.log(
      `  Profiles: ${p.profilesMatched}/${p.auditUniverse} matched` +
        (p.matchRatePct !== null ? ` (${p.matchRatePct}%)` : '') +
        ` · lifetimeNet fill ${p.lifetimeNetNonZero}/${p.harvestProfiles}` +
        ` · lifetimeVolume ${p.lifetimeVolumeNonZero}/${p.harvestProfiles}` +
        ` · measuredClv ${p.measuredClvBpsNonZero}/${p.harvestProfiles}` +
        ` · delay ${p.measuredDelaySecNonZero}/${p.harvestProfiles}` +
        ` · wagerLimit ${p.wagerLimitUsdNonZero}/${p.harvestProfiles}`,
    );
    console.log(
      `  CLV: ${coverage.clv.available ? 'available' : 'UNAVAILABLE — ' + coverage.clv.message} ` +
        `(priceSnapshots=${coverage.clv.priceSnapshots}, eventLogs=${coverage.clv.eventLogs})`,
    );
    console.log(
      `  Missing streams: ${coverage.missingStreams.missing.length > 0 ? coverage.missingStreams.missing.join(', ') : 'none'}`,
    );
    console.log(
      `  Scoring: ${coverage.scoring.status}` +
        (coverage.scoring.suppressedRules.length > 0
          ? ` — suppressed: ${coverage.scoring.suppressedRules.join(', ')}`
          : ''),
    );
  } else {
    console.log(
      'Source coverage: NOT COMPUTED — run_summary.json has no sourceCoverage; run `bun run audit:refresh`',
    );
  }
  console.log('');
  const feedByDirectory: Record<string, string> = {
    gslive: 'gsLive.bets',
    ppm: 'gsBuilder.bets',
    fantasy402: 'fantasy402.live',
  };
  for (const row of [...output.intake, output.reports]) {
    const feedId = feedByDirectory[row.id];
    const feed = feedId && coverage ? coverage.feeds.find((f) => f.id === feedId) : undefined;
    // Directory file-scan staleness is debug info only; status comes from source coverage.
    const status = feed ? feed.status.toUpperCase() : !row.exists ? 'MISSING' : 'LISTED';
    console.log(
      `  [${status.padEnd(7)}] ${row.label.padEnd(24)} ` +
        `${String(row.fileCount).padStart(5)} files  ${formatBytes(row.totalBytes).padStart(9)}  ` +
        `scan age ${formatAge(row.ageSec).padStart(6)}  ${row.newestFile ?? '-'}`,
    );
  }
  if (output.sessions) {
    console.log('');
    console.log('Manager Tools Sessions:');
    for (const s of output.sessions) {
      const perms = s.permissionCount === null ? '-' : String(s.permissionCount);
      console.log(
        `  [${s.status.padEnd(13)}] ${s.channel.padEnd(22)} mode=${s.authMode} ` +
          `partner=${s.partner ?? '-'} perms=${perms}`,
      );
    }
  }
  if (output.warnings.length > 0) {
    console.log('');
    console.log('Warnings:');
    for (const w of output.warnings) {
      console.log(`  - ${w}`);
    }
  }
}

async function runInventoryCli(args: CliArgs): Promise<void> {
  const rootDir = resolve(import.meta.dirname, '..');
  const resolvedPaths = resolveAuditPaths({
    rootDir,
    env: process.env,
    flags: { reportsDir: args.reportsDir },
  });
  // Explicit --data-dir is a data root; do not let an env gsLive override split the inventory.
  const envGsLiveDir =
    resolvedPaths.sources.gsLive === 'env' ||
    resolvedPaths.sources.gsLive === 'legacy-env' ||
    resolvedPaths.sources.gsLive === 'legacy-dir'
      ? resolvedPaths.gsLiveDir
      : undefined;
  const gsLiveDir = args.dataDir === undefined ? envGsLiveDir : undefined;
  const r2Dir =
    args.dataDir === undefined && resolvedPaths.sources.r2 === 'env'
      ? resolvedPaths.r2Dir
      : undefined;
  const [report, rawSessions] = await Promise.all([
    buildDataInventory({
      rootDir,
      dataDir: args.dataDir,
      gsLiveDir,
      r2Dir,
      reportsDir: resolvedPaths.outDir,
      staleAfterSec: Math.round(args.staleAfterHours * 3600),
      includeRollup: args.includeRollup,
    }),
    args.includeSessions
      ? Promise.all([
          getManagerToolsAuthStatusAsync('gslive'),
          getManagerToolsAuthStatusAsync('gsbuilder'),
        ])
      : Promise.resolve(null),
  ]);

  const sessions: SafeSessionSummary[] | null = rawSessions
    ? rawSessions.map((s) => ({
        domain: s.domain,
        channel: s.channel,
        host: s.host,
        status: s.status,
        authMode: s.authMode,
        hasCredentials: s.hasCredentials,
        hasStoredSession: s.hasStoredSession,
        partner: s.partner,
        permissionCount: s.permissionCount,
        sessionUpdatedAt: s.sessionUpdatedAt,
      }))
    : null;

  const output: CliOutput = { ...report, sessions };
  if (args.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    printTextReport(output);
  }

  // Source coverage is the freshness authority; artifact mtime coherence is debug only.
  if (!output.reports.exists || output.sourceCoverage?.status !== 'fresh') {
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
  }
}

if (import.meta.main) {
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      process.exitCode = sig === 'SIGINT' ? 130 : 143;
    });
  }

  let args: CliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
    args = null as unknown as CliArgs;
  }

  if (args) {
    try {
      await runInventoryCli(args);
    } catch (error) {
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  }
}
