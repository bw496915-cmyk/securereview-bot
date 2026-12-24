import { describe, expect, test } from 'bun:test';

import {
  gsLiveDirEnvWarning,
  ppmDirEnvWarning,
  resolveGsLiveDirEnv,
  resolvePpmDirEnv,
} from './env-aliases.ts';

describe('PPM env aliases', () => {
  test('prefers canonical AUDIT_PPM_DIR and keeps legacy AUDIT_GSBUILDER_DIR working', () => {
    expect(resolvePpmDirEnv({})).toEqual({ legacyUsed: false, bothSet: false });
    expect(resolvePpmDirEnv({ AUDIT_PPM_DIR: ' /srv/ppm ' })).toEqual({
      dir: '/srv/ppm',
      legacyUsed: false,
      bothSet: false,
    });
    expect(resolvePpmDirEnv({ AUDIT_GSBUILDER_DIR: '/legacy/ppm' })).toEqual({
      dir: '/legacy/ppm',
      legacyUsed: true,
      bothSet: false,
    });
    expect(
      resolvePpmDirEnv({ AUDIT_PPM_DIR: '/canonical/ppm', AUDIT_GSBUILDER_DIR: '/legacy/ppm' }),
    ).toEqual({
      dir: '/canonical/ppm',
      legacyUsed: false,
      bothSet: true,
    });
  });

  test('warns on legacy use and on conflicting values', () => {
    expect(ppmDirEnvWarning({})).toBeNull();
    expect(ppmDirEnvWarning({ AUDIT_PPM_DIR: '/canonical/ppm' })).toBeNull();
    expect(ppmDirEnvWarning({ AUDIT_GSBUILDER_DIR: '/legacy/ppm' })).toContain(
      'AUDIT_GSBUILDER_DIR is deprecated',
    );
    expect(
      ppmDirEnvWarning({ AUDIT_PPM_DIR: '/canonical/ppm', AUDIT_GSBUILDER_DIR: '/legacy/ppm' }),
    ).toContain('Both AUDIT_PPM_DIR and legacy AUDIT_GSBUILDER_DIR');
  });

  test('prefers canonical AUDIT_GSLIVE_DIR and keeps legacy AUDIT_DATA_DIR working', () => {
    expect(resolveGsLiveDirEnv({})).toEqual({ legacyUsed: false, bothSet: false });
    expect(resolveGsLiveDirEnv({ AUDIT_GSLIVE_DIR: ' /srv/gslive ' })).toEqual({
      dir: '/srv/gslive',
      legacyUsed: false,
      bothSet: false,
    });
    expect(resolveGsLiveDirEnv({ AUDIT_DATA_DIR: '/legacy/gslive' })).toEqual({
      dir: '/legacy/gslive',
      legacyUsed: true,
      bothSet: false,
    });
    expect(
      resolveGsLiveDirEnv({
        AUDIT_GSLIVE_DIR: '/canonical/gslive',
        AUDIT_DATA_DIR: '/legacy/gslive',
      }),
    ).toEqual({
      dir: '/canonical/gslive',
      legacyUsed: false,
      bothSet: true,
    });
    expect(gsLiveDirEnvWarning({})).toBeNull();
    expect(gsLiveDirEnvWarning({ AUDIT_GSLIVE_DIR: '/canonical/gslive' })).toBeNull();
    expect(gsLiveDirEnvWarning({ AUDIT_DATA_DIR: '/legacy/gslive' })).toContain(
      'AUDIT_DATA_DIR is deprecated',
    );
    expect(
      gsLiveDirEnvWarning({
        AUDIT_GSLIVE_DIR: '/canonical/gslive',
        AUDIT_DATA_DIR: '/legacy/gslive',
      }),
    ).toContain('Both AUDIT_GSLIVE_DIR and legacy AUDIT_DATA_DIR');
  });
});
