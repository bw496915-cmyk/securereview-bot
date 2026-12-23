import { describe, expect, test } from 'bun:test';

import { runReplShowcase } from './bun-v1.5-repl-showcase.ts';

describe('native bun repl non-interactive mode', () => {
  test('supports -e and -p, bare object literals, and top-level await', () => {
    const r = runReplShowcase();
    expect(r.evalOutput).toBe('2');
    expect(r.objectPrintOutput).toContain('a: 1');
    expect(r.objectPrintOutput).toContain('b: 2');
    expect(r.awaitPrintOutput).toBe('42');
  });
});
