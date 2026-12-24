import { describe, expect, test } from 'bun:test';
import { inflateSync } from 'node:zlib';

import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import { sha256Hex } from '../core/artifact-provenance.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import {
  ansiPaint,
  type BadgeImageFormat,
  clampBrandImageSize,
  computeAssetEtag,
  matchesIfNoneMatch,
  renderDomainBadgeImage,
  rgbChannels,
} from './domain-art.ts';
import { AUDIT_DOMAIN_BRANDING, type AuditDomainId, isHexColor } from './domains.ts';

const BADGE_PNG_SHA256: Record<AuditDomainId, string> = {
  gslive: 'c41508f1e6ce87c9a244d262e61315667989191e2391084d0a973947a9d039c1',
  gsbuilder: 'cc29968f62c8cffa7e6d8654a08598141256002aa263cb3950eac25cabe58eb1',
  fantasy402: 'd5489a08a1f3c3ad64b34cac2af191bf9703ad33b921a109e4bd63dd056da29c',
};

const FORMAT_TOLERANCE: Record<BadgeImageFormat, number> = {
  png: 0,
  webp: 2,
  jpeg: 3,
};

function decodePngRgb(pngBytes: Uint8Array): {
  width: number;
  height: number;
  px: (x: number, y: number) => [number, number, number];
} {
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat: Uint8Array[] = [];
  while (pos < pngBytes.byteLength) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(
      pngBytes[pos + 4]!,
      pngBytes[pos + 5]!,
      pngBytes[pos + 6]!,
      pngBytes[pos + 7]!,
    );
    const data = pngBytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      colorType = data[9]!;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (bpp === 0) throw new Error(`Unsupported PNG colorType: ${colorType}`);
  const stride = width * bpp;
  const cat = new Uint8Array(idat.reduce((s, c) => s + c.length, 0));
  let o = 0;
  for (const c of idat) {
    cat.set(c, o);
    o += c.length;
  }
  const raw = new Uint8Array(inflateSync(cat));
  const out = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i]!;
      const a = i >= bpp ? out[dst + i - bpp]! : 0;
      const b = y > 0 ? out[dst - stride + i]! : 0;
      const c = y > 0 && i >= bpp ? out[dst - stride + i - bpp]! : 0;
      out[dst + i] =
        f === 0
          ? x
          : f === 1
            ? (x + a) & 255
            : f === 2
              ? (x + b) & 255
              : f === 3
                ? (x + ((a + b) >> 1)) & 255
                : (x + paeth(a, b, c)) & 255;
    }
  }
  return {
    width,
    height,
    px(x: number, y: number) {
      const off = (y * width + x) * bpp;
      return [out[off]!, out[off + 1]!, out[off + 2]!];
    },
  };
}

/** Expected top-left interior pixel rgb at (48,48) for a 256px badge (accent->badgeBg gradient + radial glow). */
function expectedTopLeftAccentRgb(accentHex: string, badgeBgHex: string): [number, number, number] {
  const size = 256;
  const u = (48 + 0.5) / (size / 2) - 1;
  const v = (48 + 0.5) / (size / 2) - 1;
  const gradT = Math.max(0, Math.min(1, u * 0.5 + v * 0.5 + 0.5));
  const a = rgbChannels(accentHex);
  const b = rgbChannels(badgeBgHex);
  let r = a.r + (b.r - a.r) * gradT;
  let g = a.g + (b.g - a.g) * gradT;
  let bl = a.b + (b.b - a.b) * gradT;
  const glow = Math.max(0, 1 - Math.hypot(u + 0.35, v + 0.35) * 0.95) * 0.18;
  r += (255 - r) * glow;
  g += (255 - g) * glow;
  bl += (255 - bl) * glow;
  return [Math.round(r), Math.round(g), Math.round(bl)];
}

