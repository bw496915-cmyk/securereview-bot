import { describe, expect, test } from 'bun:test';

import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import {
  ansiPaint,
  clampBrandImageSize,
  computeAssetEtag,
  matchesIfNoneMatch,
  renderDomainBadgeImage,
  rgbChannels,
} from './domain-art.ts';
import { AUDIT_DOMAIN_BRANDING, isHexColor } from './domains.ts';

describe('Bun native color & Bun.Image domain art', () => {
  test('Bun.color parses CSS channels and produces 24-bit ANSI sequences', () => {
    expect(rgbChannels('#22c55e')).toEqual({ r: 34, g: 197, b: 94 });
    expect(rgbChannels('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30 });
    const painted = ansiPaint('LIVE', '#22c55e');
    expect(painted).toContain('[38;2;34;197;94m');
    expect(painted).toContain('LIVE');
    expect(painted.endsWith('[39m')).toBe(true);
  });

  test('procedural badges encode and round-trip through native Bun.Image in PNG, WebP, and JPEG', async () => {
    for (const format of ['png', 'webp', 'jpeg'] as const) {
      const live = await renderDomainBadgeImage('gslive', { format, size: 128 });
      const f402 = await renderDomainBadgeImage('fantasy402', { format, size: 128 });
      expect(live).not.toBeNull();
      expect(live!.bytes.length).toBeGreaterThan(500);
      const meta = await new Bun.Image(live!.bytes).metadata();
      expect(meta.width).toBe(128);
      expect(meta.height).toBe(128);
      // Distinct domain glyphs/palettes must yield distinct encoded images
      expect(Buffer.from(live!.bytes).equals(Buffer.from(f402!.bytes))).toBe(false);
    }
  });

  test('public /brand/domains endpoints serve cached images, aliases, ETag 304, and 404', async () => {
    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });

    // Public route (no api_key needed)
    const res = await handler(new Request('http://localhost/brand/domains/gslive.png?size=128'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toContain('max-age=');
    const etag = res.headers.get('etag');
    expect(etag).toBeTruthy();
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect((await new Bun.Image(bytes).metadata()).width).toBe(128);

    const notMod = await handler(
      new Request('http://localhost/brand/domains/gslive.png?size=128', {
        headers: { 'if-none-match': etag! },
      }),
    );
    expect(notMod.status).toBe(304);

    const aliasRes = await handler(new Request('http://localhost/brand/domains/ppm.webp'));
    expect(aliasRes.status).toBe(200);
    expect(aliasRes.headers.get('content-type')).toBe('image/webp');

    expect(
      (await handler(new Request('http://localhost/brand/domains/unknown-dom.png'))).status,
    ).toBe(404);

    const html = await (await handler(new Request('http://localhost/'))).text();
    expect(html).toContain('/brand/domains/');

    const sc = await handler(new Request('http://localhost/brand/showcase'));
    expect(sc.status).toBe(200);
    expect(sc.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(sc.headers.get('x-content-type-options')).toBe('nosniff');
    expect(sc.headers.get('cache-control')).toContain('max-age=300');
    expect(sc.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(sc.headers.get('content-security-policy')).toContain('img-src data:');
    const scEtag = sc.headers.get('etag');
    expect(scEtag).toBeTruthy();
    const sc304 = await handler(
      new Request('http://localhost/brand/showcase', {
        headers: { 'if-none-match': scEtag ?? '' },
      }),
    );
    expect(sc304.status).toBe(304);
    expect(await sc.text()).toContain('@securereview_bot');
    expect(
      (await handler(new Request('http://localhost/brand/showcase', { method: 'HEAD' }))).status,
    ).toBe(200);
    expect(
      (await handler(new Request('http://localhost/brand/showcase', { method: 'POST' }))).status,
    ).toBe(405);
  });

  test('enforces strict size clamping, bucket snapping, weak ETag 304, HEAD/405, and unauthenticated bypass with apiKey', async () => {
    expect(clampBrandImageSize(undefined)).toBe(256);
    expect(clampBrandImageSize(Number.NaN)).toBe(256);
    expect(clampBrandImageSize(Number.POSITIVE_INFINITY)).toBe(256);
    expect(clampBrandImageSize(-50)).toBe(32);
    expect(clampBrandImageSize(1)).toBe(32);
    expect(clampBrandImageSize(99999)).toBe(1024);
    expect(clampBrandImageSize(100)).toBe(96);
    expect(clampBrandImageSize(128)).toBe(128);

    expect(matchesIfNoneMatch('"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('W/"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('"other", W/"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('*', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('"other"', '"abc"')).toBe(false);
    expect(matchesIfNoneMatch(null, '"abc"')).toBe(false);

    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      apiKey: 'strict-secret-key',
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });

    // API stays locked down while /brand/* remains public for <img> tags
    expect((await handler(new Request('http://localhost/api/summary'))).status).toBe(401);

    const badSizeRes = await handler(
      new Request('http://localhost/brand/domains/gslive.png?size=notanumber'),
    );
    expect(badSizeRes.status).toBe(200);
    expect(badSizeRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(badSizeRes.headers.get('etag')).not.toContain('NaN');
    expect(
      (await new Bun.Image(new Uint8Array(await badSizeRes.arrayBuffer())).metadata()).width,
    ).toBe(256);

    const emptySizeRes = await handler(
      new Request('http://localhost/brand/domains/gslive.jpg?size='),
    );
    expect(emptySizeRes.status).toBe(200);
    expect(emptySizeRes.headers.get('content-type')).toBe('image/jpeg');
    expect(
      (await new Bun.Image(new Uint8Array(await emptySizeRes.arrayBuffer())).metadata()).width,
    ).toBe(256);

    const hugeSizeRes = await handler(
      new Request('http://localhost/brand/domains/fantasy402.webp?size=99999'),
    );
    expect(hugeSizeRes.status).toBe(200);
    expect(
      (await new Bun.Image(new Uint8Array(await hugeSizeRes.arrayBuffer())).metadata()).width,
    ).toBe(1024);

    const tinySizeRes = await handler(
      new Request('http://localhost/brand/domains/gsbuilder.png?size=-10'),
    );
    expect(tinySizeRes.status).toBe(200);
    expect(
      (await new Bun.Image(new Uint8Array(await tinySizeRes.arrayBuffer())).metadata()).width,
    ).toBe(32);

    // Weak proxy ETag & comma-separated list match -> 304
    const etag = tinySizeRes.headers.get('etag')!;
    const weakNotMod = await handler(
      new Request('http://localhost/brand/domains/gsbuilder.png?size=-10', {
        headers: { 'if-none-match': `"stale", W/${etag}` },
      }),
    );
    expect(weakNotMod.status).toBe(304);

    // HEAD returns headers without body; POST returns 405
    const headRes = await handler(
      new Request('http://localhost/brand/domains/gslive.png?size=96', { method: 'HEAD' }),
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('image/png');
    expect(Number(headRes.headers.get('content-length'))).toBeGreaterThan(200);
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const postRes = await handler(
      new Request('http://localhost/brand/domains/gslive.png', { method: 'POST' }),
    );
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');
  });

  test('LIVE, PREMATCH, and F402 branding tokens maintain distinct valid hex palettes and tags', () => {
    const brands = [
      AUDIT_DOMAIN_BRANDING.gslive,
      AUDIT_DOMAIN_BRANDING.gsbuilder,
      AUDIT_DOMAIN_BRANDING.fantasy402,
    ];
    expect(brands.map((b) => b.shortTag)).toEqual(['LIVE', 'PREMATCH', 'F402']);
    expect(new Set(brands.map((b) => b.accent)).size).toBe(3);
    expect(new Set(brands.map((b) => b.surface)).size).toBe(3);
    expect(new Set(brands.map((b) => b.badgeBg)).size).toBe(3);
    for (const b of brands) {
      expect(isHexColor(b.accent)).toBe(true);
      expect(isHexColor(b.surface)).toBe(true);
      expect(isHexColor(b.badgeBg)).toBe(true);
      expect(isHexColor(b.badgeText)).toBe(true);
      expect(isHexColor(b.textOnAccent)).toBe(true);
      expect(b.cssVars['--domain-accent']).toBe(b.accent);
    }
  });

  test('brand ETags are content-addressed from encoded bytes and revalidate via 304', async () => {
    const a = await renderDomainBadgeImage('gslive', { format: 'png', size: 128 });
    const b = await renderDomainBadgeImage('fantasy402', { format: 'png', size: 128 });
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    const expectedHash = new Bun.CryptoHasher('sha256').update(a!.bytes).digest('hex').slice(0, 16);
    expect(a!.etag).toBe(computeAssetEtag('brand-gslive-png-128', a!.bytes));
    expect(a!.etag).toContain(expectedHash);
    expect(a!.etag).not.toBe(b!.etag);
    expect(a!.etag).not.toContain('-v1');
    expect(computeAssetEtag('x', new Uint8Array([1, 2, 3]))).toBe(
      computeAssetEtag('x', new Uint8Array([1, 2, 3])),
    );
    expect(computeAssetEtag('x', new Uint8Array([1, 2, 3]))).not.toBe(
      computeAssetEtag('x', new Uint8Array([1, 2, 4])),
    );
  });
});
