import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { normalizeAccentHexInput as normalizeHex } from '../src/audit/domain-adapters/types.ts';
import { convertBadgeImageFile, rgbChannels } from '../src/audit/domain-art.ts';
import { exportBrandAssets, parseBrandExportArgs } from './export-brand-assets.ts';
import { buildScaffoldBranding, normalizeAccentHexInput } from './new-domain.ts';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('Bun.color hex normalization and native WebP/PNG file export pipeline', () => {
  test('normalizeAccentHexInput expands #RGB and lowercases #RRGGBB via Bun.color while rejecting non-hex', () => {
    expect(normalizeHex('#f00')).toBe('#ff0000');
    expect(normalizeHex('#FF0000')).toBe('#ff0000');
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex('purple')).toBeNull();
    expect(normalizeHex('not-a-color')).toBeNull();
    expect(normalizeAccentHexInput('#0f8')).toBe('#00ff88');
    expect(buildScaffoldBranding('gsPoker', '#f00').accent).toBe('#ff0000');
    expect(buildScaffoldBranding('gsPoker', '#FF8800').accent).toBe('#ff8800');
    expect(() => buildScaffoldBranding('gsPoker', 'purple')).toThrow('--accent');
  });

  test('rgbChannels fails loudly on invalid colors instead of silent gray fallback', () => {
    expect(rgbChannels('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30 });
    expect(() => rgbChannels('definitely-not-a-color-xyz')).toThrow('Bun.color returned null');
  });

  test('convertBadgeImageFile and exportBrandAssets write real resized WebP and PNG files verified by decode', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'brand-export-test-'));
    dirs.push(outDir);
    const assets = await exportBrandAssets({
      outDir,
      sizes: [64],
      formats: ['webp', 'png'],
      domains: ['gslive', 'icon'],
    });
    expect(assets).toHaveLength(4);
    for (const a of assets) {
      expect(a.width).toBe(64);
      expect(a.height).toBe(64);
      expect(a.bytes).toBeGreaterThan(0);
      const meta = await Bun.file(a.file).image().metadata();
      expect(meta.width).toBe(64);
      expect(meta.height).toBe(64);
      expect(meta.format).toBe(a.format);
    }
    const webpBytes = await Bun.file(join(outDir, 'icon-64.webp')).bytes();
    expect(new TextDecoder().decode(webpBytes.slice(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(webpBytes.slice(8, 12))).toBe('WEBP');
  });

  test('convertBadgeImageFile validates inputs loudly and parseBrandExportArgs rejects unknown flags', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'brand-export-err-'));
    dirs.push(outDir);
    await expect(
      convertBadgeImageFile(join(outDir, 'missing.png'), join(outDir, 'out.webp'), 64),
    ).rejects.toThrow('Source PNG not found');
    await expect(exportBrandAssets({ outDir, sizes: [0] })).rejects.toThrow('Invalid badge size');
    await expect(exportBrandAssets({ outDir, domains: ['nonexistent-domain'] })).rejects.toThrow(
      'Unknown brand domain',
    );
    expect(() => parseBrandExportArgs(['--bogus'])).toThrow('Unknown argument');
    expect(parseBrandExportArgs(['--sizes', '64,128', '--formats', 'webp']).sizes).toEqual([
      64, 128,
    ]);
  });
});
