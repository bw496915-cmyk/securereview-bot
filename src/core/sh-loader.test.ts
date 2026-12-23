import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('Bun Shell .sh file loader', () => {
  test('bun run ./script.sh executes Bun Shell built-ins and external commands cross-platform', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun-sh-loader-'));
    dirs.push(dir);
    await writeFile(
      join(dir, 'probe.sh'),
      [
        'echo "hello from bun shell"',
        'echo "cwd=$(pwd)"',
        'FOO=bar bun -e \'console.log("env=" + process.env.FOO)\'',
      ].join('\n'),
    );
    const proc = Bun.spawnSync([process.execPath, 'run', './probe.sh'], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    expect(proc.exitCode).toBe(0);
    const stdout = new TextDecoder().decode(proc.stdout);
    expect(stdout).toContain('hello from bun shell');
    expect(stdout).toContain('cwd=' + dir);
    expect(stdout).toContain('env=bar');
  });

  test('tracked audit-artifact verification script runs through the sh loader', () => {
    const proc = Bun.spawnSync([process.execPath, 'scripts/verify-audit-artifacts.sh'], {
      cwd: process.cwd(),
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
