import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import {
  buildR2CanonicalUrl,
  buildR2CanonicalUrls,
  buildR2LocalSidecarUrl,
  buildR2ObjectTarget,
  buildR2ObjectUrl,
  buildR2PublicUrl,
  buildR2S3EndpointUrl,
  classifyR2ObjectKey,
  createR2S3Client,
  decodeR2KeyPath,
  DEFAULT_R2_OPS_BUCKET,
  encodeR2KeyPath,
  fromR2LocalSidecarUrl,
  joinR2Key,
  matchR2KeyGlob,
  normalizeR2AccountId,
  normalizeR2Bucket,
  normalizeR2Jurisdiction,
  normalizeR2ObjectKey,
  parseR2Url,
  R2_SEARCH_PATTERNS,
  R2_SIDECAR_FEEDS,
  R2_URL_PATTERNS,
  redactR2PresignedUrl,
  resolveR2ServerEndpoint,
} from './r2-url.ts';
import { buildServerAddress } from './server-address.ts';

describe('r2-url separated server, target, urls, headers, and Bun.S3Client helpers', () => {
  test('validators enforce R2 account, jurisdiction, bucket, and traversal-free object key rules', () => {
    expect(normalizeR2AccountId('  0123456789ABCDEF0123456789ABCDEF  ')).toBe(
      '0123456789abcdef0123456789abcdef',
    );
    expect(() => normalizeR2AccountId('eu')).toThrow(TypeError);
    expect(() => normalizeR2AccountId('fedramp')).toThrow(TypeError);
    expect(() => normalizeR2AccountId('bad.host')).toThrow(TypeError);

    expect(normalizeR2Jurisdiction(undefined)).toBe('default');
    expect(normalizeR2Jurisdiction('global')).toBe('default');
    expect(normalizeR2Jurisdiction('EU')).toBe('eu');
    expect(normalizeR2Jurisdiction('fedramp')).toBe('fedramp');
    expect(() => normalizeR2Jurisdiction('ap-south-1')).toThrow(TypeError);

    expect(normalizeR2Bucket('  SportsDesk-Ops-Reports  ')).toBe('sportsdesk-ops-reports');
    expect(() => normalizeR2Bucket('ab')).toThrow(TypeError);
    expect(() => normalizeR2Bucket('bad_bucket')).toThrow(TypeError);

    expect(normalizeR2ObjectKey('/customer-patterns/latest.json')).toBe(
      'customer-patterns/latest.json',
    );
    expect(joinR2Key('/artifacts/', 'module-map', '/2026-12-27-abc.tar.gz/')).toBe(
      'artifacts/module-map/2026-12-27-abc.tar.gz',
    );
    expect(encodeR2KeyPath('reports/my file+1.json')).toBe('reports/my%20file%2B1.json');
    expect(decodeR2KeyPath('/reports/my%20file%2B1.json')).toBe('reports/my file+1.json');

    for (const bad of [
      '',
      'a/../b.json',
      'a/./b.json',
      'a//b.json',
      'a\\b.json',
      'a/%2e%2e/b.json',
      'a/%2f/b.json',
      'a/%5c/b.json',
      'bad\u0000key',
    ]) {
      expect(() => normalizeR2ObjectKey(bad)).toThrow(TypeError);
    }
    expect(() => decodeR2KeyPath('/a/%2e%2e/b.json')).toThrow(TypeError);
    expect(() => decodeR2KeyPath('/a/%ZZ/b.json')).toThrow(TypeError);
  });

  test('builders keep server, target, and URLs cleanly separated and block virtual-hosted IP literals', () => {
    const acct = '0123456789abcdef0123456789abcdef';
    expect(buildR2S3EndpointUrl({ accountId: acct }).href).toBe(
      `https://${acct}.r2.cloudflarestorage.com/`,
    );
    expect(buildR2S3EndpointUrl({ accountId: acct, jurisdiction: 'eu' }).href).toBe(
      `https://${acct}.eu.r2.cloudflarestorage.com/`,
    );
    expect(
      buildR2S3EndpointUrl({
        accountId: acct,
        jurisdiction: 'fedramp',
        bucket: DEFAULT_R2_OPS_BUCKET,
        virtualHosted: true,
      }).href,
    ).toBe(`https://${DEFAULT_R2_OPS_BUCKET}.${acct}.fedramp.r2.cloudflarestorage.com/`);

    const target = buildR2ObjectTarget(
      DEFAULT_R2_OPS_BUCKET,
      R2_SIDECAR_FEEDS.customerPatterns.objectKey,
    );
    expect(target).toEqual({
      bucket: DEFAULT_R2_OPS_BUCKET,
      key: 'customer-patterns/latest.json',
      encodedPath: 'customer-patterns/latest.json',
      classification: {
        key: 'customer-patterns/latest.json',
        kind: 'ops_latest_feed',
        feed: 'customer-patterns',
        isCoreOpsFeed: false,
        groups: { feed: 'customer-patterns', file: 'latest.json' },
      },
    });

    expect(
      buildR2CanonicalUrl({
        bucket: DEFAULT_R2_OPS_BUCKET,
        key: 'artifacts/module-map/a b.tar.gz',
        protocol: 's3',
      }).href,
    ).toBe('s3://sportsdesk-ops-reports/artifacts/module-map/a%20b.tar.gz');

    const localV6 = buildServerAddress({ protocol: 'http', hostname: '::1', port: 9000 });
    expect(
      buildR2ObjectUrl({
        server: localV6,
        bucket: DEFAULT_R2_OPS_BUCKET,
        key: 'customer-patterns/latest.json',
        allowHttp: true,
        query: { versionId: 'v1', skip: undefined },
      }).href,
    ).toBe('http://[::1]:9000/sportsdesk-ops-reports/customer-patterns/latest.json?versionId=v1');

    // IP-literal servers must never be turned into invalid `bucket.127.0.0.1` hosts.
    expect(() =>
      buildR2ObjectUrl({
        server: localV6,
        bucket: DEFAULT_R2_OPS_BUCKET,
        key: 'a.json',
        virtualHosted: true,
        allowHttp: true,
      }),
    ).toThrow(/IP-literal/i);

    expect(
      buildR2PublicUrl({
        publicBaseUrl: 'https://cdn.bookdeskops.com/reports',
        key: 'customer-patterns/latest.json',
        query: { v: 2 },
      }).href,
    ).toBe('https://cdn.bookdeskops.com/reports/customer-patterns/latest.json?v=2');

    const urls = buildR2CanonicalUrls({
      bucket: DEFAULT_R2_OPS_BUCKET,
      key: 'wagers-by-state/latest.json',
      server: buildServerAddress({
        protocol: 'https',
        hostname: `${acct}.eu.r2.cloudflarestorage.com`,
      }),
      virtualHosted: true,
      publicServer: buildServerAddress({ protocol: 'https', hostname: 'cdn.bookdeskops.com' }),
      publicBasePath: '/r2',
    });
    expect(urls.r2.href).toBe('r2://sportsdesk-ops-reports/wagers-by-state/latest.json');
    expect(urls.s3.href).toBe('s3://sportsdesk-ops-reports/wagers-by-state/latest.json');
    expect(urls.http?.href).toBe(
      `https://${DEFAULT_R2_OPS_BUCKET}.${acct}.eu.r2.cloudflarestorage.com/wagers-by-state/latest.json`,
    );
    expect(urls.public?.href).toBe('https://cdn.bookdeskops.com/r2/wagers-by-state/latest.json');

    const r2Dir = resolve(import.meta.dirname, '..', '..', 'data', 'r2');
    const localTarget = resolve(r2Dir, 'customer-patterns.json');
    const localUrl = buildR2LocalSidecarUrl(r2Dir, 'customer-patterns.json');
    expect(localUrl.protocol).toBe('file:');
    expect(fromR2LocalSidecarUrl(localUrl)).toBe(localTarget);
    expect(fromR2LocalSidecarUrl(localUrl.href)).toBe(localTarget);
    expect(() => fromR2LocalSidecarUrl('https://example.test/not-file')).toThrow(TypeError);
  });

  test('R2_URL_PATTERNS and parseR2Url separate server, target, urls, search, and R2 metadata cleanly', () => {
    expect(Object.keys(R2_URL_PATTERNS)).toHaveLength(9);
    const acct = 'acct1234567890abcdef';

    const euPath = parseR2Url(
      `https://${acct}.eu.r2.cloudflarestorage.com/sportsdesk-ops-reports/customer-patterns/latest.json`,
    );
    expect(euPath?.style).toBe('path');
    expect(euPath?.protocol).toBe('https');
    expect(euPath?.urlProtocol).toBe('https:');
    expect(euPath?.isSecure).toBe(true);
    expect(euPath?.server).toMatchObject({
      protocol: 'https',
      hostname: `${acct}.eu.r2.cloudflarestorage.com`,
      port: 443,
      explicitPort: null,
      origin: `https://${acct}.eu.r2.cloudflarestorage.com`,
    });
    expect(euPath?.target).toMatchObject({
      bucket: 'sportsdesk-ops-reports',
      key: 'customer-patterns/latest.json',
    });
    expect(euPath?.urls?.r2.href).toBe('r2://sportsdesk-ops-reports/customer-patterns/latest.json');
    expect(euPath?.r2).toEqual({ accountId: acct, jurisdiction: 'eu', subdomain: null });
    expect(euPath?.isPresigned).toBe(false);

    const vhost = parseR2Url(
      `https://sportsdesk-ops-reports.${acct}.eu.r2.cloudflarestorage.com/wagers-by-state/latest.json?X-Amz-Signature=deadbeef&X-Amz-Expires=300&versionId=v9`,
    );
    expect(vhost?.style).toBe('virtual_hosted');
    expect(vhost?.server?.hostname).toBe(`${acct}.eu.r2.cloudflarestorage.com`);
    expect(vhost?.target?.bucket).toBe('sportsdesk-ops-reports');
    expect(vhost?.target?.classification?.isCoreOpsFeed).toBe(true);
    expect(vhost?.isPresigned).toBe(true);
    expect(vhost?.search).toEqual({
      raw: 'X-Amz-Signature=deadbeef&X-Amz-Expires=300&versionId=v9',
      paramNames: ['versionId', 'X-Amz-Expires', 'X-Amz-Signature'],
      isPresigned: true,
      expiresSec: 300,
      versionId: 'v9',
    });
    expect(
      R2_SEARCH_PATTERNS.versionId.exec('https://x.test/?X-Amz-Expires=300&versionId=v9&x=1')
        ?.search.groups.value,
    ).toBe('v9');

    const localFileUrl = buildR2LocalSidecarUrl(
      resolve(import.meta.dirname, '..', '..', 'data', 'r2'),
      'customer-patterns.json',
    );
    expect(R2_URL_PATTERNS.localSidecarFile.exec(localFileUrl)?.pathname.groups.file).toBe(
      'customer-patterns.json',
    );

    const r2Dev = parseR2Url(
      'https://pub-abc123.r2.dev/artifacts/module-map/2026-12-27-abc.tar.gz',
    );
    expect(r2Dev?.style).toBe('public_dev');
    expect(r2Dev?.server?.hostname).toBe('pub-abc123.r2.dev');
    expect(r2Dev?.r2.subdomain).toBe('pub-abc123');
    expect(r2Dev?.target).toBeNull();

    const custom = parseR2Url(
      'http://[::1]:9000/sportsdesk-ops-reports/customer-patterns/latest.json',
      { allowCustomEndpoint: true },
    );
    expect(custom?.style).toBe('custom_http');
    expect(custom?.server).toMatchObject({
      protocol: 'http',
      hostname: '::1',
      urlHostname: '[::1]',
      port: 9000,
      host: '[::1]:9000',
      isLoopback: true,
      isIpv6: true,
    });
    expect(custom?.target?.key).toBe('customer-patterns/latest.json');

    expect(parseR2Url('r2://sportsdesk-ops-reports/customer-profiles/latest.json')).toMatchObject({
      style: 'r2_uri',
      protocol: 'r2',
      urlProtocol: 'r2:',
      isSecure: false,
      server: null,
      target: { bucket: 'sportsdesk-ops-reports', key: 'customer-profiles/latest.json' },
    });

    // Rejects traversal and invalid URLs before URL.parse dot-segment normalization.
    expect(
      parseR2Url(`https://${acct}.r2.cloudflarestorage.com/sportsdesk-ops-reports/%2e%2e/secret`),
    ).toBeNull();
    expect(
      parseR2Url(`https://${acct}.r2.cloudflarestorage.com/sportsdesk-ops-reports/../secret`),
    ).toBeNull();
    expect(
      parseR2Url(`https://${acct}.r2.cloudflarestorage.com/sportsdesk-ops-reports/a%2fb.json`),
    ).toBeNull();
    expect(parseR2Url('r2://sportsdesk-ops-reports/../secret')).toBeNull();
    expect(parseR2Url('r2://u:p@sportsdesk-ops-reports/a.json')).toBeNull();
    expect(
      parseR2Url(`https://u:p@${acct}.r2.cloudflarestorage.com/sportsdesk-ops-reports/a.json`),
    ).toBeNull();
    expect(
      parseR2Url(`https://${acct}.r2.cloudflarestorage.com:9999/sportsdesk-ops-reports/a.json`),
    ).toBeNull();
    expect(
      parseR2Url('http://u:p@127.0.0.1:9000/sportsdesk-ops-reports/a.json', {
        allowCustomEndpoint: true,
      }),
    ).toBeNull();
    expect(parseR2Url('https://example.org/not-r2')).toBeNull();
  });

  test('classifyR2ObjectKey, matchR2KeyGlob, and redactR2PresignedUrl behave accurately', () => {
    expect(classifyR2ObjectKey('live-wagers/latest.json')).toMatchObject({
      kind: 'ops_latest_feed',
      feed: 'live-wagers',
      isCoreOpsFeed: true,
    });
    expect(classifyR2ObjectKey('manifests/wagers-by-state/latest').kind).toBe('ops_manifest');
    expect(classifyR2ObjectKey('artifacts/module-map/2026-12-27-abc.tar.gz').kind).toBe(
      'cas_artifact',
    );
    expect(classifyR2ObjectKey('latest/freshness.json').kind).toBe('sanitized_snapshot');
    expect(
      matchR2KeyGlob('artifacts/module-map/2026-12-27-abc.tar.gz', 'artifacts/module-map/*.tar.gz'),
    ).toBe(true);

    const raw =
      'https://user:pass@acct123.r2.cloudflarestorage.com/sportsdesk-ops-reports/a.tar.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=SECRET_KEY&X-Amz-Signature=deadbeef&x-amz-security-token=SECRET_STS_VAL&version=2';
    const redacted = redactR2PresignedUrl(raw);
    expect(redacted).not.toContain('user:pass');
    expect(redacted).not.toContain('SECRET_KEY');
    expect(redacted).not.toContain('deadbeef');
    expect(redacted).not.toContain('SECRET_STS_VAL');
    expect(redacted).toContain('X-Amz-Signature=REDACTED');
    expect(redacted).toContain('version=2');
  });

  test('resolveR2ServerEndpoint and createR2S3Client return separated endpoint, target, urls, and Headers request objects', () => {
    const acct = '0123456789abcdef0123456789abcdef';
    expect(resolveR2ServerEndpoint({})).toBeNull();

    const resolved = resolveR2ServerEndpoint({
      CLOUDFLARE_ACCOUNT_ID: acct,
      R2_JURISDICTION: 'eu',
      R2_BUCKET: 'my-audit-bucket',
      R2_PUBLIC_URL: 'https://cdn.bookdeskops.com/assets/',
    });
    expect(resolved?.bucket).toBe('my-audit-bucket');
    expect(resolved?.endpoint).toMatchObject({
      source: 'account-id',
      accountId: acct,
      jurisdiction: 'eu',
      virtualHosted: false,
      publicBasePath: '/assets',
    });
    expect(resolved?.endpoint.server.origin).toBe(`https://${acct}.eu.r2.cloudflarestorage.com`);
    expect(resolved?.endpoint.publicServer?.hostname).toBe('cdn.bookdeskops.com');

    const bundle = createR2S3Client({
      accessKeyId: 'test-ak',
      secretAccessKey: 'test-sk',
      accountId: acct,
      jurisdiction: 'eu',
      bucket: DEFAULT_R2_OPS_BUCKET,
      virtualHosted: true,
      publicBaseUrl: 'https://cdn.bookdeskops.com/r2',
    });
    expect(bundle.endpoint.s3ClientServer.origin).toBe(
      `https://${DEFAULT_R2_OPS_BUCKET}.${acct}.eu.r2.cloudflarestorage.com`,
    );
    const putReq = bundle.buildPutRequest('artifacts/module-map/test.tar.gz', {
      writeId: 'write-42',
      metadata: { commit: 'abc123' },
      expiresIn: 60,
    });
    expect(putReq.method).toBe('PUT');
    expect(putReq.server.hostname).toBe(
      `${DEFAULT_R2_OPS_BUCKET}.${acct}.eu.r2.cloudflarestorage.com`,
    );
    expect(putReq.headers).toBeInstanceOf(Headers);
    expect(putReq.headers.get('if-none-match')).toBe('*');
    expect(putReq.headers.get('x-amz-meta-write-id')).toBe('write-42');
    expect(putReq.headers.get('x-amz-meta-commit')).toBe('abc123');
    expect(putReq.url.searchParams.has('X-Amz-Signature')).toBe(true);
    expect(putReq.redactedUrl).toContain('X-Amz-Signature=REDACTED');
    expect(putReq.urls.public?.href).toBe(
      'https://cdn.bookdeskops.com/r2/artifacts/module-map/test.tar.gz',
    );

    const getReq = bundle.buildGetRequest('customer-patterns/latest.json', { expiresIn: 60 });
    expect(getReq.method).toBe('GET');
    expect(getReq.url.origin).toBe(
      `https://${DEFAULT_R2_OPS_BUCKET}.${acct}.eu.r2.cloudflarestorage.com`,
    );
    expect(getReq.url.pathname).toBe('/customer-patterns/latest.json');
  });
});
