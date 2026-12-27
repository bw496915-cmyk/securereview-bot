import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  gsLiveDirEnvWarning,
  ppmDirEnvWarning,
  resolveGsLiveDirEnv,
  resolvePpmDirEnv,
} from './env-aliases.ts';

export const CANONICAL_GSLIVE_REL = 'data/gslive';
export const LEGACY_GSLIVE_REL = 'data/raw';
export const CANONICAL_PPM_REL = 'data/ppm';
export const LEGACY_PPM_REL = 'data/gsbuilder';
export const CANONICAL_FANTASY402_REL = 'data/fantasy402';
export const CANONICAL_R2_REL = 'data/r2';
export const CANONICAL_BRAND_REL = 'data/brand';
export const CANONICAL_OUT_REL = 'reports/audit/latest';

export type PathResolutionSource = 'flag' | 'env' | 'legacy-env' | 'default' | 'legacy-dir';

export interface Fantasy402DirEnvResolution {
  readonly dir?: string;
  readonly legacyUsed: boolean;
  readonly bothSet: boolean;
}

/**
 * Canonical Fantasy402 export dir env is AUDIT_FANTASY402_DIR. FANTASY402_DIR
 * remains a compatibility alias.
 */
export function resolveFantasy402DirEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Fantasy402DirEnvResolution {
  const canonical = env?.AUDIT_FANTASY402_DIR?.trim();
  const legacy = env?.FANTASY402_DIR?.trim();
  if (canonical) return { dir: canonical, legacyUsed: false, bothSet: Boolean(legacy) };
  if (legacy) return { dir: legacy, legacyUsed: true, bothSet: false };
  return { legacyUsed: false, bothSet: false };
}

export function fantasy402DirEnvWarning(
  env: Readonly<Record<string, string | undefined>> | undefined,
): string | null {
  const resolved = resolveFantasy402DirEnv(env);
  if (resolved.bothSet) {
    return 'Both AUDIT_FANTASY402_DIR and legacy FANTASY402_DIR are set; using AUDIT_FANTASY402_DIR. Remove FANTASY402_DIR.';
  }
  if (resolved.legacyUsed) {
    return 'FANTASY402_DIR is deprecated; rename it to AUDIT_FANTASY402_DIR.';
  }
  return null;
}

export interface AuditPathFlags {
  readonly dataDir?: string;
  readonly gsLiveDir?: string;
  readonly ppmDir?: string;
  readonly gsBuilderDir?: string;
  readonly fantasy402Dir?: string;
  readonly f402Dir?: string;
  readonly r2Dir?: string;
  readonly outDir?: string;
  readonly reportsDir?: string;
}

export interface ResolveAuditPathsOptions {
  readonly rootDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly flags?: AuditPathFlags;
  readonly allowLegacyDirFallback?: boolean;
}

