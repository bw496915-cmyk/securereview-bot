/**
 * Production Bun 1.5 bundler pipeline for securereview-bot.
 *
 * - CLI pass (`dist/`): code-split ESM bundles (`target: "bun"`, `root: "."`, `splitting: true`,
 *   `minChunkSize: 16 KiB`, `check: true`, `env: "disable"`, `drop: ["debugger"]`,
 *   `dropLabels: ["DEV", "TEST"]`, `legalComments: "eof"`, dual JSON + Markdown metafiles).
 * - Library pass (`dist/lib/`): native `bun build --library` emitting `index.js`, `.d.ts`
 *   declarations, `.aot.ts` (when eligible), `README.md`, publishable `package.json` (`types`,
 *   conditional `exports`, `files`), and Bun's native `--metafile` + `--metafile-md`.
 */
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import { sha256FileBytes } from '../src/core/artifact-provenance.ts';
import { BROWSER_CSS_TARGETS } from '../src/core/browser-targets.ts';
import { elapsedMsSince, startMonotonicTimer } from '../src/core/monotonic-timer.ts';

export const BUILD_FEATURE_FLAGS = [
  'GSLIVE',
  'GSBUILDER',
  'FANTASY402',
  'MCP_TOOLS',
  'DEBUG_AUDIT',
] as const;

export type BuildFeatureFlag = (typeof BUILD_FEATURE_FLAGS)[number];

export const CLI_ENTRYPOINTS = [
  'bot-cli.ts',
  'audit-cli.ts',
  'audit-tools-cli.ts',
  'audit-mcp-server.ts',
] as const;

export interface ProductionBuildOptions {
  /** Project root directory (defaults to process.cwd()). */
  projectRoot?: string;
  /** Output directory relative to projectRoot or absolute (default: "dist"). */
  outDir?: string;
  /** Run Bun's built-in type-checker before emitting files (default: true). */
  check?: boolean;
  /** Fail the build if bun build --library skips emitting index.aot.ts (default: true). */
  strictAot?: boolean;
  /** Pack dist/lib into a publishable .tgz tarball via `bun pm pack` (default: false). */
  pack?: boolean;
  /** Verify a downstream consumer can `bun check --aot` and run the built library (default: false). */
  verifyAot?: boolean;
  /** Compile-time bun:bundle feature flags (default: production domains + MCP tools). */
  features?: readonly BuildFeatureFlag[];
  /** Remove stale output directory before building (default: true). */
  clean?: boolean;
}

export interface BuildArtifactSummary {
  path: string;
  kind: Bun.BuildArtifact['kind'];
  bytes: number;
  hash: string | null;
}

export interface PackedTarballSummary {
  path: string;
  fileName: string;
  bytes: number;
  sha256: string;
}

export interface AotConsumerVerification {
  checkedOk: boolean;
  runtimeOk: boolean;
  enabledFeatures: Record<string, boolean>;
}

export interface ProductionBuildSummary {
  version: string;
  outDir: string;
  libOutDir: string;
  libPackageJson: string;
  manifestPath: string;
  features: readonly BuildFeatureFlag[];
  cliOutputs: BuildArtifactSummary[];
  libOutputs: BuildArtifactSummary[];
  libWarnings: string[];
  tarball: PackedTarballSummary | null;
  aotVerification: AotConsumerVerification | null;
  cliMetaJson: string;
  cliMetaMd: string;
  libMetaJson: string;
  libMetaMd: string;
  durationMs: number;
}

export interface ParsedBuildCliArgs {
  outDir: string;
  check: boolean;
  strictAot: boolean;
  pack: boolean;
  verifyAot: boolean;
  clean: boolean;
  json: boolean;
  features: BuildFeatureFlag[];
}

