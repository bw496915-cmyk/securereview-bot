import { describe, expect, test } from 'bun:test';

import {
  buildLoopbackOrigin,
  DEFAULT_DEV_SERVER_PORT,
  DEFAULT_MINIAPP_PORT,
  isApiDomainsPath,
  isBrandIconPath,
  isBrandShowcasePath,
  parseDomainBadgePath,
  parseReportPath,
  resolveConfiguredPort,
  resolveGsLiveIngestUrl,
  resolveMiniAppLocalOrigin,
  ROUTE_PATTERNS,
} from './route-contracts.ts';

describe('URLPattern route contracts', () => {
  test('parseDomainBadgePath handles valid extensions, bare aliases, query strings, casing, and full URLs', () => {
    expect(parseDomainBadgePath('/brand/domains/gslive.png')).toEqual({
      domain: 'gslive',
      ext: 'png',
    });
    expect(parseDomainBadgePath('/brand/domains/gslive.webp?size=256')).toEqual({
      domain: 'gslive',
      ext: 'webp',
    });
    expect(parseDomainBadgePath('/brand/domains/fantasy402.jpg#top')).toEqual({
      domain: 'fantasy402',
      ext: 'jpg',
    });
    expect(parseDomainBadgePath('/brand/domains/gsbuilder.jpeg?size=96#badge')).toEqual({
      domain: 'gsbuilder',
      ext: 'jpeg',
    });
    expect(parseDomainBadgePath('/brand/domains/gsLive.PNG')).toEqual({
      domain: 'gsLive',
      ext: 'png',
    });
    expect(parseDomainBadgePath('/brand/domains/ppm')).toEqual({
      domain: 'ppm',
      ext: null,
    });
    expect(parseDomainBadgePath('/brand/domains/f402?format=webp&size=128')).toEqual({
      domain: 'f402',
      ext: null,
    });
    expect(parseDomainBadgePath('http://127.0.0.1:8787/brand/domains/gslive.webp')).toEqual({
      domain: 'gslive',
      ext: 'webp',
    });
    expect(parseDomainBadgePath('https://example.com/brand/domains/ppm?size=64')).toEqual({
      domain: 'ppm',
      ext: null,
    });
  });

  test('parseDomainBadgePath rejects invalid extensions, traversal, and unrelated paths', () => {
    expect(parseDomainBadgePath('/brand/domains/gslive.svg')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/gslive.ico')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/gslive.gif')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/../secret')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/a/b.png')).toBeNull();
    expect(parseDomainBadgePath('/api/domains')).toBeNull();
  });

  test('parseReportPath parses report asset slugs, nested rest paths, and full URLs', () => {
    expect(parseReportPath('/reports/gsbuilder-dossiers/index.html')).toEqual({
      slug: 'gsbuilder-dossiers',
      rest: 'index.html',
    });
    expect(parseReportPath('/reports/dossiers/PLAYER_1.html?v=2#overview')).toEqual({
      slug: 'dossiers',
      rest: 'PLAYER_1.html',
    });
    expect(
      parseReportPath('http://127.0.0.1:8787/reports/gsbuilder-dossiers/sub/file.html'),
    ).toEqual({
      slug: 'gsbuilder-dossiers',
      rest: 'sub/file.html',
    });
    expect(parseReportPath('/reports/')).toBeNull();
    expect(parseReportPath('/brand/domains/gslive.png')).toBeNull();
  });

  test('isApiDomainsPath, isBrandIconPath, and brandShowcase pattern match accurately', () => {
    expect(isApiDomainsPath('/api/domains')).toBe(true);
    expect(isApiDomainsPath('/api/domains?format=full')).toBe(true);
    expect(isApiDomainsPath('http://127.0.0.1:8787/api/domains#hash')).toBe(true);
    expect(isApiDomainsPath('/api/domains/extra')).toBe(false);

    expect(isBrandIconPath('/brand/icon.png')).toBe(true);
    expect(isBrandIconPath('/brand/icon.webp?size=512')).toBe(true);
    expect(isBrandIconPath('/brand/icon.jpg')).toBe(true);
    expect(isBrandIconPath('/brand/icon.jpeg')).toBe(true);
    expect(isBrandIconPath('/brand/icon.ico')).toBe(true);
    expect(isBrandIconPath('/brand/icon.PNG')).toBe(true);
    expect(isBrandIconPath('/brand/icon.svg')).toBe(false);
    expect(isBrandIconPath('/brand/icon')).toBe(false);

    expect(isBrandShowcasePath('/brand/showcase')).toBe(true);
    expect(isBrandShowcasePath('/brand/showcase?v=1')).toBe(true);
    expect(isBrandShowcasePath('HTTPS://127.0.0.1:8787/brand/showcase?x=1')).toBe(true);
    expect(isBrandShowcasePath('/brand/other')).toBe(false);
    expect(ROUTE_PATTERNS.brandShowcase.test({ pathname: '/brand/showcase' })).toBe(true);
    expect(ROUTE_PATTERNS.brandShowcase.test({ pathname: '/brand/other' })).toBe(false);
  });

  test('centralized port and loopback origin helpers resolve defaults, TLS, and ingest URL', () => {
    expect(DEFAULT_MINIAPP_PORT).toBe(8787);
    expect(DEFAULT_DEV_SERVER_PORT).toBe(8788);
    expect(resolveConfiguredPort(undefined, DEFAULT_MINIAPP_PORT)).toBe(8787);
    expect(resolveConfiguredPort('', DEFAULT_DEV_SERVER_PORT)).toBe(8788);
    expect(resolveConfiguredPort('9001', DEFAULT_MINIAPP_PORT)).toBe(9001);
    expect(resolveConfiguredPort(0, DEFAULT_MINIAPP_PORT)).toBe(8787);
    expect(resolveConfiguredPort('not-a-port', DEFAULT_MINIAPP_PORT)).toBe(8787);
    expect(resolveConfiguredPort(99999, DEFAULT_DEV_SERVER_PORT)).toBe(8788);

    expect(buildLoopbackOrigin(8787)).toBe('http://127.0.0.1:8787');
    expect(buildLoopbackOrigin(8443, { protocol: 'https', host: '::1' })).toBe(
      'https://[::1]:8443',
    );
    expect(resolveMiniAppLocalOrigin({})).toBe('http://127.0.0.1:8787');
    expect(
      resolveMiniAppLocalOrigin({
        MINIAPP_PORT: '9443',
        MINIAPP_TLS_CERT: 'c.pem',
        MINIAPP_TLS_KEY: 'k.pem',
      }),
    ).toBe('https://127.0.0.1:9443');

    expect(resolveGsLiveIngestUrl({})).toBe('http://127.0.0.1:8787/api/ingest/gslive-bundle');
    expect(resolveGsLiveIngestUrl({ MINIAPP_PORT: '9123' })).toBe(
      'http://127.0.0.1:9123/api/ingest/gslive-bundle',
    );
    expect(
      resolveGsLiveIngestUrl({ MINIAPP_PUBLIC_URL: 'https://audit.example.com/miniapp' }),
    ).toBe('https://audit.example.com/api/ingest/gslive-bundle');
    expect(resolveGsLiveIngestUrl({ MINIAPP_PUBLIC_URL: 'not-a-url' })).toBe(
      'http://127.0.0.1:8787/api/ingest/gslive-bundle',
    );
  });
});