export interface ResolvedAuditPaths {
  readonly rootDir: string;
  readonly dataRoot: string;
  readonly gsLiveDir: string;
  /** Alias of `gsLiveDir` kept for callers using `dataDir`. */
  readonly dataDir: string;
  readonly ppmDir: string;
  /** Alias of `ppmDir` kept for callers using `gsBuilderDir`. */
  readonly gsBuilderDir: string;
  readonly fantasy402Dir: string;
  readonly r2Dir: string;
  readonly brandDir: string;
  readonly outDir: string;
  readonly sources: {
    readonly gsLive: PathResolutionSource;
    readonly ppm: PathResolutionSource;
    readonly fantasy402: PathResolutionSource;
    readonly r2: PathResolutionSource;
    readonly outDir: PathResolutionSource;
  };
  readonly warnings: readonly string[];
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function resolveWithFallback(input: {
  readonly rootDir: string;
  readonly flagValue?: string;
  readonly envDir?: string;
  readonly envLegacyUsed: boolean;
  readonly canonicalRel: string;
  readonly legacyRel?: string;
  readonly allowLegacyDirFallback: boolean;
  readonly legacyDirLabel?: string;
  readonly warnings: string[];
}): { path: string; source: PathResolutionSource } {
  const flagClean = clean(input.flagValue);
  if (flagClean) {
    return { path: resolve(input.rootDir, flagClean), source: 'flag' };
  }
  const envClean = clean(input.envDir);
  if (envClean) {
    return {
      path: resolve(input.rootDir, envClean),
      source: input.envLegacyUsed ? 'legacy-env' : 'env',
    };
  }
  const canonicalPath = resolve(input.rootDir, input.canonicalRel);
  if (input.allowLegacyDirFallback && input.legacyRel && !existsSync(canonicalPath)) {
    const legacyPath = resolve(input.rootDir, input.legacyRel);
    if (existsSync(legacyPath)) {
      input.warnings.push(
        `Canonical ${input.legacyDirLabel ?? input.canonicalRel} (${canonicalPath}) is missing; falling back to legacy ${input.legacyRel} (${legacyPath}).`,
      );
      return { path: legacyPath, source: 'legacy-dir' };
    }
  }
  return { path: canonicalPath, source: 'default' };
}

/**
 * Single canonical path-seam resolver for all SecureBot intake and output directories.
 *
 * Precedence per directory:
 *   1. Explicit CLI flag (never silently swapped if missing)
 *   2. Canonical env var -> legacy env alias (never silently swapped if missing)
 *   3. Canonical workspace dir (`data/gslive`, `data/ppm`, `data/fantasy402`,
 *      `data/r2`, `data/brand`, `reports/audit/latest`)
 *   4. Optional legacy dir fallback (`data/raw` for gsLive, `data/gsbuilder` for PPM)
 *      when canonical dir is absent on disk. Never falls back to `~/Downloads`.
 */
export function resolveAuditPaths(options: ResolveAuditPathsOptions): ResolvedAuditPaths {
  const rootDir = resolve(options.rootDir);
  const env = options.env;
  const flags = options.flags ?? {};
  const allowLegacyDirFallback = options.allowLegacyDirFallback !== false;
  const warnings: string[] = [];

  const gsLiveFlag = clean(flags.gsLiveDir) ?? clean(flags.dataDir);
  const gsLiveEnv = resolveGsLiveDirEnv(env);
  if (!gsLiveFlag) {
    const warn = gsLiveDirEnvWarning(env);
    if (warn) warnings.push(warn);
  }
  const gsLive = resolveWithFallback({
    rootDir,
    flagValue: gsLiveFlag,
    envDir: gsLiveEnv.dir,
    envLegacyUsed: gsLiveEnv.legacyUsed,
    canonicalRel: CANONICAL_GSLIVE_REL,
    legacyRel: LEGACY_GSLIVE_REL,
    allowLegacyDirFallback,
    legacyDirLabel: 'gsLive dir',
    warnings,
  });

  const ppmFlag = clean(flags.ppmDir) ?? clean(flags.gsBuilderDir);
  const ppmEnv = resolvePpmDirEnv(env);
  if (!ppmFlag) {
    const warn = ppmDirEnvWarning(env);
    if (warn) warnings.push(warn);
  }
  const ppm = resolveWithFallback({
    rootDir,
    flagValue: ppmFlag,
    envDir: ppmEnv.dir,
    envLegacyUsed: ppmEnv.legacyUsed,
    canonicalRel: CANONICAL_PPM_REL,
    legacyRel: LEGACY_PPM_REL,
    allowLegacyDirFallback,
    legacyDirLabel: 'PPM dir',
    warnings,
  });

  const f402Flag = clean(flags.fantasy402Dir) ?? clean(flags.f402Dir);
  const f402Env = resolveFantasy402DirEnv(env);
  if (!f402Flag) {
    const warn = fantasy402DirEnvWarning(env);
    if (warn) warnings.push(warn);
  }
  const fantasy402 = resolveWithFallback({
    rootDir,
    flagValue: f402Flag,
    envDir: f402Env.dir,
    envLegacyUsed: f402Env.legacyUsed,
    canonicalRel: CANONICAL_FANTASY402_REL,
    allowLegacyDirFallback: false,
    warnings,
  });

  const r2 = resolveWithFallback({
    rootDir,
    flagValue: clean(flags.r2Dir),
    envDir: clean(env?.AUDIT_R2_DIR),
    envLegacyUsed: false,
    canonicalRel: CANONICAL_R2_REL,
    allowLegacyDirFallback: false,
    warnings,
  });

  const outFlag = clean(flags.outDir) ?? clean(flags.reportsDir);
  const outEnv = clean(env?.AUDIT_OUT_DIR);
  const out = resolveWithFallback({
    rootDir,
    flagValue: outFlag,
    envDir: outEnv,
    envLegacyUsed: false,
    canonicalRel: CANONICAL_OUT_REL,
    allowLegacyDirFallback: false,
    warnings,
  });

  return {
    rootDir,
    dataRoot: join(rootDir, 'data'),
    gsLiveDir: gsLive.path,
    dataDir: gsLive.path,
    ppmDir: ppm.path,
    gsBuilderDir: ppm.path,
    fantasy402Dir: fantasy402.path,
    r2Dir: r2.path,
    brandDir: join(rootDir, ...CANONICAL_BRAND_REL.split('/')),
    outDir: out.path,
    sources: {
      gsLive: gsLive.source,
      ppm: ppm.source,
      fantasy402: fantasy402.source,
      r2: r2.source,
      outDir: out.source,
    },
    warnings,
  };
}
