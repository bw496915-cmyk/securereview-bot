/**
 * Offline PII/secret-stripping exporter that converts local SecureBot audit reports
 * into sanitized aggregate JSON files suitable for uploading to R2 for the
 * always-on Cloudflare Worker remote MCP server (`workers/remote-audit-mcp`).
 *
 * Rules enforced:
 * - Never mutates `reports/`.
 * - Never emits raw customer/player rows, IPs, credentials, tokens, or emails.
 * - Preserves `sourceCoverage` as sole freshness authority (including
 *   `sourceWindowShortfalls` and `scoring.suppressedRules`).
 * - Keeps domain units strictly separate (`gslive`, `gsbuilder`, `fantasy402`).
 * - Fails closed via `assertSanitizedPayloadClean` before writing outputs.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildManagerToolsContractReport } from '../src/audit/manager-tools-contract.ts';

export const SANITIZED_EXPORT_SCHEMA_VERSION = 'securereview-sanitized-remote/1.0.0' as const;

const FORBIDDEN_KEY_NAMES = new Set([
  'customers',
  'players',
  'wagers',
  'tickets',
  'legs',
  'flaggedplayers',
  'ips',
  'ipaddresses',
  'ipaddress',
  'password',
  'pass',
  'token',
  'cookie',
  'cookies',
  'secret',
  'apikey',
  'authorization',
  'email',
  'phone',
  'customerid',
  'playerid',
  'login',
  'username',
  'ssn',
]);

const IPV4_SOURCE = String.raw`\b(?:\d{1,3}\.){3}\d{1,3}\b`;
const IPV6_SOURCE = String.raw`(?<![A-Za-z0-9:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6}|::(?:[Ff]{4}(?::0{1,4})?:)?(?:\d{1,3}\.){3}\d{1,3}|:(?::[0-9A-Fa-f]{1,4}){1,7})(?![A-Za-z0-9:])`;
const IPV4_REPLACE_RE = new RegExp(IPV4_SOURCE, 'g');
const IPV6_REPLACE_RE = new RegExp(IPV6_SOURCE, 'g');
const IPV4_TEST_RE = new RegExp(IPV4_SOURCE);
const IPV6_TEST_RE = new RegExp(IPV6_SOURCE);
const SECRET_VALUE_RE =
  /\b(?:ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.)/;

function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEY_NAMES.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

export function sanitizeForRemoteExport(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (SECRET_VALUE_RE.test(value)) return '[REDACTED_SECRET]';
    return value
      .replace(IPV6_REPLACE_RE, '[REDACTED_IP]')
      .replace(IPV4_REPLACE_RE, '[REDACTED_IP]');
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForRemoteExport(item));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenKey(key)) continue;
    out[key] = sanitizeForRemoteExport(entry);
  }
  return out;
}

export function assertSanitizedPayloadClean(value: unknown, path = '$'): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (SECRET_VALUE_RE.test(value)) {
      throw new Error(`Sanitization gate failed: secret-shaped string survived at ${path}`);
    }
    if (IPV6_TEST_RE.test(value) || IPV4_TEST_RE.test(value)) {
      throw new Error(`Sanitization gate failed: IP address survived at ${path}`);
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertSanitizedPayloadClean(value[i], `${path}[${i}]`);
    }
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenKey(key)) {
      throw new Error(
        `Sanitization gate failed: forbidden key "${key}" survived at ${path}.${key}`,
      );
    }
    assertSanitizedPayloadClean(entry, `${path}.${key}`);
  }
}

async function readJsonIfPresent(path: string): Promise<Record<string, unknown> | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  const parsed: unknown = await file.json();
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface ExportSanitizedRemoteSnapshotResult {
  outDir: string;
  files: Array<{ name: string; bytes: number; sha256: string }>;
  sourceRunSummaryFound: boolean;
}

export async function exportSanitizedRemoteSnapshot(
  options: {
    sourceDir?: string;
    outDir?: string;
  } = {},
): Promise<ExportSanitizedRemoteSnapshotResult> {
  const sourceDir = options.sourceDir ?? join('reports', 'audit', 'latest');
  const outDir = options.outDir ?? join('dist', 'remote-mcp-snapshot');

  const runSummary = await readJsonIfPresent(join(sourceDir, 'run_summary.json'));
  const ppmSummary = await readJsonIfPresent(join(sourceDir, 'ppm_summary.json'));
  const f402Summary = await readJsonIfPresent(join(sourceDir, 'fantasy402_summary.json'));

  const freshnessRaw = {
    schemaVersion: SANITIZED_EXPORT_SCHEMA_VERSION,
    freshnessAuthority: 'sourceCoverage',
    sourceCoverage: runSummary?.sourceCoverage ?? null,
    artifactCoherence: runSummary?.artifactCoherence ?? null,
    reportWindow: runSummary?.reportWindow ?? null,
    lifetimeFieldsAreUnmeasuredPlaceholders:
      runSummary?.lifetimeFieldsAreUnmeasuredPlaceholders ?? null,
  };

  const overviewRaw = {
    schemaVersion: SANITIZED_EXPORT_SCHEMA_VERSION,
    mode: 'sanitized-aggregate',
    unitSeparationNote:
      'gslive (settled tickets/legs), gsbuilder/ppm (prematch props/SGP), and fantasy402 (open_liability) are kept separate and never summed together.',
    sourceCoverage: runSummary?.sourceCoverage ?? null,
    domains: {
      gslive: runSummary?.kpis ?? runSummary?.summary ?? null,
      gsbuilder: ppmSummary?.summary ?? ppmSummary?.kpis ?? null,
      fantasy402: {
        metricScope: 'open_liability',
        summary: f402Summary?.summary ?? f402Summary?.kpis ?? null,
      },
    },
  };

  const inventoryRaw = {
    schemaVersion: SANITIZED_EXPORT_SCHEMA_VERSION,
    sourceRunSummaryFound: runSummary !== null,
    availableSummaries: {
      runSummary: runSummary !== null,
      ppmSummary: ppmSummary !== null,
      fantasy402Summary: f402Summary !== null,
    },
    sourceCoverage: runSummary?.sourceCoverage ?? null,
    artifactCoherence: runSummary?.artifactCoherence ?? null,
  };

  const contractRaw = {
    schemaVersion: SANITIZED_EXPORT_SCHEMA_VERSION,
    contract: buildManagerToolsContractReport({ topic: 'channels' }),
  };

  const sanitizedPayloads: Array<{ name: string; payload: unknown }> = [
    { name: 'overview.json', payload: sanitizeForRemoteExport(overviewRaw) },
    { name: 'freshness.json', payload: sanitizeForRemoteExport(freshnessRaw) },
    { name: 'data_inventory.json', payload: sanitizeForRemoteExport(inventoryRaw) },
    { name: 'contract_summary.json', payload: sanitizeForRemoteExport(contractRaw) },
  ];

  await mkdir(outDir, { recursive: true });
  const files: Array<{ name: string; bytes: number; sha256: string }> = [];

  for (const item of sanitizedPayloads) {
    assertSanitizedPayloadClean(item.payload);
    const json = JSON.stringify(item.payload, null, 2) + '\n';
    await writeFile(join(outDir, item.name), json, 'utf8');
    files.push({
      name: item.name,
      bytes: Buffer.byteLength(json, 'utf8'),
      sha256: await sha256Hex(json),
    });
  }

  const manifest = {
    schemaVersion: SANITIZED_EXPORT_SCHEMA_VERSION,
    files,
  };
  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
  await writeFile(join(outDir, 'manifest.json'), manifestJson, 'utf8');
  files.push({
    name: 'manifest.json',
    bytes: Buffer.byteLength(manifestJson, 'utf8'),
    sha256: await sha256Hex(manifestJson),
  });

  return {
    outDir,
    files,
    sourceRunSummaryFound: runSummary !== null,
  };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  let sourceDir: string | undefined;
  let outDir: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--source' && args[i + 1]) {
      sourceDir = args[i + 1];
      i += 1;
    } else if (args[i] === '--out' && args[i + 1]) {
      outDir = args[i + 1];
      i += 1;
    }
  }
  const result = await exportSanitizedRemoteSnapshot({ sourceDir, outDir });
  process.stdout.write(
    JSON.stringify({
      event: 'sanitized-remote-snapshot-exported',
      outDir: result.outDir,
      sourceRunSummaryFound: result.sourceRunSummaryFound,
      fileCount: result.files.length,
    }) + '\n',
  );
}
