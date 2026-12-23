import { RedisClient } from 'bun';

import { getStaticAppLogoPng } from './domain-art.ts';

export const BRAND_LOGO_REDIS_KEY = 'images';
export const BRAND_LOGO_REDIS_FIELD = 'logo';

export interface BrandLogoRedisClient {
  hset(key: string, field: string, value: Uint8Array): Promise<number>;
  hget(key: string, field: string, options: { buffer: true }): Promise<Buffer | null>;
}

export interface BrandLogoRedisOptions {
  client?: BrandLogoRedisClient | null;
  key?: string;
  field?: string;
}

/**
 * Returns a Bun.redis client only when REDIS_URL is configured in the environment.
 * Returns null when unconfigured so callers never open stray sockets on boot.
 */
export function getOptionalBrandLogoRedis(): BrandLogoRedisClient | null {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return null;
  return new RedisClient(url) as unknown as BrandLogoRedisClient;
}

/**
 * Stores binary brand logo bytes in a Redis hash using Bun 1.5 binary hset.
 * Defaults to the static master app logo PNG bytes from domain-art.ts.
 */
export async function cacheBrandLogoInRedis(
  bytes: Uint8Array = getStaticAppLogoPng().bytes,
  options: BrandLogoRedisOptions = {},
): Promise<boolean> {
  const client = options.client === undefined ? getOptionalBrandLogoRedis() : options.client;
  if (!client) return false;
  const key = options.key ?? BRAND_LOGO_REDIS_KEY;
  const field = options.field ?? BRAND_LOGO_REDIS_FIELD;
  await client.hset(key, field, bytes);
  return true;
}

/**
 * Reads binary brand logo bytes back as a raw Buffer using Bun 1.5 `hget(..., { buffer: true })`
 * so non-UTF8 PNG/JPEG/WebP bytes are never corrupted by string decoding.
 */
export async function getCachedBrandLogoFromRedis(
  options: BrandLogoRedisOptions = {},
): Promise<Buffer | null> {
  const client = options.client === undefined ? getOptionalBrandLogoRedis() : options.client;
  if (!client) return null;
  const key = options.key ?? BRAND_LOGO_REDIS_KEY;
  const field = options.field ?? BRAND_LOGO_REDIS_FIELD;
  return client.hget(key, field, { buffer: true });
}
