import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

  test('default dataDir is portable data/gslive, and explicit env paths are respected without silent swap', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bot-config-root-'));
    tempDirs.push(root);

    const paths = resolveProfilingPaths({ env: {}, rootDir: root });
    expect(paths.dataDir).toBe(join(root, 'data', 'gslive'));
    expect(paths.dataDir).not.toContain('Downloads');

    expect(loadBotConfig({ env: {}, rootDir: root }).dataDir).toBe(join(root, 'data', 'gslive'));

    const explicit = join(tmpdir(), 'explicit-nonexistent-input-dir-987');
    // Must NOT silently fall back to another folder just because explicit dir doesn't exist yet.
    expect(loadBotConfig({ env: { AUDIT_GSLIVE_DIR: explicit }, rootDir: root }).dataDir).toBe(
      explicit,
    );

    // Legacy data/raw remains a fallback only when canonical data/gslive is absent.
    await mkdir(join(root, 'data', 'raw'), { recursive: true });
    expect(resolveProfilingPaths({ env: {}, rootDir: root }).dataDir).toBe(
      join(root, 'data', 'raw'),
    );
    expect(loadBotConfig({ env: {}, rootDir: root }).dataDir).toBe(join(root, 'data', 'raw'));
    await mkdir(join(root, 'data', 'gslive'), { recursive: true });
    expect(loadBotConfig({ env: {}, rootDir: root }).dataDir).toBe(join(root, 'data', 'gslive'));
  });
});
