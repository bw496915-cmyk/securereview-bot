import { describe, expect, test } from 'bun:test';

import { runBuildAdvancedShowcase } from './bun-v1.5-build-advanced-showcase.ts';

describe('Bun v1.5 advanced build showcase', () => {
  test('covers files overrides, outdir artifacts, allowOverwrite, target/format, development and splitting', async () => {
    const r = await runBuildAdvancedShowcase();
    expect(r.inMemory).toMatchObject({
      outputTextHasGreeting: true,
      assetBytes: [1, 2, 3],
      assetKind: 'asset',
    });
    expect(r.inMemory.entryType).toContain('javascript');
    expect(r.override).toEqual({ value: 'memory' });
    expect(r.mixed).toEqual({ value: 'virtual-123' });
    expect(r.outdirOmitted.entryKind).toBe('entry-point');
    expect(r.outdirOmitted.hasText).toBe(true);
    expect(r.outdirOmitted.paths.some((p) => p.endsWith('app/index.js'))).toBe(true);
    expect(r.outdirOmitted.paths.some((p) => /data-.*\.bin$/.test(p))).toBe(true);

    expect(r.allowOverwrite).toEqual({ refusedWithoutOption: true, succeededWithOption: true });
    expect(r.formats).toEqual({
      esmHasExport: true,
      cjsHasModuleWrapper: true,
      iifeWrapped: true,
      bunHasPragma: true,
      nodeHasPragma: false,
      shebangDefaultsToBunPragma: true,
    });
    expect(r.development).toEqual({ developmentEnv: 'development', productionEnv: 'production' });
    expect(r.splitting.hasChunk).toBe(true);
    expect(r.splitting.outputs).toHaveLength(3);
    expect(r.splitRequire.trueHasImportMetaRequire).toBe(true);
    expect(r.splitRequire.falseHasImportMetaRequire).toBe(false);
    expect(r.splitRequire.trueOutputs.length).toBeGreaterThan(1);
    expect(r.splitRequire.falseOutputs).toHaveLength(1);
  });
});
