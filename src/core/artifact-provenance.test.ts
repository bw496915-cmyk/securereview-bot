import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildArtifactTarGz,
  buildDeterministicManifest,
  buildReleaseManifest,
  sha256Hex,
} from './artifact-provenance.ts';
import { buildCasHeaders, casObjectKey, publishTarGzCas } from './r2-cas-publish.ts';
import { readTlsServerName } from './remote-url.ts';

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('artifact provenance, gzip tar bundles, and R2 CAS headers', () => {
  test('sha256Hex matches standard SHA-256 vector', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  test('deterministic manifest hashes external artifact bytes with no volatile fields and release manifest adds commit/time', () => {
    const m1 = buildDeterministicManifest({
      bunLockSha256: sha256Hex('lock'),
      artifacts: {
        'b.txt': new TextEncoder().encode('bbb'),
        'a.txt': new TextEncoder().encode('aaa'),
      },
    });
    const m2 = buildDeterministicManifest({
      bunLockSha256: sha256Hex('lock'),
      artifacts: {
        'a.txt': new TextEncoder().encode('aaa'),
        'b.txt': new TextEncoder().encode('bbb'),
      },
    });
    expect(Object.keys(m1.artifacts)).toEqual(['a.txt', 'b.txt']);
    expect(JSON.stringify(m1)).toBe(JSON.stringify(m2));
    expect('generatedAt' in m1).toBe(false);
    expect('commit' in m1).toBe(false);
    const rel = buildReleaseManifest('abc1234', m1, '2026-12-23T00:00:00.000Z');
    expect(rel.commit).toBe('abc1234');
    expect(rel.generatedAt).toBe('2026-12-23T00:00:00.000Z');
  });

  test('Bun.Archive gzip produces gzip bytes that round-trip via Bun.Archive.extract', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const bytes = await buildArtifactTarGz({
      'module-map.json': enc('{"ok":true}'),
      'module-map.md': enc('# map'),
      'module-map.html': enc('<html>ok</html>'),
      'manifest.json': enc('{"schemaVersion":1}'),
    });
    expect(bytes[0]).toBe(31);
    expect(bytes[1]).toBe(139);
    const dir = await mkdtemp(join(tmpdir(), 'tar-gz-check-'));
    tempDirs.push(dir);
    await new Bun.Archive(bytes).extract(dir);
    expect(await Bun.file(join(dir, 'module-map.md')).text()).toBe('# map');
    expect(await Bun.file(join(dir, 'manifest.json')).text()).toContain('schemaVersion');
  });

  test('R2 CAS headers and keys validate modes and include x-amz-meta-write-id', () => {
    const h1 = buildCasHeaders({ ifNoneMatch: true, writeId: 'w-1' });
    expect(h1['if-none-match']).toBe('*');
    expect(h1['x-amz-meta-write-id']).toBe('w-1');
    expect('if-match' in h1).toBe(false);

    const h2 = buildCasHeaders({ ifMatch: '"etag-9"', writeId: 'w-2' });
    expect(h2['if-match']).toBe('"etag-9"');
    expect('if-none-match' in h2).toBe(false);

    expect(() => buildCasHeaders({ ifNoneMatch: true, ifMatch: 'x', writeId: 'w' })).toThrow(
      'either',
    );
    expect(() => buildCasHeaders({ ifNoneMatch: true, writeId: '  ' })).toThrow('non-empty');
    const key = casObjectKey('abcdef1234567890', '2026-12-23T00:00:00.000Z');
    expect(key).toContain('abcdef123456');
    expect(key).not.toContain(':');
    expect(key.startsWith('artifacts/module-map/')).toBe(true);
  });

  test('publishTarGzCas derives endpoint from accountId, emits canonical URLs, sets UUIDv7 writeId, and hides signatures on error', async () => {
    const acct = '0123456789abcdef0123456789abcdef';
    const baseEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      R2_ACCOUNT_ID: acct,
      R2_JURISDICTION: 'eu',
      R2_PUBLIC_URL: 'https://cdn.bookdeskops.com/artifacts',
      R2_ACCESS_KEY_ID: 'test-ak',
      R2_SECRET_ACCESS_KEY: 'test-sk',
    };
    let capturedUrl = '';
    let capturedServerName: string | undefined;
    let capturedWriteId = '';
    const okFetch = ((input: string | URL | Request, init?: RequestInit) => {
      capturedUrl =
        input instanceof URL ? input.href : input instanceof Request ? input.url : input;
      capturedServerName = readTlsServerName(init);
      capturedWriteId = new Headers(init?.headers).get('x-amz-meta-write-id') ?? '';
      return Promise.resolve(new Response('', { status: 200, headers: { etag: '"etag-ok"' } }));
    }) as typeof fetch;

    const ok = await publishTarGzCas({
      key: '/artifacts/module-map/test-release.tar.gz',
      body: new Uint8Array([1, 2, 3]),
      env: baseEnv,
      fetch: okFetch,
    });
    expect(ok).toMatchObject({
      key: 'artifacts/module-map/test-release.tar.gz',
      bucket: 'sportsdesk-ops-reports',
      server: {
        protocol: 'https',
        hostname: `${acct}.eu.r2.cloudflarestorage.com`,
        port: 443,
        explicitPort: null,
        origin: `https://${acct}.eu.r2.cloudflarestorage.com`,
        isLoopback: false,
      },
      urls: {
        r2: 'r2://sportsdesk-ops-reports/artifacts/module-map/test-release.tar.gz',
        s3: 's3://sportsdesk-ops-reports/artifacts/module-map/test-release.tar.gz',
        http: `https://${acct}.eu.r2.cloudflarestorage.com/sportsdesk-ops-reports/artifacts/module-map/test-release.tar.gz`,
        public: 'https://cdn.bookdeskops.com/artifacts/artifacts/module-map/test-release.tar.gz',
      },
      canonicalUrl: 'r2://sportsdesk-ops-reports/artifacts/module-map/test-release.tar.gz',
      s3Uri: 's3://sportsdesk-ops-reports/artifacts/module-map/test-release.tar.gz',
      objectUrl: `https://${acct}.eu.r2.cloudflarestorage.com/sportsdesk-ops-reports/artifacts/module-map/test-release.tar.gz`,
      publicUrl: 'https://cdn.bookdeskops.com/artifacts/artifacts/module-map/test-release.tar.gz',
      etag: '"etag-ok"',
      status: 200,
    });
    expect(capturedUrl).toContain('X-Amz-Signature=');
    expect(capturedServerName).toBe(`${acct}.eu.r2.cloudflarestorage.com`);
    expect(capturedWriteId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/i);

    const conflictFetch = (() =>
      Promise.resolve(
        new Response('precondition failed', { status: 412 }),
      )) as unknown as typeof fetch;
    let conflictMsg = '';
    try {
      await publishTarGzCas({
        key: 'artifacts/module-map/dup.tar.gz',
        body: new Uint8Array([1]),
        env: baseEnv,
        fetch: conflictFetch,
      });
    } catch (err) {
      conflictMsg = err instanceof Error ? err.message : String(err);
    }
    expect(conflictMsg).toContain('HTTP 412');
    expect(conflictMsg).not.toContain('X-Amz-Signature');

    const rateLimitFetch = (() =>
      Promise.resolve(
        new Response('slow down', { status: 429, headers: { 'retry-after': '12' } }),
      )) as unknown as typeof fetch;
    await expect(
      publishTarGzCas({
        key: 'artifacts/module-map/rl.tar.gz',
        body: new Uint8Array([1]),
        env: baseEnv,
        fetch: rateLimitFetch,
      }),
    ).rejects.toThrow(/Rate limited/i);
  });
});
