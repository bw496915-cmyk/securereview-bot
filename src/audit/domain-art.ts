import { deflateSync } from 'node:zlib';

import type { ResolvedDomainBranding } from './domain-adapters/types.ts';
import { AUDIT_DOMAIN_BRANDING, getDomainBranding } from './domains.ts';

// Process-wide tradeoff: Bun.Image.backend is global. Importing this module pins
// every Bun.Image operation in the process to the bundled portable codec path
// (static codecs + Highway geometry); callers wanting system acceleration must
// not load branding art in that process.
Bun.Image.backend = 'bun';

export function assertPinnedBrandImageBackend(): void {
  if (Bun.Image.backend !== 'bun') {
    throw new Error(
      'Brand image rendering requires Bun.Image.backend = "bun" for deterministic hashes',
    );
  }
}

assertPinnedBrandImageBackend();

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

/**
 * Public badge-size contract (see docs/BRAND_ROUTES.md):
 * missing/non-finite -> fallback; finite values are floored, clamped to the
 * bucket range, then snapped to the nearest bucket. Keep clamping intentional.
 */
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

interface SvgSubpath {
  readonly points: Point[];
  readonly closed: boolean;
}

interface SvgShape {
  readonly fills: readonly SvgSubpath[];
  readonly strokes: readonly SvgSubpath[];
  readonly strokeWidth: number;
}

interface ParsedDomainIcon {
  readonly viewBox: readonly [number, number, number, number];
  readonly shapes: readonly SvgShape[];
}

function parsePoints(value: string): Point[] {
  const nums = (value.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number);
  const points: Point[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) points.push([nums[i]!, nums[i + 1]!]);
  return points;
}

function flattenCubic(p0: Point, p1: Point, p2: Point, p3: Point, steps = 10): Point[] {
  const out: Point[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
      mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

function flattenQuadratic(p0: Point, p1: Point, p2: Point, steps = 8): Point[] {
  const out: Point[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

/** Parses the compact SVG path grammar used by adapter iconSvg declarations. */
function parsePathData(d: string): SvgSubpath[] {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  const subpaths: SvgSubpath[] = [];
  let i = 0;
  let cmd = '';
  let current: Point = [0, 0];
  let start: Point = [0, 0];
  let lastCubicCtrl: Point | null = null;
  let lastQuadCtrl: Point | null = null;
  let points: Point[] = [];
  let closed = false;
  const num = () => Number(tokens[i++]);
  const pushSubpath = () => {
    if (points.length > 0) subpaths.push({ points, closed });
    points = [];
    closed = false;
  };
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (/^[a-zA-Z]$/.test(token)) {
      cmd = token;
      i += 1;
    } else if (!cmd) {
      i += 1;
      continue;
    }
    const upper = cmd.toUpperCase();
    const relative = cmd !== upper;
    const pt = (x: number, y: number): Point =>
      relative ? [current[0] + x, current[1] + y] : [x, y];
    if (upper === 'M') {
      pushSubpath();
      current = pt(num(), num());
      start = current;
      points = [current];
      cmd = relative ? 'l' : 'L';
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'L') {
      current = pt(num(), num());
      points.push(current);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'H') {
      const x = num();
      current = [relative ? current[0] + x : x, current[1]];
      points.push(current);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'V') {
      const y = num();
      current = [current[0], relative ? current[1] + y : y];
      points.push(current);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'C') {
      const c1 = pt(num(), num());
      const c2 = pt(num(), num());
      const end = pt(num(), num());
      points.push(...flattenCubic(current, c1, c2, end));
      current = end;
      lastCubicCtrl = c2;
      lastQuadCtrl = null;
    } else if (upper === 'S') {
      const c1: Point = lastCubicCtrl
        ? [2 * current[0] - lastCubicCtrl[0], 2 * current[1] - lastCubicCtrl[1]]
        : current;
      const c2 = pt(num(), num());
      const end = pt(num(), num());
      points.push(...flattenCubic(current, c1, c2, end));
      current = end;
      lastCubicCtrl = c2;
      lastQuadCtrl = null;
    } else if (upper === 'Q') {
      const c1 = pt(num(), num());
      const end = pt(num(), num());
      points.push(...flattenQuadratic(current, c1, end));
      current = end;
      lastQuadCtrl = c1;
      lastCubicCtrl = null;
    } else if (upper === 'T') {
      const c1: Point = lastQuadCtrl
        ? [2 * current[0] - lastQuadCtrl[0], 2 * current[1] - lastQuadCtrl[1]]
        : current;
      const end = pt(num(), num());
      points.push(...flattenQuadratic(current, c1, end));
      current = end;
      lastQuadCtrl = c1;
      lastCubicCtrl = null;
    } else if (upper === 'A') {
      num();
      num();
      num();
      num();
      num();
      const end = pt(num(), num());
      points.push(end);
      current = end;
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'Z') {
      points.push(start);
      closed = true;
      current = start;
      pushSubpath();
      cmd = '';
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else {
      i += 1;
    }
  }
  pushSubpath();
  return subpaths;
}

function circlePoints(cx: number, cy: number, rx: number, ry: number, steps = 28): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < steps; i += 1) {
    const angle = (Math.PI * 2 * i) / steps;
    points.push([cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry]);
  }
  points.push(points[0]!);
  return points;
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of raw.matchAll(/([a-zA-Z_:][\w:.-]*)="([^"]*)"/g)) {
    attrs[match[1]!] = match[2]!;
  }
  return attrs;
}

