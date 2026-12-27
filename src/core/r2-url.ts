/**
 * Canonical Cloudflare R2 URL builders, `URLPattern` matchers, object-key
 * validators, SigV4 presigned-URL redactors, and `Bun.S3Client` factory with
 * strict separation of:
 *   - `server` (`ServerAddress`: protocol, hostname, port, host, origin, loopback/IP flags)
 *   - `target` (`R2ObjectTarget`: bucket, key, encodedPath, classification)
 *   - `urls` (`R2CanonicalUrls`: r2, s3, http, public)
 *   - `headers` (`Headers` via `http-headers.ts`)
 *   - `request` (`R2SignedRequest`: method, url, redactedUrl, server, headers, tls, target, urls)
 *
 * Imports only `node:path` and Layer-0 leaves (`./server-address.ts`,
 * `./http-headers.ts`, `./remote-url.ts`) so `dependencyCycles = 0`.
 */
import { join, resolve } from 'node:path';

import {
  buildR2CasHeaders,
  type HttpHeadersInit,
  mergeHeaders,
  type R2CasHeadersOptions,
} from './http-headers.ts';
import {
  buildQueryParamPattern,
  buildRemoteTlsFetchOptions,
  buildUrlFromParts,
  parseRemoteUrl,
  type QueryParamValue,
  readQueryParam,
  redactUrlQueryParams,
  REMOTE_URL_PATTERNS,
  type RemoteTlsOptions,
  requireRemoteHttpUrl,
  URL_PATTERN_NO_CREDS,
  URL_PATTERN_STRICT_ORIGIN,
  withUrlQuery,
} from './remote-url.ts';
import {
  buildServerAddress,
  buildServerUrl,
  parseServerAddress,
  type ServerAddress,
  type ServerProtocol,
} from './server-address.ts';
import {
  type CanonicalProtocol,
  isSecureProtocol,
  parseStorageProtocol,
  requireProtocol,
  type StorageProtocol,
  toUrlProtocol,
} from './url-protocol.ts';

export const DEFAULT_R2_OPS_BUCKET = 'sportsdesk-ops-reports';
export const DEFAULT_R2_SANITIZED_BUCKET = 'securereview-sanitized-snapshots';

export const R2_JURISDICTIONS = ['default', 'eu', 'fedramp'] as const;
export type R2Jurisdiction = (typeof R2_JURISDICTIONS)[number];

export interface R2SidecarFeedSpec {
  readonly id: string;
  readonly objectKey: string;
  readonly cacheFilename: string;
  readonly legacyFilenames: readonly string[];
}

export const R2_SIDECAR_FEEDS = {
  customerPatterns: {
    id: 'customer-patterns',
    objectKey: 'customer-patterns/latest.json',
    cacheFilename: 'customer-patterns.json',
    legacyFilenames: [],
  },
  wagersByState: {
    id: 'wagers-by-state',
    objectKey: 'wagers-by-state/latest.json',
    cacheFilename: 'wagers-by-state.json',
    legacyFilenames: [],
  },
  customerProfiles: {
    id: 'customer-profiles',
    objectKey: 'customer-profiles/latest.json',
    cacheFilename: 'customer-profiles-harvest.json',
    legacyFilenames: ['customer_profiles_harvest.json'],
  },
} as const satisfies Record<string, R2SidecarFeedSpec>;

export const R2_CORE_OPS_FEEDS: ReadonlySet<string> = new Set([
  'live-wagers',
  'f402-bet-ticker',
  'wagers-by-state',
  'gslive-tally',
  'f402-weblog',
]);

export const R2_SIGV4_SENSITIVE_PARAMS: ReadonlySet<string> = new Set([
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'awsaccesskeyid',
  'signature',
]);

export const R2_URL_PATTERNS = {
  s3PathStyle: REMOTE_URL_PATTERNS.r2S3Endpoint,
  s3VirtualHosted: REMOTE_URL_PATTERNS.r2S3VirtualHosted,
  publicDev: REMOTE_URL_PATTERNS.r2PublicDev,
  canonicalUri: REMOTE_URL_PATTERNS.r2CanonicalUri,
  opsLatestFeed: new URLPattern({
    ...URL_PATTERN_NO_CREDS,
    pathname:
      '/:feed(customer-patterns|wagers-by-state|customer-profiles|live-wagers|f402-bet-ticker|gslive-tally|f402-weblog|ppm-live-ticks|capture-health)/:file',
    search: '',
    hash: '',
  }),
  opsManifest: new URLPattern({
    ...URL_PATTERN_NO_CREDS,
    pathname: '/manifests/:feed/:version',
    search: '',
    hash: '',
  }),
  casArtifact: new URLPattern({
    ...URL_PATTERN_NO_CREDS,
    pathname: '/artifacts/:artifact/:filename',
    search: '',
    hash: '',
  }),
  sanitizedSnapshot: new URLPattern({
    ...URL_PATTERN_NO_CREDS,
    pathname: '/:prefix(latest|snapshots)/:file',
    search: '',
    hash: '',
  }),
  localSidecarFile: new URLPattern({
    protocol: 'file',
    ...URL_PATTERN_STRICT_ORIGIN,
    hostname: '',
    pathname:
      '/*/:file(customer-patterns\\.json|wagers-by-state\\.json|customer-profiles-harvest\\.json|customer_profiles_harvest\\.json)',
    search: '',
    hash: '',
  }),
} as const;

