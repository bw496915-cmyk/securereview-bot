/**
 * Fetches a remote image and transcodes it to WebP via native Bun.Image:
 *   const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
 *   const webp = await new Bun.Image(bytes).webp().bytes();
 *
 * Simplified native response decoding per Bun's Response.bytes():
 *   const img = new Bun.Image(await res.bytes(), { maxPixels: 4096 * 4096 });
 *
 * Hardened defaults for untrusted remote URLs (no silent fallbacks):
 * - HTTPS required unless `allowHttp: true`; embedded userinfo credentials rejected.
 * - Loopback / RFC1918 private / link-local metadata hosts rejected unless `allowPrivateHosts: true`.
 * - `redirect: 'error'` plus optional `allowedHosts` allowlist and DNS resolved-IP pre-check (rejects any private result).
 * - `AbortSignal.timeout` request timeout, max compressed byte cap, and Bun.Image `maxPixels` cap
 *   (checked before pixel allocation to reject decompression bombs).
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const DEFAULT_MAX_IMAGE_PIXELS = 4096 * 4096;
export const DEFAULT_PROXY_MAX_PIXELS = 2048 * 2048;

export type ResolveHostAddresses = (hostname: string) => Promise<string[]>;

export interface HostGuardOptions {
  allowPrivateHosts?: boolean;
  /** Exact host or parent-domain suffix allowlist (e.g. 'example.com' allows example.com & cdn.example.com). Empty array denies all. */
  allowedHosts?: readonly string[];
  /** Injectable DNS A/AAAA resolver for hermetic tests. */
  resolveAddresses?: ResolveHostAddresses;
  /** Whether to run DNS resolution pre-check (defaults true for production fetch, false for mocked fetchImpl). */
  runDnsCheck?: boolean;
}

export interface FetchWebpOptions extends HostGuardOptions {
  width?: number;
  height?: number;
  quality?: number;
  maxBytes?: number;
  maxPixels?: number;
  timeoutMs?: number;
  allowHttp?: boolean;
  signal?: AbortSignal;
  /** Injectable for hermetic tests — defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

function parseIpv4(raw: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) return null;
  const nums = m.slice(1, 5).map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function parseIpv6(raw: string): number[] | null {
  let s = raw
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(':')) return null;
  const v4tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (v4tail) {
    const v4 = parseIpv4(v4tail[1]!);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = s.slice(0, -v4tail[1]!.length) + hi + ':' + lo;
  }
  if (s.split('::').length > 2) return null;
  const hasDouble = s.includes('::');
  const [leftRaw, rightRaw] = hasDouble ? s.split('::') : [s, ''];
  if (leftRaw === undefined || rightRaw === undefined) return null;
  const left = leftRaw ? leftRaw.split(':') : [];
  const right = rightRaw ? rightRaw.split(':') : [];
  if (left.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  if (right.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const total = left.length + right.length;
  if (hasDouble ? total > 7 : total !== 8) return null;
  const groups = [
    ...left.map((g) => Number.parseInt(g, 16)),
    ...Array.from({ length: 8 - total }, () => 0),
    ...right.map((g) => Number.parseInt(g, 16)),
  ];
  return groups.length === 8 ? groups : null;
}

function embeddedIpv4FromGroups(
  g: readonly number[],
  offset: number,
): [number, number, number, number] {
  const hi = g[offset] ?? 0;
  const lo = g[offset + 1] ?? 0;
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

function isPrivateIpv4(a: number, b: number): boolean {
  // RFC 6890 special-purpose ranges + cloud metadata / CGNAT.
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a >= 224) return true; // non-unicast: multicast 224/4, reserved 240/4, broadcast
  return false;
}

/** CIDR-accurate private/loopback/link-local/CGNAT check (handles all IPv4-mapped IPv6 forms). */
export function isPrivateOrSpecialAddress(rawAddress: string): boolean {
  const raw = rawAddress
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const v4 = parseIpv4(raw);
  if (v4) return isPrivateIpv4(v4[0], v4[1]);
  if (!raw.includes(':')) return false;
  const g = parseIpv6(raw);
  if (!g) return true; // malformed IPv6-looking input: fail closed
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  // IPv4-mapped ::ffff:0:0/96: classify by the embedded IPv4 destination (blocks private, allows public).
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const [a, b] = embeddedIpv4FromGroups(g, 6);
    return isPrivateIpv4(a, b);
  }
  if (g.slice(0, 6).every((x) => x === 0)) return true; // deprecated ::/96 IPv4-compatible (incl. loopback/mapped edge forms)
  // NAT64 64:ff9b::/96 embeds an IPv4 destination.
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    const [a, b] = embeddedIpv4FromGroups(g, 6);
    return isPrivateIpv4(a, b);
  }
  // 6to4 2002::/16 embeds an IPv4 address in groups 1-2.
  if (g[0] === 0x2002) {
    const [a, b] = embeddedIpv4FromGroups(g, 1);
    if (isPrivateIpv4(a, b)) return true;
  }
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

