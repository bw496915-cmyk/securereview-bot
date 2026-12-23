import { describe, expect, test } from 'bun:test';
import {
  classifyModuleSymbols,
  extractTypeOnlyExportNames,
  classifyImports,
  scanImportsFast,
  summarizeArtifactKinds,
  isExecutableJsArtifact,
  collectMetafileLocalEdges,
  findCaseInsensitiveCollisions,
  findCycles,
  findExactDefinitionCollisions,
  levenshtein,
  proposedTargetFor,
  resolveLocalImport,
  type ModuleRecord,
} from './build-module-map.ts';

function rec(id: string, names: string[], syms = classifyModuleSymbols('', names)): ModuleRecord {
  return {
    id,
    path: id + '.ts',
    area: 'src/audit',
    layer: 'audit-engine',
    lineCount: 10,
    isTest: false,
    exportNames: names,
    symbols: syms,
    starReExports: [],
    localImports: [],
    externalImports: [],
    fanIn: 0,
    fanOut: 0,
    brandingSymbols: [],
  };
}

describe('module map analyzers', () => {
  test('classifyModuleSymbols distinguishes function, class, interface, const, branded type, reexport', () => {
    const code = [
      'export function runAudit() {}',
      'export async function loadIt() {}',
      'export class Store {}',
      'export interface Spec {}',
      "export type PlayerId = Brand<string, 'PlayerId'>;",
      'export const LIMIT = 10;',
    ].join('\n');
    const syms = classifyModuleSymbols(code, [
      'runAudit',
      'loadIt',
      'Store',
      'Spec',
      'PlayerId',
      'LIMIT',
      'ReExp',
    ]);
    const kinds = Object.fromEntries(syms.map((s) => [s.name, s.kind]));
    expect(kinds).toEqual({
      runAudit: 'function',
      loadIt: 'function',
      Store: 'class',
      Spec: 'interface',
      PlayerId: 'type',
      LIMIT: 'const',
      ReExp: 'reexport',
    });
    expect(syms.find((s) => s.name === 'PlayerId')?.brandedTag).toBe('PlayerId');
  });

  test('exact definition vs re-export collisions and case-only collisions', () => {
    const mods = [
      rec(
        'src/a',
        ['num', 'Load'],
        classifyModuleSymbols('export function num(){} export const Load = 1;', ['num', 'Load']),
      ),
      rec(
        'src/b',
        ['num', 'load'],
        classifyModuleSymbols('export function num(x:number){} export const load = 2;', [
          'num',
          'load',
        ]),
      ),
      rec('src/c', ['num'], [{ name: 'num', kind: 'reexport', isTypeOnly: false }]),
    ];
    const exact = findExactDefinitionCollisions(mods);
    expect(exact).toHaveLength(1);
    expect(exact[0]!.name).toBe('num');
    const caseCol = findCaseInsensitiveCollisions(mods);
    expect(caseCol.some((c) => c.name === 'load')).toBe(true);
  });

  test('levenshtein and cycle detection find graph loops and near names', () => {
    expect(levenshtein('abc', 'abd')).toBe(1);
    expect(levenshtein('same', 'same')).toBe(0);

    const a = { ...rec('src/a', []), localImports: ['src/b'] };
    const b = { ...rec('src/b', []), localImports: ['src/c'] };
    const c = { ...rec('src/c', []), localImports: ['src/a'] };
    const d = { ...rec('src/d', []), localImports: ['src/d'] };
    const cycles = findCycles([a, b, c, d]);
    expect(cycles.length).toBeGreaterThanOrEqual(2);
  });

  test('resolveLocalImport normalizes relative posix paths and proposedTargetFor groups features', () => {
    const ids = new Set(['src/audit/types', 'src/core/x']);
    expect(resolveLocalImport('src/audit/run.ts', './types.ts', ids)).toBe('src/audit/types');
    expect(resolveLocalImport('src/bot/store.ts', '../audit/types.ts', ids)).toBe(
      'src/audit/types',
    );
    expect(resolveLocalImport('src/bot/store.ts', 'bun:sqlite', ids)).toBeNull();

    expect(proposedTargetFor('src/audit/domains.ts')).toBe('src/domains/registry.ts');
    expect(proposedTargetFor('src/bot/format-winners.ts')).toBe('src/bot/commands/view-winners.ts');
    expect(proposedTargetFor('src/audit/lookalikes.ts')).toBe('src/lookalikes/lookalikes.ts');
  });
});

describe('extractTypeOnlyExportNames', () => {
  test('extracts interface/type declarations and type-only export specifiers while ignoring runtime exports', () => {
    const code = `
      export interface Foo {}
      export type Bar = string;
      export function runtimeFn() {}
      export type { Baz as Qux, Other } from './x';
      export { type InlineT as AliasT, realVal } from './y';
    `;
    const names = extractTypeOnlyExportNames(code);
    expect(names).toContain('Foo');
    expect(names).toContain('Bar');
    expect(names).toContain('Qux');
    expect(names).toContain('Other');
    expect(names).toContain('AliasT');
    expect(names).not.toContain('runtimeFn');
    expect(names).not.toContain('realVal');
  });
});

