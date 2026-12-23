import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { greet, runCli } from './greet.ts';

describe('my-app', () => {
  test.each([
    ['Bun', 'Hello via Bun!'],
    ['Bun 1.5', 'Hello via Bun 1.5!'],
  ])('greet(%s) returns %s', (name, expected) => {
    expect(greet(name)).toBe(expected);
  });

  test('greet uses default parameter and runCli prints greeting', () => {
    expect(greet()).toBe('Hello via Bun!');
    const lines: string[] = [];
    expect(runCli(['Native'], (line) => lines.push(line))).toBe(0);
    expect(lines).toEqual(['Hello via Native!']);
  });

  test('CLI entrypoint executes cleanly', () => {
    const entry = resolve(import.meta.dir, './index.ts');
    const proc = Bun.spawnSync([process.execPath, entry], {
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString().trim()).toBe('Hello via Bun!');
  });
});