import { resolveRemoteTlsServerName } from './remote-url.ts';

export interface PinnedFetchTarget {
  address: string;
  family: 4 | 6;
  hostname: string;
}

export interface PinnedFetchRequest {
  url: string;
  headers: Record<string, string>;
  tls?: { serverName: string };
  proxy?: false;
}

/**
 * Builds an outbound request pinned to the already-validated IP.
 * The original hostname is preserved in Host and (for HTTPS) Bun 1.5 canonical `tls.serverName`
 * with `proxy: false` so DNS cannot be re-resolved or proxied by IP literal.
 */
export function buildPinnedFetchRequest(
  url: URL,
  target: PinnedFetchTarget | null,
  baseHeaders: Record<string, string> = {},
): PinnedFetchRequest {
  if (!target) return { url: url.href, headers: { ...baseHeaders } };
  const originalHost = url.host;
  const originalHostname = resolveRemoteTlsServerName(url);
  // An IP-literal URL is already pinned; leave it untouched.
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) {
    return { url: url.href, headers: { ...baseHeaders } };
  }
  const pinned = new URL(url.href);
  pinned.hostname = target.family === 6 ? `[${target.address}]` : target.address;
  return {
    url: pinned.href,
    headers: { ...baseHeaders, Host: originalHost },
    ...(url.protocol === 'https:' && originalHostname
      ? { tls: { serverName: originalHostname }, proxy: false as const }
      : {}),
  };
}

export interface FetchWebpResult {
  webp: Uint8Array;
  sourceBytes: number;
  webpBytes: number;
  width: number;
  height: number;
  contentType: string;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  return isIP(host) !== 0 && isPrivateOrSpecialAddress(host);
}

/**
 * Enforces optional hostname allowlist and DNS resolved-IP pre-flight check.
 * Returns the validated address that callers must pin on the outbound request.
 */
export async function resolveAllowedFetchTarget(
  url: URL,
  options: HostGuardOptions = {},
): Promise<PinnedFetchTarget | null> {
  const allowed = options.allowedHosts;
  if (allowed !== undefined) {
    const h = url.hostname.toLowerCase().replace(/\.$/, '');
    const ok = allowed.some((entry) => {
      const e = entry.trim().toLowerCase().replace(/\.$/, '');
      return e.length > 0 && (h === e || h.endsWith('.' + e));
    });
    if (!ok) {
      throw new Error(`Image URL host "${url.hostname}" is not on the allowedHosts allowlist`);
    }
  }
  if (options.allowPrivateHosts) return null;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literalFamily = isIP(host);
  if (literalFamily !== 0) {
    if (isPrivateOrSpecialAddress(host)) {
      throw new Error(`Image URL IP "${host}" is private/loopback/link-local and blocked`);
    }
    return { address: host, family: literalFamily === 6 ? 6 : 4, hostname: host };
  }
  if (isBlockedPrivateHost(host)) {
    throw new Error(`Image URL host "${url.hostname}" is private/loopback/link-local and blocked`);
  }
  const runDns = options.runDnsCheck ?? true;
  if (!runDns) return null;

  const resolver: ResolveHostAddresses =
    options.resolveAddresses ??
    (async (name: string) => {
      const records = await lookup(name, { all: true, verbatim: true });
      return records.map((r) => r.address);
    });
  let addresses: string[];
  try {
    addresses = await resolver(host);
  } catch (err) {
    throw new Error(`DNS lookup failed for image host "${host}"`, { cause: err });
  }
  if (addresses.length === 0) {
    throw new Error(`DNS lookup returned no addresses for image host "${host}"`);
  }
  const bad = addresses.find((a) => isPrivateOrSpecialAddress(a));
  if (bad) {
    throw new Error(`Image host "${host}" resolves to blocked private/loopback address ${bad}`);
  }
  const chosen = addresses[0]!;
  const chosenClean = chosen.replace(/^\[|\]$/g, '');
  if (isIP(chosenClean) === 0) {
    throw new Error(`Image host "${host}" resolver returned non-IP address "${chosen}"`);
  }
  const family = isIP(chosenClean) === 6 ? 6 : 4;
  return { address: chosen.replace(/^\[|\]$/g, ''), family, hostname: host };
}

