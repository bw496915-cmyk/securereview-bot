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

function isPrivateIpv4(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

/** CIDR-accurate private/loopback/link-local/CGNAT check (handles IPv4-mapped IPv6 like ::ffff:127.0.0.1). */
export function isPrivateOrSpecialAddress(rawAddress: string): boolean {
  let ip = rawAddress
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const nums = v4.slice(1, 5).map(Number);
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    return isPrivateIpv4(nums[0]!, nums[1]!);
  }
  if (ip === '::' || ip === '::1') return true;
  if (isIP(ip) !== 6) return false;
  const w0 = Number.parseInt(ip.split(':')[0] ?? '', 16);
  if (!Number.isFinite(w0)) return false;
  if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local (fc00-fdff)
  if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local (fe80-febf)
  return false;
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
 * Enforces optional hostname allowlist and (when enabled) DNS resolved-IP pre-flight check
 * rejecting if ANY resolved A/AAAA record is private/loopback/link-local (stops domain->127.0.0.1 DNS rebinding).
 */
export async function assertHostAllowedForFetch(
  url: URL,
  options: HostGuardOptions = {},
): Promise<void> {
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
  if (options.allowPrivateHosts) return;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0) {
    if (isPrivateOrSpecialAddress(host)) {
      throw new Error(`Image URL IP "${host}" is private/loopback/link-local and blocked`);
    }
    return;
  }
  const runDns = options.runDnsCheck ?? true;
  if (!runDns) return;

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
  await assertHostAllowedForFetch(new URL(url), {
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
  const res = await doFetch(url, {
    method: 'GET',
    redirect: 'error',
    signal,
    headers: { accept: 'image/png, image/webp, image/jpeg;q=0.9, image/*;q=0.5' },
  });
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
  try {
    url = validateRemoteImageUrl(
      rawUrl,
      options.allowHttp ?? false,
      options.allowPrivateHosts ?? false,
    );
    await assertHostAllowedForFetch(new URL(url), {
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
  const res = await doFetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });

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
