import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildBetlogMetaReport } from './betlog-meta.ts';
import { buildCustomerAuditReport, writeCustomerAuditOutputs } from './customer-audit.ts';
import { buildDataCompletenessAudit } from './data-completeness.ts';
import { loadInput } from './load.ts';
import { normalizeVigsReport, UPSTREAM_CONTRACT_REGISTRY } from './upstream-contracts.ts';
import {
  AUDIT_OUTPUT_SCHEMA_VERSION,
  readWriterGuard,
  StaleWriterError,
  WRITER_GUARD_FILENAME,
  type WriterBuildStamp,
} from './writer-guard.ts';

describe('PR 3: agent-OK supplement, RBAC matrix, and stale-writer guard', () => {
  test('normalizeVigsReport handles nested maps, array rows, blocked sentinels, and RBAC envelopes', () => {
    const mapReport = normalizeVigsReport({
      G1: { spread: 0.045, total: '*', moneyline: 'BLOCKED' },
      G2: { spread: 0.05 },
    });
    expect(mapReport.blockedReason).toBeNull();
    expect(mapReport.groups).toEqual(['G1', 'G2']);
    expect(mapReport.totalCells).toBe(4);
    expect(mapReport.blockedCells).toBe(2);
    expect(mapReport.pricedCells).toBe(2);

    const arrayReport = normalizeVigsReport({
      r: [
        { groupId: 'GRP_A', market: 'SPREAD', vig: 0.05 },
        { groupName: 'GRP_B', vigs: { total: '*', ml: 0.04 } },
      ],
    });
    expect(arrayReport.groups).toEqual(['GRP_A', 'GRP_B']);
    expect(arrayReport.totalCells).toBe(3);
    expect(arrayReport.blockedCells).toBe(1);
    expect(arrayReport.pricedCells).toBe(2);

    const errReport = normalizeVigsReport({ e: 1, r: [], d: 'Not permitted for agent' });
    expect(errReport.totalCells).toBe(0);
    expect(errReport.blockedReason).toBe('Not permitted for agent');
  });

  test('loadAuditInput passes agent-OK supplement subset into betlog-meta summary and records blocked envelopes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pr3-load-'));
    try {
      const bundle = {
        source: { domain: 'gslive', flavor: 'live', partnerId: 118 },
        metadata: { partner: 118, FLAVOR: 'live' },
        events: [],
        bets: [],
        users: [],
        summary: [],
        groupSettings: [
          {
            name: 'liveDelay',
            dataType: 'number',
            defaultValue: 5,
            settings: { groupBy: 'live', order: 1 },
          },
          {
            groupId: 'G10',
            groupName: 'MAIN_TEMPLATE',
            isTemplate: true,
            isSLE: true,
            liveDelay: 7,
          },
        ],
        partnerConfig: [{ id: '118', name: 'Partner 118', allow: '1' }],
        reportPeriods: ['Today', 'Yesterday', 'Last 7 Days'],
        vigsReport: { G10: { spread: 0.045, total: '*' } },
      };
      await Bun.write(join(dir, 'gslive-audit-bundle-2026-12-24.json'), JSON.stringify(bundle));

      const loaded = await loadInput(dir);
      expect(loaded.agentSupplement?.groupSettings).toHaveLength(1);
      expect(loaded.agentSupplement?.groupSettingSchemas).toHaveLength(1);
      expect(loaded.agentSupplement?.partnerConfig?.id).toBe('118');
      expect(loaded.agentSupplement?.reportPeriods).toEqual(['Today', 'Yesterday', 'Last 7 Days']);
      expect(loaded.agentSupplement?.vigs.totalCells).toBe(2);
      expect(loaded.agentSupplement?.vigs.blockedCells).toBe(1);
      expect(Object.keys(loaded.agentSupplement?.blockedEndpoints ?? {})).toEqual([]);

      const meta = buildBetlogMetaReport([], [], loaded);
      expect(meta.summary.groupSettingsLoaded).toBe(1);
      expect(meta.summary.groupSettingSchemasLoaded).toBe(1);
      expect(meta.summary.hasPartnerConfig).toBe(true);
      expect(meta.summary.reportPeriodsLoaded).toBe(3);
      expect(meta.summary.vigsCellsLoaded).toBe(2);
      expect(meta.summary.vigsBlockedCells).toBe(1);
      expect(meta.summary.supplementBlockedEndpoints).toEqual([]);
      expect(meta.agentSupplement?.reportPeriods).toHaveLength(3);

      // Blocked 403 envelope on an optional supplement key is captured cleanly
      const blockedBundle = {
        ...bundle,
        reportPeriods: { e: 1, r: [], d: 'Forbidden for agent' },
        vigsReport: { e: 1, r: [], d: 'Not permitted for agent' },
      };
      await Bun.write(
        join(dir, 'gslive-audit-bundle-2026-12-24.json'),
        JSON.stringify(blockedBundle),
      );
      const blockedLoaded = await loadInput(dir);
      expect(blockedLoaded.agentSupplement?.blockedEndpoints.reportPeriods).toBe(
        'Forbidden for agent',
      );
      expect(blockedLoaded.agentSupplement?.blockedEndpoints.vigs).toBe('Not permitted for agent');
      const blockedMeta = buildBetlogMetaReport([], [], blockedLoaded);
      expect(blockedMeta.summary.supplementBlockedEndpoints).toEqual(['reportPeriods', 'vigs']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('buildDataCompletenessAudit exposes RBAC matrix covering all 403-agent-blocked endpoints while keeping 8 checks', () => {
    const agentReport = buildDataCompletenessAudit({
      betlogSummary: { canViewLineHistory: false, bundlesLoaded: 0 },
      runSummary: { tickets: 100, clvSnapshots: 0, clvMatchedLegs: 0 },
    });
    expect(agentReport.counts.total).toBe(8);
    expect(agentReport.rbacMatrix.sessionScope).toBe('agent-only');
    expect(agentReport.rbacMatrix.counts.agentOk).toBeGreaterThan(0);
    expect(agentReport.rbacMatrix.counts.agent403).toBe(8);
    expect(agentReport.rbacMatrix.counts.staffOnly).toBe(1);

    const registryBlockedIds = UPSTREAM_CONTRACT_REGISTRY.filter(
      (e) => e.confidence === '403-agent-blocked',
    ).map((e) => e.id);
    for (const id of registryBlockedIds) {
      expect(agentReport.rbacMatrix.doNotChaseOnAgent).toContain(id);
    }

    const clvCheck = agentReport.checks.find((c) => c.id === 'clv_coverage');
    expect(clvCheck?.remediation).toContain('HTTP 403');

    const staffReport = buildDataCompletenessAudit({
      betlogSummary: { canViewLineHistory: true },
    });
    expect(staffReport.rbacMatrix.sessionScope).toBe('staff');
  });

  test('writer-guard records sidecar, allows same/newer writes, and refuses stale schema or timestamp without clobbering', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'pr3-guard-'));
    try {
      const report = buildCustomerAuditReport({
        customerPatterns: null,
        wagersByState: null,
        fantasy402Report: { summary: { asOf: '2026-12-24T00:00:00Z' }, players: [], flags: [] },
        gsLivePlayers: new Map([
          [
            'P1',
            { playerId: 'P1', agent: 'AG1', severity: 'low', tickets: 12, profit: 100, winZ: 2.6 },
          ],
        ]),
        gsBetlog: new Map(),
        gsPatterns: new Map(),
        gsBuilderPlayers: new Map(),
      });

      const vNow: WriterBuildStamp = {
        build_id: `v${AUDIT_OUTPUT_SCHEMA_VERSION}:abc1234:2000`,
        build_ts_ms: 2000,
        schema_version: AUDIT_OUTPUT_SCHEMA_VERSION,
      };
      const vNewer: WriterBuildStamp = {
        build_id: `v${AUDIT_OUTPUT_SCHEMA_VERSION}:def5678:3000`,
        build_ts_ms: 3000,
        schema_version: AUDIT_OUTPUT_SCHEMA_VERSION,
      };
      const vOlderTs: WriterBuildStamp = {
        build_id: `v${AUDIT_OUTPUT_SCHEMA_VERSION}:old0000:1000`,
        build_ts_ms: 1000,
        schema_version: AUDIT_OUTPUT_SCHEMA_VERSION,
      };
      const vOlderSchema: WriterBuildStamp = {
        build_id: `v${AUDIT_OUTPUT_SCHEMA_VERSION - 1}:old0000:99999`,
        build_ts_ms: 99999,
        schema_version: AUDIT_OUTPUT_SCHEMA_VERSION - 1,
      };

      // First write creates sidecar
      await writeCustomerAuditOutputs(outDir, report, { writer: 'test-vnow', stamp: vNow });
      const guard1 = await readWriterGuard(outDir);
      expect(guard1?.build_id).toBe(vNow.build_id);
      expect(guard1?.writer).toBe('test-vnow');

      // Same build re-write succeeds
      await writeCustomerAuditOutputs(outDir, report, { writer: 'test-vnow-2', stamp: vNow });
      expect((await readWriterGuard(outDir))?.writer).toBe('test-vnow-2');

      // Newer build advances sidecar
      await writeCustomerAuditOutputs(outDir, report, { writer: 'test-newer', stamp: vNewer });
      expect((await readWriterGuard(outDir))?.build_id).toBe(vNewer.build_id);

      const sentinelCsv = await readFile(join(outDir, 'customer_audit.csv'), 'utf8');
      await Bun.write(join(outDir, 'customer_audit.csv'), 'SENTINEL_KEEP_ME\n');

      // Older timestamp refused without touching customer_audit.csv
      await expect(
        writeCustomerAuditOutputs(outDir, report, { writer: 'stale-ts', stamp: vOlderTs }),
      ).rejects.toBeInstanceOf(StaleWriterError);
      expect(await readFile(join(outDir, 'customer_audit.csv'), 'utf8')).toBe('SENTINEL_KEEP_ME\n');

      // Older schema_version refused even when build_ts_ms is larger
      await expect(
        writeCustomerAuditOutputs(outDir, report, { writer: 'stale-schema', stamp: vOlderSchema }),
      ).rejects.toBeInstanceOf(StaleWriterError);
      expect(await readFile(join(outDir, 'customer_audit.csv'), 'utf8')).toBe('SENTINEL_KEEP_ME\n');

      // Guard file remains untouched at vNewer
      const sidecarRaw = JSON.parse(
        await readFile(join(outDir, WRITER_GUARD_FILENAME), 'utf8'),
      ) as { build_id: string };
      expect(sidecarRaw.build_id).toBe(vNewer.build_id);
      expect(sentinelCsv.length).toBeGreaterThan(0);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
