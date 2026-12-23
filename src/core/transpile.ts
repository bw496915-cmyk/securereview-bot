/**
 * Thin typed helpers around Bun.Transpiler using official Bun.TranspilerOptions.
 *
 * Key contracts from Bun reference:
 * - `define` values must be JSON-encoded strings (e.g. '"production"', not 'production').
 * - `transformSync` runs synchronously on the calling thread and erases TypeScript types
 *   (including generic type arguments on calls — never use it as an AST-preserving refactor tool).
 * - `.scan()` ignores type-only imports/exports; use `scanImports()` only for fast, approximate import checks.
 */
export function createTranspiler(options: Bun.TranspilerOptions = {}): Bun.Transpiler {
  return new Bun.Transpiler({
    target: 'bun',
    trimUnusedImports: false,
    ...options,
    loader: options.loader ?? 'ts',
  });
}

export type TranspileLoader = NonNullable<Bun.TranspilerOptions['loader']>;

export function transpileSync(
  code: string,
  options?: Bun.TranspilerOptions,
  loader?: TranspileLoader,
): string {
  const t = createTranspiler(options);
  return loader ? t.transformSync(code, loader) : t.transformSync(code);
}