export function parseBuildArgs(argv: readonly string[]): ParsedBuildCliArgs {
  let outDir = 'dist';
  let check = true;
  let strictAot = true;
  let pack = false;
  let verifyAot = false;
  let clean = true;
  let json = false;
  const features: BuildFeatureFlag[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--out-dir' || arg === '--outdir') {
      const next = argv[i + 1];
      if (!next) throw new Error(`Missing value for ${arg}`);
      outDir = next;
      i += 1;
    } else if (arg === '--no-check') {
      check = false;
    } else if (arg === '--no-strict-aot') {
      strictAot = false;
    } else if (arg === '--pack') {
      pack = true;
    } else if (arg === '--verify-aot') {
      verifyAot = true;
    } else if (arg === '--no-clean') {
      clean = false;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--feature') {
      const next = argv[i + 1];
      if (!next) throw new Error('Missing value for --feature');
      if (!(BUILD_FEATURE_FLAGS as readonly string[]).includes(next)) {
        throw new Error(
          `Unknown feature flag "${next}". Allowed: ${BUILD_FEATURE_FLAGS.join(', ')}`,
        );
      }
      features.push(next as BuildFeatureFlag);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      throw new Error(
        'Usage: bun scripts/build.ts [--outdir dist] [--feature GSLIVE|GSBUILDER|FANTASY402|MCP_TOOLS|DEBUG_AUDIT] [--no-check] [--no-strict-aot] [--pack] [--verify-aot] [--no-clean] [--json]',
      );
    } else {
      throw new Error(`Unknown build argument: ${arg}`);
    }
  }

  return {
    outDir,
    check,
    strictAot,
    pack,
    verifyAot,
    clean,
    json,
    features:
      features.length > 0
        ? [...new Set(features)]
        : ['GSLIVE', 'GSBUILDER', 'FANTASY402', 'MCP_TOOLS'],
  };
}

