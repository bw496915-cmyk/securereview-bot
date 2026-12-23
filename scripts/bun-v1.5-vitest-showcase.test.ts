import { describe, expect, test } from 'bun:test';

import { runVitestShowcase } from './bun-v1.5-vitest-showcase.ts';

describe('Bun 1.5 Vitest compatibility showcase', () => {
  test('runs a Vitest-importing test with vi.fn and hoisted vi.mock under bun test', async () => {
    const r = await runVitestShowcase();
    expect(r.exitCode).toBe(0);
    expect(r.passed).toBe(true);
    expect(r.output).toContain('2 pass');
    expect(r.output).toContain('0 fail');
  });
});
