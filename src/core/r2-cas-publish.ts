import {
  isEnvLiveNetworkDisabled,
  parseRetryAfterMs,
  UpstreamRateLimitError,
} from './api-rate-limit.ts';
import { buildR2CasHeaders, headersToRecord, type R2CasHeadersOptions } from './http-headers.ts';
import {
  createR2S3Client,
  joinR2Key,
  type R2EnvLike,
  type R2Jurisdiction,
  resolveR2ServerEndpoint,
} from './r2-url.ts';
import type { ServerAddress } from './server-address.ts';

export type CasHeaderOptions = R2CasHeadersOptions;

export function buildCasHeaders(options: CasHeaderOptions): Record<string, string> {
  return headersToRecord(buildR2CasHeaders(options));
}

export function casObjectKey(commitSha: string, nowIso: string = new Date().toISOString()): string {
  const cleanCommit =
    commitSha
      .trim()
      .replace(/[^a-fA-F0-9]/g, '')
      .slice(0, 12) || 'manual';
  const stamp = nowIso.replace(/[:.]/g, '-');
  return joinR2Key('artifacts', 'module-map', `${stamp}-${cleanCommit}.tar.gz`);
}

export interface CasPublishResult {
  readonly key: string;
  readonly bucket: string;
  readonly server: ServerAddress;
  readonly urls: {
    readonly r2: string;
    readonly s3: string;
    readonly http: string;
    readonly public: string | null;
  };
  readonly canonicalUrl: string;
  readonly s3Uri: string;
  readonly objectUrl: string;
  readonly publicUrl: string | null;
  readonly etag: string | null;
  readonly writeId: string;
  readonly status: number;
}

/**
 * Opt-in immutable/CAS publish via Bun.S3Client presigned PUT + explicit CAS headers.
 * Presigned URLs contain signatures and are never included in error messages or logs.
 */
export async function publishTarGzCas(options: {
  key: string;
  body: Uint8Array;
  bucket?: string;
  endpoint?: string;
  server?: ServerAddress;
  accountId?: string;
  jurisdiction?: R2Jurisdiction;
  virtualHosted?: boolean;
  publicBaseUrl?: string;
  ifMatch?: string;
  writeId?: string;
  contentType?: string;
  cacheControl?: string;
  metadata?: Readonly<Record<string, string | number | boolean | null | undefined>>;
  timeoutMs?: number;
  fetch?: typeof fetch;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<CasPublishResult> {
  const env = (options.env ?? process.env) as R2EnvLike & Record<string, string | undefined>;
  if (isEnvLiveNetworkDisabled(env)) {
    throw new Error(
      '[PAUSED] R2 CAS upload is disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
    );
  }
  const accessKeyId = (env.R2_ACCESS_KEY_ID ?? env.AWS_ACCESS_KEY_ID ?? '').trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY ?? env.AWS_SECRET_ACCESS_KEY ?? '').trim();
  const resolved = resolveR2ServerEndpoint(env, {
    endpoint: options.endpoint,
    server: options.server,
    accountId: options.accountId,
    jurisdiction: options.jurisdiction,
    bucket: options.bucket,
    virtualHosted: options.virtualHosted,
    publicBaseUrl: options.publicBaseUrl,
  });
  if (!accessKeyId || !secretAccessKey || !resolved) {
    throw new Error(
      'R2 CAS publish requires R2_ENDPOINT (or S3_ENDPOINT or R2_ACCOUNT_ID/CLOUDFLARE_ACCOUNT_ID), R2_ACCESS_KEY_ID (or AWS_ACCESS_KEY_ID), and R2_SECRET_ACCESS_KEY (or AWS_SECRET_ACCESS_KEY)',
    );
  }
  const bundle = createR2S3Client({
    accessKeyId,
    secretAccessKey,
    server: resolved.endpoint.server,
    bucket: resolved.bucket,
    virtualHosted: resolved.endpoint.virtualHosted,
    ...(resolved.endpoint.publicServer
      ? {
          publicBaseUrl: new URL(
            resolved.endpoint.publicBasePath || '/',
            resolved.endpoint.publicServer.origin,
          ).href,
        }
      : {}),
  });
  const req = bundle.buildPutRequest(options.key, {
    ifMatch: options.ifMatch,
    ifNoneMatch: options.ifMatch ? false : true,
    writeId: options.writeId,
    contentType: options.contentType ?? 'application/gzip',
    cacheControl: options.cacheControl,
    metadata: options.metadata,
    expiresIn: 300,
  });
  const writeId = req.headers.get('x-amz-meta-write-id') ?? '';
  const fetchFn = options.fetch ?? fetch;
  const res = await fetchFn(req.url.href, {
    method: req.method,
    headers: req.headers,
    body: new Uint8Array(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    ...req.tls,
  });
  if (res.status === 429) {
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    await res.text().catch(() => '');
    throw new UpstreamRateLimitError(`r2:${req.target.key}`, retryAfterMs);
  }
  if (res.status === 412 || res.status === 409) {
    throw new Error(
      `CAS precondition failed (HTTP ${res.status}) for immutable key ${req.target.key}`,
    );
  }
  if (!res.ok) {
    throw new Error(`R2 CAS upload failed with HTTP ${res.status} for key ${req.target.key}`);
  }
  const httpHref = req.urls.http?.href ?? bundle.endpoint.server.origin;
  const publicHref = req.urls.public?.href ?? null;
  return {
    key: req.target.key,
    bucket: req.target.bucket,
    server: req.server,
    urls: {
      r2: req.urls.r2.href,
      s3: req.urls.s3.href,
      http: httpHref,
      public: publicHref,
    },
    canonicalUrl: req.urls.r2.href,
    s3Uri: req.urls.s3.href,
    objectUrl: httpHref,
    publicUrl: publicHref,
    etag: res.headers.get('etag'),
    writeId,
    status: res.status,
  };
}
