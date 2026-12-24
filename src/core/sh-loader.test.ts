import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('Bun Shell .sh file loader', () => {
  test('bun run ./script.sh executes Bun Shell built-ins and external commands cross-platform', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun-sh-loader-'));
    dirs.push(dir);
    // Bun Shell resolves pwd to the canonical path; /var is a symlink on macOS.
    const cwd = realpathSync(dir);
    await writeFile(
      join(dir, 'probe.sh'),
      [
        'echo "hello from bun shell"',
        'echo "cwd=$(pwd)"',
        'FOO=bar bun -e \'console.log("env=" + process.env.FOO)\'',
      ].join('\n'),
    );
    const proc = Bun.spawnSync([process.execPath, 'run', './probe.sh'], {
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    expect(proc.exitCode).toBe(0);
    const stdout = new TextDecoder().decode(proc.stdout);
    expect(stdout).toContain('hello from bun shell');
    expect(stdout).toContain('cwd=' + cwd);
    expect(stdout).toContain('env=bar');
  });

  test('tracked audit-artifact verification script runs through the sh loader', async () => {
    const scriptPath = resolve(process.cwd(), 'scripts/verify-audit-artifacts.sh');
    const hasLocalArtifacts = existsSync(
      join(process.cwd(), 'reports', 'audit', 'latest', 'run_summary.json'),
    );
    let cwd = process.cwd();
    if (!hasLocalArtifacts) {
      // Clean CI checkouts omit gitignored reports/; synthesize the 5 required files in a temp cwd.
      const tempRoot = await mkdtemp(join(tmpdir(), 'bun-sh-artifacts-'));
      dirs.push(tempRoot);
      const latest = join(tempRoot, 'reports', 'audit', 'latest');
      await mkdir(latest, { recursive: true });
      await Promise.all([
        writeFile(join(latest, 'index.html'), '<!doctype html><html></html>\n'),
        writeFile(join(latest, 'run_summary.json'), '{}'),
        writeFile(join(latest, 'brand_coverage.json'), '{}'),
        writeFile(join(latest, 'brand_candidates.csv'), 'id\n'),
        writeFile(join(latest, 'customer_brand_ratings.csv'), 'id\n'),
      ]);
      cwd = tempRoot;
    }
    const proc = Bun.spawnSync([process.execPath, scriptPath], {
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    expect(proc.exitCode).toBe(0);
    const stdout = new TextDecoder().decode(proc.stdout);
    expect(stdout).toContain('Checking latest audit artifacts');
    expect(stdout).toContain('Audit artifacts OK');
  });
});
