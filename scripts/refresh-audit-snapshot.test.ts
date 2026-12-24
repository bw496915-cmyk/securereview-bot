import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  comparePpmSnapshots,
  extractPpmSnapshot,
  resolveRefreshDataDir,
  runRefreshAuditSnapshot,
} from './refresh-audit-snapshot.ts';

describe('refresh-audit-snapshot helpers', () => {
  test('extracts and compares PPM preservation fields', () => {
    const before = extractPpmSnapshot({
      legs: 49838,
      sharpCandidates: 77,
      coBetLinks: 250,
      issues: 466,
      unrelated: 'ignored',
    });
    expect(before).toEqual({
      legs: 49838,
      sharpCandidates: 77,
      coBetLinks: 250,
      issues: 466,
    });

    const preserved = comparePpmSnapshots(before, { ...before });
    expect(preserved.status).toBe('preserved');
    expect(preserved.preserved).toBe(true);
    expect(preserved.changedFields).toEqual([]);

    const changed = comparePpmSnapshots(before, {
      ...before,
      sharpCandidates: 60,
      issues: 466,
    });
    expect(changed.status).toBe('changed');
    expect(changed.preserved).toBe(false);
    expect(changed.changedFields).toEqual([{ field: 'sharpCandidates', before: 77, after: 60 }]);

    const regressed = comparePpmSnapshots(before, {
      ...before,
      coBetLinks: 0,
    });
    expect(regressed.regressedFields).toEqual(['coBetLinks']);

    const noPrior = comparePpmSnapshots(null, before);
    expect(noPrior.status).toBe('no_prior_snapshot');
    expect(noPrior.preserved).toBe(true);
  });

  test('resolves explicit/env/candidate data directories in order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'refresh-audit-paths-'));
    const fakeHome = join(root, 'home');
    try {
      expect(
        resolveRefreshDataDir({
          explicit: join(root, 'explicit'),
          env: { AUDIT_DATA_DIR: join(root, 'env-dir') },
          rootDir: root,
          homeDir: fakeHome,
        }),
      ).toBe(join(root, 'explicit'));
      expect(
        resolveRefreshDataDir({
          env: { AUDIT_DATA_DIR: join(root, 'env-dir') },
          rootDir: root,
          homeDir: fakeHome,
        }),
      ).toBe(join(root, 'env-dir'));
      expect(
        resolveRefreshDataDir({
          env: { AUDIT_GSLIVE_DIR: 'relative-gslive' },
          rootDir: root,
          homeDir: fakeHome,
        }),
      ).toBe(join(root, 'relative-gslive'));

      await mkdir(join(root, 'data', 'raw'), { recursive: true });
      await writeFile(join(root, 'data', 'raw', 'bets-day1.json'), '{}', 'utf8');
      expect(resolveRefreshDataDir({ env: {}, rootDir: root, homeDir: fakeHome })).toBe(
        join(root, 'data', 'raw'),
      );

      await mkdir(join(root, 'data', 'gslive'), { recursive: true });
      await writeFile(join(root, 'data', 'gslive', 'bets-all-118-log.json'), '{}', 'utf8');
      expect(resolveRefreshDataDir({ env: {}, rootDir: root, homeDir: fakeHome })).toBe(
        join(root, 'data', 'gslive'),
      );

      await mkdir(join(fakeHome, 'Downloads'), { recursive: true });
      await writeFile(join(fakeHome, 'Downloads', 'bets-all.json'), '{}', 'utf8');
      const root2 = await mkdtemp(join(tmpdir(), 'refresh-audit-paths2-'));
      try {
        expect(resolveRefreshDataDir({ env: {}, rootDir: root2, homeDir: fakeHome })).toBe(
          join(root2, 'data', 'gslive'),
        );
      } finally {
        await rm(root2, { recursive: true, force: true });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('runRefreshAuditSnapshot handles --help without running an audit', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runRefreshAuditSnapshot(['--help'], {
      io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    });
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('Usage: bun scripts/refresh-audit-snapshot.ts');
    expect(err).toEqual([]);
  });
});