const parsedIconCache = new Map<string, ParsedDomainIcon>();

function parseDomainIconSvg(svg: string): ParsedDomainIcon {
  const cached = parsedIconCache.get(svg);
  if (cached) return cached;
  const viewBoxMatch = /viewBox="([^"]+)"/i.exec(svg);
  const vb = (viewBoxMatch?.[1] ?? '0 0 24 24').trim().split(/\s+/).map(Number);
  const viewBox: [number, number, number, number] = [
    Number.isFinite(vb[0]) ? vb[0]! : 0,
    Number.isFinite(vb[1]) ? vb[1]! : 0,
    Number.isFinite(vb[2]) ? vb[2]! : 24,
    Number.isFinite(vb[3]) ? vb[3]! : 24,
  ];
  const rootTag = /<svg\b([^>]*)>/i.exec(svg)?.[1] ?? '';
  const rootAttrs = parseAttributes(rootTag);
  const rootFill = rootAttrs.fill ?? 'black';
  const rootStroke = rootAttrs.stroke ?? 'none';
  const rootStrokeWidth = Number(rootAttrs['stroke-width'] ?? 1);
  const shapes: SvgShape[] = [];
  const tags = /<(path|circle|ellipse|polygon|polyline|rect|line)\b([^>]*)>/gi;
  for (const match of svg.matchAll(tags)) {
    const tag = match[1]!.toLowerCase();
    const attrs = parseAttributes(match[2] ?? '');
    const fill = attrs.fill ?? rootFill;
    const stroke = attrs.stroke ?? rootStroke;
    const strokeWidth = Number(attrs['stroke-width'] ?? rootStrokeWidth);
    const hasFill = fill.toLowerCase() !== 'none';
    const hasStroke = stroke.toLowerCase() !== 'none';
    let fills: SvgSubpath[] = [];
    let strokes: SvgSubpath[] = [];
    if (tag === 'path') {
      const parsed = parsePathData(attrs.d ?? '');
      if (hasFill) fills = parsed;
      if (hasStroke) strokes = parsed;
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = Number(attrs.cx ?? 0);
      const cy = Number(attrs.cy ?? 0);
      const rx = Number(attrs.rx ?? attrs.r ?? 0);
      const ry = Number(attrs.ry ?? attrs.r ?? 0);
      const ring = circlePoints(cx, cy, rx, ry);
      const sub: SvgSubpath = { points: ring, closed: true };
      if (hasFill) fills = [sub];
      if (hasStroke) strokes = [sub];
    } else if (tag === 'polygon' || tag === 'polyline') {
      const pts = parsePoints(attrs.points ?? '');
      const sub: SvgSubpath = { points: pts, closed: tag === 'polygon' };
      if (hasFill && tag === 'polygon') fills = [sub];
      if (hasStroke) strokes = [sub];
    } else if (tag === 'rect') {
      const x = Number(attrs.x ?? 0);
      const y = Number(attrs.y ?? 0);
      const w = Number(attrs.width ?? 0);
      const h = Number(attrs.height ?? 0);
      const sub: SvgSubpath = {
        points: [
          [x, y],
          [x + w, y],
          [x + w, y + h],
          [x, y + h],
          [x, y],
        ],
        closed: true,
      };
      if (hasFill) fills = [sub];
      if (hasStroke) strokes = [sub];
    } else if (tag === 'line') {
      const sub: SvgSubpath = {
        points: [
          [Number(attrs.x1 ?? 0), Number(attrs.y1 ?? 0)],
          [Number(attrs.x2 ?? 0), Number(attrs.y2 ?? 0)],
        ],
        closed: false,
      };
      if (hasStroke) strokes = [sub];
    }
    if (fills.length > 0 || strokes.length > 0) {
      shapes.push({
        fills,
        strokes,
        strokeWidth: Number.isFinite(strokeWidth) ? strokeWidth : 1,
      });
    }
  }
  const parsed = { viewBox, shapes } as const;
  parsedIconCache.set(svg, parsed);
  return parsed;
}

