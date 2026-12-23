import { describe, expect, test } from 'bun:test';

import type { RedisOptions } from 'bun';

import {
  BRAND_LOGO_REDIS_FIELD,
  BRAND_LOGO_REDIS_KEY,
  type BrandLogoRedisClient,
  type BrandLogoRedisTlsOptions,
  cacheBrandLogoInRedis,
  getCachedBrandLogoFromRedis,
  getOptionalBrandLogoRedis,
} from './brand-logo-cache.ts';
import { getStaticAppLogoPng } from './domain-art.ts';

function createMemoryRedis(): {
  client: BrandLogoRedisClient;
  calls: Array<{
    method: 'hset' | 'hget' | 'increx';
    key: string;
    field?: string;
    buffer?: boolean;
    options?: (string | number)[];
  }>;
} {
  const hashes = new Map<string, Map<string, Buffer<ArrayBuffer>>>();
  const counters = new Map<string, number>();
  const calls: Array<{
    method: 'hset' | 'hget' | 'increx';
    key: string;
    field?: string;
    buffer?: boolean;
    options?: (string | number)[];
  }> = [];

  const toKey = (k: unknown) => (typeof k === 'string' ? k : String(k));

  const client: BrandLogoRedisClient = {
    hset(key, field, value) {
      const k = toKey(key);
      const f = toKey(field);
      calls.push({ method: 'hset', key: k, field: f });
      let hash = hashes.get(k);
      if (!hash) {
        hash = new Map();
        hashes.set(k, hash);
      }
      const isNew = !hash.has(f);
      const buf =
        value instanceof Uint8Array
          ? Buffer.from(value)
          : Buffer.from(
              typeof value === 'string' || typeof value === 'number' ? String(value) : '',
            );
      hash.set(f, buf);
      return Promise.resolve(isNew ? 1 : 0);
    },
    hget<B extends boolean | undefined>(
      key: unknown,
      field: unknown,
      options: { buffer: B },
    ): Promise<(B extends true ? Buffer<ArrayBuffer> : string) | null> {
      const k = toKey(key);
      const f = toKey(field);
      calls.push({ method: 'hget', key: k, field: f, buffer: options.buffer });
      const raw = hashes.get(k)?.get(f) ?? null;
      if (!raw) return Promise.resolve(null);
      const out = options.buffer ? raw : raw.toString('utf8');
      return Promise.resolve(out as B extends true ? Buffer<ArrayBuffer> : string);
    },
    increx(key, ...options) {
      const k = toKey(key);
      calls.push({ method: 'increx', key: k, options });
      const next = (counters.get(k) ?? 0) + 1;
      counters.set(k, next);
      return Promise.resolve([next, 1]);
    },
  };
  return { client, calls };
}

describe('Bun.redis binary brand logo hash cache', () => {
  test('round-trips raw JPEG magic and static PNG logo bytes using hset + hget({ buffer: true }) + increx', async () => {
    const { client, calls } = createMemoryRedis();

    // Non-UTF8 JPEG SOI marker round-trip
    const jpegSoi = new Uint8Array([0xff, 0xd8]);
    expect(await cacheBrandLogoInRedis(jpegSoi, { client })).toBe(true);
    const gotSoi = await getCachedBrandLogoFromRedis({
      client,
      hitCounterKey: 'images:logo:hits',
      hitCounterTtlSec: 600,
    });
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
    expect(calls[2]).toEqual({
      method: 'increx',
      key: 'images:logo:hits',
      options: ['EX', 600, 'ENX'],
    });
  });

  test('returns false/null cleanly on cache miss or when REDIS_URL is unset and accepts native TLS options', async () => {
    const { client, calls } = createMemoryRedis();
    expect(
      await getCachedBrandLogoFromRedis({
        client,
        field: 'missing',
        hitCounterKey: 'images:logo:hits',
      }),
    ).toBeNull();
    // Cache miss must not increment hit counter
    expect(calls.some((c) => c.method === 'increx')).toBe(false);

    // Compile-time check against native Bun 1.5 RedisOptions['tls'] (incl. checkServerIdentity)
    const tls: BrandLogoRedisTlsOptions = {
      serverName: 'redis.internal',
      rejectUnauthorized: true,
      checkServerIdentity: (hostname) =>
        hostname === 'redis.internal' ? undefined : new Error(`Unexpected TLS host: ${hostname}`),
    };
    const redisOptions: RedisOptions = { tls, connectionTimeout: 5000, maxRetries: 5 };

    const prevUrl = process.env.REDIS_URL;
    try {
      delete process.env.REDIS_URL;
      expect(getOptionalBrandLogoRedis(redisOptions)).toBeNull();
      expect(await cacheBrandLogoInRedis(new Uint8Array([0xff, 0xd8]), { redisOptions })).toBe(
        false,
      );
      expect(await getCachedBrandLogoFromRedis({ redisOptions })).toBeNull();
    } finally {
      if (prevUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = prevUrl;
    }
  });
});
