import { deflateSync } from 'node:zlib';

import type { ResolvedDomainBranding } from './domain-adapters/types.ts';
import { AUDIT_DOMAIN_BRANDING, getDomainBranding } from './domains.ts';

export type BadgeImageFormat = 'png' | 'webp' | 'jpeg';

export interface DomainBadgeImage {
  readonly domain: string;
  readonly format: BadgeImageFormat;
  readonly size: number;
  readonly contentType: string;
  readonly etag: string;
  readonly bytes: Uint8Array;
}

const BASE_SIZE = 384;
const JPEG_MATTE_HEX = '#0f172a';
export const BRAND_BADGE_SIZES = [32, 48, 64, 96, 128, 192, 256, 384, 512, 1024] as const;
export const APP_ICON_SIZES = [16, 32, 48, 64, 96, 128, 192, 256, 384, 512, 1024] as const;

interface EncodedAsset {
  bytes: Uint8Array;
  etag: string;
}

/** Content-addressed ETag from rendered bytes so palette/geometry/codec changes bust 304s. */
export function computeAssetEtag(prefix: string, bytes: Uint8Array): string {
  const hash = new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 16);
  return `"${prefix}-${hash}"`;
}

async function encodeVariant(
  base: Uint8Array,
  size: number,
  format: BadgeImageFormat,
  quality: number,
  etagPrefix: string,
  maxBytes?: number,
): Promise<EncodedAsset> {
  const img = new Bun.Image(base).resize(size);
  const bytes =
    format === 'webp'
      ? await img.webp({ quality }).bytes()
      : format === 'jpeg'
        ? await img.jpeg(maxBytes !== undefined ? { quality, maxBytes } : { quality }).bytes()
        : await img.png().bytes();
  return { bytes, etag: computeAssetEtag(etagPrefix, bytes) };
}

const basePngCache = new Map<string, Uint8Array>();
const encodedCache = new Map<string, Promise<EncodedAsset>>();