export const R2_SEARCH_PATTERNS = {
  sigV4Signature: buildQueryParamPattern('x-amz-signature', { ignoreCase: true }),
  sigV4Credential: buildQueryParamPattern('x-amz-credential', { ignoreCase: true }),
  sigV4SecurityToken: buildQueryParamPattern('x-amz-security-token', { ignoreCase: true }),
  sigV4Expires: buildQueryParamPattern('x-amz-expires', {
    valuePattern: '[0-9]+',
    ignoreCase: true,
  }),
  versionId: buildQueryParamPattern('versionId'),
} as const;

export type R2ObjectKeyKind =
  'ops_latest_feed' | 'ops_manifest' | 'cas_artifact' | 'sanitized_snapshot' | 'other';

export interface ClassifiedR2ObjectKey {
  readonly key: string;
  readonly kind: R2ObjectKeyKind;
  readonly feed: string | null;
  readonly isCoreOpsFeed: boolean;
  readonly groups: Record<string, string | undefined>;
}

/** Separated bucket + object key identity (no server/protocol/headers mixed in). */
export interface R2ObjectTarget {
  readonly bucket: string;
  readonly key: string;
  readonly encodedPath: string;
  readonly classification: ClassifiedR2ObjectKey | null;
}

/** Separated canonical URL forms for one R2 object target. */
export interface R2CanonicalUrls {
  readonly r2: URL;
  readonly s3: URL;
  readonly http: URL | null;
  readonly public: URL | null;
}

export type R2ConfigSource = 'option' | 'r2-endpoint' | 's3-endpoint' | 'account-id';

/** Separated server/connection properties for an R2 S3-compatible endpoint (no bucket/key/headers). */
export interface R2ServerEndpoint {
  readonly source: R2ConfigSource;
  /** Canonical S3 API server address (protocol, hostname, port, host, origin, loopback/IP flags). */
  readonly server: ServerAddress;
  /** Endpoint address passed to `Bun.S3Client` (includes `<bucket>.` host when `virtualHosted: true`). */
  readonly s3ClientServer: ServerAddress;
  readonly accountId: string | null;
  readonly jurisdiction: R2Jurisdiction | null;
  readonly virtualHosted: boolean;
  readonly tls: RemoteTlsOptions;
  /** Optional public CDN / `r2.dev` server address, separated from its base path prefix. */
  readonly publicServer: ServerAddress | null;
  /** Normalized base path prefix on `publicServer` (e.g. `/reports` or `''`). */
  readonly publicBasePath: string;
}

/** Resolved endpoint + default bucket returned by `resolveR2ServerEndpoint`. */
export interface ResolvedR2Endpoint {
  readonly endpoint: R2ServerEndpoint;
  readonly bucket: string;
}

/** Ready-to-dispatch R2 HTTP request with cleanly separated url, server, headers, tls, and target. */
export interface R2SignedRequest {
  readonly method: 'GET' | 'PUT';
  readonly url: URL;
  readonly redactedUrl: string;
  readonly server: ServerAddress;
  readonly headers: Headers;
  readonly tls: RemoteTlsOptions;
  readonly target: R2ObjectTarget;
  readonly urls: R2CanonicalUrls;
}

export type R2UrlStyle =
  'path' | 'virtual_hosted' | 'public_dev' | 'r2_uri' | 's3_uri' | 'custom_http';

export interface ParsedR2UrlSearch {
  /** Raw query string without leading `?` (matches `URLPatternResult.search.input`). */
  readonly raw: string;
  /** Sorted unique query parameter names present on the URL (never includes secret values). */
  readonly paramNames: readonly string[];
  readonly isPresigned: boolean;
  readonly expiresSec: number | null;
  readonly versionId: string | null;
}

export interface ParsedR2Url {
  readonly style: R2UrlStyle;
  /** Canonical protocol name (`https`, `http`, `r2`, or `s3`). */
  readonly protocol: CanonicalProtocol;
  /** Canonical WHATWG `URL.protocol` (`https:`, `http:`, `r2:`, or `s3:`). */
  readonly urlProtocol: `${CanonicalProtocol}:`;
  /** True when the URL uses TLS (`https`). */
  readonly isSecure: boolean;
  readonly server: ServerAddress | null;
  readonly target: R2ObjectTarget | null;
  readonly urls: R2CanonicalUrls | null;
  readonly search: ParsedR2UrlSearch;
  readonly r2: {
    readonly accountId: string | null;
    readonly jurisdiction: R2Jurisdiction | null;
    readonly subdomain: string | null;
  };
  readonly isPresigned: boolean;
}

export interface R2EnvLike {
  readonly R2_ENDPOINT?: string;
  readonly S3_ENDPOINT?: string;
  readonly R2_ACCOUNT_ID?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly R2_JURISDICTION?: string;
  readonly R2_BUCKET?: string;
  readonly R2_PUBLIC_URL?: string;
  readonly R2_ACCESS_KEY_ID?: string;
  readonly R2_SECRET_ACCESS_KEY?: string;
  readonly AWS_ACCESS_KEY_ID?: string;
  readonly AWS_SECRET_ACCESS_KEY?: string;
}

const R2_ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const R2_BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
// eslint-disable-next-line no-control-regex -- intentionally rejecting ASCII control chars in object keys
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;

function isReservedJurisdiction(value: string): value is 'eu' | 'fedramp' {
  return value === 'eu' || value === 'fedramp';
}

export function normalizeR2AccountId(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!R2_ACCOUNT_ID_RE.test(normalized) || isReservedJurisdiction(normalized)) {
    throw new TypeError(`Invalid R2 account ID: ${JSON.stringify(raw)}`);
  }
  return normalized;
}

