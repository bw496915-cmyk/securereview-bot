import { describe, expect, test } from 'bun:test';

import {
  type EagerGlobOptions,
  type LazyGlobOptions,
  loadLazyGlobModules,
  sortedGlobKeys,
  sortGlobRecord,
  validateGlobBase,
} from './static-glob.ts';

interface TagModule {
  FIXTURE_TAG_ALPHA?: string;
  FIXTURE_TAG_BETA?: string;
  FIXTURE_TAG_DOT_HIDDEN?: string;
  FIXTURE_TAG_GAMMA?: string;
}

// Literal call sites required by Bun's transpiler — inline literal pattern AND inline literal options.
const lazyFixtures = import.meta.glob<typeof import('./__glob_fixtures__/alpha.ts')>(
  './__glob_fixtures__/*.ts',
);

const eagerDefaults = import.meta.glob<string>('./__glob_fixtures__/*.ts', {
  eager: true,
  import: 'default',
});

const eagerAlphaDefault = import.meta.glob<string>('./__glob_fixtures__/alpha.ts', {
  eager: true,
  import: 'default',
});

const eagerWithBase = import.meta.glob<string>('./*.ts', {
  base: './__glob_fixtures__/sub',
  eager: true,
  import: 'FIXTURE_TAG_GAMMA',
});

const exhaustiveNamespaces = import.meta.glob<Record<string, unknown>>('./__glob_fixtures__/*.ts', {
  exhaustive: true,
  eager: true,
});

const queryGlob = import.meta.glob<TagModule>('./__glob_fixtures__/sub/*.ts', {
  query: { raw: true, v: 1, flag: false },
});

const stringQueryGlob = import.meta.glob<TagModule>('./__glob_fixtures__/sub/*.ts', {
  query: 'mode=test',
});

const sideFxGlobKeys = Object.keys(
  import.meta.glob('./__glob_fixtures__/sidefx/*.ts', { eager: true }),
);

const negatedGlob = import.meta.glob<TagModule>(['./__glob_fixtures__/*.ts', '!**/beta.ts']);

const rawQueryGlob = import.meta.glob<string>('./__glob_fixtures__/alpha.ts', {
  eager: true,
  import: 'default',
  query: '?raw',
});

const urlQueryGlob = import.meta.glob<string>('./__glob_fixtures__/alpha.ts', {
  eager: true,
  import: 'default',
  query: '?url',
});

const nonEagerOptionsType: LazyGlobOptions = { eager: false, query: 'x=1' };
const eagerOptionsType: EagerGlobOptions = { eager: true, import: 'default' };

