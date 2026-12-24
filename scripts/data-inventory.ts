#!/usr/bin/env bun
import { resolve } from 'node:path';

import { buildDataInventory, type DataInventoryReport } from '../src/audit/data-inventory.ts';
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
      `${output.totals.fileCount} files, ${formatBytes(output.totals.totalBytes)}, ` +
      `${output.totals.staleDirectories} stale`,
  );
  console.log(
    `Freshness: ${output.freshness.coherent ? 'COHERENT' : 'INCOHERENT'} ` +
      `(max skew ${output.freshness.maxSkewSec}s, threshold ${output.freshness.thresholdSec}s)`,
  );
  console.log('');
  for (const row of [...output.intake, output.reports]) {
    const status = !row.exists ? 'MISSING' : row.stale ? 'STALE' : 'OK';
    console.log(
      `  [${status.padEnd(7)}] ${row.label.padEnd(24)} ` +
        `${String(row.fileCount).padStart(5)} files  ${formatBytes(row.totalBytes).padStart(9)}  ` +
        `age ${formatAge(row.ageSec).padStart(6)}  ${row.newestFile ?? '-'}`,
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
      const [report, rawSessions] = await Promise.all([
        buildDataInventory({
          rootDir: resolve(import.meta.dirname, '..'),
          dataDir: args.dataDir,
          reportsDir: args.reportsDir,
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

      if (!output.reports.exists || !output.freshness.coherent) {
        process.exitCode = 1;
      } else {
        process.exitCode = 0;
      }
    } catch (error) {
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  }
}
