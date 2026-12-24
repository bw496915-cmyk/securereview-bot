/**
 * Canonical, dependency-free URL contracts shared by Bun.serve routes,
 * brand-asset emitters, and conformance tests.
 *
 * Zero internal imports: this module must stay a leaf so the module graph
 * keeps dependencyCycles = 0.
 *
 * Bun 1.5's URLPattern rejects inline alternation groups such as
 * `:ext(png|webp|jpg|jpeg)`, and non-greedy `:domain.:ext` captures are wrong
 * for multi-dot hostnames (`example.co.uk.webp`). The domain badge route is
 * therefore captured as one `:file` segment and split at the last dot in the
 * parser, with the extension allowlist as the single source of truth.
 */

export type BrandImageExt = 'png' | 'webp' | 'jpg' | 'jpeg' | 'ico';

const BRAND_IMAGE_EXTS: ReadonlySet<string> = new Set<BrandImageExt>([
  'png',
  'webp',
  'jpg',
  'jpeg',
  'ico',
]);

const DOMAIN_BADGE_EXTS: ReadonlySet<string> = new Set<BrandImageExt>([
  'png',
  'webp',
  'jpg',
  'jpeg',
]);

/** Common non-badge file suffixes that must fail as 400 rather than look like a bare domain. */
const REJECTED_FILE_EXTS: ReadonlySet<string> = new Set([
  'svg',
  'ico',
  'gif',
  'bmp',
  'avif',
  'heic',
  'heif',
  'tif',
  'tiff',
  'exe',
  'ext',
  'bin',
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'cjs',
  'json',
  'txt',
  'xml',
  'zip',
  'gz',
  'tar',
  'pdf',
  'wasm',
  'map',
  'webmanifest',
]);

const DOMAIN_LABEL_RE = /^[a-z0-9_-]+$/i;
const REPORT_SEGMENT_RE = /^[a-z0-9._-]+$/i;

const domainBadgeFilePattern = new URLPattern({
  pathname: '/brand/domains/:file',
});

export const ROUTE_PATTERNS = {
  /** Matches the whole badge filename segment, including multi-dot domains. */
  domainBadgeFile: domainBadgeFilePattern,
  /** Compatibility aliases retained for existing route-contract consumers. */
  domainBadgeWithExt: domainBadgeFilePattern,
  domainBadgeBare: domainBadgeFilePattern,
  /** Matches `/brand/icon.png`, `/brand/icon.webp`, `/brand/icon.ico`, etc. */
  brandIcon: new URLPattern({
    pathname: '/brand/icon.:ext',
  }),
  brandShowcase: new URLPattern({
    pathname: '/brand/showcase',
  }),
  apiDomains: new URLPattern({
    pathname: '/api/domains',
  }),
  /** Matches `/reports/gsbuilder-dossiers/index.html` or `/reports/<slug>/<rest>`. */
  reportAsset: new URLPattern({
    pathname: '/reports/:slug/:rest*',
  }),
  /** Matches any file under `/reports/` (including `/reports/index.html`). */
  reportFile: new URLPattern({
    pathname: '/reports/:rest*',
  }),
  apiProfile: new URLPattern({
    pathname: '/api/profile/:id',
  }),
  apiPlayer: new URLPattern({
    pathname: '/api/player/:id',
  }),
  apiWatchlistItem: new URLPattern({
    pathname: '/api/watchlist/:id',
  }),
} as const;

export interface ParsedDomainBadgeRoute {
  readonly domain: string;
  readonly ext: BrandImageExt | null;
}

export interface ParsedReportRoute {
  readonly slug: string;
  readonly rest: string;
}

function stripQueryAndHash(pathOrUrl: string): string {
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
    try {
      return new URL(pathOrUrl).pathname;
    } catch {
      return pathOrUrl;
    }
  }
  const q = pathOrUrl.indexOf('?');
  const h = pathOrUrl.indexOf('#');
  const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h);
  return cut === -1 ? pathOrUrl : pathOrUrl.slice(0, cut);
}

function normalizeExt(value: string | undefined): BrandImageExt | null {
  if (!value) return null;
  const ext = value.toLowerCase();
  return BRAND_IMAGE_EXTS.has(ext) ? (ext as BrandImageExt) : null;
}

/** Rejects encoded traversal and path separators before any lookup happens. */
function hasUnsafePathEncoding(pathname: string): boolean {
  if (pathname.includes('%') || pathname.includes('\\')) return true;
  // URLPattern normalizes dot segments, so reject raw traversal segments first.
  if (pathname.split('/').some((segment) => segment === '.' || segment === '..')) {
    return true;
  }
  return false;
}

function isValidDomainName(domain: string): boolean {
  if (!domain || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return false;
  }
  return domain.split('.').every((label) => DOMAIN_LABEL_RE.test(label));
}

