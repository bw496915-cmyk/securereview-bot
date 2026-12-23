/**
 * Bun v1.5 optimizeImports / re-exported namespace / namespace setter / metafile showcase.
 * Run with: bun run showcase:bun15-optimize-imports
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface OptimizeImportsShowcaseResult {
  explicitOptimize: { succeeded: boolean; inputs: string[]; skippedUnusedSubmodules: boolean };
  automaticSideEffects: { succeeded: boolean; inputs: string[]; skippedUnusedSubmodules: boolean };
  exportStar: { inputs: string[]; alwaysLoadedStar: boolean };
  localExportGate: { failedWithoutOptimization: boolean };
  namespaceLift: { directObjectCall: boolean; unusedTreeShaken: boolean };
  namespaceSetters: { defaultHasSetter: boolean; optInHasSetter: boolean };
  metafile: { hasInputs: boolean; hasOutputs: boolean; outputCount: number };
}

const base = () =>
  ['index.js', 'a.js', 'b.js', 'bad.js'].reduce<Record<string, string>>((acc, file) => {
    acc[file] =
      file === 'index.js'
        ? "export { a } from './a.js'; export { b } from './b.js'; export { bad } from './bad.js';"
        : file === 'a.js'
          ? 'export const a = 1;'
          : file === 'b.js'
            ? 'export const b = 2;'
            : 'export const bad = ;';
    return acc;
  }, {});

async function writePackage(
  dir: string,
  name: string,
  pkg: Record<string, unknown>,
  files: Record<string, string>,
) {
  const pkgDir = join(dir, 'node_modules', name);
  await mkdir(pkgDir, { recursive: true });
  await writeFile(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js', ...pkg }),
  );
  for (const [file, content] of Object.entries(files)) {
    await writeFile(join(pkgDir, file), content);
  }
}

export async function runOptimizeImportsShowcase(): Promise<OptimizeImportsShowcaseResult> {
  const dir = await mkdtemp(join(tmpdir(), 'bun-v15-optimize-imports-'));
  try {
    // 1. Explicit optimizeImports skips unused pure-barrel submodules (even unparsable ones).
    await writePackage(dir, 'barrelpkg', {}, base());
    const app = join(dir, 'app.ts');
    await writeFile(app, "import { a } from 'barrelpkg'; console.log(a);\n");
    const explicit = await Bun.build({
      entrypoints: [app],
      target: 'bun',
      root: dir,
      outdir: join(dir, 'out-explicit'),
      metafile: true,
      optimizeImports: ['barrelpkg'],
    });
    if (!explicit.success)
      throw new AggregateError(explicit.logs, 'explicit optimizeImports failed');
    const explicitInputs = Object.keys(explicit.metafile?.inputs ?? {}).map(
      (p) => p.split(/[\\/]/).slice(-1)[0]!,
    );

    // 2. Automatic mode: ESM package with sideEffects:false skips unused barrel submodules.
    await writePackage(
      dir,
      'autopkg',
      { type: 'module', sideEffects: false, exports: './index.js' },
      base(),
    );
    const autoApp = join(dir, 'auto-app.ts');
    await writeFile(autoApp, "import { a } from 'autopkg'; console.log(a);\n");
    const automatic = await Bun.build({
      entrypoints: [autoApp],
      target: 'bun',
      root: dir,
      outdir: join(dir, 'out-auto'),
      metafile: true,
    });
    if (!automatic.success)
      throw new AggregateError(automatic.logs, 'automatic sideEffects optimization failed');
    const autoInputs = Object.keys(automatic.metafile?.inputs ?? {}).map(
      (p) => p.split(/[\\/]/).slice(-1)[0]!,
    );

    // 3. export * re-exports are always loaded.
    await writePackage(
      dir,
      'starpkg',
      {},
      {
        'index.js': "export * from './all.js'; export { a } from './a.js';",
        'all.js': 'export const star = 1;',
        'a.js': 'export const a = 2;',
      },
    );
    const starApp = join(dir, 'star-app.ts');
    await writeFile(starApp, "import { a } from 'starpkg'; console.log(a);\n");
    const starBuild = await Bun.build({
      entrypoints: [starApp],
      target: 'bun',
      root: dir,
      outdir: join(dir, 'out-star'),
      metafile: true,
      optimizeImports: ['starpkg'],
    });
    if (!starBuild.success) throw new AggregateError(starBuild.logs, 'export * build failed');
    const starInputs = Object.keys(starBuild.metafile?.inputs ?? {}).map(
      (p) => p.split(/[\\/]/).slice(-1)[0]!,
    );

    // 4. Any local export disables barrel optimization.
    await writePackage(
      dir,
      'localpkg',
      {},
      {
        'index.js':
          "export const local = 1; export { a } from './a.js'; export { bad } from './bad.js';",
        'a.js': 'export const a = 2;',
        'bad.js': 'export const bad = ;',
      },
    );
    const localApp = join(dir, 'local-app.ts');
    await writeFile(localApp, "import { a } from 'localpkg'; console.log(a);\n");
    let localFailed = false;
    try {
      await Bun.build({
        entrypoints: [localApp],
        target: 'bun',
        root: dir,
        outdir: join(dir, 'out-local'),
        optimizeImports: ['localpkg'],
      });
    } catch {
      localFailed = true;
    }

    // 5. Re-exported namespace property reads become direct calls and tree-shake unused exports.
    await writeFile(
      join(dir, 'external.ts'),
      "export function object() { return 7; }\nexport const UNUSED_NAMESPACE_VALUE = 'UNUSED_NAMESPACE_VALUE';\n",
    );
    await writeFile(join(dir, 'lib.ts'), "export * as z from './external';\n");
    const liftedApp = join(dir, 'lifted-app.ts');
    await writeFile(liftedApp, "import { z } from './lib';\nglobalThis.lifted = z.object();\n");
    const lifted = await Bun.build({
      entrypoints: [liftedApp],
      target: 'bun',
      root: dir,
      outdir: join(dir, 'out-lifted'),
      metafile: true,
    });
    if (!lifted.success) throw new AggregateError(lifted.logs, 'namespace lift build failed');
    const liftedCode = await lifted.outputs[0]!.text();

    // 6. deprecatedNamespaceObjectSetters controls generated setters.
    await writeFile(
      join(dir, 'mod.ts'),
      'export const foo = 1; export function bar() { return 2; }\n',
    );
    const nsApp = join(dir, 'ns-app.ts');
    await writeFile(nsApp, "import * as ns from './mod';\nglobalThis.ns = ns;\n");
    const nsDefault = await Bun.build({
      entrypoints: [nsApp],
      target: 'bun',
      root: dir,
      outdir: join(dir, 'out-ns-default'),
    });
    const nsOptIn = await Bun.build({
      entrypoints: [nsApp],
      target: 'bun',
      root: dir,
      outdir: join(dir, 'out-ns-optin'),
      deprecatedNamespaceObjectSetters: true,
    });
    if (!nsDefault.success || !nsOptIn.success)
      throw new AggregateError([...nsDefault.logs, ...nsOptIn.logs], 'namespace build failed');
    const nsDefaultCode = await nsDefault.outputs[0]!.text();
    const nsOptInCode = await nsOptIn.outputs[0]!.text();

    const explicitInputs2 = explicitInputs;
    return {
      explicitOptimize: {
        succeeded: explicit.success,
        inputs: explicitInputs2,
        skippedUnusedSubmodules:
          !explicitInputs2.includes('bad.js') && !explicitInputs2.includes('b.js'),
      },
      automaticSideEffects: {
        succeeded: automatic.success,
        inputs: autoInputs,
        skippedUnusedSubmodules: !autoInputs.includes('bad.js') && !autoInputs.includes('b.js'),
      },
      exportStar: {
        inputs: starInputs,
        alwaysLoadedStar: starInputs.includes('all.js'),
      },
      localExportGate: { failedWithoutOptimization: localFailed },
      namespaceLift: {
        directObjectCall: /globalThis\.lifted\s*=\s*object\(\)/.test(liftedCode),
        unusedTreeShaken: !liftedCode.includes('UNUSED_NAMESPACE_VALUE'),
      },
      namespaceSetters: {
        defaultHasSetter: /set:/.test(nsDefaultCode) || nsDefaultCode.includes('__exportSetters'),
        optInHasSetter: /set:/.test(nsOptInCode) || nsOptInCode.includes('__exportSetters'),
      },
      metafile: {
        hasInputs: Boolean(lifted.metafile?.inputs),
        hasOutputs: Boolean(lifted.metafile?.outputs),
        outputCount: Object.keys(lifted.metafile?.outputs ?? {}).length,
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function printOptimizeImportsShowcase(result: OptimizeImportsShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Optimize Imports Showcase ===\n');
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  printOptimizeImportsShowcase(await runOptimizeImportsShowcase());
}