export function normalizeR2Jurisdiction(raw: string | undefined): R2Jurisdiction {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'default' || normalized === 'global') return 'default';
  if (normalized === 'eu' || normalized === 'fedramp') return normalized;
  throw new TypeError(
    `Invalid R2 jurisdiction: ${JSON.stringify(raw)} (expected default, eu, or fedramp)`,
  );
}

export function normalizeR2Bucket(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!R2_BUCKET_RE.test(normalized)) {
    throw new TypeError(`Invalid R2 bucket name: ${JSON.stringify(raw)}`);
  }
  return normalized;
}

export function normalizeR2ObjectKey(raw: string, options: { allowEmpty?: boolean } = {}): string {
  const trimmed = raw.trim().replace(/^\/+/, '');
  if (!trimmed) {
    if (options.allowEmpty) return '';
    throw new TypeError('R2 object key must be non-empty');
  }
  if (trimmed.includes('\\') || CONTROL_CHAR_RE.test(trimmed)) {
    throw new TypeError('R2 object key contains forbidden characters');
  }
  if (ENCODED_TRAVERSAL_RE.test(trimmed)) {
    throw new TypeError('R2 object key contains forbidden percent-encoded path token');
  }
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new TypeError(`Invalid R2 object key segment in ${JSON.stringify(raw)}`);
    }
  }
  return segments.join('/');
}

export function joinR2Key(...segments: readonly string[]): string {
  const cleaned: string[] = [];
  for (const segment of segments) {
    const trimmed = segment.trim().replace(/^\/+|\/+$/g, '');
    if (!trimmed) continue;
    cleaned.push(trimmed);
  }
  return normalizeR2ObjectKey(cleaned.join('/'));
}

export function encodeR2KeyPath(key: string): string {
  const normalized = normalizeR2ObjectKey(key);
  return normalized
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function decodeR2KeyPath(rawPathname: string): string {
  const trimmed = rawPathname.trim().replace(/^\/+/, '');
  if (!trimmed) return '';
  if (trimmed.includes('\\') || CONTROL_CHAR_RE.test(trimmed)) {
    throw new TypeError('R2 URL pathname contains forbidden characters');
  }
  if (ENCODED_TRAVERSAL_RE.test(trimmed)) {
    throw new TypeError('R2 URL pathname contains forbidden percent-encoded path token');
  }
  const decodedSegments: string[] = [];
  for (const segment of trimmed.split('/')) {
    if (!segment) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new TypeError('R2 URL pathname contains malformed percent-encoding');
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
      throw new TypeError('R2 URL pathname resolves to a traversal segment');
    }
    decodedSegments.push(decoded);
  }
  return normalizeR2ObjectKey(decodedSegments.join('/'), { allowEmpty: true });
}

export function classifyR2ObjectKey(key: string): ClassifiedR2ObjectKey {
  const normalized = normalizeR2ObjectKey(key);
  const input = { pathname: `/${normalized}` };

  const opsExec = R2_URL_PATTERNS.opsLatestFeed.exec(input);
  if (opsExec) {
    const feed = opsExec.pathname.groups.feed ?? null;
    return {
      key: normalized,
      kind: 'ops_latest_feed',
      feed,
      isCoreOpsFeed: feed !== null && R2_CORE_OPS_FEEDS.has(feed.toLowerCase()),
      groups: { ...opsExec.pathname.groups },
    };
  }

  const manifestExec = R2_URL_PATTERNS.opsManifest.exec(input);
  if (manifestExec) {
    const feed = manifestExec.pathname.groups.feed ?? null;
    return {
      key: normalized,
      kind: 'ops_manifest',
      feed,
      isCoreOpsFeed: false,
      groups: { ...manifestExec.pathname.groups },
    };
  }

  const casExec = R2_URL_PATTERNS.casArtifact.exec(input);
  if (casExec) {
    return {
      key: normalized,
      kind: 'cas_artifact',
      feed: casExec.pathname.groups.artifact ?? null,
      isCoreOpsFeed: false,
      groups: { ...casExec.pathname.groups },
    };
  }

  const snapExec = R2_URL_PATTERNS.sanitizedSnapshot.exec(input);
  if (snapExec) {
    return {
      key: normalized,
      kind: 'sanitized_snapshot',
      feed: snapExec.pathname.groups.prefix ?? null,
      isCoreOpsFeed: false,
      groups: { ...snapExec.pathname.groups },
    };
  }

  return {
    key: normalized,
    kind: 'other',
    feed: null,
    isCoreOpsFeed: false,
    groups: {},
  };
}

/** Builds a separated `R2ObjectTarget` (bucket, normalized key, encodedPath, classification). */
export function buildR2ObjectTarget(bucket: string, key = ''): R2ObjectTarget {
  const normalizedBucket = normalizeR2Bucket(bucket);
  const cleanKey = key ? normalizeR2ObjectKey(key, { allowEmpty: true }) : '';
  const encodedPath = cleanKey ? encodeR2KeyPath(cleanKey) : '';
  return {
    bucket: normalizedBucket,
    key: cleanKey,
    encodedPath,
    classification: cleanKey ? classifyR2ObjectKey(cleanKey) : null,
  };
}

