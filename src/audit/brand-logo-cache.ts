import { RedisClient, type RedisOptions } from 'bun';

import { getStaticAppLogoPng, getStaticDomainBadgePng } from './domain-art.ts';
import { AUDIT_DOMAIN_ADAPTER_LIST, getDomainBranding } from './domains.ts';

export const BRAND_LOGO_REDIS_KEY = 'images';
export const BRAND_LOGO_REDIS_FIELD = 'logo';
/** Per-domain keys live under images:domains:<id> with field "logo". */
export const BRAND_DOMAIN_LOGO_REDIS_KEY_PREFIX = 'images:domains:';
export const BRAND_DOMAIN_LOGO_REDIS_KEY = BRAND_DOMAIN_LOGO_REDIS_KEY_PREFIX;
export const BRAND_DOMAIN_LOGO_REDIS_FIELD = 'logo';

export function brandDomainId(value: string): string {
  return getDomainBranding(value)?.domain ?? value.trim().toLowerCase();
}

export function brandDomainLogoRedisKey(domain: string): string {
  return BRAND_DOMAIN_LOGO_REDIS_KEY_PREFIX + brandDomainId(domain);
}

export function brandDomainLogoRedisField(domain: string): string {
  return brandDomainId(domain) + ':logo';
}

export const getDomainBrandLogoRedisKey = brandDomainLogoRedisKey;
export const getDomainBrandLogoRedisField = brandDomainLogoRedisField;

export function brandLogoRedisLocation(
  domain?: string | null,
  options: { key?: string; field?: string } = {},
): { key: string; field: string } {
  if (!domain) {
    return {
      key: options.key ?? BRAND_LOGO_REDIS_KEY,
      field: options.field ?? BRAND_LOGO_REDIS_FIELD,
    };
  }
  return {
    key: options.key ?? brandDomainLogoRedisKey(domain),
    field: options.field ?? BRAND_DOMAIN_LOGO_REDIS_FIELD,
  };
}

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
  /** Optional domain id/alias; selects the per-domain key/field when key/field are omitted. */
  domain?: string;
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
  const { key, field } = brandLogoRedisLocation(options.domain, options);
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
  const { key, field } = brandLogoRedisLocation(options.domain, options);
  const value = await client.hget(key, field, { buffer: true });
  if (value && options.hitCounterKey) {
    const ttl = Math.max(1, Math.floor(options.hitCounterTtlSec ?? 3600));
    await client.increx(options.hitCounterKey, 'EX', ttl, 'ENX');
  }
  return value;
}

export interface DomainBrandLogoSeedResult {
  readonly domain: string;
  readonly key: string;
  readonly field: string;
  readonly bytes: number;
  readonly cached: boolean;
}

/** Seeds one domain's raster logo (from its adapter iconSvg) into a per-domain Redis key. */
export async function cacheDomainBrandLogoInRedis(
  domain: string,
  bytes?: Uint8Array,
  options: BrandLogoRedisOptions = {},
): Promise<boolean> {
  const brand = getDomainBranding(domain);
  if (!brand) return false;
  const source = bytes ?? getStaticDomainBadgePng(brand.domain)?.bytes;
  if (!source) return false;
  return cacheBrandLogoInRedis(source, { ...options, domain: brand.domain });
}

/** Reads one domain's raster logo from its per-domain Redis key using binary hget. */
export async function getCachedDomainBrandLogoFromRedis(
  domain: string,
  options: BrandLogoRedisOptions = {},
): Promise<Buffer<ArrayBuffer> | null> {
  const brand = getDomainBranding(domain);
  if (!brand) return null;
  return getCachedBrandLogoFromRedis({ ...options, domain: brand.domain });
}

/** Seeds Redis for every registered adapter; returns the per-domain key/field manifest. */
export async function cacheDomainBrandLogosInRedis(
  options: BrandLogoRedisOptions = {},
): Promise<DomainBrandLogoSeedResult[]> {
  const targets = AUDIT_DOMAIN_ADAPTER_LIST.flatMap((adapter) => {
    const domain = adapter.spec.id;
    const bytes = getStaticDomainBadgePng(domain)?.bytes;
    if (!bytes) return [];
    const { key, field } = brandLogoRedisLocation(domain, options);
    return [{ domain, bytes, key, field }];
  });
  return Promise.all(
    targets.map(async ({ domain, bytes, key, field }) => ({
      domain,
      key,
      field,
      bytes: bytes.byteLength,
      cached: await cacheBrandLogoInRedis(bytes, { ...options, domain }),
    })),
  );
}

export const seedDomainBrandLogosInRedis = cacheDomainBrandLogosInRedis;
export const cacheBrandLogosInRedis = cacheDomainBrandLogosInRedis;
