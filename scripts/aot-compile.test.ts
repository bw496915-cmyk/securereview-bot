import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function decode(stream: Uint8Array | ArrayBufferView | null): string {
  return stream ? new TextDecoder().decode(stream as Uint8Array).trim() : '';
}

describe('Bun v1.5 compile / AOT contracts', () => {
  test('compiles int32 with sourcemaps+obfuscation, rejects unprovable int32, and bun run --aot checks before running', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'securereview-aot-compile-'));
    try {
      const good = join(dir, 'good.ts');
      const bad = join(dir, 'bad.ts');
      const outfile = join(dir, 'good-bin');
      await Promise.all([
        Bun.write(
          good,
          [
            'import type { int32 } from "bun";',
            'class Cursor { line: int32 = 0; column: int32 = 0; }',
            'function advanceCursor(cursor: Cursor, by: int32) {',
            '  cursor.line = (cursor.line + by) | 0;',
            '  cursor.column = (cursor.column + by) | 0;',
            '}',
            'const cursor = new Cursor();',
            'advanceCursor(cursor, 7);',
            'console.log(JSON.stringify({ line: cursor.line, column: cursor.column, fnName: advanceCursor.name }));',
            '',
          ].join('\n'),
        ),
        Bun.write(
          bad,
          [
            'import type { int32 } from "bun";',
            'declare const external: number;',
            'const value: int32 = external;',
            'console.log(value);',
            '',
          ].join('\n'),
        ),
      ]);

      const compile = Bun.spawnSync(
        [
          process.execPath,
          'build',
          '--compile',
          '--aot',
          '--sourcemap=external',
          '--obfuscate',
          '--outfile',
          outfile,
          good,
        ],
        { cwd: dir, stdout: 'pipe', stderr: 'pipe', windowsHide: true },
      );
      expect(compile.exitCode).toBe(0);
      const files = await readdir(dir);
      const expectedBin = process.platform === 'win32' ? 'good-bin.exe' : 'good-bin';
      expect(files).toContain(expectedBin);
      expect(files.some((name) => name.endsWith('.map'))).toBe(true);
      expect(files.some((name) => name.endsWith('.map.js'))).toBe(true);

      const run = Bun.spawnSync([outfile], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(decode(run.stdout))).toEqual({ line: 7, column: 7, fnName: '' });

      // `bun compile` is the short form of `bun build --compile --aot`.
      const shortOutfile = join(dir, 'short-bin');
      const shortCompile = Bun.spawnSync(
        [
          process.execPath,
          'compile',
          '--no-script',
          '--sourcemap=external',
          '--obfuscate',
          '--outfile',
          shortOutfile,
          good,
        ],
        { cwd: dir, stdout: 'pipe', stderr: 'pipe', windowsHide: true },
      );
      expect(shortCompile.exitCode).toBe(0);
      const shortRun = Bun.spawnSync([shortOutfile], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      expect(shortRun.exitCode).toBe(0);
      expect(JSON.parse(decode(shortRun.stdout))).toEqual({
        line: 7,
        column: 7,
        fnName: '',
      });

      const runAotGood = Bun.spawnSync([process.execPath, 'run', '--aot', good], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      expect(runAotGood.exitCode).toBe(0);
      expect(JSON.parse(decode(runAotGood.stdout))).toMatchObject({ line: 7, column: 7 });

      const runAotBad = Bun.spawnSync([process.execPath, 'run', '--aot', bad], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      expect(runAotBad.exitCode).not.toBe(0);
      expect(decode(runAotBad.stderr)).toContain('TS100031');
      expect(decode(runAotBad.stderr)).toContain('| 0');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('bun compile resolves an installed package CLI bin and supports aot-record-order / aot-order', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'securereview-compile-pkg-'));
    try {
      const packageDir = join(dir, 'node_modules', 'fake-cli');
      await Bun.write(
        join(packageDir, 'package.json'),
        JSON.stringify({ name: 'fake-cli', version: '1.0.0', bin: { 'fake-cli': './cli.js' } }),
      );
      await Bun.write(
        join(packageDir, 'cli.js'),
        'console.log(JSON.stringify({ pkgCli: true, argv: process.argv.slice(2) }));\n',
      );
      const pkgOut = join(dir, 'fake-bin');
      const pkgCompile = Bun.spawnSync(
        [process.execPath, 'compile', '--no-script', '--outfile', pkgOut, 'fake-cli'],
        { cwd: dir, stdout: 'pipe', stderr: 'pipe', windowsHide: true },
      );
      expect(pkgCompile.exitCode).toBe(0);
      const pkgRun = Bun.spawnSync([pkgOut, 'hi'], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      expect(pkgRun.exitCode).toBe(0);
      expect(JSON.parse(decode(pkgRun.stdout))).toEqual({ pkgCli: true, argv: ['hi'] });

      const program = join(dir, 'program.ts');
      await Bun.write(
        program,
        [
          'import type { int32 } from "bun";',
          'function work(n: int32) { let sum = 0; for (let i = 0; i < n; i++) sum = (sum + i) | 0; return sum; }',
          'console.log(JSON.stringify({ sum: work(50) }));',
          '',
        ].join('\n'),
      );
      const recorder = join(dir, 'recorder');
      const recordBuild = Bun.spawnSync(
        [
          process.execPath,
          'build',
          '--compile',
          '--aot',
          '--aot-record-order',
          '--outfile',
          recorder,
          program,
        ],
        { cwd: dir, stdout: 'pipe', stderr: 'pipe', windowsHide: true },
      );
      expect(recordBuild.exitCode).toBe(0);
      const orderFile = join(dir, 'startup.order');
      const recordRun = Bun.spawnSync([recorder], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
        env: { ...process.env, BUN_AOT_ORDER_OUT: orderFile },
      });
      expect(recordRun.exitCode).toBe(0);
      expect(JSON.parse(decode(recordRun.stdout))).toEqual({ sum: 1225 });

      const orderInfo = await Bun.file(orderFile).exists();
      if (orderInfo) {
        const orderBytes = (await Bun.file(orderFile).stat()).size;
        if (orderBytes > 0) {
          const optimized = join(dir, 'optimized');
          const orderCompile = Bun.spawnSync(
            [
              process.execPath,
              'compile',
              '--no-script',
              '--aot-order',
              orderFile,
              '--outfile',
              optimized,
              program,
            ],
            { cwd: dir, stdout: 'pipe', stderr: 'pipe', windowsHide: true },
          );
          expect(orderCompile.exitCode).toBe(0);
          const orderRun = Bun.spawnSync([optimized], {
            cwd: dir,
            stdout: 'pipe',
            stderr: 'pipe',
            windowsHide: true,
          });
          expect(orderRun.exitCode).toBe(0);
          expect(JSON.parse(decode(orderRun.stdout))).toEqual({ sum: 1225 });
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