function buildS3ServerAddress(options: {
  accountId: string;
  jurisdiction?: R2Jurisdiction;
  bucket?: string;
  virtualHosted?: boolean;
  protocol?: ServerProtocol;
  port?: number | string | null;
}): ServerAddress {
  const accountId = normalizeR2AccountId(options.accountId);
  const jurisdiction = normalizeR2Jurisdiction(options.jurisdiction);
  const baseHost =
    jurisdiction === 'default'
      ? `${accountId}.r2.cloudflarestorage.com`
      : `${accountId}.${jurisdiction}.r2.cloudflarestorage.com`;
  const hostname =
    options.virtualHosted && options.bucket
      ? `${normalizeR2Bucket(options.bucket)}.${baseHost}`
      : baseHost;
  return buildServerAddress({
    protocol: options.protocol ?? 'https',
    hostname,
    port: options.port,
  });
}

function ensureVirtualHostedServer(server: ServerAddress, bucket: string): ServerAddress {
  if (server.isIpLiteral) {
    throw new TypeError(
      `Virtual-hosted R2 style is not supported for IP-literal server hostname "${server.hostname}"`,
    );
  }
  const normalizedBucket = normalizeR2Bucket(bucket);
  if (server.hostname.startsWith(`${normalizedBucket}.`)) {
    return server;
  }
  return buildServerAddress({
    protocol: server.protocol,
    hostname: `${normalizedBucket}.${server.hostname}`,
    port: server.explicitPort,
  });
}

function normalizeBasePath(rawPathname: string): string {
  const trimmed = rawPathname.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function buildR2S3EndpointUrl(options: {
  accountId: string;
  jurisdiction?: R2Jurisdiction;
  bucket?: string;
  virtualHosted?: boolean;
  protocol?: ServerProtocol;
  port?: number | string | null;
}): URL {
  return new URL(buildS3ServerAddress(options).origin);
}

export function buildR2CanonicalUrl(options: {
  bucket: string;
  key?: string;
  /** Preferred explicit protocol (`r2` | `s3`). */
  protocol?: StorageProtocol;
  /** Alias for `protocol`. */
  scheme?: StorageProtocol;
}): URL {
  const rawProto = options.protocol ?? options.scheme ?? 'r2';
  const proto = parseStorageProtocol(rawProto);
  if (!proto) {
    throw new TypeError(`Invalid R2 storage protocol: ${JSON.stringify(rawProto)}`);
  }
  const target = buildR2ObjectTarget(options.bucket, options.key);
  return buildUrlFromParts({
    protocol: proto,
    hostname: target.bucket,
    pathname: target.encodedPath ? `/${target.encodedPath}` : undefined,
  });
}

export function buildR2ObjectUrl(options: {
  server?: ServerAddress;
  endpoint?: string | URL;
  accountId?: string;
  jurisdiction?: R2Jurisdiction;
  bucket: string;
  key?: string;
  virtualHosted?: boolean;
  allowHttp?: boolean;
  query?: Readonly<Record<string, QueryParamValue>>;
}): URL {
  const target = buildR2ObjectTarget(options.bucket, options.key);
  const virtualHosted = options.virtualHosted === true;

  let baseServer: ServerAddress;
  if (options.server) {
    requireProtocol(
      options.server.protocol,
      options.allowHttp === true ? ['http', 'https'] : ['https'],
      'R2 server',
    );
    baseServer = options.server;
  } else if (options.endpoint !== undefined) {
    const raw = options.endpoint instanceof URL ? options.endpoint.href : options.endpoint;
    const parsed = requireRemoteHttpUrl(raw, {
      allowHttp: options.allowHttp === true,
      label: 'R2 endpoint',
    });
    const addr = parseServerAddress(parsed);
    if (!addr) throw new TypeError('Invalid R2 endpoint: unable to resolve server address');
    baseServer = addr;
  } else if (options.accountId) {
    baseServer = buildS3ServerAddress({
      accountId: options.accountId,
      jurisdiction: options.jurisdiction,
      bucket: target.bucket,
      virtualHosted,
    });
  } else {
    throw new TypeError('buildR2ObjectUrl requires server, endpoint, or accountId');
  }

  const effectiveServer = virtualHosted
    ? ensureVirtualHostedServer(baseServer, target.bucket)
    : baseServer;

  const pathname = virtualHosted
    ? target.encodedPath
      ? `/${target.encodedPath}`
      : '/'
    : target.encodedPath
      ? `/${target.bucket}/${target.encodedPath}`
      : `/${target.bucket}`;

  const url = buildServerUrl(effectiveServer, pathname);
  if (options.query) {
    return withUrlQuery(url, options.query) ?? url;
  }
  return url;
}

export function buildR2PublicUrl(options: {
  publicServer?: ServerAddress;
  publicBasePath?: string;
  publicBaseUrl?: string | URL;
  key: string;
  allowHttp?: boolean;
  query?: Readonly<Record<string, QueryParamValue>>;
}): URL {
  let server: ServerAddress;
  let basePath: string;
  if (options.publicServer) {
    requireProtocol(
      options.publicServer.protocol,
      options.allowHttp === true ? ['http', 'https'] : ['https'],
      'R2 public server',
    );
    server = options.publicServer;
    basePath = normalizeBasePath(options.publicBasePath ?? '');
  } else if (options.publicBaseUrl !== undefined) {
    const raw =
      options.publicBaseUrl instanceof URL ? options.publicBaseUrl.href : options.publicBaseUrl;
    const parsed = requireRemoteHttpUrl(raw, {
      allowHttp: options.allowHttp === true,
      label: 'R2 public URL',
    });
    const addr = parseServerAddress(parsed);
    if (!addr) throw new TypeError('Invalid R2 public URL: unable to resolve server address');
    server = addr;
    basePath = normalizeBasePath(parsed.pathname);
  } else {
    throw new TypeError('buildR2PublicUrl requires publicServer or publicBaseUrl');
  }

  const encodedKey = encodeR2KeyPath(options.key);
  const pathname = basePath ? `${basePath}/${encodedKey}` : `/${encodedKey}`;
  const url = buildServerUrl(server, pathname);
  if (options.query) {
    return withUrlQuery(url, options.query) ?? url;
  }
  return url;
}

export function buildR2CanonicalUrls(options: {
  bucket: string;
  key?: string;
  server?: ServerAddress | null;
  virtualHosted?: boolean;
  allowHttp?: boolean;
  publicServer?: ServerAddress | null;
  publicBasePath?: string;
  publicBaseUrl?: string | URL;
  query?: Readonly<Record<string, QueryParamValue>>;
}): R2CanonicalUrls {
  const target = buildR2ObjectTarget(options.bucket, options.key);
  const r2 = buildR2CanonicalUrl({ bucket: target.bucket, key: target.key, scheme: 'r2' });
  const s3 = buildR2CanonicalUrl({ bucket: target.bucket, key: target.key, scheme: 's3' });
  const http = options.server
    ? buildR2ObjectUrl({
        server: options.server,
        bucket: target.bucket,
        key: target.key,
        virtualHosted: options.virtualHosted,
        allowHttp: options.allowHttp ?? true,
        ...(options.query ? { query: options.query } : {}),
      })
    : null;
  let publicUrl: URL | null = null;
  if (target.key) {
    if (options.publicServer) {
      publicUrl = buildR2PublicUrl({
        publicServer: options.publicServer,
        publicBasePath: options.publicBasePath,
        key: target.key,
        allowHttp: options.allowHttp ?? false,
        ...(options.query ? { query: options.query } : {}),
      });
    } else if (options.publicBaseUrl !== undefined) {
      publicUrl = buildR2PublicUrl({
        publicBaseUrl: options.publicBaseUrl,
        key: target.key,
        allowHttp: options.allowHttp ?? false,
        ...(options.query ? { query: options.query } : {}),
      });
    }
  }
  return { r2, s3, http, public: publicUrl };
}

export function buildR2LocalSidecarUrl(dirOrFilePath: string, filename?: string): URL {
  const target = filename ? resolve(join(dirOrFilePath, filename)) : resolve(dirOrFilePath);
  return Bun.pathToFileURL(target);
}

export function fromR2LocalSidecarUrl(fileUrl: string | URL): string {
  const parsed = fileUrl instanceof URL ? fileUrl : URL.parse(fileUrl.trim());
  if (!parsed) {
    throw new TypeError('Expected a valid file: URL for local R2 sidecar path');
  }
  requireProtocol(parsed, ['file'], 'local R2 sidecar URL');
  return Bun.fileURLToPath(parsed);
}

export function matchR2KeyGlob(key: string, pattern: string): boolean {
  const normalized = normalizeR2ObjectKey(key);
  return new Bun.Glob(pattern).match(normalized);
}

function safeBucket(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return normalizeR2Bucket(raw);
  } catch {
    return null;
  }
}

