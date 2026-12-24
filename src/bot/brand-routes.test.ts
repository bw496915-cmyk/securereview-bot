import { describe, expect, test } from 'bun:test';

import { parseDomainBadgePath, parseReportPath } from '../core/route-contracts.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import {
  brandImageResponse,
  parseBrandFormat,
  resolveBrandFormat,
  resolveBrandRequestFormat,
} from './brand-routes.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

async function makeHandler() {
  const store = await loadTestStore();
  return createMiniAppFetchHandler({
    allowUnauthenticated: true,
    getStore: () => store,
    getWatchlist: () => [],
    addWatch: (id) => Promise.resolve([id]),
    removeWatch: () => Promise.resolve([]),
    runAuditAndReload: () => Promise.resolve(),
  });
}

describe('brand badge routing contract', () => {
  test('table-driven 400 vs 404 ordering for malformed vs unknown domains', async () => {
    const handler = await makeHandler();
    const cases: Array<[path: string, status: number]> = [
      ['/brand/domains/bad.ext', 400],
      ['/brand/domains/example.com.exe', 400],
      ['/brand/domains/gslive.svg', 400],
      ['/brand/domains/example.com.', 400],
      ['/brand/domains/.example.com.png', 400],
      ['/brand/domains/%2e%2e%2fsecret.png', 400],
      ['/brand/domains/%2E%2E%2Fsecret.png', 400],
      ['/brand/domains/%252e%252e%252fsecret.png', 400],
      ['/brand/domains/..%5Csecret.png', 400],
      ['/brand/domains/gslive?format=not-a-format', 400],
      ['/brand/domains/gslive?format=', 400],
      ['/brand/domains/gslive.png?format=not-a-format', 400],
      ['/brand/domains/nonexistent.com.png', 404],
      ['/brand/domains/example.com.png', 404],
      ['/brand/domains/example.co.uk.webp', 404],
      ['/brand/domains/sub.example.com.jpg', 404],
      ['/brand/domains/example.com', 404],
      ['/brand/domains/foo.png', 404],
      ['/brand/domains/gslive', 200],
      ['/brand/domains/gslive.PNG', 200],
      ['/brand/domains/gslive.png', 200],
      ['/brand/domains/gslive?format=webp', 200],
      ['/brand/domains/ppm.webp', 200],
      ['/brand/domains/f402.png', 200],
    ];
    for (const [path, expected] of cases) {
      const res = await handler(new Request('http://localhost' + path));
      expect({ path, status: res.status }).toEqual({ path, status: expected });
    }
  });

  test('path extension wins over a valid query format; invalid explicit query format fails fast', async () => {
    const handler = await makeHandler();
    const get = (path: string) => handler(new Request('http://localhost' + path));

    const defaultBare = await get('/brand/domains/gslive');
    expect(defaultBare.status).toBe(200);
    expect(defaultBare.headers.get('content-type')).toBe('image/png');

    const pathExtWins = await get('/brand/domains/gslive.png?format=webp');
    expect(pathExtWins.status).toBe(200);
    expect(pathExtWins.headers.get('content-type')).toBe('image/png');

    const queryOnly = await get('/brand/domains/gslive?format=webp');
    expect(queryOnly.status).toBe(200);
    expect(queryOnly.headers.get('content-type')).toBe('image/webp');

    const queryJpeg = await get('/brand/domains/gslive?format=jpg');
    expect(queryJpeg.status).toBe(200);
    expect(queryJpeg.headers.get('content-type')).toBe('image/jpeg');

    const invalidBare = await get('/brand/domains/gslive?format=not-a-format');
    expect(invalidBare.status).toBe(400);

    const invalidEmpty = await get('/brand/domains/gslive?format=');
    expect(invalidEmpty.status).toBe(400);

    const invalidWithExt = await get('/brand/domains/gslive.png?format=not-a-format');
    expect(invalidWithExt.status).toBe(400);

    // Path alias is authoritative; a query domain parameter must not override it.
    const pathAlias = await get('/brand/domains/ppm?format=webp&domain=gslive');
    const canonical = await get('/brand/domains/gsbuilder.webp');
    expect(pathAlias.status).toBe(200);
    expect(pathAlias.headers.get('content-type')).toBe('image/webp');
    expect(pathAlias.headers.get('etag')).toBe(canonical.headers.get('etag'));

    const gsliveQueryDomain = await get('/brand/domains/gslive?format=webp&domain=ppm');
    const gsliveCanonical = await get('/brand/domains/gslive.webp');
    expect(gsliveQueryDomain.headers.get('etag')).toBe(gsliveCanonical.headers.get('etag'));
  });

  test('uppercase extensions resolve to the same format and stable ETag', async () => {
    const handler = await makeHandler();
    const get = (path: string) => handler(new Request('http://localhost' + path));
    const upper = await get('/brand/domains/gslive.PNG');
    const lower = await get('/brand/domains/gslive.png');
    expect(upper.status).toBe(200);
    expect(upper.headers.get('content-type')).toBe('image/png');
    expect(upper.headers.get('etag')).toBe(lower.headers.get('etag'));
  });

  test('HEAD mirrors GET headers, suppresses the body, and reuses the rendered cache', async () => {
    const handler = await makeHandler();
    const url = 'http://localhost/brand/domains/gslive.png?size=96';

    const getRes = await handler(new Request(url));
    expect(getRes.status).toBe(200);
    const getBytes = new Uint8Array(await getRes.arrayBuffer());
    expect(getBytes.byteLength).toBeGreaterThan(200);

    const headRes = await handler(new Request(url, { method: 'HEAD' }));
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe(getRes.headers.get('content-type'));
    expect(headRes.headers.get('content-length')).toBe(getRes.headers.get('content-length'));
    expect(headRes.headers.get('etag')).toBe(getRes.headers.get('etag'));
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    // Cold HEAD still derives the same validators; a subsequent GET gets identical bytes.
    const coldUrl = 'http://localhost/brand/domains/fantasy402.png?size=64';
    const coldHead = await handler(new Request(coldUrl, { method: 'HEAD' }));
    expect(coldHead.status).toBe(200);
    expect(Number(coldHead.headers.get('content-length'))).toBeGreaterThan(200);
    expect((await coldHead.arrayBuffer()).byteLength).toBe(0);
    const followUp = await handler(new Request(coldUrl));
    expect(followUp.headers.get('etag')).toBe(coldHead.headers.get('etag'));
    expect((await followUp.arrayBuffer()).byteLength).toBe(
      Number(coldHead.headers.get('content-length')),
    );
  });
});

