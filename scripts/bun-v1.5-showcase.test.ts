import { describe, expect, test } from 'bun:test';

import { runShowcase } from './bun-v1.5-showcase.ts';

describe('Bun v1.5 feature showcase', () => {
  test('exercises all seven release-note APIs with real outputs', async () => {
    const result = await runShowcase();
    expect(result.allKeyed).toEqual({
      user: { id: 1, name: 'Ada' },
      roles: ['admin', 'reviewer'],
    });
    expect(Object.getPrototypeOf(result.allKeyed)).toBeNull();
    expect(result.allSettledKeyed).toEqual({ ok: 'fulfilled', err: 'rejected' });
    expect(result.patchedText).toBe('a\nc\n');
    expect(result.words).toBe('the -quick+slow fox');
    expect(result.zipBytes).toBeGreaterThan(100);
    expect(result.extractedText).toBe('Hello from Bun 1.5 zip!');
    expect(result.traceId).toBe('bun-1.5-trace');
    expect(result.tracePath).toBe('/health');
    expect(result.routes).toEqual({
      staticHealth: 'OK',
      precedence: 'me',
      param: 'Ada Lovelace',
      wildcard: 'a/b.txt',
      fallbackStatus: 404,
    });
    expect(result.sqlAnswer).toBe(42);
    expect(result.extglobMatchesIndex).toBe(true);
    expect(result.extglobSkipsTest).toBe(false);
    expect(result.rangeMatches2).toBe(true);
    expect(result.rangeSkips4).toBe(false);
    expect(result.structuredCloneNsPerOp).toBeGreaterThan(0);
    expect(result.structuredCloneNsPerOp).toBeLessThan(100_000);
  });
});
