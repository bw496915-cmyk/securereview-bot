import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  HARVEST_CACHE_FILENAME,
  harvestCachePath,
  LEGACY_HARVEST_CACHE_FILENAME,
  legacyHarvestCachePath,
  readCachedHarvest,
  writeCachedHarvest,
} from './profiling-data.ts';

describe('customer profiles harvest cache filename', () => {
  test('writes kebab-case cache and reads the legacy underscore file as fallback', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sr-harvest-cache-'));
    try {
      const cache = {
        fetchedAt: '2026-12-24T04:00:00.000Z',
        generatedAt: '2026-12-24T03:59:00.000Z',
        sourceKey: 'customer-profiles/latest.json',
        rows: [],
      };
      await writeCachedHarvest(root, cache);
      expect(harvestCachePath(root)).toBe(join(root, HARVEST_CACHE_FILENAME));
      expect(harvestCachePath(root)).toBe(join(root, 'customer-profiles-harvest.json'));
      expect(await Bun.file(harvestCachePath(root)).exists()).toBe(true);
      expect(await Bun.file(legacyHarvestCachePath(root)).exists()).toBe(false);
      const warnings: string[] = [];
      const originalWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
      };
      try {
        expect(await readCachedHarvest(root)).toEqual(cache);
        expect(warnings).toEqual([]);

        const legacyDir = join(root, 'legacy-only');
        await mkdir(legacyDir, { recursive: true });
        await writeFile(
          join(legacyDir, LEGACY_HARVEST_CACHE_FILENAME),
          JSON.stringify(cache),
          'utf8',
        );
        expect(await Bun.file(join(legacyDir, HARVEST_CACHE_FILENAME)).exists()).toBe(false);
        expect(await readCachedHarvest(legacyDir)).toEqual(cache);
        expect(warnings.join('\n')).toContain('customer_profiles_harvest.json is deprecated');

        // Primary r2Dir takes precedence over legacyFallbackDir; missing primary falls back cleanly.
        const r2Dir = join(root, 'r2-primary');
        const newerCache = { ...cache, fetchedAt: '2026-12-25T00:00:00.000Z' };
        expect(await readCachedHarvest(r2Dir, root)).toEqual(cache);
        await writeCachedHarvest(r2Dir, newerCache);
        expect(await readCachedHarvest(r2Dir, root)).toEqual(newerCache);
      } finally {
        console.warn = originalWarn;
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