// Literal URL fixtures — deliberately hardcoded, never derived from ROUTE_PATTERNS.
// If a URLPattern definition regresses while remaining internally consistent,
// these independent expectations still fail.
const LITERAL_DOMAIN_DRIFT_FIXTURES = [
  {
    path: '/brand/domains/gslive.png',
    parsed: { domain: 'gslive', ext: 'png' },
    status: 200,
    contentType: 'image/png',
  },
  {
    path: '/brand/domains/gslive.PNG',
    parsed: { domain: 'gslive', ext: 'png' },
    status: 200,
    contentType: 'image/png',
  },
  {
    path: '/brand/domains/gslive',
    parsed: { domain: 'gslive', ext: null },
    status: 200,
    contentType: 'image/png',
  },
  {
    path: '/brand/domains/gslive?format=webp',
    parsed: { domain: 'gslive', ext: null },
    status: 200,
    contentType: 'image/webp',
  },
  {
    path: '/brand/domains/gslive?format=not-a-format',
    parsed: { domain: 'gslive', ext: null },
    status: 400,
  },
  {
    path: '/brand/domains/gslive.png?format=not-a-format',
    parsed: { domain: 'gslive', ext: 'png' },
    status: 400,
  },
  {
    path: '/brand/domains/example.co.uk.webp',
    parsed: { domain: 'example.co.uk', ext: 'webp' },
    status: 404,
  },
  {
    path: '/brand/domains/bad.ext',
    parsed: null,
    status: 400,
  },
  {
    path: '/brand/domains/.example.com.png',
    parsed: null,
    status: 400,
  },
  {
    path: '/brand/domains/foo.png',
    parsed: { domain: 'foo', ext: 'png' },
    status: 404,
  },
  {
    path: '/brand/domains/%2e%2e%2fsecret.png',
    parsed: null,
    status: 400,
  },
  {
    path: '/brand/domains/%252e%252e%252fsecret.png',
    parsed: null,
    status: 400,
  },
  {
    path: '/brand/domains/..%5Csecret.png',
    parsed: null,
    status: 400,
  },
  {
    path: '/brand/domains/example.com',
    parsed: { domain: 'example.com', ext: null },
    status: 404,
  },
] as const;

