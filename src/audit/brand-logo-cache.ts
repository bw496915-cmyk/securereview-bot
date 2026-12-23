import { RedisClient, type RedisOptions } from 'bun';

import { getStaticAppLogoPng } from './domain-art.ts';

export const BRAND_LOGO_REDIS_KEY = 'images';
export const BRAND_LOGO_REDIS_FIELD = 'logo';

/** Native Bun 1.5 Redis TLS configuration (includes `serverName` and `checkServerIdentity`). */
export type BrandLogoRedisTlsOptions = NonNullable<RedisOptions['tls']>;

/** Full native Bun 1.5 Redis client subset (preserves overloaded binary `hget` and `increx`). */
export interface BrandLogoRedisClient {
  hset(
    key: RedisClient.KeyLike,
    field: RedisClient.KeyLike,
    value: RedisClient.KeyLike | number,
  ): Promise<number>;
  hget<B extends boolean | undefined>(
    key: RedisClient.KeyLike,
    field: RedisClient.KeyLike,
    options: RedisClient.ReplyOptions<B>,
  ): Promise<RedisClient.Data<B> | null>;
  increx(
    key: RedisClient.KeyLike,
    ...options: (string | number)[]
  ): Promise<[value: number, increment: number]>;
}

export interface BrandLogoRedisOptions {
  client?: BrandLogoRedisClient | null;
  redisOptions?: RedisOptions;
  key?: string;
  field?: string;
  /** Optional key incremented via native `INCREX` on cache hit. */
  hitCounterKey?: string;
  /** Optional TTL in seconds passed with `EX ... ENX` to `INCREX` (default: 3600). */
  hitCounterTtlSec?: number;
}

/**
 * Returns a Bun.redis client only when REDIS_URL is configured in the environment.
 * Accepts full native `RedisOptions` (including `tls` + `checkServerIdentity`).
 * Returns null when unconfigured so callers never open stray sockets on boot.
 */
export function getOptionalBrandLogoRedis(options?: RedisOptions): BrandLogoRedisClient | null {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return null;
  // Direct assignment verifies compatibility against Bun 1.5's full RedisClient class types.
  const client: BrandLogoRedisClient = new RedisClient(url, options);
  return client;
}

/**
 * Stores binary brand logo bytes in a Redis hash using Bun 1.5 binary hset.
 * Defaults to the static master app logo PNG bytes from domain-art.ts.
 */
export async function cacheBrandLogoInRedis(
  bytes: Uint8Array = getStaticAppLogoPng().bytes,
  options: BrandLogoRedisOptions = {},
): Promise<boolean> {
  const client =
    options.client === undefined ? getOptionalBrandLogoRedis(options.redisOptions) : options.client;
  if (!client) return false;
  const key = options.key ?? BRAND_LOGO_REDIS_KEY;
  const field = options.field ?? BRAND_LOGO_REDIS_FIELD;
  await client.hset(key, field, bytes);
  return true;
}

/**
 * Reads binary brand logo bytes back as a raw Buffer using Bun 1.5 `hget(..., { buffer: true })`
 * so non-UTF8 PNG/JPEG/WebP bytes are never corrupted by string decoding.
 * Optionally increments a hit counter via native `client.increx()` on cache hit.
 */
export async function getCachedBrandLogoFromRedis(
  options: BrandLogoRedisOptions = {},
): Promise<Buffer<ArrayBuffer> | null> {
  const client =
    options.client === undefined ? getOptionalBrandLogoRedis(options.redisOptions) : options.client;
  if (!client) return null;
  const key = options.key ?? BRAND_LOGO_REDIS_KEY;
  const field = options.field ?? BRAND_LOGO_REDIS_FIELD;
  const value = await client.hget(key, field, { buffer: true });
  if (value && options.hitCounterKey) {
    const ttl = Math.max(1, Math.floor(options.hitCounterTtlSec ?? 3600));
    await client.increx(options.hitCounterKey, 'EX', ttl, 'ENX');
  }
  return value;
}