function safeDecodeKey(raw: string | undefined): string | null {
  if (!raw) return '';
  try {
    return decodeR2KeyPath(raw);
  } catch {
    return null;
  }
}

function hasRawUnsafePathname(raw: string): boolean {
  const withoutScheme = raw.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const slashIdx = withoutScheme.indexOf('/');
  if (slashIdx === -1) return false;
  const afterHost = withoutScheme.slice(slashIdx);
  const q = afterHost.indexOf('?');
  const h = afterHost.indexOf('#');
  const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h);
  const rawPathname = cut === -1 ? afterHost : afterHost.slice(0, cut);
  if (rawPathname.includes('\\') || ENCODED_TRAVERSAL_RE.test(rawPathname)) return true;
  if (CONTROL_CHAR_RE.test(rawPathname)) return true;
  return rawPathname.split('/').some((seg) => seg === '.' || seg === '..');
}

function parseR2UrlSearch(url: URL): ParsedR2UrlSearch {
  const names = new Set<string>();
  let isPresigned = false;
  for (const name of url.searchParams.keys()) {
    names.add(name);
    if (R2_SIGV4_SENSITIVE_PARAMS.has(name.toLowerCase())) {
      isPresigned = true;
    }
  }
  const expiresRaw = readQueryParam(url, 'x-amz-expires', { caseInsensitive: true });
  const expiresParsed = expiresRaw !== null && /^\d+$/.test(expiresRaw) ? Number(expiresRaw) : null;
  const versionId = readQueryParam(url, 'versionId');
  return {
    raw: url.search.startsWith('?') ? url.search.slice(1) : url.search,
    paramNames: [...names].sort((a, b) => a.localeCompare(b)),
    isPresigned,
    expiresSec: expiresParsed,
    versionId: versionId || null,
  };
}

