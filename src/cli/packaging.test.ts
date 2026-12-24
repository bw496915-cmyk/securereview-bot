import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

interface PackageJson {
  name?: string;
  version?: string;
  private?: boolean;
  module?: string;
  bin?: Record<string, string>;
  files?: string[];
  publishConfig?: { registry?: string; access?: string };
  scripts?: Record<string, string>;
}

describe('securereview package metadata', () => {
  test('declares the scoped package, securereview bin, whitelist, access and gate', async () => {
    const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8')) as PackageJson;
    expect(pkg.name).toBe('@brendadeeznuts1111/securereview-audit');
    expect(pkg.version).toBeTruthy();
    expect(pkg.private).not.toBe(true);
    expect(pkg.bin?.securereview).toBe('./bin/securereview.ts');
    expect(pkg.files).toContain('bin/');
    expect(pkg.files).toContain('src/');
    expect(pkg.module).toBe('index.ts');
    expect(pkg.files).toContain('index.ts');
    expect(pkg.files).toContain('scripts/refresh-audit-snapshot.ts');
    expect(pkg.publishConfig).toEqual({ access: 'restricted' });
    expect(pkg.scripts?.prepublishOnly).toContain('scripts/preflight-publish.ts');
    expect(pkg.scripts?.prepublishOnly).toContain('typecheck');
    expect(pkg.scripts?.data).toBe('bun bin/securereview.ts data');
    expect(pkg.scripts?.['collect:f402']).toContain('data collect f402');
    expect(pkg.scripts?.['collect:r2']).toContain('data collect r2');
    expect(pkg.files?.some((f) => /^(data|reports)\//.test(f) || f === '.env')).toBe(false);
  });

  test('pack dry-run includes the CLI and excludes runtime data/secrets', () => {
    const result = Bun.spawnSync([process.execPath, 'pm', 'pack', '--dry-run'], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    const output = result.stdout.toString();
    expect(result.exitCode).toBe(0);
    expect(output).toContain('bin/securereview.ts');
    expect(output).toContain('index.ts');
    expect(output).toContain('src/cli/data.ts');
    expect(output).toContain('scripts/refresh-audit-snapshot.ts');
    expect(output).toMatch(/brendadeeznuts1111-securereview-audit-.*\.tgz/);
    const packedPaths = output
      .split(/\r?\n/)
      .filter((line) => line.startsWith('packed '))
      .map((line) => line.replace(/^packed\s+\S+\s+/, ''));
    expect(packedPaths.some((path) => /^(data|reports)\//.test(path))).toBe(false);
    expect(packedPaths.some((path) => /(^|\/)\.env(\.|$)/.test(path))).toBe(false);
    expect(packedPaths.some((path) => path.startsWith('bunfig.toml'))).toBe(false);
    expect(packedPaths.some((path) => path.endsWith('miniapp-api-key.txt'))).toBe(false);
  });
});
