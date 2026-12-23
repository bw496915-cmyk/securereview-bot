import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveProfilingPaths } from '../audit/profiling-data.ts';
import { loadBotConfig } from './audit-workspace.ts';
import { loadAuditBotStore } from './store.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('fail-fast data loading and portable explicit defaults (no silent fallbacks)', () => {
  test('corrupt JSON present on disk throws with path and cause instead of silently returning fallback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corrupt-json-'));
    tempDirs.push(dir);
    await writeFile(join(dir, 'run_summary.json'), '{ this is not valid json ');
    await expect(loadAuditBotStore(dir)).rejects.toThrow('Corrupt JSON report');
  });

  test('missing optional report file still loads with empty defaults when absent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'missing-optional-'));
    tempDirs.push(dir);
    const store = await loadAuditBotStore(dir);
    expect(store.outDir).toBe(dir);
  });

  test('default dataDir is portable data/raw, and explicit env paths are respected without silent swap', () => {
    const paths = resolveProfilingPaths({ env: {} });
    expect(paths.dataDir.endsWith(join('data', 'raw'))).toBe(true);
    expect(paths.dataDir).not.toContain('Downloads');

    const prev = process.env.AUDIT_DATA_DIR;
    try {
      delete process.env.AUDIT_DATA_DIR;
      expect(loadBotConfig().dataDir.endsWith(join('data', 'raw'))).toBe(true);

      const explicit = join(tmpdir(), 'explicit-nonexistent-input-dir-987');
      process.env.AUDIT_DATA_DIR = explicit;
      // Must NOT silently fall back to another folder just because explicit dir doesn't exist yet.
      expect(loadBotConfig().dataDir).toBe(explicit);
    } finally {
      if (prev === undefined) delete process.env.AUDIT_DATA_DIR;
      else process.env.AUDIT_DATA_DIR = prev;
    }
  });
});