describe('import.meta.glob (Bun.ImportMetaGlobOptions) helpers and semantics', () => {
  test('option contract types accept documented Bun.ImportMetaGlobOptions fields', () => {
    expect(nonEagerOptionsType.eager).toBe(false);
    expect(eagerOptionsType.eager).toBe(true);
  });

  test('validateGlobBase enforces ./ ../ or / prefixes', () => {
    expect(validateGlobBase('./sub')).toBe('./sub');
    expect(validateGlobBase('../sub')).toBe('../sub');
    expect(validateGlobBase('/')).toBe('/');
    expect(() => validateGlobBase('sub')).toThrow('must start with');
    expect(() => validateGlobBase('*.ts')).toThrow('must start with');
  });

  test('lazy glob (default eager:false) returns () => Promise<module> loaders and skips dotfiles', async () => {
    const keys = sortedGlobKeys(lazyFixtures);
    expect(keys).toEqual(['./__glob_fixtures__/alpha.ts', './__glob_fixtures__/beta.ts']);
    for (const loader of Object.values(lazyFixtures)) expect(typeof loader).toBe('function');
    const loaded = await loadLazyGlobModules(lazyFixtures);
    expect(Object.keys(loaded)).toEqual(keys);
    expect(loaded['./__glob_fixtures__/alpha.ts']?.FIXTURE_TAG_ALPHA).toBe('alpha');
    expect(loaded['./__glob_fixtures__/alpha.ts']?.default).toBe('default-alpha');
  });

  test('eager:true + import selects named/default exports from every matched module', () => {
    expect(eagerDefaults).toEqual({
      './__glob_fixtures__/alpha.ts': 'default-alpha',
      './__glob_fixtures__/beta.ts': 'default-beta',
    });
    expect(eagerAlphaDefault).toEqual({ './__glob_fixtures__/alpha.ts': 'default-alpha' });
  });

  test('base rebases relative patterns and result keys together', () => {
    expect(eagerWithBase).toEqual({ './gamma.ts': 'gamma' });
  });

  test('exhaustive:true includes dotfiles that default globs skip', () => {
    expect(sortedGlobKeys(exhaustiveNamespaces)).toContain('./__glob_fixtures__/.dot-hidden.ts');
    expect(exhaustiveNamespaces['./__glob_fixtures__/.dot-hidden.ts']?.FIXTURE_TAG_DOT_HIDDEN).toBe(
      'dot-hidden',
    );
  });

  test('query accepts Record<string, string|number|boolean> and string forms without breaking imports', async () => {
    expect(sortedGlobKeys(queryGlob)).toEqual(['./__glob_fixtures__/sub/gamma.ts']);
    expect(sortedGlobKeys(stringQueryGlob)).toEqual(['./__glob_fixtures__/sub/gamma.ts']);
    const loaded = await loadLazyGlobModules(queryGlob);
    expect(loaded['./__glob_fixtures__/sub/gamma.ts']?.FIXTURE_TAG_GAMMA).toBe('gamma');
  });

  test('sortGlobRecord returns deterministically ordered shallow copy without mutating input', () => {
    const input = { z: 1, a: 2, m: 3 };
    const sorted = sortGlobRecord(input);
    expect(Object.keys(sorted)).toEqual(['a', 'm', 'z']);
    expect(Object.keys(input)).toEqual(['z', 'a', 'm']);
    expect(sortGlobRecord(input)).toEqual(input);
  });

  test('loadLazyGlobModules wraps failing loader rejections with the diverging key and cause', async () => {
    const boom = new Error('inner boom');
    const promise = loadLazyGlobModules({
      './bad.ts': () => Promise.reject(boom),
    });
    await expect(promise).rejects.toThrow('Lazy import.meta.glob module failed for key "./bad.ts"');
    let caught: unknown;
    try {
      await loadLazyGlobModules({ './bad.ts': () => Promise.reject(boom) });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).cause).toBe(boom);
  });

  test('loadLazyGlobModules rejects non-function loader values loudly', async () => {
    await expect(
      loadLazyGlobModules({ './broken.ts': 123 as unknown as () => Promise<unknown> }),
    ).rejects.toThrow('Expected lazy glob loader function');
  });

  test('Object.keys(import.meta.glob(..., { eager: true })) imports/evaluates nothing', async () => {
    const g = globalThis as typeof globalThis & { __STATIC_GLOB_EVAL_COUNT__?: number };
    // Top-level const initializer already ran Object.keys — module side effect must still be 0/undefined.
    expect(sideFxGlobKeys).toEqual(['./__glob_fixtures__/sidefx/probe.ts']);
    expect(g.__STATIC_GLOB_EVAL_COUNT__ ?? 0).toBe(0);
    const ns = await import('./__glob_fixtures__/sidefx/probe.ts');
    expect(ns.SIDE_FX_FIXTURE_MARKER).toBe('side-fx-probe');
    expect(g.__STATIC_GLOB_EVAL_COUNT__).toBe(1);
  });

  test('array patterns support ! negation exclusions', () => {
    expect(sortedGlobKeys(negatedGlob)).toEqual(['./__glob_fixtures__/alpha.ts']);
  });

  // Excluded from the `test:aot` lane: Bun 1.5 AOT currently resolves
  // import.meta.glob query "?url" to module text instead of a URL path.
  test('query "?raw" imports file text and "?url" imports its path via default export', () => {
    const rawText = rawQueryGlob['./__glob_fixtures__/alpha.ts'] ?? '';
    expect(rawText).toContain('export const FIXTURE_TAG_ALPHA');
    expect(rawText).not.toBe('default-alpha');
    expect(urlQueryGlob['./__glob_fixtures__/alpha.ts']?.replace(/\\/g, '/')).toMatch(
      /\/__glob_fixtures__\/alpha\.ts$/,
    );
  });

  test('eager:true throws TypeError in a CommonJS module with require/module.exports', async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(), 'glob-cjs-check-'));
    try {
      await writeFile(join(dir, 'plug.cjs'), 'module.exports = { name: "p" };\n');
      await writeFile(
        join(dir, 'entry.cjs'),
        'const p = require("./plug.cjs"); module.exports = { g: import.meta.glob("./plug.cjs", { eager: true }) };\n',
      );
      const proc = Bun.spawnSync([process.execPath, join(dir, 'entry.cjs')], {
        cwd: dir,
        windowsHide: true,
      });
      expect(proc.exitCode).not.toBe(0);
      const stderr = proc.stderr.toString();
      expect(stderr).toContain('"import.meta.glob" option "eager" needs import statements');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