/** Back-compat wrapper; validation without returning the pinned target. */
export async function assertHostAllowedForFetch(
  url: URL,
  options: HostGuardOptions = {},
): Promise<void> {
  await resolveAllowedFetchTarget(url, options);
}

export function validateRemoteImageUrl(
  rawUrl: string,
  allowHttp = false,
  allowPrivateHosts = false,
): string {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch (err) {
    throw new Error('Invalid image URL: must be an absolute http(s) URL', { cause: err });
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new Error(`Image URL must use https${allowHttp ? ' or http' : ''} (got ${url.protocol})`);
  }
  if (url.username || url.password) {
    throw new Error('Image URL must not embed username/password credentials');
  }
  if (!allowPrivateHosts && isBlockedPrivateHost(url.hostname)) {
    throw new Error(`Image URL host "${url.hostname}" is private/loopback/link-local and blocked`);
  }
  return url.href;
}

export async function fetchImageAsWebp(
  rawUrl: string,
  options: FetchWebpOptions = {},
): Promise<FetchWebpResult> {
  const url = validateRemoteImageUrl(
    rawUrl,
    options.allowHttp ?? false,
    options.allowPrivateHosts ?? false,
  );
  const pinnedTarget = await resolveAllowedFetchTarget(new URL(url), {
    allowPrivateHosts: options.allowPrivateHosts,
    allowedHosts: options.allowedHosts,
    resolveAddresses: options.resolveAddresses,
    // Run DNS pre-check on real fetch by default; mocked fetchImpl runs it only if resolver explicitly injected.
    runDnsCheck: !options.fetchImpl || options.resolveAddresses !== undefined,
  });
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const maxPixels = options.maxPixels ?? DEFAULT_MAX_IMAGE_PIXELS; // 4096*4096 (~67 MiB RGBA) vs Bun's ~1 GiB default
  if (!Number.isInteger(maxBytes) || maxBytes < 1)
    throw new Error('maxBytes must be a positive integer');
  if (!Number.isInteger(maxPixels) || maxPixels < 1) {
    throw new Error('maxPixels must be a positive integer');
  }
  for (const [label, val] of [
    ['width', options.width],
    ['height', options.height],
  ] as const) {
    if (val !== undefined && (!Number.isInteger(val) || val < 1 || val > 4096)) {
      throw new Error(`${label} must be an integer between 1 and 4096 (got ${val})`);
    }
  }

  const timeoutMs = options.timeoutMs ?? 10_000;
  const signal = options.signal
    ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal])
    : AbortSignal.timeout(timeoutMs);

  const doFetch = options.fetchImpl ?? fetch;
  const pinned = buildPinnedFetchRequest(new URL(url), pinnedTarget, {
    accept: 'image/png, image/webp, image/jpeg;q=0.9, image/*;q=0.5',
  });
  const fetchInit: RequestInit & { tls?: { serverName: string }; proxy?: false } = {
    method: 'GET',
    redirect: 'error',
    signal,
    headers: pinned.headers,
  };
  if (pinned.tls) fetchInit.tls = pinned.tls;
  if (pinned.proxy === false) fetchInit.proxy = false;
  const res = await doFetch(pinned.url, fetchInit);
  if (!res.ok) {
    throw new Error(`Image fetch failed with HTTP ${res.status} for ${new URL(url).hostname}`);
  }

  const declaredLen = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error(`Image Content-Length ${declaredLen} exceeds maxBytes=${maxBytes}`);
  }

  const bytes = await res.bytes();
  if (bytes.byteLength === 0) throw new Error('Fetched image body is empty (0 bytes)');
  if (bytes.byteLength > maxBytes) {
    throw new Error(`Fetched image byte length ${bytes.byteLength} exceeds maxBytes=${maxBytes}`);
  }

  let img = new Bun.Image(bytes, { maxPixels });
  if (options.width !== undefined || options.height !== undefined) {
    const w = options.width ?? 64;
    const h = options.height ?? w;
    img = img.resize(w, h);
  }
  const quality = Math.max(40, Math.min(100, Math.floor(options.quality ?? 90)));
  const webp = await img.webp({ quality }).bytes();
  const meta = await new Bun.Image(webp).metadata();
  if (meta.format !== 'webp' || meta.width < 1 || meta.height < 1) {
    throw new Error(`Transcoded output failed WebP verification (format=${meta.format})`);
  }

  return {
    webp,
    sourceBytes: bytes.byteLength,
    webpBytes: webp.byteLength,
    width: meta.width,
    height: meta.height,
    contentType: 'image/webp',
  };
}

