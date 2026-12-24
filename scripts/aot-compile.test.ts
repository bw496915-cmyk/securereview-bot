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
      expect(files).toContain('good-bin');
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
});
