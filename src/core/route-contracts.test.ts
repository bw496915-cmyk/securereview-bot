import { describe, expect, test } from 'bun:test';

import {
  isApiDomainsPath,
  isBrandIconPath,
  isBrandShowcasePath,
  parseDomainBadgePath,
  parseReportPath,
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
    expect(isBrandShowcasePath('/brand/other')).toBe(false);
    expect(ROUTE_PATTERNS.brandShowcase.test({ pathname: '/brand/showcase' })).toBe(true);
    expect(ROUTE_PATTERNS.brandShowcase.test({ pathname: '/brand/other' })).toBe(false);
  });
});
