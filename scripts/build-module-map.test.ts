import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  classifyImports,
  classifyModuleSymbols,
  collectMetafileLocalEdges,
  decideCheckExit,
  evaluateModuleMapInvariants,
  extractTypeOnlyExportNames,
  findCaseInsensitiveCollisions,
  findCycles,
  findExactDefinitionCollisions,
  formatCheckSummary,
  getScriptLoader,
  isExecutableJsArtifact,
  levenshtein,
  type ModuleRecord,
  proposedTargetFor,
  resolveLocalImport,
  scanImportsFast,
  scanModuleGraph,
  summarizeArtifactKinds,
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

  test('scanModuleGraph picks per-extension script loaders and treats data/assets as leaf nodes', async () => {
    expect(getScriptLoader('a.mjs')).toBe('js');
    expect(getScriptLoader('a.cjs')).toBe('js');
    expect(getScriptLoader('a.jsx')).toBe('jsx');
    expect(getScriptLoader('a.ts')).toBe('ts');
    expect(getScriptLoader('a.tsx')).toBe('tsx');
    expect(getScriptLoader('data.toml')).toBeNull();
    expect(getScriptLoader('style.css')).toBeNull();

    const root = await mkdtemp(join(tmpdir(), 'module-graph-'));
    try {
      await mkdir(join(root, 'sub'), { recursive: true });
      await writeFile(join(root, 'data.toml'), 'name = "x"\n');
      await writeFile(join(root, 'style.css'), '.a { color: red; }\n');
      await writeFile(join(root, 'my_file'), 'kind = "toml"\n');
      await writeFile(join(root, 'my.config'), 'logLevel = "debug"\n');
      await writeFile(join(root, 'package.json'), '{\n  "name": "my-package"\n}\n');
      await writeFile(join(root, 'config.jsonc'), '// comment\n{"mode":"debug"}\n');
      await writeFile(join(root, 'plain.js'), 'var pkg = { name: "my-package" };\npkg.name;\n');
      await writeFile(
        join(root, 'default-export.js'),
        'export default {\n  name: "John Doe",\n  age: 35,\n  email: "johndoe@example.com",\n};\n',
      );
      await writeFile(join(root, 'deploy.sh'), 'echo deploy\n');
      await writeFile(join(root, 'other_file'), 'kind = "yaml"\n');
      await writeFile(
        join(root, 'helper.mjs'),
        'export const helper = 1;\nexport function fn() { return helper; }\n',
      );
      await writeFile(
        join(root, 'comp.tsx'),
        "import { helper } from './helper.mjs';\nexport const C = () => <div>{helper}</div>;\n",
      );
      await writeFile(
        join(root, 'main.ts'),
        [
          "import data from './data.toml' with { type: 'toml' };",
          "import myToml from './my_file' with { type: 'toml' };",
          "import myConfig from './my.config' with { type: 'toml' };",
          "import pkg from './package.json';",
          "import jsoncConfig from './config.jsonc';",
          "import './plain.js';",
          "import defaultExport from './default-export.js';",
          "import './deploy.sh';",
          "const { default: otherToml } = await import('./other_file', { with: { type: 'toml' } });",
          "import './style.css';",
          "import { helper } from './helper.mjs';",
          "import { C } from './comp.tsx';",
          'export const total = helper + (C ? 1 : 0) + (data ? 1 : 0) + (myToml ? 1 : 0) + (myConfig ? 1 : 0) + (pkg ? 1 : 0) + (jsoncConfig ? 1 : 0) + (defaultExport ? 1 : 0) + (otherToml ? 1 : 0);',
          '',
        ].join('\n'),
      );

      const graph = await scanModuleGraph([join(root, 'main.ts')], root);
      const mainNode = graph.get(join(root, 'main.ts'));
      expect(mainNode?.imports).toContain('./data.toml');
      expect(mainNode?.imports).toContain('./my_file');
      expect(mainNode?.imports).toContain('./my.config');
      expect(mainNode?.imports).toContain('./package.json');
      expect(mainNode?.imports).toContain('./config.jsonc');
      expect(mainNode?.imports).toContain('./plain.js');
      expect(mainNode?.imports).toContain('./default-export.js');
      expect(mainNode?.imports).toContain('./deploy.sh');
      expect(mainNode?.imports).toContain('./other_file');
      expect(mainNode?.imports).toContain('./style.css');
      expect(mainNode?.imports).toContain('./helper.mjs');
      expect(mainNode?.imports).toContain('./comp.tsx');

      const dataNode = graph.get(join(root, 'data.toml'));
      const cssNode = graph.get(join(root, 'style.css'));
      expect(dataNode).toEqual({ filePath: join(root, 'data.toml'), imports: [], exports: [] });
      expect(cssNode).toEqual({ filePath: join(root, 'style.css'), imports: [], exports: [] });
      expect(graph.get(join(root, 'my_file'))).toEqual({
        filePath: join(root, 'my_file'),
        imports: [],
        exports: [],
      });
      expect(graph.get(join(root, 'my.config'))).toEqual({
        filePath: join(root, 'my.config'),
        imports: [],
        exports: [],
      });
      for (const asset of ['package.json', 'config.jsonc', 'deploy.sh']) {
        expect(graph.get(join(root, asset))).toEqual({
          filePath: join(root, asset),
          imports: [],
          exports: [],
        });
      }
      expect(graph.get(join(root, 'plain.js'))).toEqual({
        filePath: join(root, 'plain.js'),
        imports: [],
        exports: [],
      });
      expect(graph.get(join(root, 'default-export.js'))).toEqual({
        filePath: join(root, 'default-export.js'),
        imports: [],
        exports: ['default'],
      });
      expect(graph.get(join(root, 'other_file'))).toEqual({
        filePath: join(root, 'other_file'),
        imports: [],
        exports: [],
      });

      const helperNode = graph.get(join(root, 'helper.mjs'));
      expect(helperNode?.exports).toContain('helper');
      expect(helperNode?.exports).toContain('fn');
      const compNode = graph.get(join(root, 'comp.tsx'));
      expect(compNode?.exports).toContain('C');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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

describe('evaluateModuleMapInvariants', () => {
  test('passes when case-insensitive collisions and dependency cycles are both 0', () => {
    expect(
      evaluateModuleMapInvariants({ caseInsensitiveCollisions: 0, dependencyCycles: 0 }),
    ).toEqual({ ok: true, violations: [] });
  });

  test('fails on case-insensitive collisions, dependency cycles, or both', () => {
    const c = evaluateModuleMapInvariants({ caseInsensitiveCollisions: 1, dependencyCycles: 0 });
    expect(c.ok).toBe(false);
    expect(c.violations).toEqual(['caseInsensitiveCollisions=1 (expected 0)']);

    const d = evaluateModuleMapInvariants({ caseInsensitiveCollisions: 0, dependencyCycles: 2 });
    expect(d.ok).toBe(false);
    expect(d.violations).toEqual(['dependencyCycles=2 (expected 0)']);

    const both = evaluateModuleMapInvariants({ caseInsensitiveCollisions: 1, dependencyCycles: 2 });
    expect(both.ok).toBe(false);
    expect(both.violations).toHaveLength(2);
  });
});

describe('decideCheckExit & formatCheckSummary', () => {
  const zero = { moduleCount: 324, caseInsensitiveCollisions: 0, dependencyCycles: 0 };

  test('passes when fresh with zero problems', () => {
    const d = decideCheckExit(zero, false);
    expect(d.exitCode).toBe(0);
    expect(d.stale).toBe(false);
    expect(d.failures).toEqual([]);
    expect(formatCheckSummary(d, zero)).toBe(
      '✓ map:check — 324 modules, 0 cycles, 0 collisions, fresh',
    );
  });

  test('fails on stale, dependency cycles, and case-insensitive collisions', () => {
    const stale = decideCheckExit(zero, true);
    expect(stale.exitCode).toBe(1);
    expect(formatCheckSummary(stale, zero)).toBe(
      '✗ map:check — 324 modules, 0 cycles, 0 collisions, stale',
    );

    const cyc = decideCheckExit({ ...zero, dependencyCycles: 1 }, false);
    expect(cyc.exitCode).toBe(1);
    expect(cyc.failures).toEqual(['dependency cycles: 1']);

    const colFresh = decideCheckExit({ ...zero, caseInsensitiveCollisions: 1 }, false);
    expect(colFresh.exitCode).toBe(1);
    expect(formatCheckSummary(colFresh, { ...zero, caseInsensitiveCollisions: 1 })).toBe(
      '✗ map:check — 324 modules, 0 cycles, 1 collisions, fresh',
    );

    const colStale = decideCheckExit({ ...zero, caseInsensitiveCollisions: 1 }, true);
    expect(colStale.exitCode).toBe(1);
    expect(formatCheckSummary(colStale, { ...zero, caseInsensitiveCollisions: 1 })).toBe(
      '✗ map:check — 324 modules, 0 cycles, 1 collisions, stale',
    );
  });
});
