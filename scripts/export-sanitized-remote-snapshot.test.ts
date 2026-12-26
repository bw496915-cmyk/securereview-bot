import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  assertSanitizedPayloadClean,
  exportSanitizedRemoteSnapshot,
  SANITIZED_EXPORT_SCHEMA_VERSION,
  sanitizeForRemoteExport,
} from './export-sanitized-remote-snapshot.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('export-sanitized-remote-snapshot', () => {
  test('strips forbidden PII/secret keys and redacts IPs and token-shaped strings', () => {
    const cleaned = sanitizeForRemoteExport({
      ticketCount: 42,
      customers: [{ customerId: 'ABC1', login: 'alice', email: 'a@example.com' }],
      apiKey: 'not-allowed',
      password: 'hidden',
      note: 'seen from 198.51.100.24',
      leak: 'token ghp_abcdefghijklmnopqrstuvwxyz1234',
      sourceCoverage: {
        sourceWindowShortfalls: [{ domain: 'gslive', gapMinutes: 10 }],
        scoring: { suppressedRules: ['clv_check'], reasons: ['stale'] },
      },
    }) as Record<string, unknown>;

    expect(cleaned.ticketCount).toBe(42);
    expect(cleaned.customers).toBeUndefined();
    expect(cleaned.apiKey).toBeUndefined();
    expect(cleaned.password).toBeUndefined();
    expect(cleaned.note).toBe('seen from [REDACTED_IP]');
    expect(cleaned.leak).toBe('[REDACTED_SECRET]');
    expect(cleaned.sourceCoverage).toEqual({
      sourceWindowShortfalls: [{ domain: 'gslive', gapMinutes: 10 }],
      scoring: { suppressedRules: ['clv_check'], reasons: ['stale'] },
    });
    expect(() => assertSanitizedPayloadClean(cleaned)).not.toThrow();
    expect(() => assertSanitizedPayloadClean({ playerId: 'X1' })).toThrow(/forbidden key/i);
  });

  test('exports clean aggregate JSON files and manifest SHA-256 digests without mutating source', async () => {
    const src = await mkdtemp(join(tmpdir(), 'sr-exp-src-'));
    const out = await mkdtemp(join(tmpdir(), 'sr-exp-out-'));
    tempDirs.push(src, out);

    await writeFile(
      join(src, 'run_summary.json'),
      JSON.stringify({
        sourceCoverage: {
          sourceWindowShortfalls: [{ domain: 'ppm', shortfallHours: 2 }],
          scoring: { suppressedRules: ['delay_ratio'], reasons: ['window_shortfall'] },
        },
        artifactCoherence: { coherent: true },
        kpis: {
          settledTickets: 120,
          customers: [{ customerId: 'RAW1', login: 'secret-user' }],
          ipAddress: '203.0.113.5',
        },
      }),
      'utf8',
    );
    await writeFile(
      join(src, 'fantasy402_summary.json'),
      JSON.stringify({
        summary: { openLiabilityUsd: 5000, wagers: [{ ticket: 'T1' }] },
      }),
      'utf8',
    );

    const res = await exportSanitizedRemoteSnapshot({ sourceDir: src, outDir: out });
    expect(res.sourceRunSummaryFound).toBe(true);
    expect(res.files.map((f) => f.name)).toEqual([
      'overview.json',
      'freshness.json',
      'data_inventory.json',
      'contract_summary.json',
      'manifest.json',
    ]);

    const overview = JSON.parse(await readFile(join(out, 'overview.json'), 'utf8')) as {
      schemaVersion: string;
      domains: {
        gslive: Record<string, unknown>;
        fantasy402: { metricScope: string; summary: Record<string, unknown> };
      };
    };
    expect(overview.schemaVersion).toBe(SANITIZED_EXPORT_SCHEMA_VERSION);
    expect(overview.domains.gslive.settledTickets).toBe(120);
    expect(overview.domains.gslive.customers).toBeUndefined();
    expect(overview.domains.gslive.ipAddress).toBeUndefined();
    expect(overview.domains.fantasy402.metricScope).toBe('open_liability');
    expect(overview.domains.fantasy402.summary.wagers).toBeUndefined();

    const freshness = JSON.parse(await readFile(join(out, 'freshness.json'), 'utf8')) as {
      sourceCoverage: { scoring: { suppressedRules: string[] } };
    };
    expect(freshness.sourceCoverage.scoring.suppressedRules).toEqual(['delay_ratio']);
  });

  test('redacts IPv6 addresses without corrupting ISO timestamps and fails closed on raw IPs', () => {
    const cleaned = sanitizeForRemoteExport({
      v6Compressed: 'seen from 2001:db8::1',
      v6LinkLocal: 'addr fe80::1ff:fe23:4567:890a',
      v6Loopback: '::1',
      v6Mapped: '::ffff:192.0.2.1',
      timestamp: '2026-12-26T12:00:00Z',
    }) as Record<string, string>;

    expect(cleaned.v6Compressed).toBe('seen from [REDACTED_IP]');
    expect(cleaned.v6LinkLocal).toBe('addr [REDACTED_IP]');
    expect(cleaned.v6Loopback).toBe('[REDACTED_IP]');
    expect(cleaned.v6Mapped).toBe('[REDACTED_IP]');
    expect(cleaned.timestamp).toBe('2026-12-26T12:00:00Z');
    expect(() => assertSanitizedPayloadClean(cleaned)).not.toThrow();

    expect(() => assertSanitizedPayloadClean({ raw: '198.51.100.24' })).toThrow(/IP address/i);
    expect(() => assertSanitizedPayloadClean({ raw: '2001:db8::1' })).toThrow(/IP address/i);
    expect(() => assertSanitizedPayloadClean({ raw: 'fe80::1ff:fe23:4567:890a' })).toThrow(
      /IP address/i,
    );
  });
});
