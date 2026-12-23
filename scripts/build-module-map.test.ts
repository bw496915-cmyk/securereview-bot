import { describe, expect, test } from 'bun:test';
import {
  classifyModuleSymbols,
  extractTypeOnlyExportNames,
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
