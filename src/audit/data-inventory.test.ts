import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { callAuditTool } from './audit-tools.ts';
import { buildDataInventory } from './data-inventory.ts';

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
      expect(report.totals.directoriesTotal).toBe(5);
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
      expect(
        report.warnings.some((w) => w.includes('Stale directory: gsBuilder (PPM) Intake')),
      ).toBe(true);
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
        report.warnings.some((w) => w.includes('Stale embedded snapshot: customer-patterns.json')),
      ).toBe(true);
      expect(report.warnings.some((w) => w.includes('differs from last run dataDir'))).toBe(false);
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
        sessions: Array<{
          domain: string;
          status: string;
          hasStoredSession: boolean;
          hasLineSetObfuscated: boolean;
          permissionCount: number | null;
        }>;
      };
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
});