export function parseR2Url(
  raw: string | URL,
  options?: { allowCustomEndpoint?: boolean },
): ParsedR2Url | null {
  if (typeof raw === 'string' && hasRawUnsafePathname(raw.trim())) return null;
  const parsed = raw instanceof URL ? URL.parse(raw.href) : parseRemoteUrl(raw);
  if (!parsed) return null;
  // Never accept embedded credentials in any R2 URL form (including custom_http).
  if (parsed.username || parsed.password) return null;

  const search = parseR2UrlSearch(parsed);
  const isPresigned = search.isPresigned;
  const parsedServer = parseServerAddress(parsed);

  // Match path-style before virtual-hosted so `<acct>.eu.r2.cloudflarestorage.com`
  // is never misclassified as virtual-hosted with account='eu'.
  const pathExec = R2_URL_PATTERNS.s3PathStyle.exec(parsed);
  if (pathExec && parsedServer) {
    const accountId = pathExec.hostname.groups.account?.toLowerCase() ?? null;
    if (!accountId || isReservedJurisdiction(accountId)) return null;
    const rawJurisdiction = pathExec.hostname.groups.jurisdiction?.toLowerCase();
    const jurisdiction: R2Jurisdiction =
      rawJurisdiction === 'eu' || rawJurisdiction === 'fedramp' ? rawJurisdiction : 'default';
    const rawBucket = pathExec.pathname.groups.bucket;
    const bucket = rawBucket ? safeBucket(rawBucket) : null;
    if (rawBucket && !bucket) return null;
    const key = safeDecodeKey(pathExec.pathname.groups.key);
    if (key === null) return null;
    const target = bucket ? buildR2ObjectTarget(bucket, key) : null;
    const urls = target
      ? buildR2CanonicalUrls({
          bucket: target.bucket,
          key: target.key,
          server: parsedServer,
          virtualHosted: false,
        })
      : null;
    return {
      style: 'path',
      protocol: parsedServer.protocol,
      urlProtocol: parsedServer.urlProtocol,
      isSecure: parsedServer.isSecure,
      server: parsedServer,
      target,
      urls,
      search,
      r2: { accountId, jurisdiction, subdomain: null },
      isPresigned,
    };
  }

  const vhostExec = R2_URL_PATTERNS.s3VirtualHosted.exec(parsed);
  if (vhostExec && parsedServer) {
    const accountId = vhostExec.hostname.groups.account?.toLowerCase() ?? null;
    if (!accountId || isReservedJurisdiction(accountId)) return null;
    const bucket = safeBucket(vhostExec.hostname.groups.bucket);
    if (!bucket) return null;
    const rawJurisdiction = vhostExec.hostname.groups.jurisdiction?.toLowerCase();
    const jurisdiction: R2Jurisdiction =
      rawJurisdiction === 'eu' || rawJurisdiction === 'fedramp' ? rawJurisdiction : 'default';
    const key = safeDecodeKey(vhostExec.pathname.groups.key);
    if (key === null) return null;
    const apiServer = buildS3ServerAddress({
      accountId,
      jurisdiction,
      protocol: parsedServer.protocol,
      port: parsedServer.explicitPort,
    });
    const target = buildR2ObjectTarget(bucket, key);
    const urls = buildR2CanonicalUrls({
      bucket: target.bucket,
      key: target.key,
      server: apiServer,
      virtualHosted: true,
    });
    return {
      style: 'virtual_hosted',
      protocol: apiServer.protocol,
      urlProtocol: apiServer.urlProtocol,
      isSecure: apiServer.isSecure,
      server: apiServer,
      target,
      urls,
      search,
      r2: { accountId, jurisdiction, subdomain: null },
      isPresigned,
    };
  }

  const devExec = R2_URL_PATTERNS.publicDev.exec(parsed);
  if (devExec && parsedServer) {
    const subdomain = devExec.hostname.groups.subdomain?.toLowerCase() ?? null;
    const key = safeDecodeKey(devExec.pathname.groups.key);
    if (key === null) return null;
    return {
      style: 'public_dev',
      protocol: parsedServer.protocol,
      urlProtocol: parsedServer.urlProtocol,
      isSecure: parsedServer.isSecure,
      server: parsedServer,
      target: null,
      urls: null,
      search,
      r2: { accountId: null, jurisdiction: null, subdomain },
      isPresigned,
    };
  }

  const uriExec = R2_URL_PATTERNS.canonicalUri.exec(parsed);
  if (uriExec) {
    const scheme = uriExec.protocol.groups.scheme === 's3' ? 's3' : 'r2';
    const bucket = safeBucket(uriExec.hostname.groups.bucket);
    if (!bucket) return null;
    const key = safeDecodeKey(uriExec.pathname.groups.key);
    if (key === null) return null;
    const target = buildR2ObjectTarget(bucket, key);
    const urls = buildR2CanonicalUrls({ bucket: target.bucket, key: target.key });
    return {
      style: scheme === 's3' ? 's3_uri' : 'r2_uri',
      protocol: scheme,
      urlProtocol: toUrlProtocol(scheme) as `${CanonicalProtocol}:`,
      isSecure: isSecureProtocol(scheme),
      server: null,
      target,
      urls,
      search,
      r2: { accountId: null, jurisdiction: null, subdomain: null },
      isPresigned: false,
    };
  }

  if (options?.allowCustomEndpoint && parsedServer) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const rawBucket = segments[0];
    const bucket = rawBucket ? safeBucket(rawBucket) : null;
    if (rawBucket && !bucket) return null;
    const key = safeDecodeKey(segments.slice(1).join('/'));
    if (key === null) return null;
    const target = bucket ? buildR2ObjectTarget(bucket, key) : null;
    const urls = target
      ? buildR2CanonicalUrls({
          bucket: target.bucket,
          key: target.key,
          server: parsedServer,
          virtualHosted: false,
          allowHttp: true,
        })
      : null;
    return {
      style: 'custom_http',
      protocol: parsedServer.protocol,
      urlProtocol: parsedServer.urlProtocol,
      isSecure: parsedServer.isSecure,
      server: parsedServer,
      target,
      urls,
      search,
      r2: { accountId: null, jurisdiction: null, subdomain: null },
      isPresigned,
    };
  }

  return null;
}

