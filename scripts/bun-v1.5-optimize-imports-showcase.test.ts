import { describe, expect, test } from 'bun:test';

import { runOptimizeImportsShowcase } from './bun-v1.5-optimize-imports-showcase.ts';

describe('Bun v1.5 optimizeImports and namespace bundling showcase', () => {
  test('covers explicit/auto barrel optimization, export * gate, namespace lifting, setters and metafile', async () => {
    const r = await runOptimizeImportsShowcase();
    expect(r.explicitOptimize.succeeded).toBe(true);
    expect(r.explicitOptimize.skippedUnusedSubmodules).toBe(true);
    expect(r.explicitOptimize.inputs).not.toContain('bad.js');
    expect(r.explicitOptimize.inputs).not.toContain('b.js');
    expect(r.automaticSideEffects.succeeded).toBe(true);
    expect(r.automaticSideEffects.skippedUnusedSubmodules).toBe(true);
    expect(r.automaticSideEffects.inputs).not.toContain('bad.js');
    expect(r.exportStar.alwaysLoadedStar).toBe(true);
    expect(r.localExportGate.failedWithoutOptimization).toBe(true);
    expect(r.namespaceLift).toEqual({ directObjectCall: true, unusedTreeShaken: true });
    expect(r.namespaceSetters).toEqual({ defaultHasSetter: false, optInHasSetter: true });
    expect(r.metafile).toMatchObject({ hasInputs: true, hasOutputs: true });
    expect(r.metafile.outputCount).toBeGreaterThan(0);
  });
});
