import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sha256Hex } from '../src/core/artifact-provenance.ts';
import { isLocalAssetSpecifier } from './build-module-map.ts';
import {
  buildInlineBrandAssetMap,
  bundleBrandAssets,
  extractFileLoaderExport,
  parseBrandBundleArgs,
} from './bundle-brand-assets.ts';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('file loader brand asset bundler (naming.asset + publicPath)', () => {
  test('local publicPath emits content-hashed assets and ./ relative URL paths with no wrapper JS left', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'brand-bundle-local-'));
    dirs.push(outDir);
    const m = await bundleBrandAssets({ outDir, domains: ['gslive', 'icon'], size: 64 });
    expect(m.loader).toBe('file');
    expect(Object.keys(m.assets)).toEqual(['gslive.webp', 'icon.webp']);
    for (const entry of Object.values(m.assets)) {
      expect(entry.fileName).toMatch(/^brand\/.+-[a-z0-9]+\.webp$/i);
      expect(entry.urlPath).toMatch(/^\.\/brand\/.+\.webp$/);
      const disk = new Uint8Array(await Bun.file(join(outDir, entry.fileName)).bytes());
      expect(disk.byteLength).toBe(entry.bytes);
      expect(sha256Hex(disk)).toBe(entry.sha256);
    }
    // Wrapper JS entry modules removed; only hashed brand assets + manifest.json remain
    const allFiles = [...new Bun.Glob('**/*').scanSync({ cwd: outDir, onlyFiles: true })].map((f) =>
      f.replace(/\\/g, '/'),
    );
    expect(allFiles.some((f) => f.endsWith('.js'))).toBe(false);
    expect(allFiles).toContain('manifest.json');

    // Re-run determinism: same inputs & naming -> identical manifest bytes/content
    const m2 = await bundleBrandAssets({ outDir, domains: ['gslive', 'icon'], size: 64 });
    expect(JSON.stringify(m2)).toBe(JSON.stringify(m));
  });

  test('publicPath prefixes resolved URLs as CDN base while content-hashed fileName stays identical', async () => {
    const dLocal = await mkdtemp(join(tmpdir(), 'brand-b-local-'));
    const dCdn = await mkdtemp(join(tmpdir(), 'brand-b-cdn-'));
    dirs.push(dLocal, dCdn);
    const local = await bundleBrandAssets({ outDir: dLocal, domains: ['gsbuilder'], size: 64 });
    const cdn = await bundleBrandAssets({
      outDir: dCdn,
      publicPath: 'https://cdn.example.com/',
      domains: ['gsbuilder'],
      size: 64,
    });
    const l = local.assets['gsbuilder.webp']!;
    const c = cdn.assets['gsbuilder.webp']!;
    expect(l.fileName).toBe(c.fileName); // hash independent of publicPath
    expect(l.sha256).toBe(c.sha256);
    expect(c.urlPath.startsWith('https://cdn.example.com/brand/')).toBe(true);
    expect(c.urlPath.endsWith('.webp')).toBe(true);
  });

  test('input validation and pure string helpers fail loudly', () => {
    expect(() => extractFileLoaderExport('no string here')).toThrow();
    expect(extractFileLoaderExport('var x = "./brand/a-123.webp";\nexport { x as default };')).toBe(
      './brand/a-123.webp',
    );
    expect(() => parseBrandBundleArgs(['--bogus'])).toThrow('Unknown argument');
  });

  test('isLocalAssetSpecifier classifies relative media imports separately from npm packages', () => {
    expect(isLocalAssetSpecifier('./logo.svg')).toBe(true);
    expect(isLocalAssetSpecifier('../assets/icon.png?url')).toBe(true);
    expect(isLocalAssetSpecifier('./fonts/Inter.woff2')).toBe(true);
    expect(isLocalAssetSpecifier('react')).toBe(false);
    expect(isLocalAssetSpecifier('./store.ts')).toBe(false);
  });
});

describe('buildInlineBrandAssetMap (Bun 1.5 base64 loader, in-memory Bun.build)', () => {
  test('returns browser-safe data:image/webp;base64 URLs that decode to valid RIFF/WEBP bytes', async () => {
    const map = await buildInlineBrandAssetMap({ size: 64, domains: ['gslive', 'icon'] });
    expect(Object.keys(map).sort()).toEqual(['gslive.webp', 'icon.webp']);
    for (const uri of Object.values(map)) {
      expect(uri.startsWith('data:image/webp;base64,')).toBe(true);
      const b64 = uri.slice('data:image/webp;base64,'.length);
      const raw = Buffer.from(b64, 'base64');
      expect(raw.subarray(0, 4).toString()).toBe('RIFF');
      expect(raw.subarray(8, 12).toString()).toBe('WEBP');
      expect(raw.length).toBeGreaterThan(200);
    }
  });
});