function formatMetafileMarkdown(title: string, meta: Bun.BuildMetafile, baseDir: string): string {
  const outputs = Object.entries(meta.outputs)
    .map(([path, info]) => ({
      path: relative(baseDir, resolve(baseDir, path)).replaceAll('\\', '/'),
      bytes: info.bytes,
      inputCount: Object.keys(info.inputs).length,
      entryPoint: info.entryPoint ?? '',
    }))
    .sort((a, b) => b.bytes - a.bytes);
  const totalOutBytes = outputs.reduce((acc, o) => acc + o.bytes, 0);
  const topInputs = Object.entries(meta.inputs)
    .map(([path, info]) => ({ path: path.replaceAll('\\', '/'), bytes: info.bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 20);

  const lines = [
    `# ${title} Build Metafile`,
    '',
    `- **Outputs:** ${outputs.length} (${(totalOutBytes / 1024).toFixed(1)} KiB total)`,
    `- **Inputs:** ${Object.keys(meta.inputs).length} modules`,
    '',
    '## Outputs',
    '',
    '| Output | Size | Inputs | Entrypoint |',
    '|---|---:|---:|---|',
    ...outputs.map(
      (o) =>
        `| \`${o.path}\` | ${(o.bytes / 1024).toFixed(1)} KiB | ${o.inputCount} | ${o.entryPoint ? `\`${o.entryPoint}\`` : '—'} |`,
    ),
    '',
    '## Largest Source Inputs (Top 20)',
    '',
    '| Module | Source Size |',
    '|---|---:|',
    ...topInputs.map((i) => `| \`${i.path}\` | ${(i.bytes / 1024).toFixed(1)} KiB |`),
    '',
  ];
  return lines.join('\n');
}

async function scanLibraryOutputs(baseDir: string): Promise<BuildArtifactSummary[]> {
  const results: BuildArtifactSummary[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      const rel = relative(baseDir, full).replaceAll('\\', '/');
      if (rel === 'meta.json' || rel === 'meta.md') continue;
      const info = await stat(full);
      const kind: Bun.BuildArtifact['kind'] = rel.endsWith('.aot.ts')
        ? 'aot-source'
        : rel.endsWith('.d.ts') || rel.endsWith('.d.cts')
          ? 'declaration'
          : rel.endsWith('.js')
            ? 'entry-point'
            : 'asset';
      results.push({ path: rel, kind, bytes: info.size, hash: null });
    }
  };
  await walk(baseDir);
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

function summarizeOutputs(
  outputs: readonly Bun.BuildArtifact[],
  baseDir: string,
): BuildArtifactSummary[] {
  return outputs
    .map((output) => ({
      path: relative(baseDir, output.path).replaceAll('\\', '/'),
      kind: output.kind,
      bytes: output.size,
      hash: output.hash,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function packLibraryTarball(
  libOutDir: string,
  destinationDir: string,
): Promise<PackedTarballSummary> {
  const proc = Bun.spawnSync(
    [process.execPath, 'pm', 'pack', '--destination', destinationDir, '--quiet'],
    {
      cwd: libOutDir,
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    throw new Error(`bun pm pack failed (exit ${proc.exitCode}): ${stderr || stdout}`);
  }
  const reportedName = new TextDecoder().decode(proc.stdout).trim().split(/\r?\n/).pop()?.trim();
  const entries = await readdir(destinationDir);
  const tgzName =
    (reportedName && entries.includes(reportedName) ? reportedName : undefined) ??
    entries.find((e) => e.endsWith('.tgz'));
  if (!tgzName) {
    throw new Error(`bun pm pack succeeded but no .tgz archive was found in ${destinationDir}`);
  }
  const tgzPath = join(destinationDir, tgzName);
  const info = await stat(tgzPath);
  const sha256 = await sha256FileBytes(tgzPath);
  return {
    path: tgzPath,
    fileName: tgzName,
    bytes: info.size,
    sha256,
  };
}

/**
 * Verifies a downstream consumer can both `bun check --aot` against the emitted `index.aot.ts`
 * and execute `index.js` at runtime with compiled `bun:bundle` feature flags intact.
 */
export async function verifyBuiltLibraryConsumer(
  libOutDir: string,
): Promise<AotConsumerVerification> {
  const scratch = await mkdtemp(join(tmpdir(), 'securereview-aot-consumer-'));
  try {
    const aotEntry = join(libOutDir, 'index.aot.ts').replaceAll('\\', '/');
    const jsEntry = join(libOutDir, 'index.js').replaceAll('\\', '/');
    const consumerTs = join(scratch, 'consumer.ts');
    const runnerTs = join(scratch, 'run-consumer.ts');

    await Promise.all([
      Bun.write(
        consumerTs,
        [
          `import { fmtPct, getEnabledBuildFeatures } from ${JSON.stringify(aotEntry)};`,
          'const features = getEnabledBuildFeatures();',
          'export const summary: string = fmtPct(features.gsbuilder ? 1 : 0);',
          '',
        ].join('\n'),
      ),
      Bun.write(
        runnerTs,
        [
          `import { fmtPct, getEnabledBuildFeatures } from ${JSON.stringify(jsEntry)};`,
          'const features = getEnabledBuildFeatures();',
          'console.log(JSON.stringify({ pct: fmtPct(0.5), features }));',
          '',
        ].join('\n'),
      ),
    ]);

    const checkProc = Bun.spawnSync([process.execPath, 'check', '--aot', consumerTs], {
      cwd: scratch,
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    if (checkProc.exitCode !== 0) {
      const stderr = new TextDecoder().decode(checkProc.stderr).trim();
      const stdout = new TextDecoder().decode(checkProc.stdout).trim();
      throw new Error(`AOT consumer check failed: ${stderr || stdout}`);
    }

    const runProc = Bun.spawnSync(
      [process.execPath, '--disallow-code-generation-from-strings=strict', runnerTs],
      {
        cwd: scratch,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      },
    );
    if (runProc.exitCode !== 0) {
      const stderr = new TextDecoder().decode(runProc.stderr).trim();
      throw new Error(`Library consumer runtime check failed: ${stderr}`);
    }
    const parsed = JSON.parse(new TextDecoder().decode(runProc.stdout).trim()) as {
      pct: string;
      features: Record<string, boolean>;
    };
    if (!parsed.pct.includes('50')) {
      throw new Error(`Unexpected consumer fmtPct output: ${parsed.pct}`);
    }
    return {
      checkedOk: true,
      runtimeOk: true,
      enabledFeatures: parsed.features,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function runProductionBuild(
  options: ProductionBuildOptions = {},
): Promise<ProductionBuildSummary> {
  const started = startMonotonicTimer();
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const outDir = resolve(projectRoot, options.outDir ?? 'dist');
  const libOutDir = join(outDir, 'lib');
  const check = options.check ?? true;
  const strictAot = options.strictAot ?? true;
  const pack = options.pack ?? false;
  const verifyAot = options.verifyAot ?? false;
  const clean = options.clean ?? true;
  const features: readonly BuildFeatureFlag[] = options.features ?? [
    'GSLIVE',
    'GSBUILDER',
    'FANTASY402',
    'MCP_TOOLS',
  ];

  const pkg = (await Bun.file(join(projectRoot, 'package.json')).json()) as {
    name?: string;
    version?: string;
  };
  const version = pkg.version ?? '0.0.0';

  if (clean) {
    await rm(outDir, { recursive: true, force: true });
  }
  await mkdir(libOutDir, { recursive: true });

  const cliMetaJson = join(outDir, 'meta.json');
  const cliMetaMd = join(outDir, 'meta.md');
  const libMetaJson = join(libOutDir, 'meta.json');
  const libMetaMd = join(libOutDir, 'meta.md');

  // 1. CLI + server bundles: shared chunks, explicit cssTarget (bunfig.toml [serve.static] is ignored when bundling), zero env secret inlining, dual metafiles
  const cliBuild = await Bun.build({
    entrypoints: CLI_ENTRYPOINTS.map((entry) => join(projectRoot, entry)),
    outdir: outDir,
    root: projectRoot,
    target: 'bun',
    cssTarget: [...BROWSER_CSS_TARGETS],
    format: 'esm',
    splitting: true,
    minChunkSize: 16 * 1024,
    minify: { whitespace: true, identifiers: true, syntax: true, keepNames: true },
    check,
    env: 'disable',
    drop: ['debugger'],
    dropLabels: ['DEV', 'TEST'],
    features: [...features],
    legalComments: 'eof',
    banner: `// ${pkg.name ?? 'securereview-bot'} v${version} · built with Bun ${Bun.version}`,
    define: {
      __APP_VERSION__: JSON.stringify(version),
    },
    naming: {
      entry: '[dir]/[name].[ext]',
      chunk: 'chunks/[name]-[hash].[ext]',
      asset: 'assets/[name]-[hash].[ext]',
    },
    metafile: true,
    throw: false,
  });

  if (!cliBuild.success) {
    throw new AggregateError(cliBuild.logs, 'CLI production build failed');
  }

  // 2. Library pass via native `bun build --library` (writes index.js, .d.ts, .aot.ts when eligible,
  // README.md, publishable package.json with types/exports/files, and native --metafile/--metafile-md)
  const relLibMetaJson = relative(projectRoot, libMetaJson).replaceAll('\\', '/');
  const relLibMetaMd = relative(projectRoot, libMetaMd).replaceAll('\\', '/');
  const libArgs = [
    process.execPath,
    'build',
    join(projectRoot, 'index.ts'),
    '--outdir',
    libOutDir,
    '--target',
    'bun',
    '--format',
    'esm',
    '--library',
    '--dts',
    '--env=disable',
    '--drop=debugger',
    '--drop-labels=DEV,TEST',
    '--legal-comments=eof',
    `--define=__APP_VERSION__=${JSON.stringify(version)}`,
    `--metafile=${relLibMetaJson}`,
    `--metafile-md=${relLibMetaMd}`,
  ];
  for (const flag of features) {
    libArgs.push('--feature', flag);
  }
  const libProc = Bun.spawnSync(libArgs, {
    cwd: projectRoot,
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  });
  const libStderr = new TextDecoder().decode(libProc.stderr).trim();
  const libStdout = new TextDecoder().decode(libProc.stdout).trim();
  if (libProc.exitCode !== 0) {
    throw new Error(
      `Library --library build failed (exit ${libProc.exitCode}): ${libStderr || libStdout}`,
    );
  }
  const libWarnings = libStderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('warn:'));

  if (cliBuild.metafile) {
    await Promise.all([
      Bun.write(cliMetaJson, JSON.stringify(cliBuild.metafile, null, 2) + '\n'),
      Bun.write(cliMetaMd, formatMetafileMarkdown('CLI', cliBuild.metafile, outDir)),
    ]);
  }

  const cliOutputs = summarizeOutputs(cliBuild.outputs, outDir);
  const libOutputs = await scanLibraryOutputs(libOutDir);
  const libPackageJson = join(libOutDir, 'package.json');
  const hasAotSource = libOutputs.some((o) => o.kind === 'aot-source');
  if (strictAot && !hasAotSource) {
    throw new Error(
      `Expected dist/lib/index.aot.ts to be emitted (--strict-aot). Warnings: ${libWarnings.join(' | ') || 'none'}`,
    );
  }

  const tarball = pack ? await packLibraryTarball(libOutDir, outDir) : null;
  const aotVerification = verifyAot ? await verifyBuiltLibraryConsumer(libOutDir) : null;

  // Write deterministic SHA-256 build provenance manifest
  const cliHashes: Record<string, { bytes: number; sha256: string }> = {};
  for (const item of cliOutputs) {
    cliHashes[item.path] = {
      bytes: item.bytes,
      sha256: await sha256FileBytes(join(outDir, item.path)),
    };
  }
  const keyLibFiles = ['index.js', 'index.d.ts', 'index.aot.ts', 'package.json'].filter((p) =>
    libOutputs.some((o) => o.path === p),
  );
  const libHashes: Record<string, { bytes: number; sha256: string }> = {};
  for (const rel of keyLibFiles) {
    const abs = join(libOutDir, rel);
    const info = await stat(abs);
    libHashes[rel] = { bytes: info.size, sha256: await sha256FileBytes(abs) };
  }
  const manifestPath = join(outDir, 'build-manifest.json');
  await Bun.write(
    manifestPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        name: pkg.name ?? 'securereview-bot',
        version,
        runtime: { bun: Bun.version, revision: Bun.revision },
        features,
        aotReady: hasAotSource,
        cli: cliHashes,
        lib: {
          declarationCount: libOutputs.filter((o) => o.kind === 'declaration').length,
          artifacts: libHashes,
        },
        tarball: tarball
          ? { fileName: tarball.fileName, bytes: tarball.bytes, sha256: tarball.sha256 }
          : null,
        aotVerification,
      },
      null,
      2,
    ) + '\n',
  );

  return {
    version,
    outDir,
    libOutDir,
    libPackageJson,
    manifestPath,
    features,
    cliOutputs,
    libOutputs,
    libWarnings,
    tarball,
    aotVerification,
    cliMetaJson,
    cliMetaMd,
    libMetaJson,
    libMetaMd,
    durationMs: Math.round(elapsedMsSince(started)),
  };
}

async function main(): Promise<void> {
  const args = parseBuildArgs(process.argv.slice(2));
  const summary = await runProductionBuild({
    outDir: args.outDir,
    check: args.check,
    strictAot: args.strictAot,
    pack: args.pack,
    verifyAot: args.verifyAot,
    clean: args.clean,
    features: args.features,
  });

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const cliBytes = summary.cliOutputs.reduce((acc, o) => acc + o.bytes, 0);
  const chunkCount = summary.cliOutputs.filter((o) => o.kind === 'chunk').length;
  const dtsCount = summary.libOutputs.filter((o) => o.kind === 'declaration').length;
  const aotArtifacts = summary.libOutputs.filter((o) => o.kind === 'aot-source');
  const aotBytes = aotArtifacts.reduce((acc, o) => acc + o.bytes, 0);
  console.log(
    `Built securereview-bot v${summary.version} in ${summary.durationMs}ms` +
      `\n  CLI: ${summary.cliOutputs.length} artifacts (${chunkCount} shared chunks, ${(cliBytes / 1024).toFixed(1)} KiB) -> ${summary.outDir}` +
      `\n  Lib: ${summary.libOutputs.length} artifacts (${dtsCount} .d.ts, ${aotArtifacts.length} .aot.ts [${(aotBytes / 1024).toFixed(1)} KiB], package.json) -> ${summary.libOutDir}` +
      (summary.tarball
        ? `\n  Pack: ${summary.tarball.fileName} (${(summary.tarball.bytes / 1024).toFixed(1)} KiB, sha256:${summary.tarball.sha256.slice(0, 12)})`
        : '') +
      (summary.aotVerification
        ? `\n  AOT Verify: check=${summary.aotVerification.checkedOk} runtime=${summary.aotVerification.runtimeOk}`
        : '') +
      `\n  Manifest: ${summary.manifestPath}` +
      `\n  Meta: ${summary.cliMetaJson} | ${summary.cliMetaMd}`,
  );
}

if (import.meta.main) {
  await main();
}
