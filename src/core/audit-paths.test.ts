import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  loadCustomerAuditCaches,
  resolveR2CacheFile,
  saveCustomerAuditCaches,
} from '../audit/customer-audit.ts';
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

  test('AUDIT_R2_DIR normalizes path traversal, mixed separators, and blank values', async () => {
    const root = await makeRoot();
    const traversed = resolveAuditPaths({
      rootDir: root,
      env: { AUDIT_R2_DIR: '  data\\nested/../r2-custom/sub  ' },
    });
    expect(traversed.r2Dir).toBe(resolve(root, 'data', 'r2-custom', 'sub'));
    expect(traversed.sources.r2).toBe('env');

    const blankEnv = resolveAuditPaths({
      rootDir: root,
      env: { AUDIT_R2_DIR: '   ' },
      flags: { r2Dir: '  ' },
    });
    expect(blankEnv.r2Dir).toBe(join(root, 'data', 'r2'));
    expect(blankEnv.sources.r2).toBe('default');
  });

  test('AUDIT_R2_DIR handles missing dir, fallback dir, and symlinked/junctioned target dir', async () => {
    const root = await makeRoot();
    const missingR2 = join(root, 'missing-r2');
    const legacyF402 = join(root, 'data', 'fantasy402');
    await mkdir(legacyF402, { recursive: true });

    // Missing AUDIT_R2_DIR without fallback returns null caches cleanly
    const empty = await loadCustomerAuditCaches(missingR2);
    expect(empty).toEqual({ customerPatterns: null, wagersByState: null });

    // Missing AUDIT_R2_DIR falls back cleanly to legacy dir when present
    await writeFile(
      join(legacyF402, 'wagers-by-state.json'),
      JSON.stringify({ capturedAt: '2026-12-27T00:00:00Z', states: { open: 3 } }),
      'utf8',
    );
    const fromFallback = await loadCustomerAuditCaches(missingR2, legacyF402);
    expect(fromFallback.customerPatterns).toBeNull();
    expect(fromFallback.wagersByState).toMatchObject({ capturedAt: '2026-12-27T00:00:00Z' });

    // Symlinked (junction on Windows, dir symlink on POSIX) AUDIT_R2_DIR resolves and loads cleanly
    const realR2 = join(root, 'real-r2-store');
    const linkR2 = join(root, 'linked-r2');
    await mkdir(realR2, { recursive: true });
    await writeFile(
      join(realR2, 'customer-patterns.json'),
      JSON.stringify({
        generatedAt: '2026-12-27T12:00:00Z',
        windowDays: 14,
        rowCount: 1,
        rows: [{ customerId: 'P_LINK' }],
      }),
      'utf8',
    );
    await symlink(realR2, linkR2, process.platform === 'win32' ? 'junction' : 'dir');
    const viaLink = await loadCustomerAuditCaches(linkR2);
    expect(viaLink.customerPatterns?.rowCount).toBe(1);
    expect(viaLink.customerPatterns?.generatedAt).toBe('2026-12-27T12:00:00Z');
  });

  test('AUDIT_R2_DIR fails closed on truncated/malformed JSON and ignores stale .tmp files', async () => {
    const root = await makeRoot();
    const r2Dir = join(root, 'data', 'r2');
    await mkdir(r2Dir, { recursive: true });

    // Truncated customer-patterns.json + valid wagers-by-state.json + stale .tmp file
    await writeFile(
      join(r2Dir, 'customer-patterns.json'),
      '{"generatedAt":"2026-12-27T00:00:00Z","rows":[{',
      'utf8',
    );
    await writeFile(join(r2Dir, 'customer-patterns.json.tmp'), '{"stale":true}', 'utf8');
    await writeFile(
      join(r2Dir, 'wagers-by-state.json'),
      JSON.stringify({ capturedAt: '2026-12-27T10:00:00Z', ok: true }),
      'utf8',
    );

    const partial = await loadCustomerAuditCaches(r2Dir);
    expect(partial.customerPatterns).toBeNull();
    expect(partial.wagersByState).toMatchObject({ ok: true });
    expect(await resolveR2CacheFile(r2Dir, undefined, 'wagers-by-state.json')).toBe(
      join(r2Dir, 'wagers-by-state.json'),
    );

    // Structurally invalid JSON (rows is not an array; wagersByState is an array) fails closed
    await writeFile(
      join(r2Dir, 'customer-patterns.json'),
      JSON.stringify({ generatedAt: '2026-12-27T00:00:00Z', rows: 'not-an-array' }),
      'utf8',
    );
    await writeFile(join(r2Dir, 'wagers-by-state.json'), '[1,2,3]', 'utf8');
    const malformed = await loadCustomerAuditCaches(r2Dir);
    expect(malformed).toEqual({ customerPatterns: null, wagersByState: null });
  });

  test('AUDIT_R2_DIR rejects unwritable parent-file path and stays atomic under concurrent writers', async () => {
    const root = await makeRoot();
    const blockingFile = join(root, 'not-a-directory');
    await writeFile(blockingFile, 'immutable-sentinel', 'utf8');

    let writeError: unknown = null;
    try {
      await saveCustomerAuditCaches(
        join(blockingFile, 'r2'),
        {
          generatedAt: '2026-12-27T00:00:00Z',
          uploadedAt: null,
          windowDays: 14,
          rowCount: 0,
          rows: [],
        },
        null,
      );
    } catch (err) {
      writeError = err;
    }
    expect(writeError).not.toBeNull();
    expect(await Bun.file(blockingFile).text()).toBe('immutable-sentinel');

    // Concurrent atomic writes + concurrent reads never observe partial JSON or leak .tmp files
    const r2Dir = join(root, 'concurrent-r2');
    await saveCustomerAuditCaches(
      r2Dir,
      {
        generatedAt: '2026-12-27T00:00:00Z',
        uploadedAt: null,
        windowDays: 14,
        rowCount: 1,
        rows: [{ seq: 0 }],
      },
      { seq: 0 },
    );
    let active = true;
    let reads = 0;
    const reader = (async () => {
      while (active) {
        const snap = await loadCustomerAuditCaches(r2Dir);
        if (snap.customerPatterns) {
          expect(Array.isArray(snap.customerPatterns.rows)).toBe(true);
          reads += 1;
        }
      }
    })();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        saveCustomerAuditCaches(
          r2Dir,
          {
            generatedAt: `2026-12-27T00:00:${String(i).padStart(2, '0')}Z`,
            uploadedAt: null,
            windowDays: 14,
            rowCount: 1,
            rows: [{ seq: i + 1, pad: 'x'.repeat(2048) }],
          },
          { seq: i + 1 },
        ),
      ),
    );
    active = false;
    await reader;
    expect(reads).toBeGreaterThan(0);
    const files = (await readdir(r2Dir)).sort();
    expect(files).toEqual(['customer-patterns.json', 'wagers-by-state.json']);
  });
});
