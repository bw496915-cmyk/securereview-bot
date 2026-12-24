export interface PpmDirEnvResolution {
  readonly dir?: string;
  readonly legacyUsed: boolean;
  readonly bothSet: boolean;
}

/**
 * Canonical PPM directory env is AUDIT_PPM_DIR. AUDIT_GSBUILDER_DIR remains a
 * compatibility alias until one full audit cycle after aliases ship.
 */
export function resolvePpmDirEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): PpmDirEnvResolution {
  const canonical = env?.AUDIT_PPM_DIR?.trim();
  const legacy = env?.AUDIT_GSBUILDER_DIR?.trim();
  if (canonical) return { dir: canonical, legacyUsed: false, bothSet: Boolean(legacy) };
  if (legacy) return { dir: legacy, legacyUsed: true, bothSet: false };
  return { legacyUsed: false, bothSet: false };
}

export function ppmDirEnvWarning(
  env: Readonly<Record<string, string | undefined>> | undefined,
): string | null {
  const resolved = resolvePpmDirEnv(env);
  if (resolved.bothSet) {
    return 'Both AUDIT_PPM_DIR and legacy AUDIT_GSBUILDER_DIR are set; using AUDIT_PPM_DIR. Remove AUDIT_GSBUILDER_DIR.';
  }
  if (resolved.legacyUsed) {
    return 'AUDIT_GSBUILDER_DIR is deprecated; rename it to AUDIT_PPM_DIR.';
  }
  return null;
}