const LITERAL_REPORT_DRIFT_FIXTURES = [
  {
    path: '/reports/gsbuilder-dossiers/index.html',
    parsed: { slug: 'gsbuilder-dossiers', rest: 'index.html' },
  },
  {
    path: '/reports/fantasy402/ABC.html?api_key=x',
    parsed: { slug: 'fantasy402', rest: 'ABC.html' },
  },
  {
    path: '/reports/gsbuilder-dossiers/%2e%2e%2fsecret',
    parsed: null,
  },
  {
    path: '/reports/gsbuilder-dossiers/sub/../secret',
    parsed: null,
  },
] as const;

describe('literal URL fixture drift guard', () => {
  test('domain badge literals map to hardcoded parse + HTTP outcomes', async () => {
    const handler = await makeHandler();
    for (const fixture of LITERAL_DOMAIN_DRIFT_FIXTURES) {
      expect({ path: fixture.path, parsed: parseDomainBadgePath(fixture.path) }).toEqual({
        path: fixture.path,
        parsed: fixture.parsed,
      });
      const res = await handler(new Request('http://localhost' + fixture.path));
      expect({ path: fixture.path, status: res.status }).toEqual({
        path: fixture.path,
        status: fixture.status,
      });
      if ('contentType' in fixture) {
        expect({ path: fixture.path, type: res.headers.get('content-type') }).toEqual({
          path: fixture.path,
          type: fixture.contentType,
        });
      }
    }
  });

  test('report asset literals map to hardcoded parse outcomes', () => {
    for (const fixture of LITERAL_REPORT_DRIFT_FIXTURES) {
      expect({ path: fixture.path, parsed: parseReportPath(fixture.path) }).toEqual({
        path: fixture.path,
        parsed: fixture.parsed,
      });
    }
  });
});

describe('brand route helper seam', () => {
  test('format parsing is strict and path-extension precedence is preserved', () => {
    expect(parseBrandFormat('PNG')).toBe('png');
    expect(parseBrandFormat('jpg')).toBe('jpeg');
    expect(parseBrandFormat('jpeg')).toBe('jpeg');
    expect(parseBrandFormat('webp')).toBe('webp');
    expect(parseBrandFormat('svg')).toBeNull();
    expect(resolveBrandFormat('png', 'webp')).toBe('png');
    expect(resolveBrandFormat('', 'webp')).toBe('webp');
    expect(resolveBrandFormat('', null)).toBe('png');
    expect(resolveBrandFormat('', 'bogus')).toBeNull();
    expect(resolveBrandFormat('png', 'bogus')).toBeNull();
    expect(
      resolveBrandRequestFormat(new URL('http://localhost/brand/domains/gslive?format=webp'), ''),
    ).toBe('webp');
    expect(
      resolveBrandRequestFormat(new URL('http://localhost/brand/domains/gslive?format='), ''),
    ).toBeNull();
  });

  test('brandImageResponse preserves GET/HEAD/304 semantics', async () => {
    const image = {
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'image/png',
      etag: '"brand-test"',
    };
    const getRes = brandImageResponse(
      new Request('http://localhost/brand/domains/gslive.png'),
      image,
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toBe('image/png');
    expect(getRes.headers.get('content-length')).toBe('3');
    expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(image.bytes);

    const headRes = brandImageResponse(
      new Request('http://localhost/brand/domains/gslive.png', { method: 'HEAD' }),
      image,
    );
    expect(headRes.status).toBe(200);
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const notMod = brandImageResponse(
      new Request('http://localhost/brand/domains/gslive.png', {
        headers: { 'if-none-match': image.etag },
      }),
      image,
    );
    expect(notMod.status).toBe(304);
  });
});