export function clampBrandImageSize(
  raw: number | undefined,
  buckets: readonly number[] = BRAND_BADGE_SIZES,
  fallback = 256,
): number {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  const min = buckets[0]!;
  const max = buckets[buckets.length - 1]!;
  const clamped = Math.max(min, Math.min(max, Math.floor(raw)));
  let best = buckets[0]!;
  let bestDist = Math.abs(clamped - best);
  for (let i = 1; i < buckets.length; i++) {
    const candidate = buckets[i]!;
    const dist = Math.abs(clamped - candidate);
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

function clampQuality(raw: number | undefined, fallback = 90): number {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  return Math.max(40, Math.min(100, Math.floor(raw)));
}

/** RFC 9110 weak/list-aware If-None-Match comparator (handles proxy-weakened W/"..." ETags). */
export function matchesIfNoneMatch(headerValue: string | null, etag: string): boolean {
  if (!headerValue) return false;
  const normalizedTarget = etag.trim().replace(/^W\//i, '');
  for (const part of headerValue.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token === '*') return true;
    if (token.replace(/^W\//i, '') === normalizedTarget) return true;
  }
  return false;
}

export function rgbChannels(color: string): { r: number; g: number; b: number } {
  const rgb = Bun.color(color, '{rgb}');
  if (!rgb) {
    throw new Error(
      'Invalid CSS color "' + color + '" — Bun.color returned null (no gray fallback).',
    );
  }
  return { r: rgb.r, g: rgb.g, b: rgb.b };
}

function mixRgb(a: string, b: string, t: number): [number, number, number] {
  const ca = rgbChannels(a);
  const cb = rgbChannels(b);
  const f = Math.max(0, Math.min(1, t));
  return [ca.r + (cb.r - ca.r) * f, ca.g + (cb.g - ca.g) * f, ca.b + (cb.b - ca.b) * f];
}

/** Wraps text in Bun native 24-bit ANSI foreground color (for TTY output). */
export function ansiPaint(text: string, color: string): string {
  const seq = Bun.color(color, 'ansi-16m');
  return seq ? `${seq}${text}[39m` : text;
}

function sdRoundBox(px: number, py: number, bx: number, by: number, r: number): number {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

type Point = readonly [number, number];

function sdPolygon(px: number, py: number, pts: readonly Point[]): number {
  let d = (px - pts[0]![0]) ** 2 + (py - pts[0]![1]) ** 2;
  let s = 1;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i++) {
    const vi = pts[i]!;
    const vj = pts[j]!;
    const ex = vj[0] - vi[0];
    const ey = vj[1] - vi[1];
    const wx = px - vi[0];
    const wy = py - vi[1];
    const denom = ex * ex + ey * ey || 1;
    const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / denom));
    const bx = wx - ex * t;
    const by = wy - ey * t;
    const dd = bx * bx + by * by;
    if (dd < d) d = dd;
    const c1 = py >= vi[1];
    const c2 = py < vj[1];
    const c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s *= -1;
  }
  return s * Math.sqrt(d);
}

const BOLT: readonly Point[] = [
  [-0.18, -0.85],
  [0.38, -0.85],
  [0.12, -0.12],
  [0.55, -0.12],
  [-0.15, 0.85],
  [0.02, 0.1],
  [-0.48, 0.1],
];

const GEM_OUTER: readonly Point[] = [
  [-0.38, -0.62],
  [0.38, -0.62],
  [0.78, -0.14],
  [0, 0.78],
  [-0.78, -0.14],
];
const GEM_INNER: readonly Point[] = [
  [-0.22, -0.42],
  [0.22, -0.42],
  [0.48, -0.1],
  [0, 0.48],
  [-0.48, -0.1],
];

function diamond(cx: number, cy: number, rx: number, ry: number): Point[] {
  return [
    [cx, cy - ry],
    [cx + rx, cy],
    [cx, cy + ry],
    [cx - rx, cy],
  ];
}

function glyphCoverage(domainId: string, u: number, v: number): number {
  const pxPerUnit = BASE_SIZE / 2;
  if (domainId === 'gslive') {
    const d = sdPolygon(u / 0.78, v / 0.78, BOLT) * 0.78;
    return Math.max(0, Math.min(1, 0.5 - d * pxPerUnit));
  }
  if (domainId === 'gsbuilder') {
    const d1 = sdPolygon(u / 0.85, v / 0.85, diamond(0, -0.5, 0.62, 0.2)) * 0.85;
    const d2 = sdPolygon(u / 0.85, v / 0.85, diamond(0, 0, 0.62, 0.2)) * 0.85;
    const d3 = sdPolygon(u / 0.85, v / 0.85, diamond(0, 0.5, 0.62, 0.2)) * 0.85;
    const d = Math.min(d1, d2, d3);
    return Math.max(0, Math.min(1, 0.5 - d * pxPerUnit));
  }
  // fantasy402 and any other domain: faceted gem badge
  const outer = sdPolygon(u / 0.8, v / 0.8, GEM_OUTER) * 0.8;
  const inner = sdPolygon(u / 0.8, v / 0.8, GEM_INNER) * 0.8;
  const oc = Math.max(0, Math.min(1, 0.5 - outer * pxPerUnit));
  const ic = Math.max(0, Math.min(1, 0.5 - inner * pxPerUnit));
  return oc * (1 - ic);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Minimal lossless RGBA PNG encoder producing a zlib-wrapped IDAT stream. */
export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width);
  iv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const compressed = new Uint8Array(deflateSync(raw));
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function renderBasePng(brand: ResolvedDomainBranding, opaqueMatte = false): Uint8Array {
  const key = brand.domain + (opaqueMatte ? ':opaque' : '');
  const cached = basePngCache.get(key);
  if (cached) return cached;

  const rgba = new Uint8Array(BASE_SIZE * BASE_SIZE * 4);
  const matte = rgbChannels(JPEG_MATTE_HEX);
  // Rich accent-tinted gradient background so the pale badgeText glyph has high contrast.
  const topColor = `rgb(${rgbChannels(brand.accent).r}, ${rgbChannels(brand.accent).g}, ${rgbChannels(brand.accent).b})`;
  const pxPerUnit = BASE_SIZE / 2;
  for (let y = 0; y < BASE_SIZE; y++) {
    for (let x = 0; x < BASE_SIZE; x++) {
      const u = (x + 0.5) / pxPerUnit - 1;
      const v = (y + 0.5) / pxPerUnit - 1;
      const bgDist = sdRoundBox(u, v, 0.9, 0.9, 0.24);
      const bgCov = Math.max(0, Math.min(1, 0.5 - bgDist * pxPerUnit));
      const off = (y * BASE_SIZE + x) * 4;
      if (bgCov <= 0) {
        if (opaqueMatte) {
          rgba[off] = matte.r;
          rgba[off + 1] = matte.g;
          rgba[off + 2] = matte.b;
          rgba[off + 3] = 255;
        } else {
          rgba[off + 3] = 0;
        }
        continue;
      }
      const gradT = Math.max(0, Math.min(1, u * 0.5 + v * 0.5 + 0.5));
      let [r, g, b] = mixRgb(topColor, brand.badgeBg, gradT);
      // Subtle radial highlight from upper-left.
      const glow = Math.max(0, 1 - Math.hypot(u + 0.35, v + 0.35) * 0.95) * 0.18;
      r += (255 - r) * glow;
      g += (255 - g) * glow;
      b += (255 - b) * glow;

      const gc = glyphCoverage(brand.domain, u, v);
      if (gc > 0) {
        const [gr, gg, gb] = mixRgb(brand.badgeText, '#ffffff', 0.15);
        r += (gr - r) * gc;
        g += (gg - g) * gc;
        b += (gb - b) * gc;
      }
      if (opaqueMatte) {
        r = matte.r + (r - matte.r) * bgCov;
        g = matte.g + (g - matte.g) * bgCov;
        b = matte.b + (b - matte.b) * bgCov;
      }
      rgba[off] = Math.round(r);
      rgba[off + 1] = Math.round(g);
      rgba[off + 2] = Math.round(b);
      rgba[off + 3] = opaqueMatte ? 255 : Math.round(bgCov * 255);
    }
  }
  const png = encodeRgbaPng(BASE_SIZE, BASE_SIZE, rgba);
  basePngCache.set(key, png);
  return png;
}

/**
 * Renders a domain brand badge via procedural pixels -> zlib deflate PNG ->
 * native Bun.Image resize & PNG/WebP/JPEG encoder. Memoized per (domain, snapped size, format).
 */
export function renderDomainBadgeImage(
  domainInput: string,
  options: { format?: BadgeImageFormat; size?: number; quality?: number; maxBytes?: number } = {},
): Promise<DomainBadgeImage | null> {
  const brand = getDomainBranding(domainInput);
  if (!brand) return Promise.resolve(null);
  const format: BadgeImageFormat = options.format ?? 'png';
  const size = clampBrandImageSize(options.size, BRAND_BADGE_SIZES, 256);
  const quality = clampQuality(options.quality, 90);
  const maxBytes =
    format === 'jpeg' &&
    options.maxBytes !== undefined &&
    Number.isFinite(options.maxBytes) &&
    options.maxBytes >= 1
      ? Math.floor(options.maxBytes)
      : undefined;
  const cacheKey = `${brand.domain}:${format}:${size}:${quality}:${maxBytes ?? ''}`;
  let pending = encodedCache.get(cacheKey);
  if (!pending) {
    const base = renderBasePng(brand, format === 'jpeg');
    pending = encodeVariant(
      base,
      size,
      format,
      quality,
      `brand-${brand.domain}-${format}-${size}`,
      maxBytes,
    ).catch((err: unknown) => {
      encodedCache.delete(cacheKey);
      throw err;
    });
    encodedCache.set(cacheKey, pending);
  }
  const contentType =
    format === 'webp' ? 'image/webp' : format === 'jpeg' ? 'image/jpeg' : 'image/png';
  return pending.then(({ bytes, etag }) => ({
    domain: brand.domain,
    format,
    size,
    contentType,
    etag,
    bytes,
  }));
}

let appIconPngBase: Uint8Array | null = null;
let appIconOpaquePngBase: Uint8Array | null = null;
const appIconEncodedCache = new Map<string, Promise<EncodedAsset>>();

function renderAppIconBasePng(opaqueMatte: boolean): Uint8Array {
  if (opaqueMatte && appIconOpaquePngBase) return appIconOpaquePngBase;
  if (!opaqueMatte && appIconPngBase) return appIconPngBase;

  const pxPerUnit = BASE_SIZE / 2;
  const rgba = new Uint8Array(BASE_SIZE * BASE_SIZE * 4);
  const matte = rgbChannels(JPEG_MATTE_HEX);
  const c1 = AUDIT_DOMAIN_BRANDING.gslive.accent;
  const c2 = AUDIT_DOMAIN_BRANDING.gsbuilder.accent;
  const c3 = AUDIT_DOMAIN_BRANDING.fantasy402.accent;
  const bars: Array<{ x: number; halfH: number; y: number; color: string }> = [
    { x: -0.5, halfH: 0.36, y: 0.22, color: c1 },
    { x: 0, halfH: 0.54, y: 0.04, color: c2 },
    { x: 0.5, halfH: 0.72, y: -0.14, color: c3 },
  ];
  for (let y = 0; y < BASE_SIZE; y++) {
    for (let x = 0; x < BASE_SIZE; x++) {
      const u = (x + 0.5) / pxPerUnit - 1;
      const v = (y + 0.5) / pxPerUnit - 1;
      const bgDist = sdRoundBox(u, v, 0.9, 0.9, 0.24);
      const bgCov = Math.max(0, Math.min(1, 0.5 - bgDist * pxPerUnit));
      const off = (y * BASE_SIZE + x) * 4;
      if (bgCov <= 0) {
        if (opaqueMatte) {
          rgba[off] = matte.r;
          rgba[off + 1] = matte.g;
          rgba[off + 2] = matte.b;
          rgba[off + 3] = 255;
        }
        continue;
      }
      let [r, g, b] = mixRgb('#0f172a', '#1e293b', Math.max(0, Math.min(1, v * 0.5 + 0.5)));
      for (const bar of bars) {
        const d = sdRoundBox(u - bar.x, v - bar.y, 0.17, bar.halfH, 0.08);
        const cov = Math.max(0, Math.min(1, 0.5 - d * pxPerUnit));
        if (cov > 0) {
          const [br, bgc, bb] = mixRgb(bar.color, '#ffffff', 0.08);
          r += (br - r) * cov;
          g += (bgc - g) * cov;
          b += (bb - b) * cov;
        }
      }
      if (opaqueMatte) {
        r = matte.r + (r - matte.r) * bgCov;
        g = matte.g + (g - matte.g) * bgCov;
        b = matte.b + (b - matte.b) * bgCov;
      }
      rgba[off] = Math.round(r);
      rgba[off + 1] = Math.round(g);
      rgba[off + 2] = Math.round(b);
      rgba[off + 3] = opaqueMatte ? 255 : Math.round(bgCov * 255);
    }
  }
  const png = encodeRgbaPng(BASE_SIZE, BASE_SIZE, rgba);
  if (opaqueMatte) appIconOpaquePngBase = png;
  else appIconPngBase = png;
  return png;
}

/** Master multi-book brand icon: three ascending rounded bars in the domain accent colors on dark slate. */
export async function convertBadgeImageFile(
  sourcePngPath: string,
  targetPath: string,
  size: number,
  format: BadgeImageFormat = 'webp',
  quality = 90,
): Promise<{ bytes: number; width: number; height: number; format: string }> {
  if (!Number.isInteger(size) || size < 1 || size > 4096) {
    throw new Error(`convertBadgeImageFile size must be an integer 1-4096 (got ${size})`);
  }
  if (!(await Bun.file(sourcePngPath).exists())) {
    throw new Error(`Source PNG not found: ${sourcePngPath}`);
  }
  // Native Bun pipeline: Bun.file(src).image().resize(w, h).webp/png/jpeg().write(dest).
  const img = Bun.file(sourcePngPath).image().resize(size, size);
  const q = Math.max(40, Math.min(100, Math.floor(quality)));
  const bytes =
    format === 'webp'
      ? await img.webp({ quality: q }).write(targetPath)
      : format === 'jpeg'
        ? await img.jpeg({ quality: q }).write(targetPath)
        : await img.png().write(targetPath);
  // .metadata() on the written file decodes its real dimensions (pre-encode metadata() ignores resize).
  const meta = await Bun.file(targetPath).image().metadata();
  if (meta.width !== size || meta.height !== size) {
    throw new Error(
      `Converted badge dimension mismatch at ${targetPath}: expected ${size}x${size}, got ${meta.width}x${meta.height}`,
    );
  }
  return { bytes, width: meta.width, height: meta.height, format: meta.format };
}

let appIconIcoCache: { bytes: Uint8Array; contentType: 'image/x-icon'; etag: string } | null = null;
let appIconStaticPngCache: { bytes: Uint8Array; contentType: 'image/png'; etag: string } | null =
  null;

/**
 * Wraps a PNG payload in a spec-compliant single-image ICO container (22-byte header + PNG data).
 * Modern browsers accept PNG-encoded ICO entries up to 256px (0x00 width/height denotes >=256px).
 */
function wrapPngAsIco(pngBytes: Uint8Array): Uint8Array {
  const ico = new Uint8Array(22 + pngBytes.byteLength);
  const view = new DataView(ico.buffer);
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type = 1 (ICO)
  view.setUint16(4, 1, true); // image count = 1
  ico[6] = 0; // width (0 = 256+ px PNG)
  ico[7] = 0; // height (0 = 256+ px PNG)
  ico[8] = 0; // color palette count
  ico[9] = 0; // reserved
  view.setUint16(10, 1, true); // color planes
  view.setUint16(12, 32, true); // bits per pixel
  view.setUint32(14, pngBytes.byteLength, true); // image payload byte length
  view.setUint32(18, 22, true); // offset to PNG payload
  ico.set(pngBytes, 22);
  return ico;
}

/** Synchronous, in-memory master brand PNG for zero-allocation Bun.serve static routes (/logo.png). */
export function getStaticAppLogoPng(): {
  bytes: Uint8Array;
  contentType: 'image/png';
  etag: string;
} {
  if (!appIconStaticPngCache) {
    const bytes = renderAppIconBasePng(false);
    appIconStaticPngCache = {
      bytes,
      contentType: 'image/png',
      etag: computeAssetEtag('app-logo-png', bytes),
    };
  }
  return appIconStaticPngCache;
}

/** Synchronous, in-memory master brand ICO for zero-allocation Bun.serve static routes (/favicon.ico). */
export function getStaticFaviconIco(): {
  bytes: Uint8Array;
  contentType: 'image/x-icon';
  etag: string;
} {
  if (!appIconIcoCache) {
    const png = renderAppIconBasePng(false);
    const bytes = wrapPngAsIco(png);
    appIconIcoCache = {
      bytes,
      contentType: 'image/x-icon',
      etag: computeAssetEtag('app-favicon-ico', bytes),
    };
  }
  return appIconIcoCache;
}

export async function renderAppIconImage(
  options: { format?: BadgeImageFormat; size?: number; quality?: number } = {},
): Promise<{ bytes: Uint8Array; contentType: string; etag: string; size: number }> {
  const format: BadgeImageFormat = options.format ?? 'png';
  const size = clampBrandImageSize(options.size, APP_ICON_SIZES, 256);
  const quality = clampQuality(options.quality, 90);
  const key = 'app:' + format + ':' + size + ':' + quality;
  const contentType =
    format === 'webp' ? 'image/webp' : format === 'jpeg' ? 'image/jpeg' : 'image/png';

  let pending = appIconEncodedCache.get(key);
  if (!pending) {
    const base = renderAppIconBasePng(format === 'jpeg');
    pending = encodeVariant(base, size, format, quality, `app-icon-${format}-${size}`).catch(
      (err: unknown) => {
        appIconEncodedCache.delete(key);
        throw err;
      },
    );
    appIconEncodedCache.set(key, pending);
  }
  return pending.then(({ bytes, etag }) => ({ bytes, contentType, etag, size }));
}