describe('route contract hardening', () => {
  test('multi-dot domains split at the final extension only', () => {
    expect(parseDomainBadgePath('/brand/domains/example.com.png')).toEqual({
      domain: 'example.com',
      ext: 'png',
    });
    expect(parseDomainBadgePath('/brand/domains/example.co.uk.webp')).toEqual({
      domain: 'example.co.uk',
      ext: 'webp',
    });
    expect(parseDomainBadgePath('/brand/domains/sub.example.com.jpg')).toEqual({
      domain: 'sub.example.com',
      ext: 'jpg',
    });
    expect(parseDomainBadgePath('/brand/domains/example.com')).toEqual({
      domain: 'example.com',
      ext: null,
    });
    expect(parseDomainBadgePath('/brand/domains/sub.example.co.uk')).toEqual({
      domain: 'sub.example.co.uk',
      ext: null,
    });
    expect(parseDomainBadgePath('/brand/domains/example.com.jpeg?size=256#x')).toEqual({
      domain: 'example.com',
      ext: 'jpeg',
    });
    expect(
      ROUTE_PATTERNS.domainBadgeFile.test({ pathname: '/brand/domains/example.co.uk.webp' }),
    ).toBe(true);
  });

  test('trailing dot, leading dot, invalid badge extensions, and executable suffixes are rejected', () => {
    expect(parseDomainBadgePath('/brand/domains/example.com.')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/.example.com.png')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/bad.ext')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/example.com.exe')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/example.com.svg')).toBeNull();
    expect(parseDomainBadgePath('/brand/domains/example.com.ico')).toBeNull();
  });

  test('encoded traversal and backslash variants are rejected before lookup', () => {
    const unsafe = [
      '/brand/domains/%2e%2e%2fsecret.png',
      '/brand/domains/%2E%2E%2Fsecret.png',
      '/brand/domains/%252e%252e%252fsecret.png',
      '/brand/domains/..%5Csecret.png',
      '/brand/domains/..\\secret.png',
      'http://127.0.0.1:8787/brand/domains/%2e%2e%2fsecret.png',
    ];
    for (const input of unsafe) {
      expect(parseDomainBadgePath(input)).toBeNull();
    }

    expect(parseReportPath('/reports/gsbuilder-dossiers/%2e%2e%2fsecret')).toBeNull();
    expect(parseReportPath('/reports/gsbuilder-dossiers/%2E%2E%2Fsecret')).toBeNull();
    expect(parseReportPath('/reports/gsbuilder-dossiers/%252e%252e%252fsecret')).toBeNull();
    expect(parseReportPath('/reports/gsbuilder-dossiers/..%5Csecret')).toBeNull();
    expect(parseReportPath('/reports/gsbuilder-dossiers/..\\secret')).toBeNull();
    expect(parseReportPath('/reports/gsbuilder-dossiers/sub/../secret')).toBeNull();
  });
});
