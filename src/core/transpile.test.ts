import { describe, expect, test } from 'bun:test';

import { createTranspiler, transpileSync } from './transpile.ts';

describe('typed Bun.TranspilerOptions helpers', () => {
  test('createTranspiler defaults to ts/bun target and scan returns runtime imports/exports', () => {
    const t = createTranspiler();
    const scanned = t.scan(
      "import type { Foo } from './t'; import { bar } from './b'; export const x = 1;",
    );
    expect(scanned.exports).toEqual(['x']);
    expect(scanned.imports.map((i) => i.path)).toEqual(['./b']);
  });

  test('define option replaces key with JSON-encoded value per reference contract', () => {
    const code = 'export const tag = process.env.BUILD_TAG_VALUE_X;';
    const out = transpileSync(code, {
      define: { 'process.env.BUILD_TAG_VALUE_X': '"rel-1.5"' },
    });
    expect(out).toContain('rel-1.5');
    expect(out).not.toContain('BUILD_TAG_VALUE_X');
  });

  test('transformSync loader override (tsx) strips types while preserving code shape', () => {
    const out = transpileSync(
      'const f = (a: number): number => a + 1; export { f };',
      undefined,
      'tsx',
    );
    expect(out).toContain('a + 1');
    expect(out).not.toContain(': number');
  });
});
