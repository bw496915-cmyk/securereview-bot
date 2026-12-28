import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildAuditZipBundle, createCachedAuditZipResponder, diffAuditRuns } from './bun-native.ts';

describe('Bun v1.5.0 native audit utilities', () => {
  test('packages present audit artifacts into a valid ZIP and blocks path traversal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun-archive-test-'));
    try {
      await writeFile(join(dir, 'index.html'), '<html><body>Audit Dashboard</body></html>', 'utf8');
      await writeFile(join(dir, 'run_summary.json'), '{"tickets":45393}\n', 'utf8');
      const { bytes, includedFiles } = await buildAuditZipBundle(dir, [
        'index.html',
        'run_summary.json',
        'missing_optional.csv',
        '../secret.env',
      ]);
      expect(includedFiles).toEqual(['index.html', 'run_summary.json']);
      expect(bytes.byteLength).toBeGreaterThan(50);
      // ZIP local file header magic: PK\x03\x04
      expect(bytes[0]).toBe(0x50);
      expect(bytes[1]).toBe(0x4b);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('computes run-over-run regression patch via Bun.diff', () => {
    const prev = JSON.stringify({ tickets: 45000, playerAlerts: 10 }, null, 2) + '\n';
    const next = JSON.stringify({ tickets: 45393, playerAlerts: 12 }, null, 2) + '\n';
    const patch = diffAuditRuns(prev, next);
    expect(patch).toContain('previous/run_summary.json');
    expect(patch).toContain('latest/run_summary.json');
    expect(patch).toContain('-  "playerAlerts": 10');
    expect(patch).toContain('+  "playerAlerts": 12');
  });

  test('caches ZIP by file fingerprint, sets hardened headers, and returns 304 on If-None-Match', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun-zip-cache-test-'));
    try {
      await writeFile(join(dir, 'index.html'), '<html><body>Audit</body></html>', 'utf8');
      const serveZip = createCachedAuditZipResponder();

      const res1 = await serveZip(new Request('http://127.0.0.1:8787/reports/latest.zip'), dir);
      expect(res1.status).toBe(200);
      expect(res1.headers.get('content-type')).toBe('application/zip');
      expect(res1.headers.get('content-disposition')).toBe(
        'attachment; filename="audit-bundle.zip"',
      );
      expect(res1.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res1.headers.get('cache-control')).toBe('private, no-cache');
      expect(res1.headers.get('accept-ranges')).toBe('bytes');
      expect(res1.headers.get('x-bundle-files')).toBe('1');
      const etag = res1.headers.get('etag');
      expect(etag).toMatch(/^"audit-zip-[0-9a-f]+"$/);
      const fullBytes = await res1.bytes();

      const partial = await serveZip(
        new Request('http://127.0.0.1:8787/reports/latest.zip', {
          headers: { range: 'bytes=0-3', 'if-range': etag! },
        }),
        dir,
      );
      expect(partial.status).toBe(206);
      expect(partial.headers.get('content-range')).toBe(`bytes 0-3/${fullBytes.byteLength}`);
      expect(await partial.bytes()).toEqual(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));

      const staleIfRange = await serveZip(
        new Request('http://127.0.0.1:8787/reports/latest.zip', {
          headers: { range: 'bytes=0-3', 'if-range': '"stale-etag"' },
        }),
        dir,
      );
      expect(staleIfRange.status).toBe(200);
      expect((await staleIfRange.bytes()).byteLength).toBe(fullBytes.byteLength);

      const invalidRange = await serveZip(
        new Request('http://127.0.0.1:8787/reports/latest.zip', {
          headers: { range: 'bytes=999999-' },
        }),
        dir,
      );
      expect(invalidRange.status).toBe(416);

      const head = await serveZip(
        new Request('http://127.0.0.1:8787/reports/latest.zip', { method: 'HEAD' }),
        dir,
      );
      expect(head.status).toBe(200);
      expect(head.headers.get('content-length')).toBe(String(fullBytes.byteLength));
      expect((await head.arrayBuffer()).byteLength).toBe(0);

      const res304 = await serveZip(
        new Request('http://127.0.0.1:8787/reports/latest.zip', {
          headers: { 'if-none-match': etag! },
        }),
        dir,
      );
      expect(res304.status).toBe(304);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