function pointInPolygon(x: number, y: number, points: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i]![0];
    const yi = points[i]![1];
    const xj = points[j]![0];
    const yj = points[j]![1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function distanceToSegment(px: number, py: number, a: Point, b: Point): number {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const denom = ex * ex + ey * ey || 1e-12;
  const t = Math.max(0, Math.min(1, ((px - a[0]) * ex + (py - a[1]) * ey) / denom));
  return Math.hypot(px - (a[0] + ex * t), py - (a[1] + ey * t));
}

/** Raster coverage mask derived from the domain's canonical iconSvg (no per-domain switch). */
function glyphCoverageFromSvg(svg: string, u: number, v: number): number {
  const icon = parseDomainIconSvg(svg);
  const span = 0.82;
  const [vbX, vbY, vbW, vbH] = icon.viewBox;
  const x = ((u / span) * 0.5 + 0.5) * vbW + vbX;
  const y = ((v / span) * 0.5 + 0.5) * vbH + vbY;
  if (x < vbX || y < vbY || x > vbX + vbW || y > vbY + vbH) return 0;
  const pxUnit = vbW / (BASE_SIZE * span);
  let fillCoverage = 0;
  let strokeCoverage = 0;
  for (const shape of icon.shapes) {
    if (shape.fills.length > 0) {
      for (const sub of shape.fills) {
        if (sub.closed && pointInPolygon(x, y, sub.points)) {
          fillCoverage = 1;
          break;
        }
      }
    }
    for (const sub of shape.strokes) {
      const half = shape.strokeWidth / 2;
      for (let i = 1; i < sub.points.length; i += 1) {
        const d = distanceToSegment(x, y, sub.points[i - 1]!, sub.points[i]!);
        const cov = Math.max(0, Math.min(1, 0.5 + (half - d) / pxUnit));
        if (cov > strokeCoverage) strokeCoverage = cov;
      }
    }
  }
  return Math.max(fillCoverage, strokeCoverage);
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
  const key =
    brand.domain +
    '|' +
    brand.accent +
    '|' +
    brand.badgeBg +
    '|' +
    brand.badgeText +
    '|' +
    brand.iconSvg +
    (opaqueMatte ? ':opaque' : '');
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

      const gc = glyphCoverageFromSvg(brand.iconSvg, u, v);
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
  assertPinnedBrandImageBackend();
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
  const cacheKey = [
    brand.domain,
    brand.accent,
    brand.badgeBg,
    brand.badgeText,
    brand.iconSvg,
    format,
    size,
    quality,
    maxBytes ?? '',
  ].join(':');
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
  // Derived from the adapter registry: one ascending bar per registered domain.
  const domainBrands = Object.values(AUDIT_DOMAIN_BRANDING);
  const barCount = Math.max(1, domainBrands.length);
  const bars: Array<{ x: number; halfH: number; halfW: number; y: number; color: string }> =
    domainBrands.map((brand, i) => {
      const t = barCount === 1 ? 0.5 : i / (barCount - 1);
      return {
        x: barCount === 1 ? 0 : -0.5 + t,
        halfH: 0.36 + t * 0.36,
        halfW: barCount > 3 ? Math.min(0.17, 1.35 / barCount) : 0.17,
        y: 0.22 - t * 0.18,
        color: brand.accent,
      };
    });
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
        const d = sdRoundBox(u - bar.x, v - bar.y, bar.halfW, bar.halfH, 0.08);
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

/** Synchronous in-memory domain badge/logo PNG (derived from the canonical iconSvg). */
export function getStaticDomainBadgePng(domainInput: string): {
  domain: string;
  bytes: Uint8Array;
  contentType: 'image/png';
  etag: string;
} | null {
  const brand = getDomainBranding(domainInput);
  if (!brand) return null;
  const bytes = renderBasePng(brand, false);
  return {
    domain: brand.domain,
    bytes,
    contentType: 'image/png',
    etag: computeAssetEtag('brand-logo-png-' + brand.domain, bytes),
  };
}

export const renderDomainLogoImage = renderDomainBadgeImage;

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
  assertPinnedBrandImageBackend();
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
