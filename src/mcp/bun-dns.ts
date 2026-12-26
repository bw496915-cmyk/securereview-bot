import { isIP } from 'node:net';

import * as BunDns from '@effect/platform-bun/BunDns';
import * as Effect from 'effect/Effect';
import * as Dns from 'effect/net/Dns';

const BUN_DNS_LAYER = BunDns.layer;

/**
 * Resolves a hostname through Effect's BunDns service (`Bun.dns.lookup`
 * system backend). IP literals resolve to themselves because Effect's
 * `Dns.lookup` rejects them as `BadName`, matching direct `Bun.dns.lookup`.
 *
 * Isolated in its own module so production read paths (`cloudflare-audit.ts`
 * -> `network-tools.ts` -> `audit-tools.ts`) do not pay Effect's cold-import
 * cost or bundle its `node_modules` graph.
 */
export function lookupHostWithBunDns(hostname: string): Promise<readonly unknown[]> {
  const bare =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (isIP(bare) !== 0) return Promise.resolve([hostname]);
  return Effect.runPromise(
    Effect.gen(function* () {
      const dns = yield* Dns.Dns;
      return yield* dns.lookup(hostname);
    }).pipe(Effect.provide(BUN_DNS_LAYER)),
  );
}