describe('static vs lazy dynamic cycle separation', () => {
  test('findCycles default excludes dynamic-import back edges while includeDynamic=true includes them', () => {
    const a = { ...rec('src/a', []), localImports: ['src/b'], dynamicLocalImports: ['src/c'] };
    const b = { ...rec('src/b', []), localImports: [] };
    const c = { ...rec('src/c', []), localImports: ['src/a'] };
    expect(findCycles([a, b, c], false)).toHaveLength(0);
    expect(findCycles([a, b, c], true).length).toBeGreaterThanOrEqual(1);
  });
});

describe('Bun.Transpiler kind classification and scanImports fast path', () => {
  test('classifyImports separates static module kinds, dynamic import, and CSS asset refs', () => {
    const known = new Set(['src/audit/b', 'src/audit/cjs']);
    const imports = [
      { path: './b', kind: 'import-statement' },
      { path: './cjs', kind: 'require-call' },
      { path: './b', kind: 'require-resolve' },
      { path: './b', kind: 'dynamic-import' },
      { path: 'zod', kind: 'import-statement' },
      { path: './style.css', kind: 'url-token' },
      { path: './theme.css', kind: 'import-rule' },
      { path: './mixin.css', kind: 'composes-from' },
      { path: 'node:path', kind: 'internal' },
      { path: 'entry', kind: 'entry-point-run' },
    ] as unknown as Bun.Import[];
    const out = classifyImports(imports, 'src/audit/a.ts', known);
    expect(out.localImports).toEqual(['src/audit/b', 'src/audit/cjs']);
    expect(out.dynamicLocalImports).toEqual(['src/audit/b']);
    expect(out.externalImports).toEqual(['zod']);
    expect(out.assetRefs).toEqual(['./mixin.css', './style.css', './theme.css']);
  });

  test('scanImportsFast returns documented kinds on CJS require and dynamic import sample', () => {
    const sample = `
      import React from 'react';
      import type { ReactNode } from 'react';
      const val = require('./cjs.js');
      import('./loader');
      export const name = 'hello';
    `;
    const res = scanImportsFast(sample);
    const paths = res.map((r) => r.path);
    expect(paths).toContain('react');
    expect(paths).toContain('./cjs.js');
    expect(paths).toContain('./loader');
    expect(res.some((r) => r.kind === 'require-call' && r.path === './cjs.js')).toBe(true);
    expect(res.some((r) => r.kind === 'dynamic-import' && r.path === './loader')).toBe(true);
  });
});

describe('BuildArtifact.kind filtering and kind summary', () => {
  test('isExecutableJsArtifact only allows entry-point and chunk per BuildArtifact.kind reference', () => {
    expect(isExecutableJsArtifact('entry-point')).toBe(true);
    expect(isExecutableJsArtifact('chunk')).toBe(true);
    expect(isExecutableJsArtifact('asset')).toBe(false);
    expect(isExecutableJsArtifact('sourcemap')).toBe(false);
    expect(isExecutableJsArtifact('bytecode')).toBe(false);
    expect(isExecutableJsArtifact('declaration')).toBe(false);
    expect(isExecutableJsArtifact('aot-source')).toBe(false);
  });

  test('summarizeArtifactKinds aggregates counts and bytes per kind', () => {
    const out = summarizeArtifactKinds([
      { kind: 'entry-point', bytes: 1000 },
      { kind: 'chunk', bytes: 400 },
      { kind: 'asset', bytes: 250 },
    ]);
    expect(out['entry-point']).toEqual({ count: 1, bytes: 1000 });
    expect(out.chunk).toEqual({ count: 1, bytes: 400 });
    expect(out.asset).toEqual({ count: 1, bytes: 250 });
  });
});

describe('collectMetafileLocalEdges (Bun.BuildMetafile)', () => {
  test('classifies metafile import kinds into static/dynamic local edges, skipping external/assets/unknown', () => {
    const rootDir = process.cwd();
    const inputs: Bun.BuildMetafile['inputs'] = {
      'src/core/a.ts': {
        bytes: 100,
        imports: [
          { path: 'src/core/b.ts', kind: 'import-statement', original: './b' },
          { path: 'src/core/b.ts', kind: 'dynamic-import', original: './b' },
          { path: 'src/core/b.ts', kind: 'import-statement', original: './b' }, // duplicate deduped
          { path: 'assets/style.css', kind: 'url-token' }, // asset kind ignored
          { path: 'pkg', kind: 'import-statement', external: true }, // external ignored
          { path: 'src/core/unmapped.ts', kind: 'import-statement' }, // not in knownIds ignored
          { path: 'src/core/a.ts', kind: 'import-statement' }, // self edge skipped
        ],
      },
      'node_modules/dep/index.ts': {
        bytes: 50,
        imports: [{ path: 'src/core/b.ts', kind: 'import-statement' }], // outside knownIds -> ignored
      },
    };
    const edges = collectMetafileLocalEdges(inputs, rootDir, new Set(['src/core/a', 'src/core/b']));
    expect(edges).toEqual([
      { fromId: 'src/core/a', toId: 'src/core/b', kind: 'dynamic' },
      { fromId: 'src/core/a', toId: 'src/core/b', kind: 'static' },
    ]);
  });
});
