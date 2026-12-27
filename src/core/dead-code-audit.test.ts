import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { parseAuditDeadCodeArgs, runAuditDeadCodeCli } from '../../scripts/audit-dead-code.ts';
import {
  auditDeadCode,
  buildDeadCodeBaseline,
  type DeadCodeAuditReport,
  evaluateDeadCodeRatchet,
  parseDeadCodeBaseline,
  parseModuleImportsAndExports,
  stripCommentsPreservingStrings,
  type TscUnusedCheckResult,
} from './dead-code-audit.ts';

async function writeFixtureFiles(root: string, files: Record<string, string>): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([rel, content]) => {
      const full = join(root, rel);
      await mkdir(dirname(full), { recursive: true });
      await Bun.write(full, content);
    }),
  );
}

describe('stripCommentsPreservingStrings', () => {
  test('removes line and block comments while keeping URLs and newline counts intact', () => {
    const src = [
      '// import { fake } from "./nope.ts";',
      'const url = "https://example.com/*not-a-comment*/";',
      '/* export const commentedOut = 1;',
      '   still commented */',
      'export const live = 2;',
    ].join('\n');
    const stripped = stripCommentsPreservingStrings(src);
    expect(stripped).toContain('"https://example.com/*not-a-comment*/"');
    expect(stripped).not.toContain('fake');
    expect(stripped).not.toContain('commentedOut');
    expect(stripped).toContain('export const live = 2;');
    expect(stripped.split('\n').length).toBe(src.split('\n').length);
  });
});

describe('parseModuleImportsAndExports', () => {
  test('captures runtime, type-only, inline type, separate re-exports, and exact export line numbers', () => {
    const code = [
      '// import { Ghost } from "./ghost.ts";',
      'import type { OnlyType } from "./types.ts";',
      'import DefaultThing, { type InlineType, realFn as renamed } from "./dep.ts";',
      'import * as ns from "./ns.ts";',
      'export * from "./star.ts";',
      'export { alpha as beta } from "./re.ts";',
      'export interface MyInterface { a: string; }',
      'export type MyType = string;',
      'export enum MyEnum { A = 1 }',
      'export async function myFn(): Promise<void> {}',
      'export const MY_CONST = 42;',
    ].join('\n');

    const parsed = parseModuleImportsAndExports(code, 'ts');

    expect(parsed.imports.some((i) => i.specifier === './ghost.ts')).toBe(false);
    // Re-export targets must stay out of direct `imports` so barrels cannot mask dead modules.
    expect(parsed.imports.some((i) => i.specifier === './star.ts')).toBe(false);
    expect(parsed.imports.some((i) => i.specifier === './re.ts')).toBe(false);

    const typesImp = parsed.imports.find((i) => i.specifier === './types.ts');
    expect(typesImp?.isTypeOnly).toBe(true);
    expect(typesImp?.importedNames).toEqual(['OnlyType']);

    const depImp = parsed.imports.find((i) => i.specifier === './dep.ts');
    expect(depImp?.hasDefault).toBe(true);
    expect(depImp?.importedNames).toEqual(['InlineType', 'realFn']);

    const nsImp = parsed.imports.find((i) => i.specifier === './ns.ts');
    expect(nsImp?.hasNamespaceOrStar).toBe(true);

    expect(parsed.reExports).toContainEqual({
      specifier: './star.ts',
      names: '*',
      isTypeOnly: false,
      line: 5,
    });
    expect(parsed.reExports).toContainEqual({
      specifier: './re.ts',
      names: [{ imported: 'alpha', exported: 'beta' }],
      isTypeOnly: false,
      line: 6,
    });

    const exportNames = parsed.exports.map((e) => e.name);
    for (const expectedName of ['MY_CONST', 'MyEnum', 'MyInterface', 'MyType', 'beta', 'myFn']) {
      expect(exportNames).toContain(expectedName);
    }
    expect(parsed.exports.find((e) => e.name === 'MyInterface')).toMatchObject({
      isTypeOnly: true,
      line: 7,
    });
    expect(parsed.exports.find((e) => e.name === 'MyType')).toMatchObject({
      isTypeOnly: true,
      line: 8,
    });
    expect(parsed.exports.find((e) => e.name === 'MY_CONST')?.line).toBe(11);
  });
});

