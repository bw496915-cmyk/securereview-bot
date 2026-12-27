import { gsbuilderAdapter } from './domain-adapters/gsbuilder.ts';
import { gsliveAdapter } from './domain-adapters/gslive.ts';
import type { PlatformFlavor } from './domain-adapters/types.ts';

/**
 * Canonical split of the shared Ganchrow Manager Tools platform into two isolated domains:
 *   - `gslive`    (`plive.sportswidgets.pro`, flavor `"live"`)
 *   - `gsbuilder` (`ppm.sportswidgets.pro`,   flavor `"prematch"`)
 *
 * Hosts, origins, and bundle prefixes are derived strictly from the domain adapters
 * so there is one single source of truth across collectors, reconcilers, and reports.
 */

export type GanchrowDomainId = 'gslive' | 'gsbuilder';
export type GanchrowFlavor = PlatformFlavor;

export interface GanchrowDomainSpec {
  readonly domain: GanchrowDomainId;
  readonly flavor: GanchrowFlavor;
  readonly host: string;
  readonly origin: string;
  readonly managerToolsUrl: string;
  readonly bundlePrefix: string;
  readonly legacyBundlePrefixes: readonly string[];
  readonly upstreamProduct: string;
  readonly channelLabel: string;
  readonly dossierDir: string;
  readonly intakeDir: string;
  readonly envDirCanonical: 'AUDIT_GSLIVE_DIR' | 'AUDIT_PPM_DIR';
  readonly envDirLegacy: 'AUDIT_DATA_DIR' | 'AUDIT_GSBUILDER_DIR';
  readonly supportsSystemPlayers: boolean;
  readonly authCookieName: 'GSID';
  readonly sessionIdField: 'ganchrowSessionId';
  readonly prefsStorageKey: 'gs-user-preferences';
  readonly signinPath: '/api/v3/manager-tools/signin/';
  readonly flavorSpecificFields: readonly string[];
}

export const GANCHROW_DOMAINS: Readonly<Record<GanchrowDomainId, GanchrowDomainSpec>> = {
  gslive: {
    domain: 'gslive',
    flavor: 'live',
    host: gsliveAdapter.spec.managerToolsHost,
    origin: gsliveAdapter.spec.managerToolsOrigin,
    managerToolsUrl: gsliveAdapter.spec.managerToolsUrl,
    bundlePrefix: gsliveAdapter.spec.bundlePrefix,
    legacyBundlePrefixes: gsliveAdapter.spec.legacyBundlePrefixes,
    upstreamProduct: gsliveAdapter.spec.upstreamProduct,
    channelLabel: gsliveAdapter.spec.channelLabel,
    dossierDir: gsliveAdapter.spec.dossierDir,
    intakeDir: 'data/gslive',
    envDirCanonical: 'AUDIT_GSLIVE_DIR',
    envDirLegacy: 'AUDIT_DATA_DIR',
    supportsSystemPlayers: true,
    authCookieName: 'GSID',
    sessionIdField: 'ganchrowSessionId',
    prefsStorageKey: 'gs-user-preferences',
    signinPath: '/api/v3/manager-tools/signin/',
    flavorSpecificFields: ['blockTimeBeforeFinal', 'blockLinesNotStarted'],
  },
  gsbuilder: {
    domain: 'gsbuilder',
    flavor: 'prematch',
    host: gsbuilderAdapter.spec.managerToolsHost,
    origin: gsbuilderAdapter.spec.managerToolsOrigin,
    managerToolsUrl: gsbuilderAdapter.spec.managerToolsUrl,
    bundlePrefix: gsbuilderAdapter.spec.bundlePrefix,
    legacyBundlePrefixes: gsbuilderAdapter.spec.legacyBundlePrefixes,
    upstreamProduct: gsbuilderAdapter.spec.upstreamProduct,
    channelLabel: gsbuilderAdapter.spec.channelLabel,
    dossierDir: gsbuilderAdapter.spec.dossierDir,
    intakeDir: 'data/ppm',
    envDirCanonical: 'AUDIT_PPM_DIR',
    envDirLegacy: 'AUDIT_GSBUILDER_DIR',
    supportsSystemPlayers: false,
    authCookieName: 'GSID',
    sessionIdField: 'ganchrowSessionId',
    prefsStorageKey: 'gs-user-preferences',
    signinPath: '/api/v3/manager-tools/signin/',
    flavorSpecificFields: ['blockEventBeforeStartTime', 'blockMLBType'],
  },
};

export function isGanchrowDomainId(value: unknown): value is GanchrowDomainId {
  return value === 'gslive' || value === 'gsbuilder';
}

export function isGanchrowFlavor(value: unknown): value is GanchrowFlavor {
  return value === 'live' || value === 'prematch';
}

export function getGanchrowFlavorForDomain(domain: GanchrowDomainId): GanchrowFlavor {
  return GANCHROW_DOMAINS[domain].flavor;
}

export function getGanchrowDomainForFlavor(flavor: GanchrowFlavor): GanchrowDomainId {
  return flavor === 'live' ? 'gslive' : 'gsbuilder';
}

export function resolveGanchrowDomainByHostOrFlavor(
  input: string | null | undefined,
): GanchrowDomainSpec | null {
  if (typeof input !== 'string') return null;
  const v = input.trim().toLowerCase();
  if (!v) return null;
  if (v === 'gslive' || v === 'live' || v === 'plive' || v.includes('plive.sportswidgets.pro')) {
    return GANCHROW_DOMAINS.gslive;
  }
  if (v === 'gsbuilder' || v === 'prematch' || v === 'ppm' || v.includes('ppm.sportswidgets.pro')) {
    return GANCHROW_DOMAINS.gsbuilder;
  }
  return null;
}

/**
 * Builds the `lp-data-service` circle room identifier (`"{flavor}.circle.{partnerId}"`),
 * e.g. `"live.circle.118"` for gsLive or `"prematch.circle.118"` for gsBuilder.
 */
export function buildGanchrowCircleRoom(
  domain: GanchrowDomainId,
  partnerId: string | number,
): string {
  const pid = String(partnerId).trim();
  if (!pid || !/^\d+$/.test(pid)) {
    throw new TypeError(`Invalid partnerId for Ganchrow circle room: ${String(partnerId)}`);
  }
  return `${GANCHROW_DOMAINS[domain].flavor}.circle.${pid}`;
}
