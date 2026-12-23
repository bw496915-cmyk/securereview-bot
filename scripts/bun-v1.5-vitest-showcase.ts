/**
 * Bun 1.5 Vitest compatibility showcase: imports from 'vitest', vi.fn() and hoisted vi.mock().
 * Run with: bun run showcase:vitest
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface VitestShowcaseResult {
  exitCode: number;
  passed: boolean;
  output: string;
}

export async function runVitestShowcase(): Promise<VitestShowcaseResult> {
  const dir = await mkdtemp(join(tmpdir(), 'bun-v15-vitest-'));
  try {
    await writeFile(
      join(dir, 'math.ts'),
      'export function add(a: number, b: number) { return a + b; }\n',
    );
    await writeFile(
      join(dir, 'compat.test.ts'),
      [
        "import { describe, expect, it, vi } from 'vitest';",
        "import { add } from './math';",
        "vi.mock('./math', () => ({ add: () => 99 }));",
        "describe('vitest compatibility', () => {",
        "  it('supports vi.fn spies', () => {",
        '    const double = vi.fn((n: number) => n * 2);',
        '    expect(double(3)).toBe(6);',
        '    expect(double).toHaveBeenCalledWith(3);',
        '  });',
        "  it('supports hoisted vi.mock', () => {",
        '    expect(add(1, 2)).toBe(99);',
        '  });',
        '});',
      ].join('\n'),
    );
    const proc = Bun.spawnSync([process.execPath, 'test', 'compat.test.ts'], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
      timeout: 30_000,
    });
    const output =
      new TextDecoder().decode(proc.stdout).trim() +
      (proc.stderr.byteLength > 0 ? '\n' + new TextDecoder().decode(proc.stderr).trim() : '');
    const passed = proc.exitCode === 0 && output.includes('2 pass') && output.includes('0 fail');
    return { exitCode: proc.exitCode ?? -1, passed, output };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function printVitestShowcase(result: VitestShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Vitest Compatibility Showcase ===\n');
  console.log(result.output);
}

if (import.meta.main) {
  const result = await runVitestShowcase();
  printVitestShowcase(result);
  if (!result.passed) process.exitCode = 1;
}
