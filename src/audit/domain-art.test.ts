import { describe, expect, test } from 'bun:test';
import { ansiPaint, renderDomainBadgeImage, rgbChannels } from './domain-art.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import { createMiniAppFetchHandler } from '../bot/webapp.ts';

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
  });
});
