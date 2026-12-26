#!/usr/bin/env bun
/**
 * Conservative repository secret scan.
 *
 * Scans tracked text files (or staged index blobs with --staged) for common
 * credential shapes and fails closed when a forbidden dotenv path is tracked.
 * Findings never echo the matched credential: only the rule id, file, line and
 * a short redacted preview are printed.
 *
 * Usage:
 *   bun scripts/scan-secrets.ts [--staged] [--root <dir>]
 *
 * Exit: 0 clean, 1 findings, 2 usage/git error.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface SecretFinding {
  file: string;
  line: number;
  rule: string;
  preview: string;
}

interface SecretRule {
  id: string;
  pattern: RegExp;
}

/** Token shapes with very low false-positive rates. Built once; matched per file. */
export const SECRET_RULES: readonly SecretRule[] = [
  {
    id: 'private-key-block',
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  {
    id: 'github-token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  },
  {
    id: 'gitlab-token',
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    id: 'aws-access-key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    id: 'slack-token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    id: 'telegram-bot-token',
    pattern: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
  },
  {
    id: 'openai-key',
    pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    id: 'google-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    id: 'stripe-live-key',
    pattern: /\bsk_live_[0-9a-zA-Z]{24,}\b/g,
  },
  {
    id: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    id: 'generic-secret-assignment',
    pattern: /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?[A-Za-z0-9_-]{32,}/gi,
  },
];

/** Files larger than this are skipped to keep the pre-commit/verify scan fast. */
export const SECRET_SCAN_MAX_BYTES = 5 * 1024 * 1024;

/** True for forbidden dotenv paths (everything `.env*` except `.env.example`). */
export function isForbiddenTrackedPath(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/');
  const base = normalized.split('/').pop() ?? '';
  if (base === '.env.example') return false;
  return base === '.env' || base.startsWith('.env.');
}

function redactMatch(match: string): string {
  const prefix = match.slice(0, Math.min(4, match.length));
  return prefix + '…(' + String(match.length) + ' chars)';
}

/** Scans one text blob and returns line-precise findings with redacted previews. */
export function scanText(filePath: string, text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  if (isForbiddenTrackedPath(filePath)) {
    findings.push({ file: filePath, line: 1, rule: 'tracked-dotenv', preview: '(forbidden path)' });
  }
  if (text.includes('\u0000')) return findings; // binary
  for (const rule of SECRET_RULES) {
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const line = text.slice(0, match.index).split('\n').length;
      findings.push({
        file: filePath,
        line,
        rule: rule.id,
        preview: redactMatch(match[0]),
      });
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  return findings;
}

/** Scans already-read entries (used by tests and alternate file sources). */
export function scanEntries(entries: Iterable<{ path: string; text: string }>): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const entry of entries) findings.push(...scanText(entry.path, entry.text));
  return findings;
}

function runGit(args: string[], root: string, maxBuffer: number): string {
  const result = Bun.spawnSync(['git', ...args], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.byteLength > 0 ? result.stderr.toString().trim() : '';
    throw new Error(stderr || `git exited with code ${result.exitCode}`);
  }
  if (result.stdout.byteLength > maxBuffer) {
    throw new Error(`git output exceeded maxBuffer (${maxBuffer} bytes)`);
  }
  return result.stdout.toString();
}

/**
 * Lists repository files to scan. Full mode covers tracked plus unignored
 * untracked files so a new credential cannot slip past a pre-commit verify;
 * staged mode covers only added/modified index entries.
 */
export function listFiles(root: string, staged: boolean): string[] {
  const output = runGit(
    staged
      ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
      : ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    root,
    64 * 1024 * 1024,
  );
  return output.split('\0').filter(Boolean);
}

/** Reads the staged index blob for a path, or the working-tree file for a full scan. */
function readContent(root: string, filePath: string, staged: boolean): string | null {
  try {
    if (staged) {
      return runGit(['show', ':' + filePath], root, SECRET_SCAN_MAX_BYTES + 1024);
    }
    const full = join(root, filePath);
    if (!existsSync(full)) return null;
    const stats = statSync(full);
    if (!stats.isFile() || stats.size > SECRET_SCAN_MAX_BYTES) return null;
    return readFileSync(full, 'utf8');
  } catch {
    return null;
  }
}

export interface SecretScanResult {
  scannedFiles: number;
  skippedFiles: number;
  findings: SecretFinding[];
}

export function scanRepository(root: string, staged: boolean): SecretScanResult {
  const files = listFiles(root, staged);
  let scannedFiles = 0;
  let skippedFiles = 0;
  const findings: SecretFinding[] = [];
  for (const file of files) {
    const content = readContent(root, file, staged);
    if (content === null) {
      skippedFiles += 1;
      if (isForbiddenTrackedPath(file)) {
        findings.push({
          file,
          line: 1,
          rule: 'tracked-dotenv',
          preview: '(forbidden path)',
        });
      }
      continue;
    }
    if (content.includes('\u0000')) {
      skippedFiles += 1;
      continue;
    }
    scannedFiles += 1;
    findings.push(...scanText(file, content));
  }
  return { scannedFiles, skippedFiles, findings };
}

function main(argv: string[]): number {
  let staged = false;
  let root = process.cwd();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--staged') staged = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next) {
        console.error('--root requires a directory');
        return 2;
      }
      root = resolve(next);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: bun scripts/scan-secrets.ts [--staged] [--root <dir>]');
      return 0;
    } else {
      console.error('Unknown argument: ' + arg);
      return 2;
    }
  }
  let result: SecretScanResult;
  try {
    result = scanRepository(root, staged);
  } catch (error) {
    console.error(
      'Secret scan failed to read git file list:',
      error instanceof Error ? error.message : String(error),
    );
    return 2;
  }
  if (result.findings.length === 0) {
    console.log(
      `Secret scan: ${result.scannedFiles} file(s) scanned` +
        (result.skippedFiles > 0 ? `, ${result.skippedFiles} binary/oversized skipped` : '') +
        '; no findings.',
    );
    return 0;
  }
  for (const finding of result.findings) {
    console.error(`SECRET SCAN ${finding.rule} ${finding.file}:${finding.line} ${finding.preview}`);
  }
  console.error(
    `Secret scan failed: ${result.findings.length} finding(s) in ${result.scannedFiles} scanned file(s). ` +
      'Remove the credential from the repository (and rotate it if it was ever pushed).',
  );
  return 1;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
