import { describe, expect, test } from 'bun:test';

import {
  BRAND_LOGO_REDIS_FIELD,
  BRAND_LOGO_REDIS_KEY,
  type BrandLogoRedisClient,
  cacheBrandLogoInRedis,
  getCachedBrandLogoFromRedis,
  getOptionalBrandLogoRedis,
} from './brand-logo-cache.ts';
import { getStaticAppLogoPng } from './domain-art.ts';

function createMemoryRedis(): {
  client: BrandLogoRedisClient;
  calls: Array<{ method: 'hset' | 'hget'; key: string; field: string; buffer?: boolean }>;
} {
  const hashes = new Map<string, Map<string, Buffer>>();
  const calls: Array<{ method: 'hset' | 'hget'; key: string; field: string; buffer?: boolean }> =
    [];
  const client: BrandLogoRedisClient = {
    hset(key, field, value) {
      calls.push({ method: 'hset', key, field });
      let hash = hashes.get(key);
      if (!hash) {
        hash = new Map();
        hashes.set(key, hash);
      }
      const isNew = !hash.has(field);
      hash.set(field, Buffer.from(value));
      return Promise.resolve(isNew ? 1 : 0);
    },
    hget(key, field, options) {
      calls.push({ method: 'hget', key, field, buffer: options.buffer });
      return Promise.resolve(hashes.get(key)?.get(field) ?? null);
    },
  };
  return { client, calls };
}

describe('Bun.redis binary brand logo hash cache', () => {
  test('round-trips raw JPEG magic and static PNG logo bytes using hset + hget({ buffer: true })', async () => {
    const { client, calls } = createMemoryRedis();

    // Non-UTF8 JPEG SOI marker round-trip
    const jpegSoi = new Uint8Array([0xff, 0xd8]);
    expect(await cacheBrandLogoInRedis(jpegSoi, { client })).toBe(true);
    const gotSoi = await getCachedBrandLogoFromRedis({ client });
    expect(gotSoi).toBeInstanceOf(Buffer);
    expect([...gotSoi!]).toEqual([0xff, 0xd8]);

    // Default static master app logo PNG round-trip
    const pngLogo = getStaticAppLogoPng().bytes;
    expect(await cacheBrandLogoInRedis(undefined, { client })).toBe(true);
    const gotPng = await getCachedBrandLogoFromRedis({ client });
    expect(gotPng).toBeInstanceOf(Buffer);
    expect(gotPng!.equals(Buffer.from(pngLogo))).toBe(true);

    expect(calls[0]).toEqual({
      method: 'hset',
      key: BRAND_LOGO_REDIS_KEY,
      field: BRAND_LOGO_REDIS_FIELD,
    });
    expect(calls[1]).toEqual({
      method: 'hget',
      key: BRAND_LOGO_REDIS_KEY,
      field: BRAND_LOGO_REDIS_FIELD,
      buffer: true,
    });
  });

  test('returns false/null cleanly on cache miss or when REDIS_URL is unset', async () => {
    const { client } = createMemoryRedis();
    expect(await getCachedBrandLogoFromRedis({ client, field: 'missing' })).toBeNull();

    const prevUrl = process.env.REDIS_URL;
    try {
      delete process.env.REDIS_URL;
      expect(getOptionalBrandLogoRedis()).toBeNull();
      expect(await cacheBrandLogoInRedis(new Uint8Array([0xff, 0xd8]))).toBe(false);
      expect(await getCachedBrandLogoFromRedis()).toBeNull();
    } finally {
      if (prevUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = prevUrl;
    }
  });
});
