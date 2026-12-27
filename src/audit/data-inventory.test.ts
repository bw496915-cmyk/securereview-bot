import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AuditBotStore } from '../bot/store.ts';
import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { queryDataInventory } from '../tools/data-inventory.ts';
import { callAuditTool } from './audit-tools.ts';
import { buildDataInventory } from './data-inventory.ts';
import { buildSourceCoverage } from './source-coverage.ts';

async function withTempWorkspace(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'sr-data-inventory-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('data-inventory', () => {
  test('reports missing directories cleanly with warnings', async () => {
    await withTempWorkspace(async (root) => {
      const report = await buildDataInventory({
        rootDir: root,
        dataDir: join(root, 'data'),
        reportsDir: join(root, 'reports', 'audit', 'latest'),
        nowMs: Date.parse('2026-12-24T00:00:00.000Z'),
      });

      expect(report.totals.directoriesPresent).toBe(0);
      expect(report.totals.directoriesTotal).toBe(6);
      expect(report.totals.fileCount).toBe(0);
      expect(report.reports.exists).toBe(false);
      expect(report.freshness.coherent).toBe(false);
      expect(report.platformRollup).toBeNull();
      expect(report.warnings.length).toBeGreaterThanOrEqual(6);
    });
  });

  test('counts files recursively, ignores dotfiles, detects staleness, and computes rollup', async () => {
    await withTempWorkspace(async (root) => {
      const dataDir = join(root, 'data');
      const reportsDir = join(root, 'reports', 'audit', 'latest');
      const gsLiveDir = join(dataDir, 'gslive', 'nested');
      const ppmDir = join(dataDir, 'ppm');
      await mkdir(gsLiveDir, { recursive: true });
      await mkdir(ppmDir, { recursive: true });
      await mkdir(reportsDir, { recursive: true });

      const freshMs = Date.parse('2026-12-23T23:30:00.000Z');
      const staleMs = Date.parse('2026-12-20T00:00:00.000Z');
      const nowMs = Date.parse('2026-12-24T00:00:00.000Z');

      const gsFile = join(gsLiveDir, 'events.json');
      await writeFile(gsFile, '{"ok":true}', 'utf8');
      await utimes(gsFile, freshMs / 1000, freshMs / 1000);

      // Hidden dotfiles must be ignored.
      await writeFile(join(dataDir, 'gslive', '.env'), 'SECRET=should-not-count', 'utf8');

      const ppmFile = join(ppmDir, 'legs.csv');
      await writeFile(ppmFile, 'a,b\n1,2\n', 'utf8');
      await utimes(ppmFile, staleMs / 1000, staleMs / 1000);

      const summaryPath = join(reportsDir, 'run_summary.json');
      await writeFile(
        summaryPath,
        JSON.stringify({
          domains: {
            gslive: {
              tickets: 10,
              scoredPlayers: 4,
              playerAlerts: 1,
              deterministicIssues: 2,
            },
            gsbuilder: {
              tickets: 5,
              legs: 12,
              players: 3,
              sharpCandidates: 1,
              issues: 1,
            },
          },
        }),
        'utf8',
      );
      await utimes(summaryPath, freshMs / 1000, freshMs / 1000);

      const report = await buildDataInventory({
        rootDir: root,
        dataDir,
        reportsDir,
        nowMs,
        staleAfterSec: 3600,
      });

      const gsRow = report.intake.find((r) => r.id === 'gslive');
      const ppmRow = report.intake.find((r) => r.id === 'ppm');
      expect(gsRow).toMatchObject({
        exists: true,
        fileCount: 1,
        dirCount: 1,
        stale: false,
        newestFile: 'nested/events.json',
        byExtension: { '.json': 1 },
      });
      expect(ppmRow).toMatchObject({
        exists: true,
        fileCount: 1,
        stale: true,
        newestFile: 'legs.csv',
        byExtension: { '.csv': 1 },
      });
      expect(report.reports.exists).toBe(true);
      expect(report.reports.fileCount).toBe(1);
      expect(report.freshness.coherent).toBe(true);
      expect(report.totals.staleDirectories).toBe(1);
      expect(report.platformRollup?.ganchrow.tickets).toBe(15);
      expect(report.platformRollup?.ganchrow.legs).toBe(12);
      expect(report.warnings.some((w) => w.includes('Source coverage unavailable'))).toBe(true);
      expect(report.sourceCoverage).toBeNull();
      expect(report.artifactCoherence).toEqual(report.freshness);
      expect(report.dataCompleteness?.counts.total).toBe(8);
    });
  });

  test('uses explicit gsLiveDir, warns on empty dirs, stale embedded payloads, and old snapshots', async () => {
    await withTempWorkspace(async (root) => {
      const dataDir = join(root, 'data');
      const reportsDir = join(root, 'reports', 'audit', 'latest');
      const gsLiveDir = join(root, 'Downloads');
      await mkdir(join(dataDir, 'fantasy402'), { recursive: true });
      await mkdir(join(dataDir, 'gslive'), { recursive: true });
      await mkdir(join(dataDir, 'ppm'), { recursive: true });
      await mkdir(gsLiveDir, { recursive: true });
      await mkdir(reportsDir, { recursive: true });

      const nowMs = Date.parse('2026-12-24T00:00:00.000Z');
      const oldMs = Date.parse('2026-12-15T22:15:18.000Z');
      const freshMs = Date.parse('2026-12-23T23:50:00.000Z');

      const betFile = join(gsLiveDir, 'bets-all-118-log.json');
      await writeFile(betFile, '{"bets":[]}', 'utf8');
      await utimes(betFile, freshMs / 1000, freshMs / 1000);

      const stalePatterns = join(dataDir, 'fantasy402', 'customer-patterns.json');
      await writeFile(
        stalePatterns,
        JSON.stringify({ generatedAt: new Date(oldMs).toISOString() }),
        'utf8',
      );
      await utimes(stalePatterns, freshMs / 1000, freshMs / 1000);

      const summaryPath = join(reportsDir, 'run_summary.json');
      await writeFile(summaryPath, JSON.stringify({ dataDir: gsLiveDir }), 'utf8');
      // Old snapshot with internally coherent files must not report coherent=true.
      const oldSnapshotMs = nowMs - 48 * 3600 * 1000;
      await utimes(summaryPath, oldSnapshotMs / 1000, oldSnapshotMs / 1000);

      const report = await buildDataInventory({
        rootDir: root,
        dataDir,
        gsLiveDir,
        reportsDir,
        nowMs,
        staleAfterSec: 3600,
        runSummary: { dataDir: gsLiveDir },
      });

      const gsRow = report.intake.find((r) => r.id === 'gslive');
      expect(gsRow?.path).toBe(gsLiveDir);
      expect(gsRow).toMatchObject({ exists: true, fileCount: 1, stale: false });
      expect(report.freshness.coherent).toBe(false);
      expect(report.warnings.some((w) => w.includes('Empty directory: gsBuilder'))).toBe(true);
      expect(
        report.warnings.some((w) => w.includes('Misplaced R2 sidecar: customer-patterns.json')),
      ).toBe(true);
      expect(
        report.warnings.some((w) => w.includes('Stale embedded snapshot: customer-patterns.json')),
      ).toBe(true);
      expect(report.warnings.some((w) => w.includes('differs from last run dataDir'))).toBe(false);
    });
  });

  test('sourceCoverage stays stale when artifacts are rebuilt together and ignores a newer Downloads file', async () => {
    await withTempWorkspace(async (root) => {
      const dataDir = join(root, 'data');
      const reportsDir = join(root, 'reports', 'audit', 'latest');
      const gsLiveDir = join(root, 'Downloads');
      await mkdir(join(gsLiveDir, 'Desktop'), { recursive: true });
      await mkdir(join(dataDir, 'fantasy402'), { recursive: true });
      await mkdir(join(dataDir, 'gslive'), { recursive: true });
      await mkdir(join(dataDir, 'ppm'), { recursive: true });
      await mkdir(reportsDir, { recursive: true });
      const nowMs = Date.parse('2026-12-24T04:36:00.000Z');

      // A fresh irrelevant file (desktop.ini) and freshly rebuilt report artifacts must NOT
      // make old source records look current.
      const desktopIni = join(gsLiveDir, 'Desktop', 'desktop.ini');
      await writeFile(desktopIni, 'irrelevant', 'utf8');
      await utimes(desktopIni, nowMs / 1000, nowMs / 1000);
      const oldBetFile = join(gsLiveDir, 'bets-all-118-log.json');
      await writeFile(
        oldBetFile,
        JSON.stringify({ r: { bets: [{ logTime: '2026-12-22T01:58:30.000Z' }] } }),
        'utf8',
      );
      await utimes(oldBetFile, (nowMs - 50 * 3600_000) / 1000, (nowMs - 50 * 3600_000) / 1000);

      const coverage = buildSourceCoverage({
        nowMs,
        reportWindow: { from: '2026-12-06T02:00:00.000Z', to: '2026-12-22T01:15:00.000Z' },
        gsLive: {
          logTimes: ['2026-12-22T01:58:30.000Z'],
          priceSnapshots: 0,
          eventLogs: 0,
          betLogs: 0,
          activityLogs: 0,
          systemPlayers: 0,
          collectorBundles: 0,
        },
        gsBuilder: { betTimes: ['2026-12-20T21:04:57.000Z'] },
        customerPatterns: { generatedAt: '2026-12-15T22:15:18.796Z', windowDays: 30 },
        customerProfiles: { generatedAt: '2026-12-24T00:27:02.227Z' },
        fantasy402: { asOf: '2026-12-24T04:32:58.000Z' },
        wagersByState: { capturedAt: '2026-12-24T04:00:30.000Z' },
        auditRows: [],
        harvestRows: [],
      });
      expect(coverage.status).toBe('stale');

      const runSummary = { sourceCoverage: coverage, dataDir: gsLiveDir };
      for (const file of [
        'run_summary.json',
        'player_scores.csv',
        'fantasy402_summary.json',
        'customer_audit_summary.json',
      ]) {
        const path = join(reportsDir, file);
        await writeFile(path, JSON.stringify(runSummary), 'utf8');
        await utimes(path, nowMs / 1000, nowMs / 1000);
      }

      const report = await buildDataInventory({
        rootDir: root,
        dataDir,
        gsLiveDir,
        reportsDir,
        nowMs,
      });

      // Artifact mtimes are coherent (all rewritten together), but source coverage is stale.
      expect(report.schemaVersion).toBe(1);
      expect(report.artifactCoherence.coherent).toBe(true);
      expect(report.freshness.coherent).toBe(true);
      expect(report.sourceCoverage?.schemaVersion).toBe(1);
      expect(report.sourceCoverage?.status).toBe('stale');
      const gsFeed = report.sourceCoverage?.feeds.find((f) => f.id === 'gsLive.bets');
      expect(report.sourceCoverage?.feedMap.gslive).toBe(gsFeed);
      expect(report.sourceCoverage?.feedMap['gsLive.bets']).toBe(gsFeed);
      expect(gsFeed).toMatchObject({
        status: 'stale',
        latestRecordAt: '2026-12-22T01:58:30.000Z',
        coverageSource: 'gslive.bets.logTime',
        staleThresholdHours: 6,
      });
      expect(gsFeed?.windowTo).toBe('2026-12-22T01:58:30.000Z');
      expect(gsFeed?.artifactMtime).not.toBe(desktopIni);
      const ppmFeed = report.sourceCoverage?.feeds.find((f) => f.id === 'gsBuilder.bets');
      expect(ppmFeed?.status).toBe('stale');
      expect(ppmFeed?.latestRecordAt).toBe('2026-12-20T21:04:57.000Z');
      expect(report.warnings.some((w) => w.includes('Source coverage: gsLive bets: stale'))).toBe(
        true,
      );
      expect(
        report.warnings.some((w) => w.includes('Source coverage: gsBuilder / PPM bets: stale')),
      ).toBe(true);
      expect(report.warnings.some((w) => w.includes('Stale directory: gsLive'))).toBe(false);
    });
  });

  test('data_inventory MCP tool honors options.dataDir for the gsLive intake row', async () => {
    await withTempWorkspace(async (root) => {
      const dataDir = join(root, 'custom-data');
      await mkdir(join(dataDir, 'gslive'), { recursive: true });
      await writeFile(join(dataDir, 'gslive', 'bets-1.json'), '{}', 'utf8');
      const report = await queryDataInventory(
        { outDir: join(root, 'reports'), runSummary: {} } as unknown as AuditBotStore,
        { includeSessions: false, includeRollup: false },
        {
          rootDir: join(root, 'unrelated-root'),
          dataDir,
          reportsDir: join(root, 'reports'),
          mcpEnv: {},
          nowMs: Date.parse('2026-12-24T00:00:00.000Z'),
        },
      );
      const gsRow = report.intake.find((row) => row.id === 'gslive');
      expect(gsRow?.path).toBe(join(dataDir, 'gslive'));
      expect(gsRow?.fileCount).toBe(1);
    });
  });

  test('data_inventory MCP tool returns safe session metadata without leaking secrets', async () => {
    await withTempWorkspace(async (root) => {
      const store = await loadMiniAppFixtureStore();
      const sessionPath = join(root, 'mt-sessions.json');
      await writeFile(
        sessionPath,
        JSON.stringify({
          gslive: {
            domain: 'gslive',
            origin: 'https://plive.sportswidgets.pro',
            cookie: 'GSID=super-secret-cookie',
            gsSession: 'super-secret-session',
            bearerToken: 'super-secret-bearer',
            lineSetObfuscated: 'SUPER_SECRET_LINESET',
            partner: '118',
            permissions: { users: { 'find-user': true } },
            updatedAt: '2026-12-23T23:00:00.000Z',
          },
        }),
        'utf8',
      );

      const result = await callAuditTool(
        'data_inventory',
        { includeSessions: true, staleAfterHours: 24 },
        {
          store,
          mcpEnv: {
            MANAGER_TOOLS_SESSION_FILE: sessionPath,
            GSLIVE_MT_PASSWORD: 'super-secret-password',
          },
        },
      );

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('super-secret-cookie');
      expect(serialized).not.toContain('super-secret-session');
      expect(serialized).not.toContain('super-secret-bearer');
      expect(serialized).not.toContain('super-secret-password');
      expect(serialized).not.toContain('SUPER_SECRET_LINESET');

      const typed = result as {
        platformRollup: { grandTotal: { settledDataScope: string } } | null;
        dataCompleteness: {
          counts: { total: number };
          traderActionsCoverage: { mode: string };
        } | null;
        sessions: Array<{
          domain: string;
          status: string;
          hasStoredSession: boolean;
          hasLineSetObfuscated: boolean;
          permissionCount: number | null;
        }>;
      };
      expect(typed.platformRollup).not.toBeNull();
      expect(typed.platformRollup?.grandTotal.settledDataScope).toBe('mixed');
      expect(typed.dataCompleteness?.counts.total).toBe(8);
      expect(typed.dataCompleteness?.traderActionsCoverage.mode).toBeDefined();
      const gslive = typed.sessions.find((s) => s.domain === 'gslive');
      expect(gslive).toMatchObject({
        domain: 'gslive',
        status: 'ready',
        hasStoredSession: true,
        hasLineSetObfuscated: true,
        permissionCount: 1,
      });
    });
  });

  test('supports explicit ppmDir override and warns when runSummary.ppmDir drifts', async () => {
    await withTempWorkspace(async (root) => {
      const dataDir = join(root, 'data');
      const customPpmDir = join(root, 'custom-ppm');
      const otherPpmDir = join(root, 'other-ppm');
      const reportsDir = join(root, 'reports', 'audit', 'latest');
      await mkdir(join(dataDir, 'gslive'), { recursive: true });
      await mkdir(customPpmDir, { recursive: true });
      await mkdir(join(dataDir, 'fantasy402'), { recursive: true });
      await mkdir(reportsDir, { recursive: true });
      await writeFile(join(customPpmDir, 'gsbuilder-audit-bundle-2026-12-27.json'), '{}', 'utf8');

      const report = await buildDataInventory({
        rootDir: root,
        dataDir,
        ppmDir: customPpmDir,
        reportsDir,
        runSummary: { ppmDir: otherPpmDir },
      });

      const ppmRow = report.intake.find((r) => r.id === 'ppm');
      expect(ppmRow?.path).toBe(customPpmDir);
      expect(ppmRow?.fileCount).toBe(1);
      expect(report.warnings.some((w) => w.includes('differs from last run ppmDir'))).toBe(true);
    });
  });
});
