import { realpathSync } from 'node:fs';
/**
 * Bun.build advanced showcase: in-memory files, outdir artifacts, allowOverwrite,
 * target/format, development NODE_ENV, splitting and splitRequire.
 * Run with: bun run showcase:bun15-build-advanced
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

function rel(dir: string, file: string): string {
  return relative(dir, file).replaceAll('\\', '/');
}

export interface BuildAdvancedShowcaseResult {
  inMemory: {
    outputTextHasGreeting: boolean;
    assetBytes: number[];
    assetKind: string;
    entryType: string;
  };
  override: { value: string };
  mixed: { value: string };
  outdirOmitted: { paths: string[]; entryKind: string; hasText: boolean };
  allowOverwrite: { refusedWithoutOption: boolean; succeededWithOption: boolean };
  formats: {
    esmHasExport: boolean;
    cjsHasModuleWrapper: boolean;
    iifeWrapped: boolean;
    bunHasPragma: boolean;
    nodeHasPragma: boolean;
    shebangDefaultsToBunPragma: boolean;
  };
  development: { developmentEnv: string; productionEnv: string };
  splitting: { outputs: string[]; hasChunk: boolean };
  splitRequire: {
    trueOutputs: string[];
    trueHasImportMetaRequire: boolean;
    falseOutputs: string[];
    falseHasImportMetaRequire: boolean;
  };
}

export async function runBuildAdvancedShowcase(): Promise<BuildAdvancedShowcaseResult> {
  // On macOS /var is a symlink to /private/var; Bun's files-map keys use the
  // canonical path, so resolve it before mixing real entries with virtual imports.
  const dir = realpathSync(await mkdtemp(join(tmpdir(), 'bun-v15-build-advanced-')));
  try {
    // 1. files map: string, Blob, TypedArray; no outdir required.
    const inMemoryBuild = await Bun.build({
      entrypoints: ['/app/index.ts'],
      target: 'bun',
      files: {
        '/app/index.ts': new Blob([
          "import { greet } from './greet.ts';\nimport data from './data.bin';\nconsole.log(greet('World'), data);\n",
        ]),
        '/app/greet.ts': 'export function greet(name: string) { return "Hello, " + name + "!"; }',
        '/app/data.bin': new Uint8Array([1, 2, 3]),
      },
    });
    if (!inMemoryBuild.success)
      throw new AggregateError(inMemoryBuild.logs, 'in-memory build failed');
    const memEntry = inMemoryBuild.outputs.find((o) => o.kind === 'entry-point')!;
    const memAsset = inMemoryBuild.outputs.find((o) => o.kind === 'asset')!;
    const memText = await memEntry.text();
    const assetBytes = Array.from(new Uint8Array(await memAsset.arrayBuffer()));

    // 2. Override a file on disk with files map.
    const overrideDir = join(dir, 'override');
    await mkdir(overrideDir, { recursive: true });
    await writeFile(join(overrideDir, 'config.ts'), 'export const VALUE = "disk";');
    await writeFile(
      join(overrideDir, 'entry.ts'),
      "import { VALUE } from './config';\nconsole.log(VALUE);\n",
    );
    const overrideBuild = await Bun.build({
      entrypoints: [join(overrideDir, 'entry.ts')],
      target: 'bun',
      outdir: join(overrideDir, 'out'),
      files: { [join(overrideDir, 'config.ts')]: 'export const VALUE = "memory";' },
    });
    if (!overrideBuild.success)
      throw new AggregateError(overrideBuild.logs, 'override build failed');
    const overrideCode = await overrideBuild.outputs.find((o) => o.kind === 'entry-point')!.text();

    // 3. Mix a real disk entry with a virtual import.
    const mixedDir = join(dir, 'mixed');
    await mkdir(mixedDir, { recursive: true });
    await writeFile(
      join(mixedDir, 'entry.ts'),
      "import { BUILD_ID } from './generated.ts';\nconsole.log(BUILD_ID);\n",
    );
    const mixedBuild = await Bun.build({
      entrypoints: [join(mixedDir, 'entry.ts')],
      target: 'bun',
      outdir: join(mixedDir, 'out'),
      files: { [join(mixedDir, 'generated.ts')]: 'export const BUILD_ID = "virtual-123";' },
    });
    if (!mixedBuild.success) throw new AggregateError(mixedBuild.logs, 'mixed build failed');
    const mixedCode = await mixedBuild.outputs.find((o) => o.kind === 'entry-point')!.text();

    // 4. outdir omitted vs present: artifacts remain Blobs.
    const outdirOmitted = {
      paths: inMemoryBuild.outputs.map((o) => rel(dir, o.path)).sort(),
      entryKind: memEntry.kind,
      hasText: memText.length > 0,
    };

    // 5. allowOverwrite refuses overwriting an input by default.
    const overwriteDir = join(dir, 'overwrite');
    await mkdir(overwriteDir, { recursive: true });
    await writeFile(join(overwriteDir, 'index.js'), 'globalThis.x = 1;');
    let refusedWithoutOption = false;
    try {
      await Bun.build({
        entrypoints: [join(overwriteDir, 'index.js')],
        target: 'bun',
        outdir: overwriteDir,
      });
    } catch {
      refusedWithoutOption = true;
    }
    const overwriteBuild = await Bun.build({
      entrypoints: [join(overwriteDir, 'index.js')],
      target: 'bun',
      outdir: overwriteDir,
      allowOverwrite: true,
    });

    // 6. target pragma and format output wrappers.
    const fmtDir = join(dir, 'formats');
    await mkdir(fmtDir, { recursive: true });
    const fmtEntry = join(fmtDir, 'entry.ts');
    await writeFile(
      fmtEntry,
      'export const add = (a: number, b: number) => a + b; console.log(add(1, 2));',
    );
    const esmBuild = await Bun.build({
      entrypoints: [fmtEntry],
      target: 'browser',
      format: 'esm',
      outdir: join(fmtDir, 'esm'),
    });
    const cjsBuild = await Bun.build({
      entrypoints: [fmtEntry],
      target: 'node',
      format: 'cjs',
      outdir: join(fmtDir, 'cjs'),
    });
    const iifeBuild = await Bun.build({
      entrypoints: [fmtEntry],
      target: 'browser',
      format: 'iife',
      outdir: join(fmtDir, 'iife'),
    });
    const bunBuild = await Bun.build({
      entrypoints: [fmtEntry],
      target: 'bun',
      outdir: join(fmtDir, 'bun'),
    });
    const nodeBuild = await Bun.build({
      entrypoints: [fmtEntry],
      target: 'node',
      outdir: join(fmtDir, 'node'),
    });
    const shebangSrc = join(fmtDir, 'shebang.ts');
    await writeFile(shebangSrc, '#!/usr/bin/env bun\nconsole.log(1);\n');
    const shebangBuild = await Bun.build({
      entrypoints: [shebangSrc],
      outdir: join(fmtDir, 'shebang'),
    });
    const [esmCode, cjsCode, iifeCode, bunCode, nodeCode, shebangCode] = await Promise.all([
      esmBuild.outputs[0]!.text(),
      cjsBuild.outputs[0]!.text(),
      iifeBuild.outputs[0]!.text(),
      bunBuild.outputs[0]!.text(),
      nodeBuild.outputs[0]!.text(),
      shebangBuild.outputs[0]!.text(),
    ]);

    // 7. development mode controls NODE_ENV define.
    const devSrc = join(dir, 'dev.ts');
    await writeFile(devSrc, 'console.log(process.env.NODE_ENV);\n');
    const devBuild = await Bun.build({
      entrypoints: [devSrc],
      target: 'bun',
      outdir: join(dir, 'dev'),
      development: true,
    });
    const prodBuild = await Bun.build({
      entrypoints: [devSrc],
      target: 'bun',
      outdir: join(dir, 'prod'),
    });
    const devCode = await devBuild.outputs[0]!.text();
    const prodCode = await prodBuild.outputs[0]!.text();

    // 8. splitting + splitRequire.
    const splitDir = join(dir, 'split');
    await mkdir(splitDir, { recursive: true });
    await writeFile(join(splitDir, 'shared.ts'), 'export const shared = "shared";');
    await writeFile(
      join(splitDir, 'a.ts'),
      "import { shared } from './shared';\nconsole.log(shared);\n",
    );
    await writeFile(
      join(splitDir, 'b.ts'),
      "import { shared } from './shared';\nconsole.log(shared);\n",
    );
    const splitBuild = await Bun.build({
      entrypoints: [join(splitDir, 'a.ts'), join(splitDir, 'b.ts')],
      target: 'bun',
      outdir: join(splitDir, 'out'),
      splitting: true,
    });
    if (!splitBuild.success) throw new AggregateError(splitBuild.logs, 'splitting build failed');
    const splitOutputs = splitBuild.outputs.map((o) => rel(dir, o.path)).sort();

    await writeFile(join(splitDir, 'esm.ts'), 'export const value = 7;');
    await writeFile(
      join(splitDir, 'req.ts'),
      "const mod = require('./esm.ts');\nglobalThis.v = mod.value;\n",
    );
    const reqTrue = await Bun.build({
      entrypoints: [join(splitDir, 'req.ts')],
      target: 'bun',
      outdir: join(splitDir, 'req-true'),
      splitting: true,
      splitRequire: true,
    });
    const reqFalse = await Bun.build({
      entrypoints: [join(splitDir, 'req.ts')],
      target: 'bun',
      outdir: join(splitDir, 'req-false'),
      splitting: true,
      splitRequire: false,
    });
    if (!reqTrue.success || !reqFalse.success) {
      throw new AggregateError(reqTrue.logs.concat(reqFalse.logs), 'splitRequire build failed');
    }
    const reqTrueCode = await reqTrue.outputs.find((o) => o.kind === 'entry-point')!.text();
    const reqFalseCode = await reqFalse.outputs.find((o) => o.kind === 'entry-point')!.text();

    return {
      inMemory: {
        outputTextHasGreeting: memText.includes('Hello, '),
        assetBytes,
        assetKind: memAsset.kind,
        entryType: memEntry.type,
      },
      override: {
        value:
          overrideCode.includes('memory') && !overrideCode.includes('"disk"') ? 'memory' : 'disk',
      },
      mixed: { value: mixedCode.includes('virtual-123') ? 'virtual-123' : '' },
      outdirOmitted,
      allowOverwrite: {
        refusedWithoutOption,
        succeededWithOption: overwriteBuild.success,
      },
      formats: {
        esmHasExport: esmCode.includes('export {'),
        cjsHasModuleWrapper: cjsCode.includes('__commonJS') || cjsCode.includes('module.exports'),
        iifeWrapped: iifeCode.trimStart().startsWith('(() => {'),
        bunHasPragma: bunCode.startsWith('// @bun'),
        nodeHasPragma: nodeCode.startsWith('// @bun'),
        shebangDefaultsToBunPragma:
          shebangCode.startsWith('#!/usr/bin/env bun') && shebangCode.includes('// @bun'),
      },
      development: {
        developmentEnv: devCode.includes('"development"') ? 'development' : '',
        productionEnv: prodCode.includes('"production"') ? 'production' : '',
      },
      splitting: {
        outputs: splitOutputs,
        hasChunk: splitOutputs.some((p) => /\/chunk-[a-z0-9]+\.js$/.test(p)),
      },
      splitRequire: {
        trueOutputs: reqTrue.outputs.map((o) => rel(dir, o.path)).sort(),
        trueHasImportMetaRequire: reqTrueCode.includes('import.meta.require'),
        falseOutputs: reqFalse.outputs.map((o) => rel(dir, o.path)).sort(),
        falseHasImportMetaRequire: reqFalseCode.includes('import.meta.require'),
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function printBuildAdvancedShowcase(result: BuildAdvancedShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Advanced Build Showcase ===\n');
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  printBuildAdvancedShowcase(await runBuildAdvancedShowcase());
}
