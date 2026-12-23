/**
 * Helpers and option contracts for Bun's `import.meta.glob` (options type `Bun.ImportMetaGlobOptions`).
 *
 * Compile-time rules verified against Bun 1.5:
 * - Both `pattern` and `options` MUST be inline literals at the call site
 *   (passing an identifier for either throws "Expected the ... to be an object/string literal").
 * - Patterns must start with "/", "./", "../", "**" or a path alias.
 * - `base` (when starting with "./" or "../" from the importing file, or "/" from project root)
 *   rebases BOTH the relative pattern and the result's keys:
 *   `base: './sub'` with pattern `'./*.ts'` matches `./sub/*.ts` and returns keys like `'./b.ts'`.
 * - Overloads: `{ eager?: false }` returns `Record<string, () => Promise<TModule>>`;
 *   `{ eager: true }` returns `Record<string, TModule>` (`import: "name"` selects that named export).
 *   With `eager: true` and `import`, Bun emits real ESM named imports — if ANY matched file lacks
 *   that export, module evaluation throws `SyntaxError: Export named '...' not found`.
 * - `exhaustive: true` also matches dotfiles and `node_modules` (default false — dotfiles, `node_modules`,
 *   and the calling file itself are skipped). Patterns can be an array with `'!...'` negation patterns;
 *   parentheses are literal (use `{a,b}` alternation, not `(a|b)`).
 * - `query` (string or Record<string, string | number | boolean>) appends a query string to import paths:
 *   `'?raw'` (with `import: 'default'`) imports file text and `'?url'` imports its absolute path.
 * - `Object.keys(import.meta.glob(...))` only needs path keys: Bun eliminates the unused values, so NO
 *   modules are evaluated even with `eager: true` (verified via side-effect counter in tests).
 * - `eager: true` in a true CommonJS module (detected via `require`/`module.exports` or `.cjs`) throws at
 *   runtime: `TypeError: The "import.meta.glob" option "eager" needs import statements, so it can't be used in a CommonJS module`.
 *   (`eager: false` lazy `() => import()` works in CommonJS.)
 * - `--watch` / `--hot` do not pick up newly created matching files until the calling file itself changes.
 *
 * Prefer `Bun.Glob` over `import.meta.glob` when scanning an arbitrary runtime `rootDir`
 * (such as `scripts/build-module-map.ts`) or when reading raw source text without executing modules.
 */

export type EagerGlobOptions = Bun.ImportMetaGlobOptions & { eager: true };
export type LazyGlobOptions = Bun.ImportMetaGlobOptions & { eager: false };

/** Validates the documented `ImportMetaGlobOptions.base` prefix contract ('./', '../', or '/'). */
export function validateGlobBase(base: string): string {
  if (base.startsWith('./') || base.startsWith('../') || base.startsWith('/')) {
    return base;
  }
  throw new Error(`ImportMetaGlobOptions.base must start with "./", "../", or "/" (got "${base}")`);
}

/** Returns a shallow copy with keys sorted so glob-derived records have deterministic key order. */
export function sortGlobRecord<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(record).sort()) {
    out[key] = record[key] as T;
  }
  return out;
}

/** Sorted keys of an `import.meta.glob` result. */
export function sortedGlobKeys<T>(record: Readonly<Record<string, T>>): string[] {
  return Object.keys(record).sort();
}

/**
 * Concurrently resolves lazy `import.meta.glob` loaders (`() => import(...)`) into a key-sorted record.
 * Import rejections propagate with context about which glob key failed (`cause` preserved).
 */
export async function loadLazyGlobModules<TModule>(
  loaders: Readonly<Record<string, () => Promise<TModule>>>,
): Promise<Record<string, TModule>> {
  const keys = sortedGlobKeys(loaders);
  const results = await Promise.all(
    keys.map(async (key) => {
      const loader = loaders[key];
      if (typeof loader !== 'function') {
        throw new TypeError(`Expected lazy glob loader function at key "${key}"`);
      }
      try {
        return await loader();
      } catch (error) {
        throw new Error(`Lazy import.meta.glob module failed for key "${key}"`, { cause: error });
      }
    }),
  );
  const out: Record<string, TModule> = {};
  keys.forEach((key, i) => {
    out[key] = results[i] as TModule;
  });
  return out;
}
