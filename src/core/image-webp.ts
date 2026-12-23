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
 * - `redirect: 'error'` so an allowed public host cannot redirect into 127.0.0.1 or 169.254.169.254.
 * - `AbortSignal.timeout` request timeout, max compressed byte cap, and Bun.Image `maxPixels` cap
 *   (checked before pixel allocation to reject decompression bombs).
 */

export const DEFAULT_MAX_IMAGE_PIXELS = 4096 * 4096;
export const DEFAULT_PROXY_MAX_PIXELS = 2048 * 2048;

export interface FetchWebpOptions {
  width?: number;
  height?: number;
  quality?: number;
  maxBytes?: number;
  maxPixels?: number;
  timeoutMs?: number;
  allowHttp?: boolean;
  allowPrivateHosts?: boolean;
  signal?: AbortSignal;
  /** Injectable for hermetic tests — defaults to global fetch. */
  fetchImpl?: typeof fetch;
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
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a > 255 || b > 255) return true;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  }
  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10)
  return host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80');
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

export interface ImageWebpProxyOptions {
  maxPixels?: number;
  quality?: number;
  timeoutMs?: number;
  maxBytes?: number;
  allowHttp?: boolean;
  allowPrivateHosts?: boolean;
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
