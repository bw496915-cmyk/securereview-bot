/**
 * Bun v1.5 build-feature showcase: new loaders, build options and plugin APIs.
 * Run with: bun run showcase:bun15-build
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface BuildShowcaseResult {
  loaders: {
    binary: number[];
    base64: string;
    dataurl: string;
    copyKeptImport: boolean;
    copyAsset: string | null;
    emptyIsEmptyObject: boolean;
    localCssScoped: boolean;
    globalCssUnscoped: boolean;
    globalLocalScoped: boolean;
  };
  options: {
    dropLabelsRemoved: boolean;
    keepNames: boolean;
    jsxPreserved: boolean;
    legalCommentKept: boolean;
    globEntryCount: number;
  };
  plugin: {
    resolvedPath: string;
    pluginDataSeen: boolean;
    onDisposeRan: boolean;
    outputHasPluginValue: boolean;
    withAttributesSeen: boolean;
    virtualResolveDirWorked: boolean;
    pluginWarningLogged: boolean;
    pluginErrorLogged: boolean;
  };
}

function buildLogText(log: unknown): string {
  if (typeof log === 'string') return log;
  if (typeof log === 'object' && log !== null && 'message' in log) {
    const message = (log as { message?: unknown }).message;
    return typeof message === 'string' ? message : '';
  }
  return '';
}

function runBun(file: string): { exitCode: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(['bun', file], { stdout: 'pipe', stderr: 'pipe', windowsHide: true });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: new TextDecoder().decode(proc.stdout).trim(),
    stderr: new TextDecoder().decode(proc.stderr).trim(),
  };
}

export async function runBuildShowcase(): Promise<BuildShowcaseResult> {
  const dir = await mkdtemp(join(tmpdir(), 'bun-v15-build-showcase-'));
  try {
    // 1. Loaders: binary, base64, dataurl, copy, empty, local-css, global-css
    const src = join(dir, 'loaders-src');
    const out = join(dir, 'loaders-out');
    await mkdir(src, { recursive: true });
    await writeFile(join(src, 'x.bin'), new Uint8Array([1, 2, 3]));
    await writeFile(join(src, 'x.b64'), 'hello');
    await writeFile(join(src, 'x.svg'), '<svg/>');
    await writeFile(join(src, 'x.copy.json'), '{"a":1}');
    await writeFile(join(src, 'x.css'), 'body{color:red}');
    await writeFile(join(src, 'x.local.css'), '.foo{color:red}');
    await writeFile(join(src, 'x.glob.css'), '.foo{color:red} :local(.bar){color:blue}');
    await writeFile(
      join(src, 'app.ts'),
      [
        "import bin from './x.bin';",
        "import b64 from './x.b64';",
        "import url from './x.svg';",
        "import copied from './x.copy.json';",
        "import empty from './x.css';",
        "import local from './x.local.css';",
        "import glob from './x.glob.css';",
        'console.log(JSON.stringify({ bin: Array.from(bin), b64, url, copied, empty, local, glob }));',
      ].join('\n'),
    );
    const loaderBuild = await Bun.build({
      entrypoints: [join(src, 'app.ts')],
      target: 'bun',
      outdir: out,
      loader: {
        '.bin': 'binary',
        '.b64': 'base64',
        '.svg': 'dataurl',
        '.copy.json': 'copy',
        '.css': 'empty',
        '.local.css': 'local-css',
        '.glob.css': 'global-css',
      },
    });
    if (!loaderBuild.success) throw new AggregateError(loaderBuild.logs, 'loader showcase failed');
    const loaderRun = runBun(join(out, 'app.js'));
    if (loaderRun.exitCode !== 0) throw new Error('loader bundle run failed: ' + loaderRun.stderr);
    const loaded = JSON.parse(loaderRun.stdout) as {
      bin: number[];
      b64: string;
      url: string;
      copied: { a: number };
      empty: Record<string, never>;
      local: Record<string, string>;
      glob: Record<string, string>;
    };
    const outFiles = await readdir(out);
    const cssFile = outFiles.find((f) => f.endsWith('.css'));
    const cssText = cssFile ? await readFile(join(out, cssFile), 'utf8') : '';
    const jsText = await readFile(join(out, 'app.js'), 'utf8');
    const copyFolderEntry = outFiles.find((f) => /^x\.copy-.*\.json$/.test(f)) ?? null;
    const loaders = {
      binary: loaded.bin,
      base64: loaded.b64,
      dataurl: loaded.url,
      copyKeptImport: /import copied from "\.\/x\.copy-/.test(jsText),
      copyAsset: copyFolderEntry,
      emptyIsEmptyObject: Object.keys(loaded.empty).length === 0,
      localCssScoped: loaded.local.foo !== 'foo' && loaded.local.foo!.startsWith('foo_'),
      globalCssUnscoped: /\.foo\s*\{/.test(cssText),
      globalLocalScoped: loaded.glob.bar !== 'bar' && loaded.glob.bar!.startsWith('bar_'),
    };

    // 2. Build options: dropLabels, keepNames, legalComments, JSX preserve, glob entrypoints
    const optSrc = join(dir, 'options-src');
    const optOut = join(dir, 'options-out');
    await mkdir(optSrc, { recursive: true });
    const optEntry = join(optSrc, 'opts.ts');
    await writeFile(
      optEntry,
      [
        '/*! MIT license */',
        "DEV: console.log('dev-only');",
        'function namedFunction() { return 1; }',
        'class NamedClass { value = 2; }',
        'console.log(JSON.stringify({ fn: namedFunction.name, cls: NamedClass.name }));',
      ].join('\n'),
    );
    const optBuild = await Bun.build({
      entrypoints: [optEntry],
      target: 'bun',
      outdir: optOut,
      minify: { identifiers: true, keepNames: true },
      dropLabels: ['DEV'],
      legalComments: 'eof',
    });
    if (!optBuild.success) throw new AggregateError(optBuild.logs, 'options showcase failed');
    const optOutFile = join(optOut, 'opts.js');
    const optCode = await readFile(optOutFile, 'utf8');
    const optRun = runBun(optOutFile);
    const optData = JSON.parse(optRun.stdout) as { fn: string; cls: string };

    const jsxSrc = join(dir, 'jsx-src');
    const jsxOut = join(dir, 'jsx-out');
    await mkdir(jsxSrc, { recursive: true });
    await writeFile(join(jsxSrc, 'app.jsx'), 'const el = <div>hi</div>; console.log(el);');
    const jsxBuild = await Bun.build({
      entrypoints: [join(jsxSrc, 'app.jsx')],
      target: 'bun',
      outdir: jsxOut,
      jsx: { runtime: 'preserve' },
    });
    if (!jsxBuild.success) throw new AggregateError(jsxBuild.logs, 'jsx preserve showcase failed');
    const jsxCode = await readFile(join(jsxOut, 'app.js'), 'utf8');

    const pagesDir = join(dir, 'pages');
    const pagesOut = join(dir, 'pages-out');
    await mkdir(join(pagesDir, 'nested'), { recursive: true });
    await writeFile(join(pagesDir, 'a.ts'), 'export const a = 1;');
    await writeFile(join(pagesDir, 'nested', 'b.ts'), 'export const b = 2;');
    const globBuild = await Bun.build({
      entrypoints: [join(pagesDir, '**/*.ts')],
      target: 'bun',
      outdir: pagesOut,
    });
    if (!globBuild.success)
      throw new AggregateError(globBuild.logs, 'glob entrypoint showcase failed');

    const options = {
      dropLabelsRemoved: !optCode.includes('dev-only') && !optRun.stdout.includes('dev-only'),
      keepNames: optData.fn === 'namedFunction' && optData.cls === 'NamedClass',
      jsxPreserved: jsxCode.includes('<div>hi</div>'),
      legalCommentKept: optCode.includes('MIT license'),
      globEntryCount: globBuild.outputs.length,
    };

    // 3. Plugin APIs: build.resolve, pluginData, resolveDir for virtual modules,
    // import attributes (args.with) and onDispose
    let disposed = false;
    let pluginDataSeen = false;
    let withOnResolveSeen = false;
    let withOnLoadSeen = false;
    let virtualModuleLoaded = false;
    let resolvedPath = '';
    const virtualRoot = join(dir, 'virtual-root');
    const plugin: Bun.BunPlugin = {
      name: 'showcase-resolve',
      setup(build) {
        build.onResolve({ filter: /^@dep$/ }, async ({ kind, importer, resolveDir }) => {
          const resolved = await build.resolve('./dep.ts', { kind, importer, resolveDir });
          resolvedPath = resolved.path;
          return { path: resolved.path, pluginData: { from: 'resolve' } };
        });
        build.onResolve({ filter: /^@attr$/ }, ({ with: attributes }) => {
          withOnResolveSeen = attributes?.type === 'json' && attributes?.custom === 'hello';
          return { path: '/attr.json', pluginData: { from: 'attr-resolve' } };
        });
        build.onResolve({ filter: /^@virtual$/ }, () => ({
          path: 'virtual:mod',
          namespace: 'virt',
        }));
        build.onLoad({ filter: /.*/, namespace: 'virt' }, () => {
          virtualModuleLoaded = true;
          return {
            contents:
              "import { virtualDep } from './dep.ts';\nexport const virtualValue = virtualDep + 100;\n",
            loader: 'ts',
            // Virtual modules have no directory on disk: tell imports inside the
            // generated source where they resolve from.
            resolveDir: virtualRoot,
          };
        });
        build.onLoad({ filter: /attr\.json$/ }, ({ with: attributes }) => {
          withOnLoadSeen = attributes?.custom === 'hello' && attributes?.type === undefined;
          return {
            contents: JSON.stringify({ ok: true }),
            loader: 'json',
            warnings: [{ text: 'showcase plugin warning' }],
          };
        });
        build.onLoad({ filter: /^\/dep\.ts$/ }, ({ pluginData }) => {
          pluginDataSeen =
            Boolean(pluginData) && (pluginData as { from?: string }).from === 'resolve';
          return { contents: 'export const value = 7;', loader: 'ts' };
        });
        build.onDispose(() => {
          disposed = true;
        });
      },
    };
    const pluginBuild = await Bun.build({
      entrypoints: ['/app.ts'],
      target: 'bun',
      files: {
        '/app.ts':
          "import { value } from '@dep';\n" +
          "import data from '@attr' with { type: 'json', custom: 'hello' };\n" +
          "import { virtualValue } from '@virtual';\n" +
          'console.log(value, data.ok, virtualValue);\n',
        '/dep.ts': 'export const value = 1;',
        [join(virtualRoot, 'dep.ts')]: 'export const virtualDep = 5;',
      },
      plugins: [plugin],
    });
    if (!pluginBuild.success) throw new AggregateError(pluginBuild.logs, 'plugin showcase failed');
    const pluginCode = pluginBuild.outputs[0] ? await pluginBuild.outputs[0].text() : '';
    const pluginWarningLogged = pluginBuild.logs.some((log) =>
      buildLogText(log).includes('showcase plugin warning'),
    );
    const failingPlugin = {
      name: 'showcase-error',
      setup(build: Bun.PluginBuilder) {
        build.onLoad({ filter: /bad\.ts$/ }, () => ({
          contents: 'export const bad = 1;',
          loader: 'ts' as const,
          errors: [{ text: 'showcase plugin error' }],
        }));
      },
    } satisfies Bun.BunPlugin;
    let failingLogs: readonly unknown[] = [];
    let failingThrown = '';
    try {
      const failingBuild = await Bun.build({
        entrypoints: ['/bad.ts'],
        target: 'bun',
        files: { '/bad.ts': 'export const bad = 1;' },
        plugins: [failingPlugin],
      });
      failingLogs = failingBuild.logs;
    } catch (error) {
      failingThrown = error instanceof Error ? error.message : String(error);
      if (error instanceof AggregateError) failingLogs = error.errors;
    }
    const pluginErrorLogged =
      failingThrown.includes('showcase plugin error') ||
      failingLogs.some((log) => buildLogText(log).includes('showcase plugin error'));
    await Bun.sleep(20);
    const pluginResult = {
      resolvedPath,
      pluginDataSeen,
      onDisposeRan: disposed,
      outputHasPluginValue: pluginCode.includes('value = 7'),
      withAttributesSeen: withOnResolveSeen && withOnLoadSeen,
      virtualResolveDirWorked:
        virtualModuleLoaded &&
        pluginCode.includes('virtualValue') &&
        pluginCode.includes('virtualDep = 5'),
      pluginWarningLogged,
      pluginErrorLogged,
    };

    return { loaders, options, plugin: pluginResult };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function printBuildShowcase(result: BuildShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Build Feature Showcase ===\n');
  console.log('1. Loaders:', result.loaders);
  console.log('');
  console.log('2. Build options:', result.options);
  console.log('');
  console.log('3. Plugin APIs:', result.plugin);
}

if (import.meta.main) {
  printBuildShowcase(await runBuildShowcase());
}
