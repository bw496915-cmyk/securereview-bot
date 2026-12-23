import { describe, expect, test } from 'bun:test';

import { runRoutingShowcase } from './bun-v1.5-routing-showcase.ts';

describe('Bun v1.5 Bun.serve routing showcase', () => {
  test('covers async/Promise handlers, precedence, decoded params, static/file and directory routes', async () => {
    const r = await runRoutingShowcase();
    expect(r.asyncRoute).toEqual({ ok: true });
    expect(r.promiseRoute).toEqual({ p: true });
    expect(r.precedence).toEqual({
      exact: 'me',
      param: 'Ada Lovelace',
      wildcard: 'wild',
      fallbackStatus: 404,
    });
    expect(r.params).toEqual({
      space: 'Ada Lovelace',
      unicode: '✓',
      invalidPercent: '%ZZ',
    });
    expect(r.staticResponse.etag).toBeTruthy();
    expect(r.staticResponse.notModified).toBe(304);
    expect(r.bufferedFile.etag).toBeTruthy();
    expect(r.bufferedFile.notModified).toBe(304);
    expect(r.bufferedFile.byteLength).toBe(8);
    expect(r.fileRoute).toMatchObject({
      rangeStatus: 206,
      contentRange: 'bytes 2-5/8',
      rangeLength: 4,
    });
    expect(r.directoryRoute).toMatchObject({
      fileStatus: 200,
      fileText: 'hello static',
      indexText: 'sub index',
      redirectStatus: 301,
      redirectLocation: '/static/sub/',
      rangeStatus: 206,
      rangeContentRange: 'bytes 0-4/12',
      nonCanonicalStatus: 404,
    });
    expect(r.redirect).toEqual({ status: 302, location: 'https://bun.com/blog' });
  });
});
