import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs: string[] = [];
afterAll(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

function bunBuild(args: string[], cwd: string): { exitCode: number; stderr: string } {
  const proc = Bun.spawnSync([process.execPath, 'build', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  });
  return { exitCode: proc.exitCode ?? -1, stderr: new TextDecoder().decode(proc.stderr) };
}

describe('Bun build CLI --root and --public-path', () => {
  test('default root uses common ancestor; --root . preserves pages/ in outdir', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun-cli-root-'));
    dirs.push(dir);
    await mkdir(join(dir, 'pages'), { recursive: true });
    await writeFile(join(dir, 'pages', 'a.ts'), 'console.log("a");');
    await writeFile(join(dir, 'pages', 'b.ts'), 'console.log("b");');

    const defaultRun = bunBuild(['./pages/a.ts', './pages/b.ts', '--outdir', './out-default'], dir);
    expect(defaultRun.exitCode).toBe(0);
    expect((await readdir(join(dir, 'out-default'))).sort()).toEqual(['a.js', 'b.js']);

    const rootRun = bunBuild(
      ['./pages/a.ts', './pages/b.ts', '--outdir', './out-root', '--root', '.'],
      dir,
    );
    expect(rootRun.exitCode).toBe(0);
    expect(await Bun.file(join(dir, 'out-root', 'pages', 'a.js')).exists()).toBe(true);
    expect(await Bun.file(join(dir, 'out-root', 'pages', 'b.js')).exists()).toBe(true);
  });

  test('--public-path prefixes copied asset URLs in the CLI bundle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun-cli-public-'));
    dirs.push(dir);
    await writeFile(join(dir, 'logo.svg'), '<svg/>');
    await writeFile(
      join(dir, 'entry.ts'),
      "import logo from './logo.svg';\nconsole.log(logo);\n",
    );
    const run = bunBuild(
      ['./entry.ts', '--outdir', './out', '--public-path', 'https://cdn.example.com/'],
      dir,
    );
    expect(run.exitCode).toBe(0);
    const outFiles = await readdir(join(dir, 'out'));
    expect(outFiles.some((f) => /^logo-.*\.svg$/.test(f))).toBe(true);
    const js = await readFile(join(dir, 'out', 'entry.js'), 'utf8');
    expect(js).toContain('https://cdn.example.com/logo-');
  });
});
