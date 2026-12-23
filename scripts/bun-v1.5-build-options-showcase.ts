/**
 * Bun.build option showcase: naming/root/publicPath, define, loader map,
 * banner/footer, legalComments modes, lineLimit, absPaths and drop.
 * Run with: bun run showcase:bun15-build-options
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';

type LegalMode = 'none' | 'inline' | 'eof' | 'linked' | 'external';

export interface BuildOptionsShowcaseResult {
  naming: {
    defaultRootOutputs: string[];
    explicitRootOutputs: string[];
    stringNamingPath: string;
    entryPaths: string[];
    chunkPaths: string[];
    assetPath: string;
    publicPathApplied: boolean;
  };
  define: { value: string; env: string };
  drop: { removedConsole: boolean; keptGlobal: boolean };
  bannerFooter: { hasBanner: boolean; hasFooter: boolean };
  legalComments: Record<
    LegalMode,
    {
      files: string[];
      entryHasLicense: boolean;
      legalFileHasLicense: boolean;
      entryLinksLegal: boolean;
    }
  >;
  lineLimit: { maxLineLength: number; wrapped: boolean };
  absPaths: { codeHasAbsolutePath: boolean; metafileInputIsAbsolute: boolean };
  loaderMap: {
    assetPath: string;
    codeHasPublicAssetUrl: boolean;
    codeHasDataUrl: boolean;
    rawTextInlined: boolean;
  };
}

function rel(dir: string, file: string): string {
  return relative(dir, file).replaceAll('\\', '/');
}

function runBundle(file: string): { exitCode: number; stdout: string } {
  const proc = Bun.spawnSync(['bun', file], {
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  });
  return { exitCode: proc.exitCode ?? -1, stdout: new TextDecoder().decode(proc.stdout).trim() };
}

export async function runBuildOptionsShowcase(): Promise<BuildOptionsShowcaseResult> {
  const dir = await mkdtemp(join(tmpdir(), 'bun-v15-build-options-'));
  try {
    await mkdir(join(dir, 'pages'), { recursive: true });
    await mkdir(join(dir, 'assets'), { recursive: true });
    await writeFile(join(dir, 'pages', 'shared.ts'), 'export const shared = 42;');
    await writeFile(
      join(dir, 'pages', 'index.ts'),
      "import { shared } from './shared';\nconsole.log(shared);\n",
    );
    await writeFile(
      join(dir, 'pages', 'settings.ts'),
      "import { shared } from './shared';\nconsole.log(shared);\n",
    );
    await writeFile(join(dir, 'assets', 'logo.svg'), '<svg/>');

    // 1. Default root = first common ancestor (pages) → outputs flatten to out root.
    const defaultOut = join(dir, 'out-default');
    const defaultBuild = await Bun.build({
      entrypoints: [join(dir, 'pages', 'index.ts'), join(dir, 'pages', 'settings.ts')],
      target: 'bun',
      outdir: defaultOut,
    });
    if (!defaultBuild.success)
      throw new AggregateError(defaultBuild.logs, 'default root build failed');
    const defaultRootOutputs = defaultBuild.outputs.map((o) => rel(dir, o.path)).sort();

    // 2. Explicit root: '.' relative to project root preserves pages/.
    const rootOut = join(dir, 'out-root');
    const rootBuild = await Bun.build({
      entrypoints: [join(dir, 'pages', 'index.ts'), join(dir, 'pages', 'settings.ts')],
      target: 'bun',
      outdir: rootOut,
      root: dir,
    });
    if (!rootBuild.success) throw new AggregateError(rootBuild.logs, 'explicit root build failed');
    const explicitRootOutputs = rootBuild.outputs.map((o) => rel(dir, o.path)).sort();

    // 3. String naming applies to entrypoints only; [dir]/[name]/[hash9]/[ext].
    const stringOut = join(dir, 'out-string');
    const stringBuild = await Bun.build({
      entrypoints: [join(dir, 'pages', 'index.ts')],
      target: 'bun',
      outdir: stringOut,
      root: dir,
      naming: 'files/[dir]/[name]-[hash9].[ext]',
    });
    if (!stringBuild.success)
      throw new AggregateError(stringBuild.logs, 'string naming build failed');
    const stringNamingPath = rel(dir, stringBuild.outputs[0]!.path);

    // 4. Per-kind naming object: entry/chunk/asset + publicPath + splitting.
    await writeFile(join(dir, 'pages', 'shared2.ts'), 'export const x = 7;');
    await writeFile(
      join(dir, 'pages', 'a.ts'),
      "import logo from '../assets/logo.svg';\nimport('./shared2').then((m) => { globalThis.a = m.x; globalThis.logo = logo; });\n",
    );
    await writeFile(
      join(dir, 'pages', 'b.ts'),
      "import('./shared2').then((m) => { globalThis.b = m.x; });\n",
    );
    const chunkOut = join(dir, 'out-chunk');
    const chunkBuild = await Bun.build({
      entrypoints: [join(dir, 'pages', 'a.ts'), join(dir, 'pages', 'b.ts')],
      target: 'browser',
      outdir: chunkOut,
      splitting: true,
      root: dir,
      publicPath: 'https://cdn.example.com/',
      naming: {
        entry: 'entries/[name]-[hash].[ext]',
        chunk: 'chunks/[name]-[hash9].[ext]',
        asset: 'assets/[name]-[hash13].[ext]',
      },
    });
    if (!chunkBuild.success)
      throw new AggregateError(chunkBuild.logs, 'chunk/asset naming build failed');
    const chunkPaths = chunkBuild.outputs
      .map((o) => rel(dir, o.path))
      .filter((p) => p.startsWith('out-chunk/chunks/'))
      .sort();
    const entryPaths = chunkBuild.outputs
      .map((o) => rel(dir, o.path))
      .filter((p) => p.startsWith('out-chunk/entries/'))
      .sort();
    const assetPath = chunkBuild.outputs
      .map((o) => rel(dir, o.path))
      .find((p) => p.startsWith('out-chunk/assets/'))!;
    const chunkEntryText = await Promise.all(
      chunkBuild.outputs
        .filter((o) => rel(dir, o.path).startsWith('out-chunk/entries/'))
        .map((o) => o.text()),
    );
    const publicPathApplied = chunkEntryText.some((text) =>
      text.includes('https://cdn.example.com/assets/logo-'),
    );

    // 5. define + run the built bundle.
    const defineSrc = join(dir, 'define.ts');
    await writeFile(
      defineSrc,
      'console.log(JSON.stringify({ value: STRING, env: process.env.NODE_ENV }));\n',
    );
    const defineOut = join(dir, 'out-define');
    const defineBuild = await Bun.build({
      entrypoints: [defineSrc],
      target: 'bun',
      outdir: defineOut,
      define: {
        STRING: JSON.stringify('value'),
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
    });
    if (!defineBuild.success) throw new AggregateError(defineBuild.logs, 'define build failed');
    const defineRun = runBundle(join(defineOut, 'define.js'));
    if (defineRun.exitCode !== 0) throw new Error('define bundle failed: ' + defineRun.stdout);
    const define = JSON.parse(defineRun.stdout) as { value: string; env: string };

    // 6. drop console calls but keep other code.
    const dropSrc = join(dir, 'drop.ts');
    await writeFile(
      dropSrc,
      "console.log('DROP_ME');\nconsole.error('DROP_ERR');\nglobalThis.kept = 1;\n",
    );
    const dropOut = join(dir, 'out-drop');
    const dropBuild = await Bun.build({
      entrypoints: [dropSrc],
      target: 'bun',
      outdir: dropOut,
      drop: ['console'],
    });
    if (!dropBuild.success) throw new AggregateError(dropBuild.logs, 'drop build failed');
    const dropCode = await readFile(join(dropOut, 'drop.js'), 'utf8');

    // 7. banner and footer.
    const bannerSrc = join(dir, 'banner.ts');
    await writeFile(bannerSrc, 'globalThis.ok = true;\n');
    const bannerOut = join(dir, 'out-banner');
    const bannerBuild = await Bun.build({
      entrypoints: [bannerSrc],
      target: 'bun',
      outdir: bannerOut,
      banner: '"use client";',
      footer: '// built with love in SF',
    });
    if (!bannerBuild.success) throw new AggregateError(bannerBuild.logs, 'banner build failed');
    const bannerCode = await readFile(join(bannerOut, 'banner.js'), 'utf8');

    // 8. legalComments modes.
    const legalSrc = join(dir, 'legal.ts');
    await writeFile(legalSrc, '/*! MIT license */\n// @license Apache\nglobalThis.legal = 1;\n');
    const legalComments = {} as BuildOptionsShowcaseResult['legalComments'];
    for (const mode of ['none', 'inline', 'eof', 'linked', 'external'] as const) {
      const legalOut = join(dir, 'out-legal-' + mode);
      const build = await Bun.build({
        entrypoints: [legalSrc],
        target: 'bun',
        outdir: legalOut,
        legalComments: mode,
      });
      if (!build.success)
        throw new AggregateError(build.logs, 'legalComments build failed: ' + mode);
      const files = (await readdir(legalOut)).sort();
      const entryText = await readFile(join(legalOut, 'legal.js'), 'utf8');
      const legalFile = files.find((f) => f.endsWith('.LEGAL.txt'));
      const legalFileText = legalFile ? await readFile(join(legalOut, legalFile), 'utf8') : '';
      legalComments[mode] = {
        files,
        entryHasLicense: entryText.includes('MIT license') || entryText.includes('Apache'),
        legalFileHasLicense:
          legalFileText.includes('MIT license') && legalFileText.includes('Apache'),
        entryLinksLegal: entryText.includes('LEGAL.txt'),
      };
    }

    // 9. lineLimit wraps minified long lines.
    const lineSrc = join(dir, 'line.ts');
    await writeFile(lineSrc, "globalThis.result = '" + 'a'.repeat(80) + "';\n");
    const lineOut = join(dir, 'out-line');
    const lineBuild = await Bun.build({
      entrypoints: [lineSrc],
      target: 'bun',
      outdir: lineOut,
      minify: true,
      lineLimit: 40,
    });
    if (!lineBuild.success) throw new AggregateError(lineBuild.logs, 'lineLimit build failed');
    const lineCode = await readFile(join(lineOut, 'line.js'), 'utf8');
    const maxLineLength = Math.max(...lineCode.split(/\r?\n/).map((line) => line.length));

    // 10. absPaths in generated code and metafile keys.
    const absSrc = join(dir, 'abs.ts');
    await writeFile(absSrc, 'globalThis.abs = 1;\n');
    const absOut = join(dir, 'out-abs');
    const absBuild = await Bun.build({
      entrypoints: [absSrc],
      target: 'bun',
      outdir: absOut,
      metafile: true,
      absPaths: ['code', 'metafile'],
    });
    if (!absBuild.success) throw new AggregateError(absBuild.logs, 'absPaths build failed');
    const absCode = await readFile(join(absOut, 'abs.js'), 'utf8');
    const metafileInputs = Object.keys(
      (absBuild.metafile as { inputs?: Record<string, unknown> } | undefined)?.inputs ?? {},
    );

    // 11. custom loader map: .txt as file, .svg as dataurl.
    const loaderSrc = join(dir, 'loaders.ts');
    await writeFile(join(dir, 'note.txt'), 'secret-note-content');
    await writeFile(join(dir, 'icon.svg'), '<svg/>');
    await writeFile(
      loaderSrc,
      "import note from './note.txt';\nimport icon from './icon.svg';\nglobalThis.loaded = { note, icon };\n",
    );
    const loaderOut = join(dir, 'out-loaders');
    const loaderBuild = await Bun.build({
      entrypoints: [loaderSrc],
      target: 'bun',
      outdir: loaderOut,
      root: dir,
      publicPath: 'https://cdn.example.com/',
      naming: { asset: 'media/[name]-[hash].[ext]' },
      loader: { '.txt': 'file', '.svg': 'dataurl' },
    });
    if (!loaderBuild.success) throw new AggregateError(loaderBuild.logs, 'loader map build failed');
    const loaderAsset = loaderBuild.outputs
      .map((o) => rel(dir, o.path))
      .find((p) => p.startsWith('out-loaders/media/note-'));
    if (!loaderAsset) throw new Error('loader map asset missing');
    const loaderCode = await readFile(join(loaderOut, 'loaders.js'), 'utf8');

    return {
      naming: {
        defaultRootOutputs,
        explicitRootOutputs,
        stringNamingPath,
        entryPaths,
        chunkPaths,
        assetPath,
        publicPathApplied,
      },
      define,
      drop: {
        removedConsole:
          !dropCode.includes('DROP_ME') &&
          !dropCode.includes('DROP_ERR') &&
          !dropCode.includes('console.'),
        keptGlobal: dropCode.includes('globalThis.kept'),
      },
      bannerFooter: {
        hasBanner: bannerCode.includes('"use client";'),
        hasFooter: bannerCode.includes('// built with love in SF'),
      },
      legalComments,
      lineLimit: { maxLineLength, wrapped: maxLineLength <= 45 },
      absPaths: {
        codeHasAbsolutePath:
          absCode.includes(absSrc) || absCode.includes(absSrc.replaceAll('\\', '/')),
        metafileInputIsAbsolute: metafileInputs.some((key) => isAbsolute(key)),
      },
      loaderMap: {
        assetPath: loaderAsset,
        codeHasPublicAssetUrl: loaderCode.includes('https://cdn.example.com/media/note-'),
        codeHasDataUrl: loaderCode.includes('data:image/svg+xml'),
        rawTextInlined: loaderCode.includes('secret-note-content'),
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function printBuildOptionsShowcase(result: BuildOptionsShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Build Options Showcase ===\n');
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  printBuildOptionsShowcase(await runBuildOptionsShowcase());
}
