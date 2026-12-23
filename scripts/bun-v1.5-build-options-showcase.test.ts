import { describe, expect, test } from 'bun:test';
import { runBuildOptionsShowcase } from './bun-v1.5-build-options-showcase.ts';

describe('Bun v1.5 build options showcase', () => {
  test('covers naming/root/publicPath, define, drop, banner/footer, legalComments, lineLimit, absPaths and loader map', async () => {
    const r = await runBuildOptionsShowcase();
    expect(r.naming.defaultRootOutputs).toEqual([
      'out-default/index.js',
      'out-default/settings.js',
    ]);
    expect(r.naming.explicitRootOutputs).toEqual([
      'out-root/pages/index.js',
      'out-root/pages/settings.js',
    ]);
    expect(r.naming.stringNamingPath).toMatch(
      /^out-string\/files\/pages\/index-[a-z0-9]{9}\.js$/,
    );
    expect(r.naming.entryPaths).toHaveLength(2);
    for (const p of r.naming.entryPaths) {
      expect(p).toMatch(/^out-chunk\/entries\/[ab]-[a-z0-9]{8}\.js$/);
    }
    expect(r.naming.chunkPaths.length).toBeGreaterThan(0);
    for (const p of r.naming.chunkPaths) {
      expect(p).toMatch(/^out-chunk\/chunks\/[a-z0-9]+-[a-z0-9]{9}\.js$/);
    }
    expect(r.naming.assetPath).toMatch(
      /^out-chunk\/assets\/logo-[a-z0-9]{13}\.svg$/,
    );
    expect(r.naming.publicPathApplied).toBe(true);

    expect(r.define).toEqual({ value: 'value', env: 'production' });
    expect(r.drop).toEqual({ removedConsole: true, keptGlobal: true });
    expect(r.bannerFooter).toEqual({ hasBanner: true, hasFooter: true });

    expect(r.legalComments.none).toEqual({
      files: ['legal.js'],
      entryHasLicense: false,
      legalFileHasLicense: false,
      entryLinksLegal: false,
    });
    expect(r.legalComments.inline).toMatchObject({
      files: ['legal.js'],
      entryHasLicense: true,
      legalFileHasLicense: false,
    });
    expect(r.legalComments.eof).toMatchObject({
      files: ['legal.js'],
      entryHasLicense: true,
      legalFileHasLicense: false,
    });
    expect(r.legalComments.linked).toEqual({
      files: ['legal.js', 'legal.js.LEGAL.txt'],
      entryHasLicense: false,
      legalFileHasLicense: true,
      entryLinksLegal: true,
    });
    expect(r.legalComments.external).toEqual({
      files: ['legal.js', 'legal.js.LEGAL.txt'],
      entryHasLicense: false,
      legalFileHasLicense: true,
      entryLinksLegal: false,
    });

    expect(r.lineLimit.wrapped).toBe(true);
    expect(r.lineLimit.maxLineLength).toBeGreaterThan(0);
    expect(r.lineLimit.maxLineLength).toBeLessThanOrEqual(45);

    expect(r.absPaths).toEqual({
      codeHasAbsolutePath: true,
      metafileInputIsAbsolute: true,
    });

    expect(r.loaderMap.assetPath).toMatch(
      /^out-loaders\/media\/note-[a-z0-9]+\.txt$/,
    );
    expect(r.loaderMap.codeHasPublicAssetUrl).toBe(true);
    expect(r.loaderMap.codeHasDataUrl).toBe(true);
    expect(r.loaderMap.rawTextInlined).toBe(false);
  });
});
