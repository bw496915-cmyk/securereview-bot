import { describe, expect, test } from 'bun:test';

import { runUrlPatternShowcase } from './bun-v1.5-urlpattern-showcase.ts';

describe('Bun URLPattern showcase', () => {
  test('tests, execs and extracts named groups without leaking RegExp state', () => {
    const r = runUrlPatternShowcase();
    expect(r.matched).toBe(true);
    expect(r.nonMatch).toBe(false);
    expect(r.groups).toEqual({ id: '42', postId: '123' });
    expect(r.stringPatternGroups).toEqual({ id: '42', postId: '123' });
    expect(r.pathnameInput).toBe('/api/users/42/posts/123');
    expect(r.execInput).toBe('https://example.com/api/users/42/posts/123');
    expect(r.regexStateClean).toBe(true);
    expect(r.benchmark.iterations).toBe(20_000);
    expect(r.benchmark.testMs).toBeGreaterThanOrEqual(0);
    expect(r.benchmark.execMs).toBeGreaterThanOrEqual(0);
  });
});
