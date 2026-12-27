import { describe, expect, test } from 'bun:test';

import { fantasy402Adapter } from './domain-adapters/fantasy402.ts';
import { gsbuilderAdapter } from './domain-adapters/gsbuilder.ts';
import { gsliveAdapter } from './domain-adapters/gslive.ts';
import { getDomainsByPlatform, groupDomainsByPlatform } from './domains.ts';
import {
  buildGanchrowCircleRoom,
  GANCHROW_DOMAINS,
  getGanchrowDomainForFlavor,
  getGanchrowFlavorForDomain,
  isGanchrowDomainId,
  isGanchrowFlavor,
  resolveGanchrowDomainByHostOrFlavor,
} from './ganchrow-flavors.ts';

describe('Ganchrow domain split (gsLive vs gsBuilder)', () => {
  test('maps hosts, flavors, intake dirs, and systemPlayers gating distinctly', () => {
    expect(GANCHROW_DOMAINS.gslive.host).toBe('plive.sportswidgets.pro');
    expect(GANCHROW_DOMAINS.gslive.flavor).toBe('live');
    expect(GANCHROW_DOMAINS.gslive.intakeDir).toBe('data/gslive');
    expect(GANCHROW_DOMAINS.gslive.supportsSystemPlayers).toBe(true);
    expect(GANCHROW_DOMAINS.gslive.bundlePrefix).toBe('gslive-audit-bundle-');

    expect(GANCHROW_DOMAINS.gsbuilder.host).toBe('ppm.sportswidgets.pro');
    expect(GANCHROW_DOMAINS.gsbuilder.flavor).toBe('prematch');
    expect(GANCHROW_DOMAINS.gsbuilder.intakeDir).toBe('data/ppm');
    expect(GANCHROW_DOMAINS.gsbuilder.supportsSystemPlayers).toBe(false);
    expect(GANCHROW_DOMAINS.gsbuilder.bundlePrefix).toBe('gsbuilder-audit-bundle-');
  });

  test('resolves domains by host, origin URL, alias, or flavor', () => {
    expect(
      resolveGanchrowDomainByHostOrFlavor('https://plive.sportswidgets.pro/manager-tools/')?.domain,
    ).toBe('gslive');
    expect(resolveGanchrowDomainByHostOrFlavor('live')?.domain).toBe('gslive');
    expect(
      resolveGanchrowDomainByHostOrFlavor('https://ppm.sportswidgets.pro/manager-tools/')?.domain,
    ).toBe('gsbuilder');
    expect(resolveGanchrowDomainByHostOrFlavor('prematch')?.domain).toBe('gsbuilder');
    expect(resolveGanchrowDomainByHostOrFlavor('ppm')?.domain).toBe('gsbuilder');
    expect(resolveGanchrowDomainByHostOrFlavor('fantasy402')).toBeNull();
    expect(resolveGanchrowDomainByHostOrFlavor('')).toBeNull();
  });

  test('builds {flavor}.circle.{partnerId} rooms and rejects non-numeric partnerId', () => {
    expect(buildGanchrowCircleRoom('gslive', 118)).toBe('live.circle.118');
    expect(buildGanchrowCircleRoom('gsbuilder', '118')).toBe('prematch.circle.118');
    expect(() => buildGanchrowCircleRoom('gslive', 'bad')).toThrow(TypeError);
    expect(() => buildGanchrowCircleRoom('gsbuilder', '')).toThrow(TypeError);
  });

  test('domain adapter specs declare platform and platformFlavor without renaming domains', () => {
    expect(gsliveAdapter.spec.platform).toBe('ganchrow');
    expect(gsliveAdapter.spec.platformFlavor).toBe('live');
    expect(gsbuilderAdapter.spec.platform).toBe('ganchrow');
    expect(gsbuilderAdapter.spec.platformFlavor).toBe('prematch');
    expect(fantasy402Adapter.spec.platform).toBe('fantasy402');
    expect('platformFlavor' in fantasy402Adapter.spec).toBe(false);
  });

  test('domains.ts groups registered domain adapters by backend platform', () => {
    expect(getDomainsByPlatform('ganchrow')).toEqual(['gslive', 'gsbuilder']);
    expect(getDomainsByPlatform('fantasy402')).toEqual(['fantasy402']);
    const grouped = groupDomainsByPlatform();
    expect(grouped.ganchrow.map((d) => [d.id, d.platformFlavor])).toEqual([
      ['gslive', 'live'],
      ['gsbuilder', 'prematch'],
    ]);
    expect(grouped.fantasy402.map((d) => d.id)).toEqual(['fantasy402']);
  });

  test('exposes type guards, flavor mappers, and adapter-derived metadata', () => {
    expect(isGanchrowDomainId('gslive')).toBe(true);
    expect(isGanchrowDomainId('gsbuilder')).toBe(true);
    expect(isGanchrowDomainId('fantasy402')).toBe(false);
    expect(isGanchrowFlavor('live')).toBe(true);
    expect(isGanchrowFlavor('prematch')).toBe(true);
    expect(isGanchrowFlavor('gslive')).toBe(false);
    expect(getGanchrowFlavorForDomain('gslive')).toBe('live');
    expect(getGanchrowFlavorForDomain('gsbuilder')).toBe('prematch');
    expect(getGanchrowDomainForFlavor('live')).toBe('gslive');
    expect(getGanchrowDomainForFlavor('prematch')).toBe('gsbuilder');

    expect(GANCHROW_DOMAINS.gslive.upstreamProduct).toBe('LinePros Live');
    expect(GANCHROW_DOMAINS.gslive.envDirCanonical).toBe('AUDIT_GSLIVE_DIR');
    expect(GANCHROW_DOMAINS.gslive.envDirLegacy).toBe('AUDIT_DATA_DIR');
    expect(GANCHROW_DOMAINS.gsbuilder.upstreamProduct).toBe('LinePros Props & SGP');
    expect(GANCHROW_DOMAINS.gsbuilder.envDirCanonical).toBe('AUDIT_PPM_DIR');
    expect(GANCHROW_DOMAINS.gsbuilder.envDirLegacy).toBe('AUDIT_GSBUILDER_DIR');
    expect(GANCHROW_DOMAINS.gsbuilder.legacyBundlePrefixes).toContain('ppm-audit-bundle-');
  });
});
