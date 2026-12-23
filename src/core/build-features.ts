import { feature } from 'bun:bundle';

export interface BuildFeatureFlagsSnapshot {
  readonly gslive: boolean;
  readonly gsbuilder: boolean;
  readonly fantasy402: boolean;
  readonly mcpTools: boolean;
  readonly debugAudit: boolean;
}

/**
 * Compile-time feature flags resolved by Bun's `bun:bundle` dead-code elimination.
 * - During `bun build --feature ...` / `scripts/build.ts`, each `feature(...)` call folds to a
 *   literal boolean and the `bun:bundle` import is stripped completely from bundled & `.aot.ts` output.
 * - During unbundled `bun run` / `bun test`, flags are `false` unless passed via `--feature`.
 */
export function getEnabledBuildFeatures(): BuildFeatureFlagsSnapshot {
  return {
    gslive: feature('GSLIVE') ? true : false,
    gsbuilder: feature('GSBUILDER') ? true : false,
    fantasy402: feature('FANTASY402') ? true : false,
    mcpTools: feature('MCP_TOOLS') ? true : false,
    debugAudit: feature('DEBUG_AUDIT') ? true : false,
  };
}

export function isDebugAuditEnabled(): boolean {
  return feature('DEBUG_AUDIT') ? true : false;
}
