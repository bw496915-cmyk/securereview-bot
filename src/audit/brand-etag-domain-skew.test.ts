import { describe, expect, test } from 'bun:test';

import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import { computeAssetEtag, matchesIfNoneMatch, renderDomainBadgeImage } from './domain-art.ts';
import { detectPerDomainSnapshotSkew } from './freshness.ts';

describe('brand ETags & per-domain snapshot skew', () => {
  test('content-hashed brand ETag tracks bytes and revalidates weak/list If-None-Match with 304', async () => {
    const badge = await renderDomainBadgeImage('gslive', { format: 'png', size: 64 });
    expect(badge).not.toBeNull();
    const prefix = 'brand-gslive-png-64';
    const expected = computeAssetEtag(prefix, badge!.bytes);
    expect(badge!.etag).toBe(expected);
    expect(expected).toMatch(/^"brand-gslive-png-64-[0-9a-f]{16}"$/);
    const changed = badge!.bytes.slice();
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 0xff;
    expect(computeAssetEtag(prefix, changed)).not.toBe(expected);

    expect(matchesIfNoneMatch('W/' + expected, expected)).toBe(true);
    expect(matchesIfNoneMatch('"stale", w/' + expected, expected)).toBe(true);
    expect(matchesIfNoneMatch('*', expected)).toBe(true);
    expect(matchesIfNoneMatch('W/"other"', expected)).toBe(false);

    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: () => Promise.resolve([]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });
    const res = await handler(new Request('http://localhost/brand/domains/gslive.png?size=64'));
    expect(res.status).toBe(200);
    const etag = res.headers.get('etag')!;
    expect(etag).toBe(expected);
    expect(computeAssetEtag(prefix, new Uint8Array(await res.arrayBuffer()))).toBe(etag);
    const notModified = await handler(
      new Request('http://localhost/brand/domains/gslive.png?size=64', {
        headers: { 'if-none-match': `"stale", W/${etag}` },
      }),
    );
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe('');
  });

  test('detects per-domain snapshot skew, missing domains, invalid timestamps and staleness', () => {
    const nowMs = Date.parse('2026-12-23T08:00:00Z');
    const skew = detectPerDomainSnapshotSkew(
      {
        gslive: '2026-12-23T08:00:00Z',
        gsbuilder: '2026-12-23T07:59:00Z',
        fantasy402: '2026-12-23T04:00:00Z',
      },
      { nowMs, thresholdSec: 1800 },
    );
    expect(skew.maxSkewSec).toBe(14400);
    expect(skew.skewed).toBe(true);
    expect(skew.coherent).toBe(false);
    expect(skew.domains.find((row) => row.domain === 'fantasy402')).toMatchObject({
      capturedAt: '2026-12-23T04:00:00.000Z',
      ageSec: 14400,
      skewVsNewestSec: -14400,
      skewVsOldestSec: 0,
    });

    const aligned = detectPerDomainSnapshotSkew(
      ['gslive', 'gsbuilder', 'fantasy402'].map((domain) => ({
        domain,
        capturedAt: '2026-12-23T08:00:00Z',
      })),
      { nowMs, thresholdSec: 1800 },
    );
    expect(aligned).toMatchObject({ maxSkewSec: 0, skewed: false, coherent: true });

    const incomplete = detectPerDomainSnapshotSkew(
      { gslive: '2026-12-23T08:00:00Z', fantasy402: 'not-a-date' },
      {
        nowMs,
        thresholdSec: 1800,
        expectedDomains: ['gslive', 'gsbuilder', 'fantasy402'],
      },
    );
    expect(incomplete.missingDomains).toEqual(['gsbuilder']);
    expect(incomplete.invalidDomains).toEqual(['fantasy402']);
    expect(incomplete.skewed).toBe(true);

    const stale = detectPerDomainSnapshotSkew(
      {
        gslive: '2026-12-23T06:00:00Z',
        gsbuilder: '2026-12-23T06:00:00Z',
        fantasy402: '2026-12-23T06:00:00Z',
      },
      { nowMs, thresholdSec: 1800, staleAfterSec: 3600 },
    );
    expect(stale.skewed).toBe(false);
    expect(stale.staleDomains).toEqual(['gslive', 'gsbuilder', 'fantasy402']);
    expect(stale.coherent).toBe(false);
  });
});
