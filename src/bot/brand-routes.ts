import { type BadgeImageFormat, matchesIfNoneMatch } from '../audit/domain-art.ts';

export function parseBrandFormat(value: string): BadgeImageFormat | null {
  const raw = value.trim().toLowerCase();
  if (raw === 'png') return 'png';
  if (raw === 'jpg' || raw === 'jpeg') return 'jpeg';
  if (raw === 'webp') return 'webp';
  return null;
}

/**
 * Explicitly supplied invalid query formats always fail (HTTP 400), even when
 * a valid path extension exists. When both selectors are valid, the path
 * extension wins; otherwise query format applies, then PNG is the default.
 */
export function resolveBrandFormat(ext: string, queryFmt: string | null): BadgeImageFormat | null {
  const fromQuery = queryFmt === null ? null : parseBrandFormat(queryFmt);
  if (queryFmt !== null && !fromQuery) return null;
  if (ext) return parseBrandFormat(ext);
  return fromQuery ?? 'png';
}

/** Resolves format selectors from a request URL and an already-parsed path extension. */
export function resolveBrandRequestFormat(url: URL, ext: string): BadgeImageFormat | null {
  const queryFormat = url.searchParams.has('format')
    ? (url.searchParams.get('format') ?? '')
    : null;
  return resolveBrandFormat(ext, queryFormat);
}

export function parseOptionalQueryNumber(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export interface BrandRouteImage {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly etag: string;
}

export function brandImageResponse(
  req: Request,
  image: BrandRouteImage,
  cacheControl = 'public, max-age=300, stale-while-revalidate=3600',
): Response {
  const baseHeaders: Record<string, string> = {
    'cache-control': cacheControl,
    etag: image.etag,
    'x-content-type-options': 'nosniff',
  };
  if (matchesIfNoneMatch(req.headers.get('if-none-match'), image.etag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }
  const fullHeaders: Record<string, string> = {
    ...baseHeaders,
    'content-type': image.contentType,
    'content-length': String(image.bytes.byteLength),
  };
  if (req.method === 'HEAD') {
    return new Response(null, { status: 200, headers: fullHeaders });
  }
  return new Response(new Uint8Array(image.bytes), { headers: fullHeaders });
}
