import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseAuditDepsArgs, runAuditDepsCli } from '../../scripts/audit-deps.ts';
import {
  auditBunDependencies,
  auditBunDependenciesStaticSync,
  BUN_NATIVE_REPLACEABLE_DEPS,
  type BunPmCommandRunner,
  findReplaceableBunDependencies,
  formatBunDependencyAuditText,
  parseBunfigInstallPolicy,
  parseBunLockText,
} from './bun-deps-audit.ts';

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('Bun dependency, workspace, catalog, and Bun.JSONC lockfile audit', () => {
  test('parseBunLockText parses JSONC comments, trailing commas, scoped packages, platform optionals, and source kinds', () => {
    const jsonc = `{
      // Bun 1.5 text lockfile comment
      "lockfileVersion": 2,
      "configVersion": 1,
      "workspaces": {
        "": {
          "name": "mono",
          "devDependencies": { "typescript": "catalog:tooling" },
        },
        "packages/app": {
          "name": "@mono/app",
          "dependencies": {
            "fast-check": "catalog:",
            "@mono/lib": "workspace:*",
          },
        },
      },
      /* catalog definitions */
      "catalog": {
        "fast-check": "5.0.1",
      },
      "catalogs": {
        "tooling": {
          "typescript": "7.1.2",
        },
      },
      "packages": {
        "@mono/lib": ["@mono/lib@workspace:packages/lib", "", {}],
        "@types/bun": ["@types/bun@1.5.0", "", { "dependencies": { "bun-types": "1.5.0" } }, "sha512-abc=="],
        "@typescript/typescript-linux-x64": ["@typescript/typescript-linux-x64@7.1.2", "", { "os": "linux", "cpu": "x64" }, "sha512-def=="],
        "local-pkg": ["local-pkg@file:vendor/local-pkg", "", {}],
        "git-pkg": ["git-pkg@github:oven-sh/bun#main", "", {}],
        "tgz-pkg": ["tgz-pkg@https://example.com/pkg.tgz", "", {}, "sha512-ghi=="],
        "linked": ["linked@link:../other", "", {}],
      },
    }`;
    const parsed = parseBunLockText(jsonc);
    expect(parsed.lockfileVersion).toBe(2);
    expect(parsed.configVersion).toBe(1);
    expect(parsed.catalog).toEqual({ 'fast-check': '5.0.1' });
    expect(parsed.catalogs).toEqual({ tooling: { typescript: '7.1.2' } });
    expect(parsed.workspaces['packages/app']?.dependencies['@mono/lib']).toBe('workspace:*');

    const byKey = new Map(parsed.packages.map((p) => [p.key, p]));
    expect(byKey.get('@mono/lib')?.sourceKind).toBe('workspace');
    expect(byKey.get('@types/bun')?.sourceKind).toBe('registry');
    expect(byKey.get('@types/bun')?.hasIntegrity).toBe(true);
    expect(byKey.get('@typescript/typescript-linux-x64')?.isPlatformOptional).toBe(true);
    expect(byKey.get('local-pkg')?.sourceKind).toBe('file');
    expect(byKey.get('git-pkg')?.sourceKind).toBe('github');
    expect(byKey.get('tgz-pkg')?.sourceKind).toBe('tarball');
    expect(byKey.get('linked')?.sourceKind).toBe('link');

    expect(() => parseBunLockText('{ invalid jsonc')).toThrow('Invalid bun.lock JSONC');
    expect(() => parseBunLockText('[]')).toThrow('root must be an object');
  });

  test('parseBunfigInstallPolicy reads [install], [install.lockfile], and [install.security]', () => {
    const policy = parseBunfigInstallPolicy(`
      [install]
      auto = "disable"
      exact = true
      linker = "isolated"
      saveTextLockfile = true
      hoist = false
      globalStore = true
      minimumReleaseAge = 604800

      [install.lockfile]
      print = "yarn"

      [install.security]
      scanner = "@acme/bun-scanner"
    `);
    expect(policy).toEqual({
      present: true,
      auto: 'disable',
      exact: true,
      linker: 'isolated',
      saveTextLockfile: true,
      hoist: false,
      globalStore: true,
      minimumReleaseAge: 604800,
      lockfilePrint: 'yarn',
      securityScanner: '@acme/bun-scanner',
    });
    expect(() => parseBunfigInstallPolicy('[install\nbad')).toThrow('Invalid bunfig.toml');
  });

  test('audits multi-workspace monorepo globs, negative patterns, explicit paths, unnamed workspaces, workspace refs, and cycles', async () => {
    const root = await makeTempDir('bun-deps-mono-');
    await Promise.all([
      mkdir(join(root, 'packages', 'app'), { recursive: true }),
      mkdir(join(root, 'packages', 'core'), { recursive: true }),
      mkdir(join(root, 'packages', 'excluded'), { recursive: true }),
      mkdir(join(root, 'packages', 'explicit-keep'), { recursive: true }),
      mkdir(join(root, 'packages', 'unnamed'), { recursive: true }),
    ]);

    await writeFile(
      join(root, 'bunfig.toml'),
      '[install]\nauto = "disable"\nexact = true\nlinker = "isolated"\nsaveTextLockfile = true\n',
    );
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'mono-root',
        private: true,
        workspaces: {
          packages: [
            'packages/*',
            'packages/explicit-keep',
            '!packages/excluded',
            '!packages/explicit-keep',
          ],
          selfContained: ['packages/app', 'packages/nonexistent'],
          catalog: {
            zod: '3.24.2',
            unused: '1.0.0',
          },
          catalogs: {
            tooling: {
              typescript: '^7.1.2',
            },
          },
        },
        overrides: {
          'zod@<4': 'catalog:',
          'missing-ovr': 'catalog:tooling',
        },
        resolutions: {
          zod: '3.24.2',
        },
      }),
    );
    await writeFile(
      join(root, 'packages', 'app', 'package.json'),
      JSON.stringify({
        name: '@mono/app',
        version: '1.0.0',
        dependencies: {
          '@mono/core': 'workspace:*',
          '@mono/keep': 'workspace:../explicit-keep',
          '@mono/missing': 'workspace:*',
          zod: 'catalog:default',
          shared: '1.0.0',
          missingPkg: 'catalog:tooling',
        },
        devDependencies: {
          typescript: 'catalog:tooling',
        },
      }),
    );
    await writeFile(
      join(root, 'packages', 'core', 'package.json'),
      JSON.stringify({
        name: '@mono/core',
        version: '1.0.0',
        dependencies: {
          '@mono/app': 'workspace:*',
          shared: '2.0.0',
        },
      }),
    );
    await writeFile(
      join(root, 'packages', 'excluded', 'package.json'),
      JSON.stringify({ name: '@mono/excluded', version: '1.0.0' }),
    );
    await writeFile(
      join(root, 'packages', 'explicit-keep', 'package.json'),
      JSON.stringify({ name: '@mono/keep', version: '1.0.0' }),
    );
    await writeFile(
      join(root, 'packages', 'unnamed', 'package.json'),
      JSON.stringify({ type: 'module', dependencies: { 'left-pad': '1.3.0' } }),
    );
    await writeFile(
      join(root, 'bun.lock'),
      `{
        "lockfileVersion": 2,
        "configVersion": 0,
        "workspaces": {
          "": { "name": "mono-root" },
          "packages/app": {
            "name": "@mono/app",
            "dependencies": {
              "@mono/core": "workspace:*",
              "@mono/keep": "workspace:../explicit-keep",
              "@mono/missing": "workspace:*",
              "zod": "catalog:default",
              "shared": "1.0.0",
              "missingPkg": "catalog:tooling",
            },
            "devDependencies": { "typescript": "catalog:tooling" },
          },
          "packages/core": {
            "name": "@mono/core",
            "dependencies": { "@mono/app": "workspace:*", "shared": "2.0.0" },
          },
          "packages/explicit-keep": { "name": "@mono/keep" },
          "packages/stale": { "name": "@mono/stale" },
        },
        "catalog": { "zod": "3.24.0" },
        "catalogs": { "tooling": { "typescript": "^7.1.2" } },
        "packages": {
          "no-int": ["no-int@1.0.0", "", {}],
          "dup": ["dup@1.0.0", "", {}, "sha512-aaa=="],
          "dup@2": ["dup@2.0.0", "", {}, "sha512-bbb=="],
        },
      }`,
    );

    const report = auditBunDependenciesStaticSync(root);
    const codes = new Set(report.findings.map((f) => f.code));
    const discoveredNames = report.workspaces.discovered.map((w) => w.name);

    expect(discoveredNames).toContain('@mono/keep'); // explicit path beats negative glob
    expect(discoveredNames).not.toContain('@mono/excluded'); // negative glob excludes it
    expect(report.workspaces.skippedUnnamed).toEqual([
      { relPath: 'packages/unnamed', hasDependencies: true },
    ]);
    expect(report.workspaces.cycles.length).toBeGreaterThanOrEqual(1);
    expect(codes.has('unnamed-workspace-with-deps')).toBe(true);
    expect(codes.has('unresolved-workspace-ref')).toBe(true);
    expect(codes.has('workspace-dependency-cycle')).toBe(true);
    expect(codes.has('workspace-stale-in-lockfile')).toBe(true);
    expect(codes.has('unknown-self-contained-workspace')).toBe(true);
    expect(codes.has('redundant-self-contained')).toBe(true);
    expect(codes.has('overrides-resolutions-conflict')).toBe(true);
    expect(codes.has('overrides-lockfile-drift')).toBe(true);
    expect(codes.has('catalog-lockfile-drift')).toBe(true);
    expect(codes.has('unresolved-catalog-ref')).toBe(true);
    expect(codes.has('unused-catalog-entry')).toBe(true);
    expect(codes.has('unpinned-catalog-version')).toBe(true);
    expect(codes.has('uncataloged-shared-dep')).toBe(true);
    expect(codes.has('missing-package-integrity')).toBe(true);
    expect(codes.has('duplicate-package-version')).toBe(true);
    expect(report.catalogs.references.some((r) => r.depGroup === 'overrides' && !r.ok)).toBe(true);
    expect(
      report.catalogs.references.some(
        (r) => r.depGroup === 'overrides' && r.packageName === 'zod' && r.ok,
      ),
    ).toBe(true);
    expect(report.summary.ok).toBe(false);
    expect(formatBunDependencyAuditText(report)).toContain('Bun Dependency Audit');
  });

  test('detects duplicate default catalog entries, missing bun.lock, foreign lockfiles, and toolchain drift', async () => {
    const root = await makeTempDir('bun-deps-edge-');
    await writeFile(join(root, '.bun-version'), '1.4.0\n');
    await writeFile(join(root, 'bun.lockb'), 'binary');
    await writeFile(join(root, 'package-lock.json'), '{}');
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'edge-app',
        catalog: { react: '19.0.0' },
        catalogs: { default: { react: '19.0.0' } },
        devDependencies: { '@types/bun': '1.5.0', lodash: '^4.17.21' },
      }),
    );
    await writeFile(
      join(root, 'bunfig.toml'),
      '[install]\nexact = true\nauto = "fallback"\nsaveTextLockfile = false\n',
    );

    const report = auditBunDependenciesStaticSync(root);
    const codes = new Set(report.findings.map((f) => f.code));
    expect(codes.has('missing-bun-lock')).toBe(true);
    expect(codes.has('legacy-or-foreign-lockfile')).toBe(true);
    expect(codes.has('duplicate-default-catalog-entry')).toBe(true);
    expect(codes.has('toolchain-version-drift')).toBe(true);
    expect(codes.has('unpinned-direct-dep')).toBe(true);
    expect(codes.has('bunfig-install-policy')).toBe(true);
  });

  test('collects bun pm telemetry via injectable runner and keeps live audit strictly opt-in', async () => {
    const root = await makeTempDir('bun-deps-pm-');
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'pm-app', version: '1.0.0' }),
    );
    await writeFile(
      join(root, 'bun.lock'),
      '{"lockfileVersion":2,"configVersion":1,"workspaces":{"":{"name":"pm-app"}},"packages":{}}',
    );
    await writeFile(
      join(root, 'bunfig.toml'),
      '[install]\nauto = "disable"\nexact = true\n[install.security]\nscanner = "custom-scan"\n',
    );

    const calls: string[] = [];
    const runner: BunPmCommandRunner = (args) => {
      const cmd = args.join(' ');
      calls.push(cmd);
      if (cmd === 'pm hash') return { exitCode: 0, stdout: 'ABCD-1234\n', stderr: '' };
      if (cmd === 'pm ls --all') {
        return { exitCode: 0, stdout: 'root\n├── foo@1.0.0\n└── bar@2.0.0\n', stderr: '' };
      }
      if (cmd === 'pm ls --trusted') {
        return { exitCode: 0, stdout: 'root\n└── foo@1.0.0\n', stderr: '' };
      }
      if (cmd === 'pm licenses --json') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ MIT: [{ name: 'foo' }], Unknown: [{ name: 'bar' }] }),
          stderr: '',
        };
      }
      if (cmd === 'pm untrusted') {
        return {
          exitCode: 0,
          stdout:
            './node_modules/evil @1.0.0\n » [postinstall]: node x.js (cannot be trusted by name)\nFound 1 untrusted dependency\n',
          stderr: '',
        };
      }
      if (cmd === 'pm pkg fix --dry-run') {
        return { exitCode: 0, stdout: '{"name":"pm-app"}', stderr: '' };
      }
      if (cmd === 'install --frozen-lockfile --dry-run --offline') {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'error: lockfile had changes, but lockfile is frozen',
        };
      }
      if (cmd === 'prune --check') {
        return {
          exitCode: 1,
          stdout: '- @types/bun@1.4.4\n- bun-types@1.4.4\n2 packages can be removed\n',
          stderr: '',
        };
      }
      if (cmd === 'dedupe --check') {
        return {
          exitCode: 1,
          stdout: '1 duplicate version can be removed\n',
          stderr: '',
        };
      }
      if (cmd === 'audit --json') {
        return {
          exitCode: 1,
          stdout: JSON.stringify({ bar: [{ severity: 'high', title: 'RCE' }] }),
          stderr: '',
        };
      }
      if (cmd === 'pm scan') return { exitCode: 0, stdout: 'ok', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const offlineReport = await auditBunDependencies({ rootDir: root, pmRunner: runner });
    expect(offlineReport.pm.executed).toBe(true);
    expect(offlineReport.pm.hash).toBe('ABCD-1234');
    expect(offlineReport.pm.installedPackages).toEqual(['bar@2.0.0', 'foo@1.0.0']);
    expect(offlineReport.pm.trustedPackages).toEqual(['foo@1.0.0']);
    expect(offlineReport.pm.licenses?.unknownPackages).toEqual(['bar']);
    expect(offlineReport.pm.untrusted).toEqual({
      count: 1,
      packages: ['evil@1.0.0'],
      cannotTrustByName: ['evil@1.0.0'],
    });
    expect(offlineReport.pm.pkgFixDryRun).toEqual({ ok: true, needsFix: true });
    expect(offlineReport.pm.frozenLockfileCheck?.status).toBe('mismatch');
    expect(offlineReport.pm.pruneCheck).toEqual({
      ok: false,
      removablePackages: ['@types/bun@1.4.4', 'bun-types@1.4.4'],
      detail: '2 packages can be removed',
    });
    expect(offlineReport.pm.dedupeCheck).toEqual({
      ok: false,
      removableCount: 1,
      detail: '1 duplicate version can be removed',
    });
    expect(offlineReport.findings.some((f) => f.code === 'prunable-node-modules')).toBe(true);
    expect(offlineReport.findings.some((f) => f.code === 'dedupable-lockfile-packages')).toBe(true);
    expect(calls.includes('audit --json')).toBe(false);
    expect(calls.includes('pm scan')).toBe(false);

    const liveReport = await auditBunDependencies({
      rootDir: root,
      includeLiveAudit: true,
      pmRunner: runner,
    });
    expect(calls.includes('audit --json')).toBe(true);
    expect(calls.includes('pm scan')).toBe(true);
    expect(liveReport.pm.liveAudit?.vulnerabilities).toBe(1);
    expect(liveReport.findings.some((f) => f.code === 'security-advisory')).toBe(true);

    // Offline cache miss should be reported as skipped-offline-cache (not mismatch error).
    const cacheMissReport = await auditBunDependencies({
      rootDir: root,
      pmRunner: (args) =>
        args[0] === 'install'
          ? { exitCode: 1, stdout: '', stderr: 'error: --offline: no cached manifest for "x"' }
          : { exitCode: 0, stdout: '', stderr: '' },
    });
    expect(cacheMissReport.pm.frozenLockfileCheck?.status).toBe('skipped-offline-cache');
    expect(cacheMissReport.findings.some((f) => f.code === 'frozen-lockfile-mismatch')).toBe(false);
  });

  test('live repository audit succeeds with 0 errors, 0 warnings, and clean prune/dedupe checks', async () => {
    const report = await auditBunDependencies({ includePm: true, includeLiveAudit: false });
    expect(report.summary.errors).toBe(0);
    expect(report.summary.warnings).toBe(0);
    expect(report.summary.ok).toBe(true);
    expect(report.lockfile.lockfileVersion).toBe(2);
    expect(report.lockfile.packageCount).toBeGreaterThan(0);
    expect(report.bunfig.exact).toBe(true);
    expect(report.bunfig.linker).toBe('isolated');
    expect(report.pm.executed).toBe(true);
    expect(report.pm.hash).toBeTruthy();
    expect(report.pm.licenses?.totalPackages).toBeGreaterThan(0);
    expect(report.pm.pruneCheck?.ok).toBe(true);
    expect(report.pm.dedupeCheck?.ok).toBe(true);
    expect(report.replaceable.count).toBe(0);
    expect(report.replaceable.totalRemovablePackages).toBe(0);
  });

  test('detects replaceable Bun-native deps and exclusive transitives without counting shared deps', async () => {
    const root = await makeTempDir('bun-deps-replaceable-');
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'replaceable-app',
        dependencies: {
          dotenv: '16.4.5',
          glob: '11.0.0',
        },
        devDependencies: {
          '@types/bun': '1.5.0',
          'fast-check': '5.0.1',
          typescript: '7.1.2',
        },
      }),
    );
    await writeFile(
      join(root, 'bun.lock'),
      `{
        "lockfileVersion": 2,
        "configVersion": 1,
        "workspaces": {
          "": {
            "name": "replaceable-app",
            "dependencies": { "dotenv": "16.4.5", "glob": "11.0.0" },
            "devDependencies": { "@types/bun": "1.5.0", "fast-check": "5.0.1", "typescript": "7.1.2" },
          },
        },
        "packages": {
          "@types/bun": ["@types/bun@1.5.0", "", { "dependencies": { "bun-types": "1.5.0" } }, "sha512-aaa=="],
          "bun-types": ["bun-types@1.5.0", "", { "dependencies": { "undici-types": "8.9.0" } }, "sha512-bbb=="],
          "undici-types": ["undici-types@8.9.0", "", {}, "sha512-ccc=="],
          "dotenv": ["dotenv@16.4.5", "", { "dependencies": { "undici-types": "8.9.0" } }, "sha512-ddd=="],
          "glob": ["glob@11.0.0", "", { "dependencies": { "minipass": "7.1.2" } }, "sha512-eee=="],
          "minipass": ["minipass@7.1.2", "", {}, "sha512-fff=="],
          "fast-check": ["fast-check@5.0.1", "", { "dependencies": { "pure-rand": "8.4.2" } }, "sha512-ggg=="],
          "pure-rand": ["pure-rand@8.4.2", "", {}, "sha512-hhh=="],
          "typescript": ["typescript@7.1.2", "", { "optionalDependencies": { "@typescript/typescript-linux-x64": "7.1.2" } }, "sha512-iii=="],
          "@typescript/typescript-linux-x64": ["@typescript/typescript-linux-x64@7.1.2", "", { "os": "linux", "cpu": "x64" }, "sha512-jjj=="],
        },
      }`,
    );

    expect(BUN_NATIVE_REPLACEABLE_DEPS.typescript?.category).toBe('typecheck');
    expect(BUN_NATIVE_REPLACEABLE_DEPS['fast-check']?.category).toBe('test-property');

    const report = auditBunDependenciesStaticSync(root);
    expect(report.replaceable.count).toBe(4);
    expect(report.replaceable.totalRemovablePackages).toBe(7);

    const byPkg = new Map(report.replaceable.entries.map((entry) => [entry.packageName, entry]));
    // undici-types is shared with @types/bun -> bun-types so it must NOT be counted as exclusive to dotenv.
    expect(byPkg.get('dotenv')?.exclusiveTransitivePackages).toEqual([]);
    expect(byPkg.get('glob')?.exclusiveTransitivePackages).toEqual(['minipass']);
    expect(byPkg.get('fast-check')?.exclusiveTransitivePackages).toEqual(['pure-rand']);
    expect(byPkg.get('typescript')?.exclusiveTransitivePackages).toEqual([
      '@typescript/typescript-linux-x64',
    ]);
    expect(report.findings.filter((f) => f.code === 'replaceable-bun-native-dep')).toHaveLength(4);
    expect(formatBunDependencyAuditText(report)).toContain(
      'Replaceable: 4 direct (7 total incl. exclusive transitives)',
    );

    const directCheck = findReplaceableBunDependencies(
      [
        {
          relPath: '',
          name: 'empty',
          version: '1.0.0',
          private: true,
          isRoot: true,
          dependencies: {},
          devDependencies: {},
          optionalDependencies: {},
          peerDependencies: {},
        },
      ],
      null,
    );
    expect(directCheck).toEqual([]);
  });

  test('detects workspace-name-drift and fails --strict on synthetic fixture', async () => {
    const root = await makeTempDir('bun-deps-name-drift-');
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'new-name', version: '1.0.0' }),
    );
    await writeFile(
      join(root, 'bun.lock'),
      '{"lockfileVersion":2,"configVersion":1,"workspaces":{"":{"name":"old-name"}},"packages":{}}',
    );
    const report = auditBunDependenciesStaticSync(root);
    expect(
      report.findings.some((f) => f.code === 'workspace-name-drift' && f.target === '<root>'),
    ).toBe(true);
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runAuditDepsCli(['--strict', '--no-pm', '--root', root], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      }),
    ).toBe(1);
  });

  test('runAuditDepsCli parses flags and honors --check, --strict, --json, --no-pm, --help', async () => {
    expect(parseAuditDepsArgs(['--bogus']).ok).toBe(false);
    expect(parseAuditDepsArgs(['--root']).ok).toBe(false);
    expect(parseAuditDepsArgs(['--root=']).ok).toBe(false);

    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };

    expect(await runAuditDepsCli(['--help'], io)).toBe(0);
    expect(out.join('\n')).toContain('Usage:');

    out.length = 0;
    expect(await runAuditDepsCli(['--json', '--no-pm'], io)).toBe(0);
    const parsed = JSON.parse(out.join('\n')) as {
      provenance: { parser: string };
      pm: { executed: boolean };
    };
    expect(parsed.provenance.parser).toBe('Bun.JSONC');
    expect(parsed.pm.executed).toBe(false);

    expect(await runAuditDepsCli(['--check', '--no-pm'], io)).toBe(0);
    expect(await runAuditDepsCli(['--strict', '--no-pm'], io)).toBe(0);
    expect(await runAuditDepsCli(['--bad-flag'], io)).toBe(2);
  });
});