const DOMAIN_IDS = Object.keys(AUDIT_DOMAIN_BRANDING) as AuditDomainId[];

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
      allowUnauthenticated: true,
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

  test('serves gzip-cached showcase, manifest, snapshot, and downloadable audit zip', async () => {
    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });

    const gzipHtml = await handler(
      new Request('http://localhost/brand/showcase', {
        headers: { 'accept-encoding': 'gzip' },
      }),
    );
    expect(gzipHtml.status).toBe(200);
    expect(gzipHtml.headers.get('content-encoding')).toBe('gzip');
    expect(gzipHtml.headers.get('vary')).toContain('Accept-Encoding');
    expect(gzipHtml.headers.get('last-modified')).toBeTruthy();
    const htmlEtag = gzipHtml.headers.get('etag')!;
    const htmlLastModified = gzipHtml.headers.get('last-modified')!;
    const decodedHtml = new TextDecoder().decode(
      Bun.gunzipSync(new Uint8Array(await gzipHtml.arrayBuffer())),
    );
    expect(decodedHtml).toContain('Branding Showcase Map');

    const partial = await handler(
      new Request('http://localhost/brand/showcase', {
        headers: { range: 'bytes=0-14', 'if-range': htmlEtag },
      }),
    );
    expect(partial.status).toBe(206);
    expect((await partial.text()).length).toBe(15);
    for (const ifRange of [`W/${htmlEtag}`, '"stale-etag"']) {
      const full = await handler(
        new Request('http://localhost/brand/showcase', {
          headers: { range: 'bytes=0-14', 'if-range': ifRange },
        }),
      );
      expect(full.status).toBe(200);
      expect((await full.text()).length).toBeGreaterThan(15);
    }
    const dateRange = await handler(
      new Request('http://localhost/brand/showcase', {
        headers: { range: 'bytes=0-14', 'if-range': htmlLastModified },
      }),
    );
    expect(dateRange.status).toBe(206);
    const invalidRange = await handler(
      new Request('http://localhost/brand/showcase', {
        headers: { range: 'bytes=999999999-' },
      }),
    );
    expect(invalidRange.status).toBe(416);

    const gzipManifest = await handler(
      new Request('http://localhost/brand/showcase.json', {
        headers: { 'accept-encoding': 'gzip' },
      }),
    );
    expect(gzipManifest.status).toBe(200);
    expect(gzipManifest.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(gzipManifest.headers.get('content-encoding')).toBe('gzip');
    expect(gzipManifest.headers.get('vary')).toContain('Accept-Encoding');
    const manifest = JSON.parse(
      new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await gzipManifest.arrayBuffer()))),
    ) as {
      domains: Array<{ id: string; platform: string | null }>;
      routeContract: { size: { max: number } };
    };
    expect(manifest.domains.map((domain) => domain.id)).toEqual([
      'gslive',
      'gsbuilder',
      'fantasy402',
    ]);
    expect(manifest.domains[0]?.platform).toBe('ganchrow');
    expect(manifest.routeContract.size.max).toBe(1024);

    const snapshot = await handler(new Request('http://localhost/brand/showcase.png'));
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get('content-type')).toBe('image/png');
    expect(snapshot.headers.get('etag')).toBeTruthy();
    const pngBytes = new Uint8Array(await snapshot.arrayBuffer());
    const meta = await new Bun.Image(pngBytes).metadata();
    expect(meta.width).toBe(1500);
    expect(meta.height).toBe(760);

    const zip = await handler(new Request('http://localhost/brand/showcase.zip'));
    expect(zip.status).toBe(200);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    expect(zip.headers.get('content-disposition')).toContain('securebot-branding-audit.zip');
    const zipBytes = new Uint8Array(await zip.arrayBuffer());
    const zipFiles = await new Bun.Archive(zipBytes).files();
    expect([...zipFiles.keys()].sort()).toEqual([
      'branding-manifest.json',
      'branding-showcase.html',
      'branding-snapshot.png',
    ]);
    const zEtag = zip.headers.get('etag');
    expect(zEtag).toMatch(/^"brand-showcase-zip-[0-9a-f]{24}"$/u);
    const z304 = await handler(
      new Request('http://localhost/brand/showcase.zip', {
        headers: { 'if-none-match': zEtag! },
      }),
    );
    expect(z304.status).toBe(304);
    expect(await z304.arrayBuffer()).toHaveProperty('byteLength', 0);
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

  test('PNG badge bytes stable (re-baseline if Bun upgraded)', async () => {
    for (const domain of DOMAIN_IDS) {
      const badge = await renderDomainBadgeImage(domain, { format: 'png', size: 256 });
      expect(badge).not.toBeNull();
      const actual = sha256Hex(badge!.bytes);
      const expected = BADGE_PNG_SHA256[domain];
      if (actual !== expected) {
        throw new Error(
          `PNG badge hash mismatch for "${domain}": got ${actual}, expected ${expected}. ` +
            'If Bun was upgraded, re-baseline this hash. If only a palette changed, this is a regression.',
        );
      }
    }
  });

  test.each(DOMAIN_IDS)('badge palette routes correctly across formats (%s)', async (domain) => {
    const brand = AUDIT_DOMAIN_BRANDING[domain];
    const expectedBg = rgbChannels(brand.badgeBg);
    const expectedAccent = expectedTopLeftAccentRgb(brand.accent, brand.badgeBg);

    for (const format of ['png', 'webp', 'jpeg'] as const) {
      const tol = FORMAT_TOLERANCE[format];
      const badge = await renderDomainBadgeImage(domain, { format, size: 256 });
      expect(badge).not.toBeNull();
      const pngBytes =
        format === 'png' ? badge!.bytes : await new Bun.Image(badge!.bytes).png().bytes();
      const decoded = decodePngRgb(pngBytes);

      // Bottom-right interior (216,216) sits at gradT=1 with zero glow -> pure badgeBg.
      const [brR, brG, brB] = decoded.px(216, 216);
      expect(Math.abs(brR - expectedBg.r)).toBeLessThanOrEqual(tol);
      expect(Math.abs(brG - expectedBg.g)).toBeLessThanOrEqual(tol);
      expect(Math.abs(brB - expectedBg.b)).toBeLessThanOrEqual(tol);

      // Top-left interior (48,48) sits near accent with the deterministic upper-left glow.
      const [tlR, tlG, tlB] = decoded.px(48, 48);
      expect(Math.abs(tlR - expectedAccent[0])).toBeLessThanOrEqual(tol);
      expect(Math.abs(tlG - expectedAccent[1])).toBeLessThanOrEqual(tol);
      expect(Math.abs(tlB - expectedAccent[2])).toBeLessThanOrEqual(tol);
    }
  });

  test('renderDomainBadgeImage forwards jpeg({ maxBytes }) without perturbing default badge cache', async () => {
    const uncapped = await renderDomainBadgeImage('gslive', { format: 'jpeg', size: 256 });
    const capped = await renderDomainBadgeImage('gslive', {
      format: 'jpeg',
      size: 256,
      maxBytes: 4096,
    });
    expect(uncapped).not.toBeNull();
    expect(capped).not.toBeNull();
    expect(uncapped!.bytes.byteLength).toBeGreaterThan(4096);
    expect(capped!.bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(capped!.etag).not.toBe(uncapped!.etag);
    const meta = await new Bun.Image(capped!.bytes).metadata();
    expect(meta.width).toBe(256);
    expect(meta.height).toBe(256);
  });
});
