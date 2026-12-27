#!/usr/bin/env bun
/**
 * CLI for the native zero-dependency dead-code auditor.
 *
 * Usage:
 *   bun scripts/audit-dead-code.ts [--root <dir>] [--json] [--check] [--strict] [--baseline [path]] [--write-baseline [path]] [--no-tsc] [--include-test-only] [--include-over-exported] [--max-findings <n>]
 *
 * Exit codes:
 *   0 = clean (or warnings only without --strict / within --baseline ratchet)
 *   1 = --check failed (errors > 0), --strict failed (errors + warnings > 0), or --baseline ratchet regressed
 *   2 = invalid usage or unexpected error
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import {
  auditDeadCode,
  buildDeadCodeBaseline,
  type DeadCodeAuditOptions,
  DEFAULT_DEADCODE_BASELINE_REL_PATH,
  evaluateDeadCodeRatchet,
  formatDeadCodeAuditText,
  formatDeadCodeRatchetText,
  parseDeadCodeBaseline,
} from '../src/core/dead-code-audit.ts';

export interface AuditDeadCodeCliOptions {
  rootDir?: string;
  json: boolean;
  check: boolean;
  strict: boolean;
  baselinePath?: string;
  writeBaselinePath?: string;
  includeTsc: boolean;
  includeTestOnly: boolean;
  includeOverExported: boolean;
  maxFindings?: number;
  help: boolean;
}

export interface AuditDeadCodeCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  tscRunner?: DeadCodeAuditOptions['tscRunner'];
}

export function auditDeadCodeHelpText(): string {
  return [
    'Native Zero-Dependency Dead-Code Audit CLI',
    '',
    'Usage:',
    '  bun scripts/audit-dead-code.ts [options]',
    '  bun audit-cli.ts deadcode [options]',
    '',
    'Options:',
    '  --root <dir>             Project root directory (default: current directory)',
    '  --json                   Emit full JSON report (includes test-only & over-exported)',
    '  --check                  Exit with code 1 when any error finding is present',
    '  --strict                 Exit with code 1 when any error or warning finding is present',
    `  --baseline [path]        Ratchet against module/group warning baseline (default: ${DEFAULT_DEADCODE_BASELINE_REL_PATH})`,
    `  --write-baseline [path]  Write/update deadcode warning baseline JSON (default: ${DEFAULT_DEADCODE_BASELINE_REL_PATH})`,
    '  --no-tsc                 Skip `bun check --noUnusedLocals --noUnusedParameters`',
    '  --include-test-only      Include info-level test-only exports in text output',
    '  --include-over-exported  Include info-level internal-only exports in text output',
    '  --max-findings <n>       Cap findings printed in text output (default: 50)',
    '  --help, -h               Show this help',
    '',
    'Examples:',
    '  bun run deadcode:audit',
    '  bun run deadcode:check',
    '  bun run deadcode:ratchet',
    '  bun scripts/audit-dead-code.ts --json --no-tsc',
  ].join('\n');
}

export function parseAuditDeadCodeArgs(
  argv: readonly string[],
): { ok: true; options: AuditDeadCodeCliOptions } | { ok: false; error: string } {
  let rootDir: string | undefined;
  let json = false;
  let check = false;
  let strict = false;
  let baselinePath: string | undefined;
  let writeBaselinePath: string | undefined;
  let includeTsc = true;
  let includeTestOnly = false;
  let includeOverExported = false;
  let maxFindings: number | undefined;
  let help = false;

  const parsePositiveInt = (raw: string): number | null => {
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  };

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
    } else if (arg === '--baseline') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        baselinePath = next;
        i += 1;
      } else {
        baselinePath = DEFAULT_DEADCODE_BASELINE_REL_PATH;
      }
    } else if (arg.startsWith('--baseline=')) {
      const val = arg.slice('--baseline='.length).trim();
      baselinePath = val || DEFAULT_DEADCODE_BASELINE_REL_PATH;
    } else if (arg === '--write-baseline') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        writeBaselinePath = next;
        i += 1;
      } else {
        writeBaselinePath = DEFAULT_DEADCODE_BASELINE_REL_PATH;
      }
    } else if (arg.startsWith('--write-baseline=')) {
      const val = arg.slice('--write-baseline='.length).trim();
      writeBaselinePath = val || DEFAULT_DEADCODE_BASELINE_REL_PATH;
    } else if (arg === '--no-tsc') {
      includeTsc = false;
    } else if (arg === '--include-test-only') {
      includeTestOnly = true;
    } else if (arg === '--include-over-exported') {
      includeOverExported = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next) return { ok: false, error: '--root requires a directory path' };
      rootDir = resolve(next);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      const val = arg.slice('--root='.length).trim();
      if (!val) return { ok: false, error: '--root requires a directory path' };
      rootDir = resolve(val);
    } else if (arg === '--max-findings') {
      const next = argv[i + 1];
      const parsed = next ? parsePositiveInt(next) : null;
      if (parsed === null)
        return { ok: false, error: '--max-findings requires a positive integer' };
      maxFindings = parsed;
      i += 1;
    } else if (arg.startsWith('--max-findings=')) {
      const parsed = parsePositiveInt(arg.slice('--max-findings='.length).trim());
      if (parsed === null)
        return { ok: false, error: '--max-findings requires a positive integer' };
      maxFindings = parsed;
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
      ...(baselinePath ? { baselinePath } : {}),
      ...(writeBaselinePath ? { writeBaselinePath } : {}),
      includeTsc,
      includeTestOnly,
      includeOverExported,
      ...(maxFindings !== undefined ? { maxFindings } : {}),
      help,
    },
  };
}

export async function runAuditDeadCodeCli(
  argv: readonly string[],
  io: AuditDeadCodeCliIo = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
): Promise<number> {
  const parsed = parseAuditDeadCodeArgs(argv);
  if (!parsed.ok) {
    io.err(parsed.error);
    return 2;
  }
  const { options } = parsed;
  if (options.help) {
    io.out(auditDeadCodeHelpText());
    return 0;
  }

  const effectiveRoot = options.rootDir ?? process.cwd();
  const report = await auditDeadCode({
    ...(options.rootDir ? { rootDir: options.rootDir } : {}),
    includeTsc: options.includeTsc,
    includeTestOnly: options.includeTestOnly || options.json,
    includeOverExported: options.includeOverExported || options.json,
    ...(io.tscRunner ? { tscRunner: io.tscRunner } : {}),
  });

  if (options.writeBaselinePath) {
    const targetPath = resolve(effectiveRoot, options.writeBaselinePath);
    const baseline = buildDeadCodeBaseline(report);
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
    if (options.json) {
      io.out(JSON.stringify({ report, baselinePath: targetPath, baseline }, null, 2));
    } else {
      io.out(
        `Wrote deadcode baseline (${baseline.totalWarnings} warning(s) across ${Object.keys(baseline.byModule).length} module(s)) to ${targetPath}`,
      );
    }
    return report.summary.errors > 0 ? 1 : 0;
  }

  let ratchetResult: ReturnType<typeof evaluateDeadCodeRatchet> | null = null;
  if (options.baselinePath) {
    const resolvedBaseline =
      options.baselinePath === DEFAULT_DEADCODE_BASELINE_REL_PATH
        ? join(effectiveRoot, DEFAULT_DEADCODE_BASELINE_REL_PATH)
        : resolve(effectiveRoot, options.baselinePath);
    try {
      const raw = JSON.parse(await readFile(resolvedBaseline, 'utf8')) as unknown;
      const baseline = parseDeadCodeBaseline(raw);
      ratchetResult = evaluateDeadCodeRatchet(report, baseline);
    } catch (err) {
      io.err(
        `Failed to load deadcode baseline (${resolvedBaseline}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return 2;
    }
  }

  if (options.json) {
    io.out(JSON.stringify(ratchetResult ? { ...report, ratchet: ratchetResult } : report, null, 2));
  } else {
    io.out(
      formatDeadCodeAuditText(report, {
        ...(options.maxFindings !== undefined ? { maxFindings: options.maxFindings } : {}),
        includeTestOnly: options.includeTestOnly,
        includeOverExported: options.includeOverExported,
      }),
    );
    if (ratchetResult) {
      io.out('');
      io.out(formatDeadCodeRatchetText(ratchetResult));
    }
  }

  if (ratchetResult && !ratchetResult.passed) return 1;
  if (options.strict && report.summary.errors + report.summary.warnings > 0) return 1;
  if (options.check && report.summary.errors > 0) return 1;
  return 0;
}

if (import.meta.main) {
  runAuditDeadCodeCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
