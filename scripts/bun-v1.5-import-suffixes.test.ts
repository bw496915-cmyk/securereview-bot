import { describe, expect, test } from 'bun:test';

import { runImportSuffixShowcase } from './bun-v1.5-import-suffixes.ts';

describe('Bun v1.5 runtime import suffixes', () => {
  test('supports ?inline, ?init, ?worker and .module.css imports', async () => {
    const r = await runImportSuffixShowcase();
    expect(r.inline.prefix).toBe('data:image/png;base64,');
    expect(r.inline.byteMatch).toBe(true);
    expect(r.inline.byteLength).toBeGreaterThan(0);
    expect(r.wasmInit.addResult).toBe(5);
    expect(r.worker).toEqual({ roundTrip: 42, constructorType: 'function' });
    expect(r.cssModules.key).toBe('button');
    expect(r.cssModules.scoped).toBe(true);
  });
});
