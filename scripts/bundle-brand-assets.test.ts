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

describe('Bun 1.5 asset loaders (with { type: "bytes" }, ?inline, and .svg dataurl)', () => {
  test('bundles woff2 bytes as exact Uint8Array and svg via ?inline / dataurl loader', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun15-loaders-'));
    dirs.push(dir);
    // Minimal wOFF2 magic header + synthetic bytes (no checked-in binary asset needed).
    const fakeWoff2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00, 0xfe, 0xff]);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#22c55e"/></svg>';
    const entryPath = join(dir, 'entry.ts');
    await Promise.all([
      Bun.write(join(dir, 'font.woff2'), fakeWoff2),
      Bun.write(join(dir, 'logo.svg'), svg),
      Bun.write(
        entryPath,
        [
          "import fontBytes from './font.woff2' with { type: 'bytes' };",
          "import logoInline from './logo.svg?inline';",
          "import logoDataUrl from './logo.svg';",
          'export { fontBytes, logoInline, logoDataUrl };',
          '',
        ].join('\n'),
      ),
    ]);

    const built = await Bun.build({
      entrypoints: [entryPath],
      target: 'bun',
      loader: { '.svg': 'dataurl' },
    });
    expect(built.success).toBe(true);
    const ep = built.outputs.find((o) => o.kind === 'entry-point');
    expect(ep).toBeDefined();
    const js = await ep!.text();
    const dataUriJs = 'data:text/javascript;base64,' + Buffer.from(js, 'utf8').toString('base64');
    const mod = (await import(dataUriJs)) as {
      fontBytes: Uint8Array;
      logoInline: string;
      logoDataUrl: string;
    };

    expect(mod.fontBytes).toBeInstanceOf(Uint8Array);
    expect(sha256Hex(mod.fontBytes)).toBe(sha256Hex(fakeWoff2));
    expect(mod.fontBytes.byteLength).toBe(fakeWoff2.byteLength);
    expect(mod.logoInline.startsWith('data:image/svg+xml')).toBe(true);
    expect(mod.logoDataUrl.startsWith('data:image/svg+xml')).toBe(true);

    const fontResponse = new Response(mod.fontBytes, {
      headers: { 'content-type': 'font/woff2' },
    });
    expect(fontResponse.headers.get('content-type')).toBe('font/woff2');
    expect(sha256Hex(await fontResponse.bytes())).toBe(sha256Hex(fakeWoff2));
  });
});