export interface ImageWebpProxyOptions extends HostGuardOptions {
  maxPixels?: number;
  quality?: number;
  timeoutMs?: number;
  maxBytes?: number;
  allowHttp?: boolean;
  fetchImpl?: typeof fetch;
}

const PROXY_TEXT_HEADERS = { 'content-type': 'text/plain; charset=utf-8' };

/**
 * Proxy-friendly WebP response builder using native Bun.Image .blob() output:
 * Content-Type: image/webp is set explicitly in Response headers.
 * - Invalid/blocked URL -> 400 before fetch
 * - Upstream non-OK -> cancels body, 502 "Upstream error: <status>"
 * - Oversize Content-Length/body -> cancels body when unread, 413
 * - Undecodable or maxPixels-exceeding image -> 422
 * - Success -> 200 image/webp with nosniff and cache-control: public, max-age=3600
 */
export async function fetchImageWebpProxyResponse(
  rawUrl: string,
  options: ImageWebpProxyOptions = {},
): Promise<Response> {
  let url: string;
  let pinnedTarget: PinnedFetchTarget | null;
  try {
    url = validateRemoteImageUrl(
      rawUrl,
      options.allowHttp ?? false,
      options.allowPrivateHosts ?? false,
    );
    pinnedTarget = await resolveAllowedFetchTarget(new URL(url), {
      allowPrivateHosts: options.allowPrivateHosts,
      allowedHosts: options.allowedHosts,
      resolveAddresses: options.resolveAddresses,
      runDnsCheck: !options.fetchImpl || options.resolveAddresses !== undefined,
    });
  } catch (err) {
    return new Response(err instanceof Error ? err.message : 'Invalid image URL', {
      status: 400,
      headers: { ...PROXY_TEXT_HEADERS, 'x-content-type-options': 'nosniff' },
    });
  }

  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const maxPixels = options.maxPixels ?? DEFAULT_PROXY_MAX_PIXELS;
  const quality = Math.max(40, Math.min(100, Math.floor(options.quality ?? 80)));
  const timeoutMs = options.timeoutMs ?? 5_000;

  const doFetch = options.fetchImpl ?? fetch;
  const pinned = buildPinnedFetchRequest(new URL(url), pinnedTarget, {});
  const fetchInit: RequestInit & { tls?: { serverName: string }; proxy?: false } = {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  };
  if (Object.keys(pinned.headers).length > 0) fetchInit.headers = pinned.headers;
  if (pinned.tls) fetchInit.tls = pinned.tls;
  if (pinned.proxy === false) fetchInit.proxy = false;
  const res = await doFetch(pinned.url, fetchInit);

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return new Response(`Upstream error: ${res.status}`, {
      status: 502,
      headers: {
        ...PROXY_TEXT_HEADERS,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  }

  const declaredLen = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return new Response(`Upstream image exceeds maxBytes=${maxBytes}`, {
      status: 413,
      headers: { ...PROXY_TEXT_HEADERS, 'x-content-type-options': 'nosniff' },
    });
  }

  const bytes = await res.bytes();
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    return new Response(
      bytes.byteLength === 0
        ? 'Upstream image body is empty'
        : `Upstream image exceeds maxBytes=${maxBytes}`,
      {
        status: bytes.byteLength === 0 ? 422 : 413,
        headers: { ...PROXY_TEXT_HEADERS, 'x-content-type-options': 'nosniff' },
      },
    );
  }

  let webpBlob: Blob;
  try {
    webpBlob = await new Bun.Image(bytes, { maxPixels }).webp({ quality }).blob();
  } catch {
    return new Response('Image exceeds maxPixels limit or is not a decodable image', {
      status: 422,
      headers: { ...PROXY_TEXT_HEADERS, 'x-content-type-options': 'nosniff' },
    });
  }

  // Set Content-Type explicitly — never rely on implicit Blob type header inheritance.
  return new Response(webpBlob, {
    headers: {
      'content-type': 'image/webp',
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=3600',
    },
  });
}
