import {
  isEnvLiveNetworkDisabled,
  parseRetryAfterMs,
  UpstreamRateLimitError,
} from './api-rate-limit.ts';
import { buildRemoteTlsFetchOptions, requireRemoteHttpUrl } from './remote-url.ts';

export interface CasHeaderOptions {
  ifNoneMatch?: boolean;
  ifMatch?: string;
  writeId: string;
  contentType?: string;
}

export function buildCasHeaders(options: CasHeaderOptions): Record<string, string> {
  const writeId = options.writeId.trim();
  if (!writeId) throw new Error('writeId must be a non-empty string for x-amz-meta-write-id');
  if (options.ifNoneMatch && options.ifMatch) {
    throw new Error('Specify either ifNoneMatch or ifMatch, not both');
  }
  const headers: Record<string, string> = {
    'content-type': options.contentType ?? 'application/gzip',
    'x-amz-meta-write-id': writeId,
  };
  if (options.ifNoneMatch) headers['if-none-match'] = '*';
  else if (options.ifMatch) headers['if-match'] = options.ifMatch;
  return headers;
}

export function casObjectKey(commitSha: string, nowIso: string = new Date().toISOString()): string {
  const cleanCommit =
    commitSha
      .trim()
      .replace(/[^a-fA-F0-9]/g, '')
      .slice(0, 12) || 'manual';
  const stamp = nowIso.replace(/[:.]/g, '-');
  return `artifacts/module-map/${stamp}-${cleanCommit}.tar.gz`;
}

export interface CasPublishResult {
  readonly key: string;
  readonly bucket: string;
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
  ifMatch?: string;
  writeId?: string;
  timeoutMs?: number;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<CasPublishResult> {
  const env = options.env ?? process.env;
  if (isEnvLiveNetworkDisabled(env)) {
    throw new Error(
      '[PAUSED] R2 CAS upload is disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
    );
  }
  const accessKeyId = (env.R2_ACCESS_KEY_ID ?? env.AWS_ACCESS_KEY_ID ?? '').trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY ?? env.AWS_SECRET_ACCESS_KEY ?? '').trim();
  const endpoint = (env.R2_ENDPOINT ?? env.S3_ENDPOINT ?? '').trim();
  if (!accessKeyId || !secretAccessKey || !endpoint) {
    throw new Error(
      'R2 CAS publish requires R2_ENDPOINT (or S3_ENDPOINT), R2_ACCESS_KEY_ID (or AWS_ACCESS_KEY_ID), and R2_SECRET_ACCESS_KEY (or AWS_SECRET_ACCESS_KEY)',
    );
  }
  requireRemoteHttpUrl(endpoint, { allowHttp: true, label: 'R2_ENDPOINT' });
  const bucket = options.bucket ?? 'sportsdesk-ops-reports';
  const client = new Bun.S3Client({
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint,
    region: 'auto',
  });
  const url = client.presign(options.key, { method: 'PUT', expiresIn: 300 });
  const writeId = options.writeId?.trim() || crypto.randomUUID();
  const headers = buildCasHeaders({
    ifNoneMatch: options.ifMatch ? false : true,
    ...(options.ifMatch ? { ifMatch: options.ifMatch } : {}),
    writeId,
    contentType: 'application/gzip',
  });
  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: new Uint8Array(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    ...buildRemoteTlsFetchOptions(url),
  });
  if (res.status === 429) {
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    await res.text().catch(() => '');
    throw new UpstreamRateLimitError(`r2:${options.key}`, retryAfterMs);
  }
  if (res.status === 412 || res.status === 409) {
    throw new Error(
      `CAS precondition failed (HTTP ${res.status}) for immutable key ${options.key}`,
    );
  }
  if (!res.ok) {
    throw new Error(`R2 CAS upload failed with HTTP ${res.status} for key ${options.key}`);
  }
  return { key: options.key, bucket, etag: res.headers.get('etag'), writeId, status: res.status };
}