describe('auditDeadCode', () => {
  test('classifies unreachable, test-only, orphan scripts, barrel-masked dead code, dead vs over-exported, unused deps, HTML refs, and tsc findings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sr-deadcode-'));
    try {
      await writeFixtureFiles(root, {
        'package.json': JSON.stringify({
          name: 'fixture-app',
          module: 'index.ts',
          bin: { fixture: './bin/cli.ts' },
          scripts: {
            run: 'bun scripts/live-script.ts',
          },
          dependencies: {
            'used-pkg': '1.0.0',
            'unused-pkg': '1.0.0',
          },
          devDependencies: {
            '@types/bun': '1.5.0',
            typescript: '7.1.2',
          },
        }),
        'bunfig.toml': '[test]\npreload = ["./src/test-support/setup.ts"]\n',
        'index.ts': "export { liveFn } from './src/live.ts';\n",
        'bin/cli.ts': [
          "import 'used-pkg';",
          "import statusHtml from '../src/page.html';",
          "import * as ns from '../src/ns-target.ts';",
          "import type { Shape } from '../src/types.ts';",
          "import { LIVE_REG } from '../src/barrel.ts';",
          'export const ref: Shape = { ok: Boolean(statusHtml && ns.alpha && LIVE_REG) };',
        ].join('\n'),
        'src/page.html':
          '<html><body><script type="module" src="./page.ts"></script></body></html>',
        'src/page.ts': 'export const mounted = true;\nconsole.log(mounted);\n',
        'src/types.ts': 'export interface Shape { ok: boolean }\n',
        'src/ns-target.ts': 'export const alpha = 1;\nexport const beta = 2;\n',
        'src/barrel.ts': [
          "export { maskedFn } from './masked.ts';",
          'export const LIVE_REG = { active: true };',
        ].join('\n'),
        'src/masked.ts': 'export function maskedFn(): number { return 99; }\n',
        'src/live.ts': [
          'export function internalHelper(): number { return 10; }',
          'export function liveFn(): number { return internalHelper(); }',
          'export function deadHelper(): number { return 2; }',
          'export type DeadType = string;',
          'export function testOnlyHelper(): number { return 3; }',
        ].join('\n'),
        'src/dead.ts': 'export const neverUsed = 1;\n',
        'src/only-tested.ts': 'export const testedOnly = 1;\n',
        'src/test-support/setup.ts': 'export const preloaded = true;\n',
        'src/live.test.ts': [
          "import { testOnlyHelper } from './live.ts';",
          "import { testedOnly } from './only-tested.ts';",
          'console.log(testOnlyHelper(), testedOnly);',
        ].join('\n'),
        'scripts/live-script.ts': 'console.log("ok");\n',
        'scripts/stale-script.ts': 'console.log("orphan");\n',
      });

      const mockTsc: TscUnusedCheckResult = {
        ran: true,
        exitCode: 1,
        findings: [
          {
            severity: 'warning',
            kind: 'unused-local',
            file: 'src/live.ts',
            line: 1,
            message: "TS6133: 'x' is declared but its value is never read.",
          },
        ],
      };

      const report = await auditDeadCode({
        rootDir: root,
        includeTsc: true,
        includeTestOnly: true,
        includeOverExported: true,
        tscRunner: () => mockTsc,
      });

      expect(report.summary.unreachableFiles).toBe(2);
      expect(report.summary.testOnlyFiles).toBe(1);
      expect(report.summary.orphanScripts).toBe(1);
      expect(report.summary.deadExports).toBe(2);
      expect(report.summary.deadRuntimeExports).toBe(1);
      expect(report.summary.deadTypeExports).toBe(1);
      expect(report.summary.unusedReexports).toBe(1);
      expect(report.summary.overExported).toBe(1);
      expect(report.summary.testOnlyExports).toBe(1);
      expect(report.summary.unusedLocals).toBe(1);
      expect(report.summary.unusedDependencies).toBe(1);

      const unreachable = report.findings
        .filter((f) => f.kind === 'unreachable-file')
        .map((f) => f.file);
      expect(unreachable).toEqual(['src/dead.ts', 'src/masked.ts']);

      // Should NOT duplicate dead-export findings inside unreachable files
      expect(
        report.findings.some((f) => f.kind === 'dead-export' && f.file === 'src/dead.ts'),
      ).toBe(false);
      expect(report.findings.find((f) => f.kind === 'unused-reexport')).toMatchObject({
        file: 'src/barrel.ts',
        line: 1,
        symbol: 'maskedFn',
      });
      expect(report.findings.find((f) => f.kind === 'test-only-file')?.file).toBe(
        'src/only-tested.ts',
      );
      expect(report.findings.find((f) => f.kind === 'orphan-script')?.file).toBe(
        'scripts/stale-script.ts',
      );
      expect(
        report.findings.find((f) => f.kind === 'dead-export' && f.symbol === 'deadHelper'),
      ).toMatchObject({ file: 'src/live.ts', line: 3 });
      expect(
        report.findings.find((f) => f.kind === 'dead-export' && f.symbol === 'DeadType'),
      ).toMatchObject({ file: 'src/live.ts', line: 4 });
      expect(report.findings.find((f) => f.kind === 'over-exported')).toMatchObject({
        file: 'src/live.ts',
        line: 1,
        symbol: 'internalHelper',
      });
      expect(report.findings.find((f) => f.kind === 'test-only-export')).toMatchObject({
        file: 'src/live.ts',
        line: 5,
        symbol: 'testOnlyHelper',
      });
      expect(report.findings.find((f) => f.kind === 'unused-dependency')).toMatchObject({
        file: 'package.json',
        symbol: 'unused-pkg',
      });
      expect(
        report.findings.some(
          (f) =>
            f.kind === 'unused-dependency' &&
            (f.symbol === '@types/bun' || f.symbol === 'typescript' || f.symbol === 'used-pkg'),
        ),
      ).toBe(false);

      // Type-only, HTML-linked, and namespace-imported modules stay clean
      expect(report.findings.some((f) => f.file === 'src/types.ts')).toBe(false);
      expect(report.findings.some((f) => f.file === 'src/page.ts')).toBe(false);
      expect(report.findings.some((f) => f.file === 'src/ns-target.ts')).toBe(false);
      expect(report.findings.some((f) => f.file === 'src/test-support/setup.ts')).toBe(false);
      expect(report.findings.some((f) => f.file === 'scripts/live-script.ts')).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('scripts/audit-dead-code CLI', () => {
  test('parses flags, handles --help, --json, --check, --strict, and rejects unknown args', async () => {
    expect(
      parseAuditDeadCodeArgs([
        '--json',
        '--no-tsc',
        '--include-over-exported',
        '--max-findings=10',
      ]),
    ).toEqual({
      ok: true,
      options: {
        json: true,
        check: false,
        strict: false,
        includeTsc: false,
        includeTestOnly: false,
        includeOverExported: true,
        maxFindings: 10,
        help: false,
      },
    });
    expect(parseAuditDeadCodeArgs(['--max-findings', '0']).ok).toBe(false);
    expect(parseAuditDeadCodeArgs(['--bogus']).ok).toBe(false);

    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runAuditDeadCodeCli(['--help'], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      }),
    ).toBe(0);
    expect(out.join('\n')).toContain('Native Zero-Dependency Dead-Code Audit CLI');

    expect(
      await runAuditDeadCodeCli(['--bogus'], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      }),
    ).toBe(2);

    const root = await mkdtemp(join(tmpdir(), 'sr-deadcode-cli-'));
    try {
      await writeFixtureFiles(root, {
        'package.json': JSON.stringify({ name: 'cli-fixture', module: 'index.ts' }),
        'index.ts': 'export const ok = true;\n',
        'scripts/unused.ts': 'console.log(1);\n',
      });

      const warnOut: string[] = [];
      const cleanTsc = (): TscUnusedCheckResult => ({ ran: true, exitCode: 0, findings: [] });
      expect(
        await runAuditDeadCodeCli(['--root', root, '--check', '--json'], {
          out: (l) => warnOut.push(l),
          err: (l) => err.push(l),
          tscRunner: cleanTsc,
        }),
      ).toBe(0);
      const parsedReport = JSON.parse(warnOut.join('\n')) as DeadCodeAuditReport;
      expect(parsedReport.summary.orphanScripts).toBe(1);

      expect(
        await runAuditDeadCodeCli(['--root', root, '--strict'], {
          out: () => {},
          err: (l) => err.push(l),
          tscRunner: cleanTsc,
        }),
      ).toBe(1);

      await writeFixtureFiles(root, { 'src/dead.ts': 'export const dead = 1;\n' });
      expect(
        await runAuditDeadCodeCli(['--root', root, '--check'], {
          out: () => {},
          err: (l) => err.push(l),
          tscRunner: cleanTsc,
        }),
      ).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('deadcode ratchet baseline passes at watermark, fails on per-module regression, and reports burn-down', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deadcode-ratchet-'));
    try {
      await writeFixtureFiles(root, {
        'package.json': JSON.stringify({
          name: 'ratchet-fixture',
          module: 'src/index.ts',
        }),
        'src/index.ts': 'import { live } from "./util.ts"; console.log(live);\n',
        'src/util.ts': 'export const live = 1;\nexport const legacyDead = 2;\n',
      });
      const cleanTsc = (): TscUnusedCheckResult => ({ ran: true, exitCode: 0, findings: [] });

      // 1. Write baseline via CLI
      const writeLines: string[] = [];
      const writeCode = await runAuditDeadCodeCli(['--root', root, '--write-baseline'], {
        out: (l) => writeLines.push(l),
        err: () => {},
        tscRunner: cleanTsc,
      });
      expect(writeCode).toBe(0);
      expect(writeLines.join('\n')).toContain('1 warning(s)');

      // 2. Check ratchet passes at exact baseline
      const passLines: string[] = [];
      const passCode = await runAuditDeadCodeCli(['--root', root, '--baseline'], {
        out: (l) => passLines.push(l),
        err: () => {},
        tscRunner: cleanTsc,
      });
      expect(passCode).toBe(0);
      expect(passLines.join('\n')).toContain('Ratchet [PASS]');

      // 3. Adding a new dead export regresses that module -> exit 1
      await writeFixtureFiles(root, {
        'src/util.ts':
          'export const live = 1;\nexport const legacyDead = 2;\nexport const regressed = 3;\n',
      });
      const failLines: string[] = [];
      const failCode = await runAuditDeadCodeCli(['--root', root, '--baseline'], {
        out: (l) => failLines.push(l),
        err: () => {},
        tscRunner: cleanTsc,
      });
      expect(failCode).toBe(1);
      expect(failLines.join('\n')).toContain('Ratchet [FAIL]');
      expect(failLines.join('\n')).toContain('src/util.ts');

      // 4. Burning down legacyDead -> passes and notes burned-down module
      await writeFixtureFiles(root, {
        'src/util.ts': 'export const live = 1;\n',
      });
      const burnReport = await auditDeadCode({ rootDir: root, tscRunner: cleanTsc });
      const savedBaseline = parseDeadCodeBaseline(
        await Bun.file(join(root, 'docs/architecture/deadcode-baseline.json')).json(),
      );
      expect(savedBaseline.totalWarnings).toBe(1);
      expect(savedBaseline.byModule['src/util.ts']).toBe(1);
      const ratchet = evaluateDeadCodeRatchet(burnReport, savedBaseline);
      expect(ratchet.passed).toBe(true);
      expect(ratchet.burnedDown).toHaveLength(1);
      expect(ratchet.burnedDown[0]?.module).toBe('src/util.ts');
      expect(buildDeadCodeBaseline(burnReport).totalWarnings).toBe(0);

      // 5. Missing baseline path returns exit code 2
      const missingErr: string[] = [];
      const missingCode = await runAuditDeadCodeCli(
        ['--root', root, '--baseline', 'missing-baseline.json'],
        { out: () => {}, err: (l) => missingErr.push(l), tscRunner: cleanTsc },
      );
      expect(missingCode).toBe(2);
      expect(missingErr.join('\n')).toContain('Failed to load deadcode baseline');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
