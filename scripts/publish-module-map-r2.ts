import { resolve } from 'node:path';

import { buildR2CasHeaders, headersToRecord } from '../src/core/http-headers.ts';
import { casObjectKey, publishTarGzCas } from '../src/core/r2-cas-publish.ts';
import {
  buildR2CanonicalUrls,
  buildR2ObjectTarget,
  DEFAULT_R2_OPS_BUCKET,
  normalizeR2Jurisdiction,
  resolveR2ServerEndpoint,
} from '../src/core/r2-url.ts';
import { packReleaseTarGz, resolveHeadCommit } from './pack-module-map.ts';

function readArgValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx < 0) return undefined;
  const val = args[idx + 1];
  return val && !val.startsWith('--') ? val : undefined;
}

async function main(): Promise<void> {
  const rootDir = resolve(import.meta.dirname, '..');
  const args = process.argv.slice(2);
  const commit = resolveHeadCommit(rootDir, readArgValue(args, '--commit'));
  const ifMatch = readArgValue(args, '--if-match');
  const bucketFlag = readArgValue(args, '--bucket');
  const jurisdictionRaw = readArgValue(args, '--jurisdiction');
  const jurisdiction = jurisdictionRaw ? normalizeR2Jurisdiction(jurisdictionRaw) : undefined;
  const virtualHosted = args.includes('--virtual-hosted');
  const dryRun = args.includes('--dry-run');

  const key = casObjectKey(commit, new Date().toISOString());

  if (dryRun) {
    const resolved = resolveR2ServerEndpoint(process.env, {
      ...(bucketFlag ? { bucket: bucketFlag } : {}),
      ...(jurisdiction ? { jurisdiction } : {}),
      ...(virtualHosted ? { virtualHosted: true } : {}),
    });
    const bucket = resolved?.bucket ?? bucketFlag ?? DEFAULT_R2_OPS_BUCKET;
    const target = buildR2ObjectTarget(bucket, key);
    const urls = buildR2CanonicalUrls({
      bucket: target.bucket,
      key: target.key,
      server: resolved?.endpoint.server ?? null,
      virtualHosted: resolved?.endpoint.virtualHosted ?? virtualHosted,
      allowHttp: true,
      publicServer: resolved?.endpoint.publicServer ?? null,
      publicBasePath: resolved?.endpoint.publicBasePath,
    });
    const headers = headersToRecord(
      buildR2CasHeaders({
        ifNoneMatch: !ifMatch,
        ...(ifMatch ? { ifMatch } : {}),
        writeId: 'dry-run',
      }),
    );
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          server: resolved
            ? {
                protocol: resolved.endpoint.s3ClientServer.protocol,
                hostname: resolved.endpoint.s3ClientServer.hostname,
                port: resolved.endpoint.s3ClientServer.port,
                host: resolved.endpoint.s3ClientServer.host,
                origin: resolved.endpoint.s3ClientServer.origin,
                jurisdiction: resolved.endpoint.jurisdiction,
                virtualHosted: resolved.endpoint.virtualHosted,
                isLoopback: resolved.endpoint.s3ClientServer.isLoopback,
              }
            : null,
          target: {
            bucket: target.bucket,
            key: target.key,
            encodedPath: target.encodedPath,
          },
          urls: {
            r2: urls.r2.href,
            s3: urls.s3.href,
            http: urls.http?.href ?? null,
            public: urls.public?.href ?? null,
          },
          headers,
        },
        null,
        2,
      ),
    );
    return;
  }

  const { archiveBytes } = await packReleaseTarGz(rootDir, commit);
  const result = await publishTarGzCas({
    key,
    body: archiveBytes,
    ...(bucketFlag ? { bucket: bucketFlag } : {}),
    ...(jurisdiction ? { jurisdiction } : {}),
    ...(virtualHosted ? { virtualHosted: true } : {}),
    ...(ifMatch ? { ifMatch } : {}),
  });
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  await main();
}
