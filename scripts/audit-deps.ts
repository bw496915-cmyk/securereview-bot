#!/usr/bin/env bun
/**
 * CLI for auditing Bun PM, workspaces, catalogs, bunfig.toml, and bun.lock (Bun.JSONC).
 *
 * Usage:
 *   bun scripts/audit-deps.ts [--root <dir>] [--json] [--check] [--strict] [--no-pm] [--live-audit]
 *
 * Exit codes:
 *   0 = clean (or warnings only without --strict)
 *   1 = --check failed (errors > 0) or --strict failed (errors + warnings > 0)
 *   2 = invalid usage or unexpected error
 */
import { resolve } from 'node:path';

import { auditBunDependencies, formatBunDependencyAuditText } from '../src/core/bun-deps-audit.ts';

export interface AuditDepsCliOptions {
  rootDir?: string;
  json: boolean;
  check: boolean;
  strict: boolean;
  includePm: boolean;
  includeLiveAudit: boolean;
  help: boolean;
}

export interface AuditDepsCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  pmRunner?: Parameters<typeof auditBunDependencies>[0] extends infer O
    ? O extends { pmRunner?: infer R }
      ? R
      : never
    : never;
}

export function auditDepsHelpText(): string {
  return [
    'Bun Dependency, Workspace, Catalog & Lockfile Audit CLI',
    '',
    'Usage:',
    '  bun scripts/audit-deps.ts [options]',
    '  bun audit-cli.ts deps [options]',
    '',
    'Options:',
    '  --root <dir>     Project root directory (default: current directory)',
    '  --json           Emit full JSON report instead of formatted text',
    '  --check          Exit with code 1 when any error finding is present',
    '  --strict         Exit with code 1 when any error or warning finding is present',
    '  --no-pm          Skip local `bun pm` subprocess checks (static JSONC/TOML only)',
    '  --live-audit     Opt in to network-based `bun audit --json` (and `bun pm scan` if configured)',
    '  --help, -h       Show this help',
    '',
    'Examples:',
    '  bun run deps:audit',
    '  bun run deps:check',
    '  bun scripts/audit-deps.ts --json --no-pm',
  ].join('\n');
}

export function parseAuditDepsArgs(
  argv: readonly string[],
): { ok: true; options: AuditDepsCliOptions } | { ok: false; error: string } {
  let rootDir: string | undefined;
  let json = false;
  let check = false;
  let strict = false;
  let includePm = true;
  let includeLiveAudit = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--check') {
      check = true;
    } else if (arg === '--strict') {
      strict = true;
      check = true;
    } else if (arg === '--no-pm') {
      includePm = false;
    } else if (arg === '--live-audit') {
      includeLiveAudit = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next) return { ok: false, error: '--root requires a directory path' };
      rootDir = resolve(next);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      const val = arg.slice('--root='.length).trim();
      if (!val) return { ok: false, error: '--root requires a directory path' };
      rootDir = resolve(val);
    } else {
      return { ok: false, error: `Unknown argument: ${arg}` };
    }
  }

  return {
    ok: true,
    options: {
      ...(rootDir ? { rootDir } : {}),
      json,
      check,
      strict,
      includePm,
      includeLiveAudit,
      help,
    },
  };
}

export async function runAuditDepsCli(
  argv: readonly string[],
  io: AuditDepsCliIo = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
): Promise<number> {
  const parsed = parseAuditDepsArgs(argv);
  if (!parsed.ok) {
    io.err(`deps: ${parsed.error}`);
    return 2;
  }
  const opts = parsed.options;
  if (opts.help) {
    io.out(auditDepsHelpText());
    return 0;
  }
  try {
    const report = await auditBunDependencies({
      rootDir: opts.rootDir,
      includePm: opts.includePm,
      includeLiveAudit: opts.includeLiveAudit,
      ...(io.pmRunner ? { pmRunner: io.pmRunner } : {}),
    });
    if (opts.json) {
      io.out(JSON.stringify(report, null, 2));
    } else {
      io.out(formatBunDependencyAuditText(report));
    }
    if (opts.strict && (report.summary.errors > 0 || report.summary.warnings > 0)) {
      return 1;
    }
    if (opts.check && report.summary.errors > 0) {
      return 1;
    }
    return 0;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 2;
  }
}

if (import.meta.main) {
  runAuditDepsCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    });
}