export function redactR2PresignedUrl(rawUrl: string | URL): string {
  const raw = rawUrl instanceof URL ? rawUrl.href : rawUrl;
  const parsed = rawUrl instanceof URL ? URL.parse(rawUrl.href) : parseRemoteUrl(rawUrl);
  if (!parsed) return raw;
  const sensitiveKeys: string[] = [];
  for (const name of parsed.searchParams.keys()) {
    if (R2_SIGV4_SENSITIVE_PARAMS.has(name.toLowerCase())) {
      sensitiveKeys.push(name);
    }
  }
  const hadCreds = Boolean(parsed.username || parsed.password);
  if (hadCreds) {
    parsed.username = '';
    parsed.password = '';
  }
  if (sensitiveKeys.length === 0) {
    return hadCreds ? parsed.toString() : raw;
  }
  return redactUrlQueryParams(parsed, sensitiveKeys, 'REDACTED');
}

export interface ResolveR2EndpointConfigOptions {
  readonly endpoint?: string;
  readonly server?: ServerAddress;
  readonly accountId?: string;
  readonly jurisdiction?: R2Jurisdiction;
  readonly bucket?: string;
  readonly virtualHosted?: boolean;
  readonly publicBaseUrl?: string;
}

/**
 * Resolves separated `R2ServerEndpoint` (server, s3ClientServer, publicServer,
 * publicBasePath, tls) and target `bucket` from explicit options or env vars.
 */
export function resolveR2ServerEndpoint(
  env?: R2EnvLike,
  options: ResolveR2EndpointConfigOptions = {},
): ResolvedR2Endpoint | null {
  const optEndpoint = options.endpoint?.trim();
  const r2Endpoint = env?.R2_ENDPOINT?.trim();
  const s3Endpoint = env?.S3_ENDPOINT?.trim();
  const rawEndpoint = optEndpoint || r2Endpoint || s3Endpoint || '';

  const optAccountId = options.accountId?.trim();
  const envAccountId = env?.R2_ACCOUNT_ID?.trim() || env?.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
  const rawAccountId = optAccountId || envAccountId;

  const rawJurisdiction = options.jurisdiction ?? env?.R2_JURISDICTION;
  const explicitVirtualHosted = options.virtualHosted;

  let source: R2ConfigSource;
  let server: ServerAddress;
  let accountId: string | null = null;
  let jurisdiction: R2Jurisdiction | null = null;
  let embeddedBucket: string | null = null;
  let virtualHosted = explicitVirtualHosted === true;

  if (options.server) {
    source = 'option';
    server = options.server;
    const r2Meta = parseR2Url(server.origin);
    if (r2Meta && (r2Meta.style === 'path' || r2Meta.style === 'virtual_hosted')) {
      accountId = r2Meta.r2.accountId;
      jurisdiction = r2Meta.r2.jurisdiction;
      server = r2Meta.server ?? server;
      if (r2Meta.target) embeddedBucket = r2Meta.target.bucket;
      if (explicitVirtualHosted === undefined && r2Meta.style === 'virtual_hosted') {
        virtualHosted = true;
      }
    }
  } else if (rawEndpoint) {
    source = optEndpoint ? 'option' : r2Endpoint ? 'r2-endpoint' : 's3-endpoint';
    const parsed = requireRemoteHttpUrl(rawEndpoint, { allowHttp: true, label: 'R2_ENDPOINT' });
    const r2Meta = parseR2Url(parsed, { allowCustomEndpoint: true });
    if (r2Meta && (r2Meta.style === 'path' || r2Meta.style === 'virtual_hosted')) {
      accountId = r2Meta.r2.accountId;
      jurisdiction = r2Meta.r2.jurisdiction;
      server = r2Meta.server!;
      if (r2Meta.target) embeddedBucket = r2Meta.target.bucket;
      if (explicitVirtualHosted === undefined && r2Meta.style === 'virtual_hosted') {
        virtualHosted = true;
      }
    } else if (r2Meta?.style === 'custom_http' && r2Meta.server) {
      server = r2Meta.server;
      if (r2Meta.target) embeddedBucket = r2Meta.target.bucket;
    } else {
      const addr = parseServerAddress(parsed);
      if (!addr) throw new TypeError('Invalid R2_ENDPOINT: unable to parse server address');
      server = addr;
    }
  } else if (rawAccountId) {
    source = optAccountId ? 'option' : 'account-id';
    accountId = normalizeR2AccountId(rawAccountId);
    jurisdiction = normalizeR2Jurisdiction(rawJurisdiction);
    server = buildS3ServerAddress({ accountId, jurisdiction });
  } else {
    return null;
  }

  const bucketRaw =
    options.bucket?.trim() || env?.R2_BUCKET?.trim() || embeddedBucket || DEFAULT_R2_OPS_BUCKET;
  const bucket = normalizeR2Bucket(bucketRaw);

  const s3ClientServer = virtualHosted ? ensureVirtualHostedServer(server, bucket) : server;

  const rawPublic = options.publicBaseUrl?.trim() || env?.R2_PUBLIC_URL?.trim() || '';
  let publicServer: ServerAddress | null = null;
  let publicBasePath = '';
  if (rawPublic) {
    const parsedPublic = requireRemoteHttpUrl(rawPublic, {
      allowHttp: false,
      label: 'R2_PUBLIC_URL',
    });
    publicServer = parseServerAddress(parsedPublic);
    publicBasePath = normalizeBasePath(parsedPublic.pathname);
  }

  return {
    endpoint: {
      source,
      server,
      s3ClientServer,
      accountId,
      jurisdiction,
      virtualHosted,
      tls: buildRemoteTlsFetchOptions(s3ClientServer.origin),
      publicServer,
      publicBasePath,
    },
    bucket,
  };
}

