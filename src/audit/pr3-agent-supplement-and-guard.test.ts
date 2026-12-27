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

  test('buildDataCompletenessAudit exposes RBAC matrix covering all 403-agent-blocked endpoints while keeping 9 checks', () => {
    const agentReport = buildDataCompletenessAudit({
      betlogSummary: { canViewLineHistory: false, bundlesLoaded: 0 },
      runSummary: { tickets: 100, clvSnapshots: 0, clvMatchedLegs: 0 },
    });
    expect(agentReport.counts.total).toBe(9);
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

  test('separates RBAC-denied optional reports from fatal reportErrors and enriches PullDiagnosticsSummary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pr3-rbac-split-'));
    try {
      const bundle = {
        source: {
          domain: 'gslive',
          flavor: 'gslive',
          origin: 'https://plive.sportswidgets.pro',
          partnerId: 118,
          agentOnlyRbac: true,
          collectedAt: '2026-12-27T12:00:00Z',
        },
        metadata: {
          partner: 118,
          FLAVOR: 'live',
          eventsMetadata: { sports: { '5': { n: 'Soccer' } }, leagues: {} },
          statIds: { '101': { id: 1, name: 'corners' } },
          marketTemplatesById: { '101': { description: 'TOTAL CORNERS' } },
          reports: { users: true, 'users-ev': false },
        },
        events: [],
        bets: [],
        users: [],
        summary: [],
        reportErrors: {
          usersEv: 'Not permitted to access this report',
          eventsEv: 'Not permitted to access this report',
          summaryEv: 'Not permitted to access this report',
          bettorReport: 'Not permitted to access this report',
          vigsReport: 'Not permitted to access this report',
          'getBetReport:logTime': 'HTTP 500 timeout',
        },
      };
      await Bun.write(join(dir, 'gslive-audit-bundle-2026-12-27.json'), JSON.stringify(bundle));
      const loaded = await loadInput(dir);
      expect(Object.keys(loaded.reportErrors)).toEqual(['getBetReport:logTime']);
      expect(Object.keys(loaded.rbacBlockedReports).sort()).toEqual([
        'bettorReport',
        'eventsEv',
        'summaryEv',
        'usersEv',
        'vigsReport',
      ]);
      expect(loaded.agentSupplement?.blockedEndpoints.vigs).toBe(
        'Not permitted to access this report',
      );
      expect(loaded.agentSupplement?.blockedEndpoints.usersEv).toBe(
        'Not permitted to access this report',
      );

      const meta = buildBetlogMetaReport([], [], loaded, undefined, null, undefined, {
        bundlesLoaded: 1,
        betLogTicketsLoaded: 3,
        eventLogTicketsLoaded: 2,
        droppedBetRows: 0,
        reportErrors: {},
        rbacBlockedReports: { usersEv: 'Not permitted' },
        source: null,
        agentSupplement: null,
      });
      expect(meta.summary.domain).toBe('gslive');
      expect(meta.summary.flavor).toBe('live');
      expect(meta.summary.agentOnlyRbac).toBe(true);
      expect(meta.summary.canViewLineHistoryKnown).toBe(true);
      expect(meta.summary.rbacBlockedReports).toEqual([
        'bettorReport',
        'eventsEv',
        'summaryEv',
        'usersEv',
        'vigsReport',
      ]);
      expect(meta.summary.metadataCoverage?.loaded).toBe(true);
      expect(meta.summary.metadataCoverage?.statIdsCount).toBe(1);
      expect(meta.summary.metadataCoverage?.deniedReports).toEqual(['users-ev']);
      expect(meta.summary.ppmSourceMode).toBe('json');
      expect(meta.summary.ppmBundlesLoaded).toBe(1);
      expect(meta.summary.ppmBetLogTicketsLoaded).toBe(3);
      expect(meta.summary.ppmRbacBlockedReports).toEqual(['usersEv']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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

  test('loadInput ignores non-gsLive bundles, rejects mis-tagged prematch bundles, and orders compact+ISO stamps chronologically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gslive-bundle-guard-'));
    try {
      const olderFile = join(dir, 'gslive-audit-bundle-2026-12-23.json');
      const newerFile = join(dir, 'gslive-audit-bundle-20261224-010203.json');
      // Non-gsLive bundle files staged in the same dir must be ignored.
      await Bun.write(
        join(dir, 'gsbuilder-audit-bundle-2026-12-24.json'),
        JSON.stringify({ domain: 'gsbuilder', flavor: 'prematch', bets: [] }),
      );
      await Bun.write(
        join(dir, 'fantasy402-bundle-2026-12-24.json'),
        JSON.stringify({ domain: 'fantasy402', wagers: [] }),
      );
      await Bun.write(
        olderFile,
        JSON.stringify({
          domain: 'gslive',
          flavor: 'live',
          source: { collectorVersion: 'old-v1', collectedAt: '2026-12-23T00:00:00Z' },
          bets: [],
        }),
      );
      await Bun.write(
        newerFile,
        JSON.stringify({
          domain: 'gslive',
          flavor: 'live',
          source: {
            collectorVersion: 'mt-collector-v1',
            collectedAt: '2026-12-24T01:02:03Z',
            agentOnlyRbac: true,
          },
          bets: [],
        }),
      );
      const { utimes } = await import('node:fs/promises');
      await utimes(olderFile, 1_800_000_200, 1_800_000_200);
      await utimes(newerFile, 1_800_000_100, 1_800_000_100);

      const loaded = await loadInput(dir);
      expect(loaded.files.bundles).toEqual([
        'gslive-audit-bundle-2026-12-23.json',
        'gslive-audit-bundle-20261224-010203.json',
      ]);
      expect(loaded.source?.collectorVersion).toBe('mt-collector-v1');
      expect(loaded.source?.collectedAt).toBe('2026-12-24T01:02:03Z');
      expect(loaded.source?.agentOnlyRbac).toBe(true);

      // Mis-tagged prematch bundle inside gsLive intake must fail closed.
      await Bun.write(
        join(dir, 'gslive-audit-bundle-2026-12-25.json'),
        JSON.stringify({ flavor: 'prematch', bets: [] }),
      );
      await expect(loadInput(dir)).rejects.toThrow(/AUDIT_PPM_DIR/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
