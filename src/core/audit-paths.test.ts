import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  fantasy402DirEnvWarning,
  resolveAuditPaths,
  resolveFantasy402DirEnv,
} from './audit-paths.ts';

const tempDirs: string[] = [];

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'audit-paths-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('resolveAuditPaths', () => {
  test('defaults to canonical data/* and reports/audit/latest with no Downloads fallback', async () => {
    const root = await makeRoot();
    const paths = resolveAuditPaths({ rootDir: root, env: {} });

    expect(paths.gsLiveDir).toBe(join(root, 'data', 'gslive'));
    expect(paths.dataDir).toBe(paths.gsLiveDir);
    expect(paths.ppmDir).toBe(join(root, 'data', 'ppm'));
    expect(paths.gsBuilderDir).toBe(paths.ppmDir);
    expect(paths.fantasy402Dir).toBe(join(root, 'data', 'fantasy402'));
    expect(paths.r2Dir).toBe(join(root, 'data', 'r2'));
    expect(paths.brandDir).toBe(join(root, 'data', 'brand'));
    expect(paths.outDir).toBe(join(root, 'reports', 'audit', 'latest'));
    expect(paths.gsLiveDir).not.toContain('Downloads');
    expect(paths.sources).toEqual({
      gsLive: 'default',
      ppm: 'default',
      fantasy402: 'default',
      r2: 'default',
      outDir: 'default',
    });
    expect(paths.warnings).toEqual([]);
  });

  test('prefers flags over canonical env over legacy env and keeps missing explicit paths', async () => {
    const root = await makeRoot();
    const flagGsLive = join(root, 'flag-missing-gslive');
    const envPpm = join(root, 'env-missing-ppm');
    const legacyF402 = join(root, 'legacy-missing-f402');
    const envOut = join(root, 'env-out');

    const paths = resolveAuditPaths({
      rootDir: root,
      env: {
        AUDIT_GSLIVE_DIR: join(root, 'env-gslive'),
        AUDIT_DATA_DIR: join(root, 'legacy-gslive'),
        AUDIT_PPM_DIR: envPpm,
        AUDIT_GSBUILDER_DIR: join(root, 'legacy-ppm'),
        FANTASY402_DIR: legacyF402,
        AUDIT_R2_DIR: join(root, 'env-r2'),
        AUDIT_OUT_DIR: envOut,
      },
      flags: { dataDir: flagGsLive },
    });

    expect(paths.gsLiveDir).toBe(resolve(flagGsLive));
    expect(paths.ppmDir).toBe(resolve(envPpm));
    expect(paths.fantasy402Dir).toBe(resolve(legacyF402));
    expect(paths.r2Dir).toBe(join(root, 'env-r2'));
    expect(paths.outDir).toBe(resolve(envOut));
    expect(paths.sources).toEqual({
      gsLive: 'flag',
      ppm: 'env',
      fantasy402: 'legacy-env',
      r2: 'env',
      outDir: 'env',
    });
    expect(paths.warnings.some((w) => w.includes('AUDIT_GSBUILDER_DIR'))).toBe(true);
    expect(paths.warnings.some((w) => w.includes('FANTASY402_DIR'))).toBe(true);
    // Flag overrides gsLive env so no gsLive env deprecation warning should fire.
    expect(paths.warnings.some((w) => w.includes('AUDIT_DATA_DIR'))).toBe(false);
  });

  test('falls back to legacy data/raw and data/gsbuilder only when canonical dirs are absent', async () => {
    const root = await makeRoot();
    await mkdir(join(root, 'data', 'raw'), { recursive: true });
    await mkdir(join(root, 'data', 'gsbuilder'), { recursive: true });

    const fallback = resolveAuditPaths({ rootDir: root, env: {} });
    expect(fallback.gsLiveDir).toBe(join(root, 'data', 'raw'));
    expect(fallback.ppmDir).toBe(join(root, 'data', 'gsbuilder'));
    expect(fallback.sources.gsLive).toBe('legacy-dir');
    expect(fallback.sources.ppm).toBe('legacy-dir');
    expect(fallback.warnings.length).toBe(2);

    await mkdir(join(root, 'data', 'gslive'), { recursive: true });
    await mkdir(join(root, 'data', 'ppm'), { recursive: true });

    const canonical = resolveAuditPaths({ rootDir: root, env: {} });
    expect(canonical.gsLiveDir).toBe(join(root, 'data', 'gslive'));
    expect(canonical.ppmDir).toBe(join(root, 'data', 'ppm'));
    expect(canonical.sources.gsLive).toBe('default');
    expect(canonical.sources.ppm).toBe('default');
    expect(canonical.warnings).toEqual([]);
  });

  test('respects allowLegacyDirFallback: false', async () => {
    const root = await makeRoot();
    await mkdir(join(root, 'data', 'raw'), { recursive: true });
    const paths = resolveAuditPaths({ rootDir: root, env: {}, allowLegacyDirFallback: false });
    expect(paths.gsLiveDir).toBe(join(root, 'data', 'gslive'));
    expect(paths.sources.gsLive).toBe('default');
  });

  test('resolveFantasy402DirEnv prefers AUDIT_FANTASY402_DIR over legacy FANTASY402_DIR', () => {
    expect(resolveFantasy402DirEnv({})).toEqual({ legacyUsed: false, bothSet: false });
    expect(resolveFantasy402DirEnv({ FANTASY402_DIR: '/old/f402' })).toEqual({
      dir: '/old/f402',
      legacyUsed: true,
      bothSet: false,
    });
    expect(fantasy402DirEnvWarning({ FANTASY402_DIR: '/old/f402' })).toContain(
      'AUDIT_FANTASY402_DIR',
    );
    expect(
      fantasy402DirEnvWarning({ AUDIT_FANTASY402_DIR: '/new/f402', FANTASY402_DIR: '/old/f402' }),
    ).toContain('Both AUDIT_FANTASY402_DIR and legacy FANTASY402_DIR');
  });

  test('flags.r2Dir overrides AUDIT_R2_DIR', async () => {
    const root = await makeRoot();
    const flagR2 = join(root, 'custom-r2');
    const paths = resolveAuditPaths({
      rootDir: root,
      env: { AUDIT_R2_DIR: join(root, 'env-r2') },
      flags: { r2Dir: flagR2 },
    });
    expect(paths.r2Dir).toBe(resolve(flagR2));
    expect(paths.sources.r2).toBe('flag');
  });
});