export interface CreateR2S3ClientOptions extends ResolveR2EndpointConfigOptions {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly env?: R2EnvLike;
}

export interface R2SignedPutOptions extends Omit<R2CasHeadersOptions, 'writeId'> {
  readonly writeId?: string;
  readonly expiresIn?: number;
  readonly extraHeaders?: HttpHeadersInit;
}

export interface R2SignedGetOptions {
  readonly expiresIn?: number;
  readonly extraHeaders?: HttpHeadersInit;
}

export interface R2S3ClientBundle {
  readonly client: Bun.S3Client;
  readonly endpoint: R2ServerEndpoint;
  readonly bucket: string;
  target(key: string): R2ObjectTarget;
  urls(key: string, query?: Readonly<Record<string, QueryParamValue>>): R2CanonicalUrls;
  presignPut(key: string, options?: { expiresIn?: number; type?: string }): URL;
  presignGet(key: string, options?: { expiresIn?: number }): URL;
  buildPutRequest(key: string, options?: R2SignedPutOptions): R2SignedRequest;
  buildGetRequest(key: string, options?: R2SignedGetOptions): R2SignedRequest;
}

export function createR2S3Client(options: CreateR2S3ClientOptions): R2S3ClientBundle {
  const accessKeyId = options.accessKeyId.trim();
  const secretAccessKey = options.secretAccessKey.trim();
  if (!accessKeyId || !secretAccessKey) {
    throw new TypeError('createR2S3Client requires non-empty accessKeyId and secretAccessKey');
  }
  const resolved = resolveR2ServerEndpoint(options.env, {
    endpoint: options.endpoint,
    server: options.server,
    accountId: options.accountId,
    jurisdiction: options.jurisdiction,
    bucket: options.bucket,
    virtualHosted: options.virtualHosted,
    publicBaseUrl: options.publicBaseUrl,
  });
  if (!resolved) {
    throw new TypeError(
      'R2 client requires R2_ENDPOINT (or S3_ENDPOINT) or R2_ACCOUNT_ID (or CLOUDFLARE_ACCOUNT_ID)',
    );
  }
  const { endpoint, bucket } = resolved;

  const client = new Bun.S3Client({
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint: endpoint.s3ClientServer.origin,
    region: 'auto',
    ...(endpoint.virtualHosted ? { virtualHostedStyle: true } : {}),
  });

  const makeTarget = (key: string): R2ObjectTarget => buildR2ObjectTarget(bucket, key);
  const makeUrls = (
    key: string,
    query?: Readonly<Record<string, QueryParamValue>>,
  ): R2CanonicalUrls =>
    buildR2CanonicalUrls({
      bucket,
      key,
      server: endpoint.server,
      virtualHosted: endpoint.virtualHosted,
      allowHttp: true,
      publicServer: endpoint.publicServer,
      publicBasePath: endpoint.publicBasePath,
      ...(query ? { query } : {}),
    });

  const presignPut = (key: string, presignOpts?: { expiresIn?: number; type?: string }): URL => {
    const normalizedKey = normalizeR2ObjectKey(key);
    return new URL(
      client.presign(normalizedKey, {
        method: 'PUT',
        expiresIn: presignOpts?.expiresIn ?? 300,
        ...(presignOpts?.type ? { type: presignOpts.type } : {}),
      }),
    );
  };

  const presignGet = (key: string, presignOpts?: { expiresIn?: number }): URL => {
    const normalizedKey = normalizeR2ObjectKey(key);
    return new URL(
      client.presign(normalizedKey, {
        method: 'GET',
        expiresIn: presignOpts?.expiresIn ?? 300,
      }),
    );
  };

  return {
    client,
    endpoint,
    bucket,
    target: makeTarget,
    urls: makeUrls,
    presignPut,
    presignGet,
    buildPutRequest(key, putOpts = {}) {
      const target = makeTarget(key);
      const urls = makeUrls(target.key);
      const writeId = putOpts.writeId?.trim() || Bun.randomUUIDv7();
      const casHeaders = buildR2CasHeaders({
        ifNoneMatch: putOpts.ifMatch ? false : (putOpts.ifNoneMatch ?? true),
        ...(putOpts.ifMatch ? { ifMatch: putOpts.ifMatch } : {}),
        writeId,
        contentType: putOpts.contentType,
        cacheControl: putOpts.cacheControl,
        metadata: putOpts.metadata,
      });
      const headers = mergeHeaders(casHeaders, putOpts.extraHeaders);
      const url = presignPut(target.key, { expiresIn: putOpts.expiresIn ?? 300 });
      return {
        method: 'PUT',
        url,
        redactedUrl: redactR2PresignedUrl(url),
        server: endpoint.s3ClientServer,
        headers,
        tls: endpoint.tls,
        target,
        urls,
      };
    },
    buildGetRequest(key, getOpts = {}) {
      const target = makeTarget(key);
      const urls = makeUrls(target.key);
      const headers = mergeHeaders(getOpts.extraHeaders);
      const url = presignGet(target.key, { expiresIn: getOpts.expiresIn ?? 300 });
      return {
        method: 'GET',
        url,
        redactedUrl: redactR2PresignedUrl(url),
        server: endpoint.s3ClientServer,
        headers,
        tls: endpoint.tls,
        target,
        urls,
      };
    },
  };
}
