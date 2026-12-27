import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseBuildArgs, runProductionBuild, validateLibraryPackage } from './build.ts';
import type { BuildArtifactSummary } from './build.ts';

describe('Bun 1.5 production build pipeline (scripts/build.ts)', () => {
  test('parses CLI arguments and rejects invalid feature flags', () => {
    const defaults = parseBuildArgs([]);
    expect(defaults.outDir).toBe('dist');
    expect(defaults.check).toBe(true);
    expect(defaults.strictAot).toBe(true);
    expect(defaults.pack).toBe(false);
    expect(defaults.verifyAot).toBe(false);
    expect(defaults.clean).toBe(true);
    expect(defaults.features).toEqual(['GSLIVE', 'GSBUILDER', 'FANTASY402', 'MCP_TOOLS']);

    const custom = parseBuildArgs([
      '--outdir',
      'out-custom',
      '--feature',
      'GSLIVE',
      '--feature',
      'GSLIVE',
      '--feature',
      'DEBUG_AUDIT',
      '--no-check',
      '--no-strict-aot',
      '--pack',
      '--verify-aot',
      '--no-clean',
      '--json',
    ]);
    expect(custom).toEqual({
      outDir: 'out-custom',
      check: false,
      strictAot: false,
      pack: true,
      verifyAot: true,
      clean: false,
      json: true,
      features: ['GSLIVE', 'DEBUG_AUDIT'],
    });

    expect(() => parseBuildArgs(['--feature', 'INVALID_FLAG'])).toThrow(/Unknown feature flag/);
    expect(() => parseBuildArgs(['--bogus'])).toThrow(/Unknown build argument/);
  });

  test('in-memory Bun.build exercises virtual files, features, dropLabels, drop, define, naming, publicPath & metafile', async () => {
    const vRoot = process.cwd();
    const appPath = join(vRoot, 'virtual-pages', 'app.ts');
    const adminPath = join(vRoot, 'virtual-pages', 'admin.ts');
    const sharedPath = join(vRoot, 'virtual-shared.ts');
    const logoPath = join(vRoot, 'virtual-logo.svg');
    const built = await Bun.build({
      entrypoints: [appPath, adminPath],
      root: vRoot,
      target: 'browser',
      splitting: true,
      minChunkSize: 4096,
      minify: true,
      env: 'disable',
      publicPath: 'https://cdn.example.com/',
      features: ['GSBUILDER'],
      drop: ['debugger', 'console.debug'],
      dropLabels: ['DEV'],
      legalComments: 'eof',
      banner: '/* banner-mark */',
      footer: '/* footer-mark */',
      define: {
        __BUILD_TAG__: JSON.stringify('v-test'),
      },
      naming: {
        entry: '[dir]/[name]-[hash13].[ext]',
        chunk: 'chunks/[name]-[hash].[ext]',
        asset: 'assets/[name]-[hash].[ext]',
      },
      metafile: true,
      files: {
        [appPath]: `
          /*! @license MIT-TEST */
          import { feature } from "bun:bundle";
          import logo from "../virtual-logo.svg";
          import { sharedLabel } from "../virtual-shared.ts";
          DEV: console.log("DEV_ONLY_BLOCK");
          debugger;
          console.debug("DEBUG_CALL_DROPPED");
          const domain = feature("GSBUILDER") ? "gsbuilder-on" : "gsbuilder-off";
          const unused = feature("DEBUG_AUDIT") ? "debug-on" : "debug-off";
          console.log(sharedLabel(), domain, unused, __BUILD_TAG__, logo);
        `,
        [adminPath]: `
          import { sharedLabel } from "../virtual-shared.ts";
          console.log("admin", sharedLabel());
        `,
        [sharedPath]: `
          export function sharedLabel() {
            return "SHARED_TOKEN_PAYLOAD_" + "X".repeat(200);
          }
        `,
        [logoPath]: '<svg viewBox="0 0 10 10"></svg>',
      },
    });

    expect(built.success).toBe(true);
    expect(built.metafile).toBeDefined();

    const appArtifact = built.outputs.find(
      (o) =>
        o.kind === 'entry-point' && o.path.replaceAll('\\', '/').includes('virtual-pages/app-'),
    );
    expect(appArtifact).toBeDefined();
    const appText = await appArtifact!.text();

    // Preserved root [dir] + 13-char [hash13]
    expect(appArtifact!.path.replaceAll('\\', '/')).toMatch(
      /virtual-pages\/app-[a-z0-9]{13,}\.js$/,
    );
    // Banner, footer, legal comment, define, publicPath asset URL
    expect(appText).toContain('/* banner-mark */');
    expect(appText).toContain('/* footer-mark */');
    expect(appText).toContain('MIT-TEST');
    expect(appText).toContain('v-test');
    expect(appText).toContain('https://cdn.example.com/assets/virtual-logo-');
    // Dead-code elimination via features, dropLabels, drop
    expect(appText).toContain('gsbuilder-on');
    expect(appText).not.toContain('gsbuilder-off');
    expect(appText).not.toContain('debug-on');
    expect(appText).not.toContain('DEV_ONLY_BLOCK');
    expect(appText).not.toContain('DEBUG_CALL_DROPPED');
    expect(appText).not.toContain('debugger');
    expect(appText).not.toContain('bun:bundle');
  });

  test('validateLibraryPackage rejects broken exports and unrewritten declaration imports', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'securereview-lib-validate-'));
    try {
      await Bun.write(
        join(dir, 'package.json'),
        JSON.stringify({
          type: 'module',
          main: './index.js',
          type2: 'ignored',
          module: './missing.js',
          types: './index.d.ts',
          exports: {
            '.': { default: './index.js', types: './index.d.ts', aot: './index.aot.ts' },
            './package.json': './missing-package.json',
            './sub': {
              import: './missing-subpath.js',
              types: './missing-subpath.d.ts',
            },
            './invalid': 42,
          },
          files: ['index.js'],
          dependencies: {
            'shared-lib': 'catalog:',
            'local-ws': 'workspace:*',
          },
        }),
      );
      await Bun.write(join(dir, 'index.js'), 'export const ok = true;\n');
      await Bun.write(
        join(dir, 'index.d.ts'),
        "export { helper } from './helper.ts';\nexport { gone } from './gone.js';\nimport './side-effect.ts';\nconst required = require('./required.ts');\nexport { required };\n",
      );
      await Bun.write(join(dir, 'helper.d.ts'), 'export declare const helper: number;\n');
      const outputs: BuildArtifactSummary[] = [
        { path: 'package.json', kind: 'asset', bytes: 1, hash: null },
        { path: 'index.js', kind: 'entry-point', bytes: 1, hash: null },
        { path: 'index.d.ts', kind: 'declaration', bytes: 1, hash: null },
        { path: 'helper.d.ts', kind: 'declaration', bytes: 1, hash: null },
      ];
      const validation = await validateLibraryPackage(dir, outputs);
      expect(validation.ok).toBe(false);
      expect(validation.aotFirst).toBe(false);
      expect(validation.missingFiles).toContain('missing.js');
      expect(validation.missingFiles).toContain('missing-package.json');
      expect(validation.missingFiles).toContain('missing-subpath.js');
      expect(validation.missingFiles).toContain('missing-subpath.d.ts');
      expect(validation.invalidDeclarationSpecifiers).toContain('index.d.ts -> ./helper.ts');
      expect(validation.invalidDeclarationSpecifiers).toContain('index.d.ts -> ./gone.js');
      expect(validation.invalidDeclarationSpecifiers).toContain('index.d.ts -> ./side-effect.ts');
      expect(validation.invalidDeclarationSpecifiers).toContain('index.d.ts -> ./required.ts');
      expect(validation.issues.some((i) => i.includes('aot'))).toBe(true);
      expect(validation.issues.some((i) => i.includes('non-.js'))).toBe(true);
      expect(validation.issues.some((i) => i.includes('missing declaration'))).toBe(true);
      expect(validation.issues.some((i) => i.includes('missing-subpath.js'))).toBe(true);
      expect(validation.issues.some((i) => i.includes('exports["./invalid"]'))).toBe(true);
      expect(validation.unresolvedProtocolSpecifiers).toEqual([
        'dependencies.local-ws -> workspace:*',
        'dependencies.shared-lib -> catalog:',
      ]);
      expect(validation.issues.some((i) => i.includes('unresolved protocol specifier'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('dts: true emits reachable declarations, rewrites relative specifiers to .js, omits unreachable files, and emits .aot.ts', async () => {
    const entryPath = join(process.cwd(), 'virtual-lib-entry.ts');
    const helperPath = join(process.cwd(), 'virtual-lib-helper.ts');
    const unusedPath = join(process.cwd(), 'virtual-lib-unused.ts');
    const built = await Bun.build({
      entrypoints: [entryPath],
      root: process.cwd(),
      target: 'bun',
      format: 'esm',
      dts: true,
      files: {
        [entryPath]:
          "export { addAuditScore } from './virtual-lib-helper.ts';\nexport type { AuditReport } from './virtual-lib-helper.ts';\n",
        [helperPath]:
          'export interface AuditReport { total: number }\nexport function addAuditScore(a: number, b: number): number { return a + b; }\n',
        [unusedPath]: 'export function unreachableHelper(): void {}\n',
      },
    });
    expect(built.success).toBe(true);
    const kinds = new Set(built.outputs.map((o) => o.kind));
    expect(kinds.has('entry-point')).toBe(true);
    expect(kinds.has('declaration')).toBe(true);
    expect(kinds.has('aot-source')).toBe(true);
    const declarations = built.outputs.filter((o) => o.kind === 'declaration');
    expect(declarations.map((o) => o.path).sort()).toEqual([
      'virtual-lib-entry.d.ts',
      'virtual-lib-helper.d.ts',
    ]);
    const entryDts = await declarations.find((o) => o.path === 'virtual-lib-entry.d.ts')!.text();
    expect(entryDts).toContain("from './virtual-lib-helper.js'");
    expect(entryDts).not.toContain("from './virtual-lib-helper.ts'");
    const helperDts = await declarations.find((o) => o.path === 'virtual-lib-helper.d.ts')!.text();
    expect(helperDts).toContain('addAuditScore');
    expect(helperDts).toContain('AuditReport');
    const allDeclarationText = await Promise.all(declarations.map((o) => o.text()));
    expect(allDeclarationText.join('\n')).not.toContain('unreachableHelper');
    expect(built.outputs.some((o) => o.kind === 'aot-source' && o.path.endsWith('.aot.ts'))).toBe(
      true,
    );
  });

  test('index.ts is a 100% pure named-re-export barrel with zero export * and supports namespace tree-shaking', async () => {
    const barrelSrc = await Bun.file(join(process.cwd(), 'index.ts')).text();
    expect(barrelSrc).not.toMatch(/^\s*export\s+\*\s+from/m);

    // Re-exported namespace + single named import from index.ts tree-shakes unused audit modules
    const nsPath = join(process.cwd(), 'virtual-ns-reexport.ts');
    const consumerPath = join(process.cwd(), 'virtual-barrel-consumer.ts');
    const built = await Bun.build({
      entrypoints: [consumerPath],
      target: 'bun',
      minify: true,
      files: {
        [nsPath]: "export * as fmt from './src/audit/profiling-format.ts';",
        [consumerPath]: `
          import { fmt } from './virtual-ns-reexport.ts';
          console.log(fmt.fmtPct(0.5));
        `,
      },
    });
    expect(built.success).toBe(true);
    const outText = await built.outputs[0]!.text();
    expect(outText).toContain('%');
    expect(outText).not.toContain('PROFILE_STRING_FIELDS');
  });

  test('runProductionBuild emits split CLI chunks, index.aot.ts with aot-first exports, dual metafiles, and runs under strict no-codegen', async () => {
    const tempOut = await mkdtemp(join(tmpdir(), 'securereview-build-test-'));
    try {
      const summary = await runProductionBuild({
        outDir: tempOut,
        check: false, // Full typecheck is covered separately by bun run typecheck
        strictAot: true,
        pack: true,
        verifyAot: true,
        clean: true,
      });

      const cliPaths = summary.cliOutputs.map((o) => o.path);
      expect(cliPaths).toContain('bot-cli.js');
      expect(cliPaths).toContain('audit-cli.js');
      expect(cliPaths).toContain('audit-tools-cli.js');
      expect(cliPaths).toContain('audit-mcp-server.js');
      const chunkPaths = cliPaths.filter((p) => p.startsWith('chunks/'));
      expect(chunkPaths.length).toBeGreaterThan(0);
      expect(chunkPaths.every((p) => /^chunks\/.+-[a-z0-9]{12}\.js$/.test(p))).toBe(true);
      const auditCliArtifact = summary.cliOutputs.find((o) => o.path === 'audit-cli.js');
      expect(auditCliArtifact).toBeDefined();
      expect(auditCliArtifact!.bytes).toBeLessThan(120_000);

      const libKinds = new Set(summary.libOutputs.map((o) => o.kind));
      expect(libKinds.has('entry-point')).toBe(true);
      expect(libKinds.has('declaration')).toBe(true);
      expect(libKinds.has('aot-source')).toBe(true);
      expect(summary.libOutputs.some((o) => o.path === 'index.d.ts')).toBe(true);
      expect(summary.libOutputs.some((o) => o.path === 'index.aot.ts')).toBe(true);
      expect(summary.libOutputs.some((o) => o.path === 'package.json')).toBe(true);
      expect(summary.libOutputs.some((o) => o.path === 'README.md')).toBe(true);
      expect(summary.libWarnings).toEqual([]);

      // Publishable dist/lib/package.json puts "aot" condition FIRST per Bun library guide
      const libPkg = (await Bun.file(summary.libPackageJson).json()) as {
        name: string;
        type: string;
        types: string;
        main: string;
        exports: Record<string, { aot?: string; types?: string; default?: string } | string>;
        files: string[];
      };
      expect(libPkg.type).toBe('module');
      expect(libPkg.types).toBe('./index.d.ts');
      expect(libPkg.main).toBe('./index.js');
      const rootExport = libPkg.exports['.'];
      expect(typeof rootExport).toBe('object');
      if (rootExport && typeof rootExport === 'object') {
        expect(Object.keys(rootExport)[0]).toBe('aot');
        expect(rootExport.aot).toBe('./index.aot.ts');
        expect(rootExport.types).toBe('./index.d.ts');
        expect(rootExport.default).toBe('./index.js');
      }
      expect(libPkg.files).toContain('index.aot.ts');
      expect(libPkg.files).toContain('index.d.ts');
      expect(libPkg.files).toContain('index.js');

      // SHA-256 build provenance manifest, .tgz tarball pack, and downstream AOT consumer check
      expect(summary.tarball).not.toBeNull();
      expect(summary.tarball!.fileName).toMatch(/^bw496915-cmyk-securereview-audit-.*\.tgz$/);
      expect(summary.tarball!.bytes).toBeGreaterThan(100_000);
      expect(summary.tarball!.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(await Bun.file(summary.tarball!.path).exists()).toBe(true);

      expect(summary.aotVerification).not.toBeNull();
      expect(summary.aotVerification!.checkedOk).toBe(true);
      expect(summary.aotVerification!.runtimeOk).toBe(true);
      expect(summary.aotVerification!.runAotOk).toBe(true);
      expect(summary.aotVerification!.enabledFeatures).toEqual({
        gslive: true,
        gsbuilder: true,
        fantasy402: true,
        mcpTools: true,
        debugAudit: false,
      });

      const libraryValidation = summary.libraryValidation;
      expect(libraryValidation.ok).toBe(true);
      expect(libraryValidation.issues).toEqual([]);
      expect(libraryValidation.aotFirst).toBe(true);
      expect(libraryValidation.exportConditions[0]).toBe('aot');
      expect(libraryValidation.declarationCount).toBeGreaterThan(20);
      expect(libraryValidation.declarationSpecifiersChecked).toBeGreaterThan(20);
      expect(libraryValidation.declarationSpecifiersRewrittenToJs).toBe(
        libraryValidation.declarationSpecifiersChecked,
      );
      expect(libraryValidation.missingFiles).toEqual([]);
      expect(libraryValidation.invalidDeclarationSpecifiers).toEqual([]);
      expect(libraryValidation.referencedFilesChecked).toBeGreaterThan(
        libraryValidation.declarationCount,
      );

      const manifest = (await Bun.file(summary.manifestPath).json()) as {
        schemaVersion: number;
        aotReady: boolean;
        cli: Record<string, { bytes: number; sha256: string }>;
        lib: {
          declarationCount: number;
          artifacts: Record<string, { bytes: number; sha256: string }>;
          validation: {
            ok: boolean;
            aotFirst: boolean;
            exportConditions: string[];
            declarationSpecifiersRewrittenToJs: number;
            referencedFilesChecked: number;
          };
        };
        tarball: { fileName: string; bytes: number; sha256: string } | null;
      };
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.aotReady).toBe(true);
      expect(manifest.cli['bot-cli.js']?.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(manifest.lib.artifacts['index.aot.ts']?.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(manifest.lib.validation).toMatchObject({
        ok: true,
        aotFirst: true,
        exportConditions: ['aot', 'types', 'default'],
      });
      expect(manifest.lib.validation.declarationSpecifiersRewrittenToJs).toBeGreaterThan(20);
      expect(manifest.tarball?.sha256).toBe(summary.tarball!.sha256);

      // Dual JSON + Markdown metafiles emitted (including Bun's native --metafile-md for lib)
      expect(await Bun.file(summary.cliMetaJson).exists()).toBe(true);
      expect(await Bun.file(summary.cliMetaMd).exists()).toBe(true);
      expect(await Bun.file(summary.libMetaJson).exists()).toBe(true);
      expect(await Bun.file(summary.libMetaMd).exists()).toBe(true);
      expect(await Bun.file(summary.cliMetaMd).text()).toContain('bot-cli');
      expect(await Bun.file(summary.libMetaMd).text()).toContain('index.js');

      // Security check: env: 'disable' leaves process.env.TELEGRAM_BOT_TOKEN as a runtime read
      const botCliBundle = await Bun.file(join(tempOut, 'bot-cli.js')).text();
      expect(botCliBundle).toContain('securereview-audit v');
      const liveToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (liveToken && liveToken.length >= 16) {
        expect(botCliBundle).not.toContain(liveToken);
      }

      // Runtime smoke test on built bundle under strict no-codegen mode
      const smoke = Bun.spawnSync(
        [
          process.execPath,
          '--disallow-code-generation-from-strings=strict',
          join(tempOut, 'audit-tools-cli.js'),
          'list',
        ],
        { stdout: 'pipe', stderr: 'pipe', windowsHide: true },
      );
      expect(smoke.exitCode).toBe(0);
      const smokeOut = new TextDecoder().decode(smoke.stdout);
      expect(smokeOut).toContain('overview');
      expect(smokeOut).toContain('slice_analytics');
      expect(smokeOut).toContain('codebase_insights');
    } finally {
      await rm(tempOut, { recursive: true, force: true });
    }
  }, 30_000);
});
