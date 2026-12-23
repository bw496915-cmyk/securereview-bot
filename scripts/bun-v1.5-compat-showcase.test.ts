import { describe, expect, test } from 'bun:test';

import { runCompatShowcase } from './bun-v1.5-compat-showcase.ts';

describe('Bun 1.5 breaking-change compatibility showcase', () => {
  test('verifies shell exports, fd writes, concatenated gzip, cookies, archive zip, proxies, streams and routes', async () => {
    const r = await runCompatShowcase();
    expect(r.shellExport).toBe('second');
    expect(r.fdAfterEmptyWrite).toBe('hello');
    expect(r.gunzipConcatenated).toBe('hello world');
    expect(r.cookieSerialized).toContain('a=b%20c');
    expect(r.cookieSerialized).not.toContain('%2520');
    expect(r.archiveWriteIsZip).toBe(true);
    expect(r.proxyContentEncoding).toBeNull();
    expect(r.proxyBody).toBe('hello world');
    expect(r.streamContentLength).toBeNull();
    expect(r.streamBody).toBe('part1part2');
    expect(r.midSegmentParams).toEqual({ id: '42' });
    expect(r.unknownMethodStatus).toBe(501);
  });
});
