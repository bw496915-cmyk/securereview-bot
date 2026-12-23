import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';

import { loadTestStore } from '../test-support/test-store.ts';
import { routeBotMessage } from './audit-handlers.ts';
import { buildAuditExportBundle, writeAuditExportBundleZip } from './export-bundle.ts';
import { type AuditBotStore, loadAuditBotStore } from './store.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function fixtureStore(): Promise<{ store: AuditBotStore; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'quick-batch-test-'));
  tempDirs.push(dir);
  await writeFile(
    join(dir, 'run_summary.json'),
    JSON.stringify({ generatedAt: '2026-12-23T01:00:00.000Z', tickets: 12345 }),
  );
  const csv = 'playerId,profit\nP1,100\n';
  await writeFile(join(dir, 'player_profiles.csv'), csv);
  const html = '<html><body>' + 'cross-domain audit payload '.repeat(400) + '</body></html>';
  await writeFile(join(dir, 'big.html'), html);
  const store = await loadAuditBotStore(dir);
  return { store, dir };
}

describe('Bun 1.5 quick batch: Archive zip, gzip/ETag, Promise.allKeyed, memoized store', () => {
  test('Bun.Archive zip builds PK bytes and extracts back to identical file content', async () => {
    const { store } = await fixtureStore();
    const bundle = await buildAuditExportBundle(store);
    expect(bundle.included).toContain('player_profiles.csv');
    expect(bundle.included).toContain('run_summary.json');
    expect(bundle.bytes[0]).toBe(80); // P
    expect(bundle.bytes[1]).toBe(75); // K

    const extractDir = await mkdtemp(join(tmpdir(), 'zip-extract-'));
    tempDirs.push(extractDir);
    await new Bun.Archive(bundle.bytes).extract(extractDir);
    expect(await Bun.file(join(extractDir, 'player_profiles.csv')).text()).toBe(
      'playerId,profit\nP1,100\n',
    );
  });

  test('writeAuditExportBundleZip streams zip to disk and bot /export bundle returns trigger flag', async () => {
    const { store } = await fixtureStore();
    const dest = join(store.outDir, 'audit-evidence-bundle.zip');
    const written = await writeAuditExportBundleZip(store, dest);
    expect(written.included.length).toBeGreaterThanOrEqual(2);
    expect(Bun.file(dest).size).toBeGreaterThan(100);

    const bot = routeBotMessage('/export bundle', store);
    expect(bot.triggerExportBundle).toBe(true);
    expect(routeBotMessage('/export zip', store).triggerExportBundle).toBe(true);
  });

  test('GET /api/export-bundle is API-key protected and serves zip download', async () => {
    const { store } = await fixtureStore();
    const handler = createMiniAppFetchHandler({
      apiKey: 'zip-secret',
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });
    expect((await handler(new Request('http://localhost/api/export-bundle'))).status).toBe(401);
    const ok = await handler(new Request('http://localhost/api/export-bundle?api_key=zip-secret'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/zip');
    expect(ok.headers.get('content-disposition')).toContain('audit-evidence-bundle.zip');
    const bytes = new Uint8Array(await ok.arrayBuffer());
    expect(bytes[0]).toBe(80);
  });

  test('/reports/ serves gzip via Bun.gzipSync with Vary header and ETag 304 caching', async () => {
    const { store } = await fixtureStore();
    const handler = createMiniAppFetchHandler({
      apiKey: 'zip-secret',
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });

    const plain = await handler(
      new Request('http://localhost/reports/big.html', { headers: { 'x-api-key': 'zip-secret' } }),
    );
    expect(plain.status).toBe(200);
    expect(plain.headers.get('etag')).toBeTruthy();
    expect(plain.headers.get('vary')).toContain('Accept-Encoding');
    expect(plain.headers.get('content-encoding')).toBeNull();
    const etag = plain.headers.get('etag')!;

    const gz = await handler(
      new Request('http://localhost/reports/big.html', {
        headers: { 'x-api-key': 'zip-secret', 'accept-encoding': 'gzip' },
      }),
    );
    expect(gz.status).toBe(200);
    expect(gz.headers.get('content-encoding')).toBe('gzip');
    const gzBytes = new Uint8Array(await gz.arrayBuffer());
    const decoded = new TextDecoder().decode(Bun.gunzipSync(gzBytes));
    expect(decoded).toContain('cross-domain audit payload');
    expect(gzBytes.length).toBeLessThan((await plain.arrayBuffer()).byteLength);

    const br = await handler(
      new Request('http://localhost/reports/big.html', {
        headers: { 'x-api-key': 'zip-secret', 'accept-encoding': 'gzip, deflate, br' },
      }),
    );
    expect(br.status).toBe(200);
    expect(br.headers.get('content-encoding')).toBe('br');
    const brBytes = new Uint8Array(await br.arrayBuffer());
    expect(new TextDecoder().decode(brotliDecompressSync(brBytes))).toContain(
      'cross-domain audit payload',
    );
    expect(brBytes.length).toBeLessThan(gzBytes.length);
    expect(etag).toMatch(/^"audit-[0-9a-f]+"$/);

    const weakNotMod = await handler(
      new Request('http://localhost/reports/big.html', {
        headers: { 'x-api-key': 'zip-secret', 'if-none-match': 'W/' + etag },
      }),
    );
    expect(weakNotMod.status).toBe(304);

    const notMod = await handler(
      new Request('http://localhost/reports/big.html', {
        headers: { 'x-api-key': 'zip-secret', 'if-none-match': etag },
      }),
    );
    expect(notMod.status).toBe(304);
  });

  test('Promise.allKeyed loader maps keys to their own promises and test store memoizes cleanly', async () => {
    const { store } = await fixtureStore();
    expect(Number(store.runSummary.tickets)).toBe(12345);
    expect(store.snapshotUpdatedAt).toBe('2026-12-23T01:00:00.000Z');
    expect(existsSync(join(store.outDir, 'player_profiles.csv'))).toBe(true);

    const a = await loadTestStore();
    const b = await loadTestStore();
    expect(a).not.toBe(b);
    a.outDir = '/tmp/a-only';
    expect(b.outDir).not.toBe('/tmp/a-only');
  });
});