function parseDomainBadgeFile(file: string): ParsedDomainBadgeRoute | null {
  if (!file || file.startsWith('.') || file.endsWith('.') || file.includes('..')) return null;
  if (file.includes('%') || file.includes('\\') || file.includes('/')) return null;

  const dot = file.lastIndexOf('.');
  if (dot > 0) {
    const suffix = file.slice(dot + 1).toLowerCase();
    if (DOMAIN_BADGE_EXTS.has(suffix)) {
      const domain = file.slice(0, dot);
      if (!isValidDomainName(domain)) return null;
      return { domain, ext: suffix as BrandImageExt };
    }
    if (REJECTED_FILE_EXTS.has(suffix)) return null;
  }

  if (!isValidDomainName(file)) return null;
  return { domain: file, ext: null };
}

export function parseDomainBadgePath(pathOrUrl: string): ParsedDomainBadgeRoute | null {
  const pathname = stripQueryAndHash(pathOrUrl);
  if (hasUnsafePathEncoding(pathname)) return null;

  const match = ROUTE_PATTERNS.domainBadgeFile.exec({ pathname });
  const file = match?.pathname.groups.file;
  if (!file) return null;
  const parsed = parseDomainBadgeFile(file);
  if (!parsed) return null;
  return { domain: parsed.domain, ext: parsed.ext };
}

export function parseReportPath(pathOrUrl: string): ParsedReportRoute | null {
  const pathname = stripQueryAndHash(pathOrUrl);
  if (hasUnsafePathEncoding(pathname)) return null;

  const match = ROUTE_PATTERNS.reportAsset.exec({ pathname });
  const slug = match?.pathname.groups.slug;
  if (!slug || !DOMAIN_LABEL_RE.test(slug)) return null;

  const rest = match?.pathname.groups.rest ?? '';
  if (rest) {
    const segments = rest.split('/');
    if (
      segments.some(
        (segment) =>
          !segment ||
          segment.startsWith('.') ||
          segment === '..' ||
          !REPORT_SEGMENT_RE.test(segment),
      )
    ) {
      return null;
    }
  }

  return { slug, rest };
}

export function isApiDomainsPath(pathOrUrl: string): boolean {
  return ROUTE_PATTERNS.apiDomains.test({
    pathname: stripQueryAndHash(pathOrUrl),
  });
}

export function isBrandIconPath(pathOrUrl: string): boolean {
  const pathname = stripQueryAndHash(pathOrUrl);
  if (hasUnsafePathEncoding(pathname)) return false;
  const match = ROUTE_PATTERNS.brandIcon.exec({ pathname });
  const ext = match?.pathname.groups.ext;
  return Boolean(ext && normalizeExt(ext));
}

export function isBrandShowcasePath(pathOrUrl: string): boolean {
  return ROUTE_PATTERNS.brandShowcase.test({
    pathname: stripQueryAndHash(pathOrUrl),
  });
}

export const DEFAULT_MINIAPP_HOST = '127.0.0.1';
export const DEFAULT_MINIAPP_PORT = 8787;
export const DEFAULT_DEV_SERVER_PORT = 8788;

/** Resolves a TCP port number from an explicit number/string, falling back when invalid. */
export function resolveConfiguredPort(
  explicit: number | string | undefined,
  fallback: number,
): number {
  if (explicit === undefined || explicit === null || explicit === '') return fallback;
  const parsed = typeof explicit === 'number' ? explicit : Number(explicit.trim());
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) return fallback;
  return parsed;
}

/** Builds a canonical loopback origin string (e.g. `http://127.0.0.1:8787`). */
export function buildLoopbackOrigin(
  port: number,
  options?: { protocol?: 'http' | 'https'; host?: string },
): string {
  const protocol = options?.protocol ?? 'http';
  const host = options?.host?.trim() || DEFAULT_MINIAPP_HOST;
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${protocol}://${formattedHost}:${String(port)}`;
}

/** Resolves the local Mini App origin from `MINIAPP_PORT` and TLS env vars. */
export function resolveMiniAppLocalOrigin(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const port = resolveConfiguredPort(env.MINIAPP_PORT, DEFAULT_MINIAPP_PORT);
  const hasTls = Boolean(env.MINIAPP_TLS_CERT?.trim() && env.MINIAPP_TLS_KEY?.trim());
  return buildLoopbackOrigin(port, { protocol: hasTls ? 'https' : 'http' });
}

/** Resolves the gsLive bundle ingest endpoint, preferring `MINIAPP_PUBLIC_URL` when valid. */
export function resolveGsLiveIngestUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const rawPublic = env.MINIAPP_PUBLIC_URL?.trim();
  if (rawPublic) {
    try {
      const parsed = new URL(rawPublic);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return `${parsed.origin}/api/ingest/gslive-bundle`;
      }
    } catch {
      // Fall back to local origin when MINIAPP_PUBLIC_URL is malformed.
    }
  }
  return `${resolveMiniAppLocalOrigin(env)}/api/ingest/gslive-bundle`;
}
