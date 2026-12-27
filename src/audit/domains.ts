// Domain Adapter Registry — canonical audit domains, adapters, branding, and SVG icons.
// Managed by scripts/new-domain.ts; imports stay sorted under Bun 1.5 `bun fmt --sort-imports`.

import { isPlainRecord, toFiniteNumber } from '../core/coerce.ts';
import { buildQueryParams } from '../core/remote-url.ts';
import { fantasy402Adapter } from './domain-adapters/fantasy402.ts';
import { gsbuilderAdapter } from './domain-adapters/gsbuilder.ts';
import { gsliveAdapter } from './domain-adapters/gslive.ts';
import {
  AUDIT_DOMAIN_TABS,
  type AuditDomainMetricSpec,
  type AuditDomainSpec,
  type AuditDomainTab,
  type AuditDomainViewSpec,
  buildPrefixBundleRegex,
  DEFAULT_DOMAIN_MUTED,
  DEFAULT_DOMAIN_TEXT,
  type DomainAdapter,
  type DomainBotSpec,
  type DomainBrandAssets,
  type DomainBranding,
  type DomainBrandLinks,
  type DomainBrandTheme,
  type DomainMiniAppSpec,
  type DomainRollupContext,
  type DomainSnapshotContext,
  type HexColor,
  type Platform,
  type PlatformFlavor,
  type ResolvedDomainBranding,
  validateBrandingContrast,
} from './domain-adapters/types.ts';
import type { AuditDomainRollup } from './types.ts';
// @domain-adapter-imports:end

export { AUDIT_DOMAIN_TABS, isHexColor } from './domain-adapters/types.ts';
export type { DomainBranding, HexColor, Platform, PlatformFlavor, ResolvedDomainBranding };
export type {
  AuditDomainMetricSpec,
  AuditDomainSpec,
  AuditDomainTab,
  AuditDomainViewSpec,
  DomainAdapter,
  DomainBotSpec,
  DomainMiniAppSpec,
  DomainRollupContext,
  DomainSnapshotContext,
};

export const AUDIT_DOMAIN_ADAPTERS = {
  // @domain-adapters:start
  gslive: gsliveAdapter,
  gsbuilder: gsbuilderAdapter,
  fantasy402: fantasy402Adapter,
  // @domain-adapters:end
} as const satisfies Record<string, DomainAdapter>;

export type AuditDomainId = keyof typeof AUDIT_DOMAIN_ADAPTERS;
export type AuditDomainFilter = AuditDomainId | 'all';

export const AUDIT_DOMAIN_ADAPTER_LIST = Object.values(
  AUDIT_DOMAIN_ADAPTERS,
) as readonly DomainAdapter<AuditDomainId>[];

export const AUDIT_DOMAINS = Object.fromEntries(
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, adapter.spec]),
) as Readonly<Record<AuditDomainId, AuditDomainSpec<AuditDomainId>>>;

export const AUDIT_DOMAIN_LIST: readonly AuditDomainSpec<AuditDomainId>[] =
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.spec);

/** Returns all registered domain IDs powered by a given backend platform (`'ganchrow' | 'fantasy402'`). */
export function getDomainsByPlatform(platform: Platform): readonly AuditDomainId[] {
  return AUDIT_DOMAIN_ADAPTER_LIST.filter((adapter) => adapter.spec.platform === platform).map(
    (adapter) => adapter.spec.id,
  );
}

/** Groups all registered domain specs by their backend `platform` without renaming domain IDs. */
export function groupDomainsByPlatform(): Readonly<
  Record<Platform, readonly AuditDomainSpec<AuditDomainId>[]>
> {
  const ganchrow: AuditDomainSpec<AuditDomainId>[] = [];
  const fantasy402: AuditDomainSpec<AuditDomainId>[] = [];
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    if (adapter.spec.platform === 'ganchrow') ganchrow.push(adapter.spec);
    else if (adapter.spec.platform === 'fantasy402') fantasy402.push(adapter.spec);
  }
  return { ganchrow, fantasy402 };
}

export function resolveDomainBranding<Id extends string>(
  adapter: DomainAdapter<Id>,
): ResolvedDomainBranding<Id> {
  const b = adapter.branding;
  if ((b.mode as string) !== 'dark') {
    throw new Error(
      `Domain "${adapter.spec.id}" branding mode "${b.mode}" is not supported: ` +
        "only the dark theme token contract is implemented (DomainBrandingMode is narrowed to 'dark'); " +
        'light/both tokens and data-domain on .domain-card overrides are not available.',
    );
  }
  const contrast = validateBrandingContrast({
    ...b,
    surface: b.surface,
    text: b.text ?? DEFAULT_DOMAIN_TEXT,
    muted: b.muted ?? DEFAULT_DOMAIN_MUTED,
  });
  if (!contrast.ok) {
    const details = contrast.violations
      .map(
        (v) => `${v.pair} (${v.foreground} on ${v.background} = ${v.ratio}:1 < ${v.threshold}:1)`,
      )
      .join('; ');
    throw new Error(`Domain "${adapter.spec.id}" branding failed WCAG AA contrast: ${details}`);
  }

  const id = adapter.spec.id;
  const text = b.text ?? DEFAULT_DOMAIN_TEXT;
  const muted = b.muted ?? DEFAULT_DOMAIN_MUTED;
  const wordmark = b.wordmark ?? adapter.spec.label;
  const rasterLogoSource = b.rasterLogoSource ?? 'icon-svg';
  const cssGradient = 'linear-gradient(135deg, ' + b.accent + ' 0%, ' + b.badgeBg + ' 100%)';
  const theme: DomainBrandTheme = {
    mode: 'dark',
    accent: b.accent,
    surface: b.surface,
    badgeBg: b.badgeBg,
    badgeText: b.badgeText,
    textOnAccent: b.textOnAccent,
    text,
    muted,
    cssGradient,
  };
  const assets: DomainBrandAssets = {
    iconSvg: b.iconSvg,
    wordmark,
    rasterLogoSource,
    badgePath: '/brand/domains/' + id + '.png',
    logoPath: '/brand/domains/' + id + '.png',
    appIconPath: '/brand/icon.png',
  };
  const links: DomainBrandLinks = {
    managerTools: adapter.spec.managerToolsUrl,
    managerToolsHost: adapter.spec.managerToolsHost,
    managerToolsOrigin: adapter.spec.managerToolsOrigin,
    dossierDir: adapter.spec.dossierDir,
    dossierIndexPath: adapter.miniApp.dossierIndexPath,
  };
  return {
    ...b,
    domain: id,
    emoji: adapter.spec.emoji,
    label: adapter.spec.label,
    shortLabel: adapter.spec.shortLabel,
    longLabel: adapter.spec.longLabel,
    description: adapter.spec.description,
    chipLabel: adapter.miniApp.chipLabel,
    cssGradient,
    text,
    muted,
    wordmark,
    rasterLogoSource,
    managerToolsHost: adapter.spec.managerToolsHost,
    managerToolsOrigin: adapter.spec.managerToolsOrigin,
    managerToolsUrl: adapter.spec.managerToolsUrl,
    bundlePrefix: adapter.spec.bundlePrefix,
    legacyBundlePrefixes: adapter.spec.legacyBundlePrefixes,
    dossierDir: adapter.spec.dossierDir,
    dossierIndexPath: adapter.miniApp.dossierIndexPath,
    views: adapter.views,
    metrics: adapter.miniApp.metrics,
    rollupKeys: adapter.rollupKeys,
    theme,
    assets,
    links,
  };
}
export const AUDIT_DOMAIN_BRANDING: Readonly<
  Record<AuditDomainId, ResolvedDomainBranding<AuditDomainId>>
> = Object.fromEntries(
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, resolveDomainBranding(adapter)]),
) as Record<AuditDomainId, ResolvedDomainBranding<AuditDomainId>>;

export function getDomainBranding(value: string): ResolvedDomainBranding<AuditDomainId> | null {
  const id = normalizeAuditDomain(value);
  return id ? (AUDIT_DOMAIN_BRANDING[id] ?? null) : null;
}

/** All canonical + legacy bundle prefixes declared by the adapter registry. */
export function auditDomainBundlePrefixes(
  adapters: readonly DomainAdapter[] = AUDIT_DOMAIN_ADAPTER_LIST,
): readonly string[] {
  const prefixes = new Set<string>();
  for (const adapter of adapters) {
    if (adapter.spec.bundlePrefix) prefixes.add(adapter.spec.bundlePrefix);
    for (const legacy of adapter.spec.legacyBundlePrefixes) {
      if (legacy) prefixes.add(legacy);
    }
  }
  return [...prefixes].sort((a, b) => b.length - a.length);
}

/** Builds the bundle-ingestion matcher from adapter.spec.bundlePrefix/legacyBundlePrefixes. */
export function buildAuditDomainBundleRegex(
  adapters: readonly DomainAdapter[] = AUDIT_DOMAIN_ADAPTER_LIST,
): RegExp {
  return buildPrefixBundleRegex(auditDomainBundlePrefixes(adapters));
}

/** Builds a bundle filename matcher scoped to a single registered domain adapter. */
export function buildDomainBundleRegex(
  domain: AuditDomainId,
  options?: { filterLegacy?: (prefix: string) => boolean },
): RegExp {
  const spec = AUDIT_DOMAINS[domain];
  const legacy = options?.filterLegacy
    ? spec.legacyBundlePrefixes.filter(options.filterLegacy)
    : spec.legacyBundlePrefixes;
  return buildPrefixBundleRegex([spec.bundlePrefix, ...legacy]);
}

const GSLIVE_BUNDLE_FILE_RE = buildDomainBundleRegex('gslive');

export function isGsLiveBundleFile(fileName: string): boolean {
  return GSLIVE_BUNDLE_FILE_RE.test(fileName);
}

export function isAuditDomainBundleFile(
  fileName: string,
  adapters: readonly DomainAdapter[] = AUDIT_DOMAIN_ADAPTER_LIST,
): boolean {
  return buildAuditDomainBundleRegex(adapters).test(fileName);
}

/** Central resolved application brand view used by favicon/manifest/Mini App shell. */
export const APP_BRAND_VIEW = {
  name: 'Betting Integrity & Pricing Audit',
  shortName: 'Audit Bot',
  theme: {
    mode: 'dark' as const,
    background: '#0c0f15',
    surface: '#0d1015',
    text: '#e9edf5',
    muted: '#8f9bb0',
  },
  iconPaths: ['/brand/icon.png?size=192', '/brand/icon.png?size=512'],
  logoPath: '/logo.png',
  faviconPath: '/favicon.ico',
  domainBrands: AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => resolveDomainBranding(adapter)),
} as const;

export function resolveDomainBrandViewModel(adapter: DomainAdapter): ResolvedDomainBranding {
  return resolveDomainBranding(adapter);
}

export const AUDIT_DOMAIN_SVG: Readonly<Record<AuditDomainId, string>> = Object.fromEntries(
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, adapter.branding.iconSvg]),
) as Record<AuditDomainId, string>;
export function renderDomainIcon(
  domain: string,
  size: 12 | 16 | 18 | 64 = 16,
  className = 'domain-icon',
): string {
  const id = normalizeAuditDomain(domain);
  if (!id) return '';
  return AUDIT_DOMAIN_SVG[id].replace(
    '<svg ',
    `<svg width="${size}" height="${size}" class="${className}" `,
  );
}

export const AUDIT_DOMAIN_VIEWS = Object.fromEntries(
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, adapter.views]),
) as Readonly<Record<AuditDomainId, readonly AuditDomainViewSpec[]>>;

export function isAuditDomainId(value: unknown): value is AuditDomainId {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(AUDIT_DOMAIN_ADAPTERS, value)
  );
}

const DOMAIN_BY_ID = new Map<string, DomainAdapter<AuditDomainId>>(
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, adapter]),
);

const DOMAIN_BY_COMMAND = new Map<string, DomainAdapter<AuditDomainId>>();
for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
  DOMAIN_BY_COMMAND.set(adapter.spec.id, adapter);
  for (const alias of adapter.bot.commandAliases) {
    DOMAIN_BY_COMMAND.set(alias.toLowerCase(), adapter);
  }
}

const DOMAIN_HOST_CANDIDATES: ReadonlyArray<{
  readonly id: AuditDomainId;
  readonly needles: readonly string[];
}> = AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => ({
  id: adapter.spec.id,
  needles: [
    adapter.spec.id,
    adapter.spec.managerToolsHost.toLowerCase(),
    ...adapter.spec.aliases.map((alias) => alias.toLowerCase()),
  ].filter(Boolean),
}));

export function getDomainAdapter(id: string): DomainAdapter<AuditDomainId> | undefined {
  return DOMAIN_BY_ID.get(id);
}

export function getDomainAdapterByCommand(
  command: string,
): DomainAdapter<AuditDomainId> | undefined {
  const clean = command.trim().toLowerCase();
  if (!clean) return undefined;
  return DOMAIN_BY_COMMAND.get(clean);
}

export function normalizeAuditDomain(input: string | null | undefined): AuditDomainId | null {
  const clean = (input ?? '').trim().toLowerCase();
  if (!clean) return null;
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    if (adapter.spec.id === clean || adapter.spec.aliases.includes(clean)) {
      return adapter.spec.id;
    }
  }
  return null;
}

export function normalizeAuditDomainFilter(
  input: string | null | undefined,
  fallback: AuditDomainFilter = 'all',
): AuditDomainFilter {
  const clean = (input ?? '').trim().toLowerCase();
  if (
    !clean ||
    clean === 'all' ||
    clean === 'both' ||
    clean === 'combined' ||
    clean === 'unified'
  ) {
    return 'all';
  }
  return normalizeAuditDomain(clean) ?? fallback;
}

export function detectDomainInText(text: string): AuditDomainId | undefined {
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    if (adapter.bot.questionHintPattern?.test(text)) return adapter.spec.id;
  }
  return undefined;
}

export function detectDomainFromHostOrFlavor(
  value: string | null | undefined,
  fallback: AuditDomainId = AUDIT_DOMAIN_LIST[0]!.id,
): AuditDomainId {
  const text = (value ?? '').trim().toLowerCase();
  if (!text) return fallback;
  for (const entry of DOMAIN_HOST_CANDIDATES) {
    for (const needle of entry.needles) {
      if (text.includes(needle)) return entry.id;
    }
  }
  return fallback;
}

export function buildDomainRollups(context: DomainRollupContext): AuditDomainRollup {
  const rollups: Record<string, AuditDomainRollup[string]> = {};
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    rollups[adapter.spec.id] = {
      id: adapter.spec.id,
      label: adapter.spec.label,
      managerToolsOrigin: adapter.spec.managerToolsOrigin,
      ...(adapter.spec.upstreamProduct ? { upstreamProduct: adapter.spec.upstreamProduct } : {}),
      ...adapter.rollup(context),
    };
  }
  return rollups as AuditDomainRollup;
}

export function buildSnapshotDomainRollups(context: DomainSnapshotContext): AuditDomainRollup {
  const rollups: Record<string, AuditDomainRollup[string]> = {};
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    rollups[adapter.spec.id] = {
      id: adapter.spec.id,
      label: adapter.spec.label,
      managerToolsOrigin: adapter.spec.managerToolsOrigin,
      ...(adapter.spec.upstreamProduct ? { upstreamProduct: adapter.spec.upstreamProduct } : {}),
      ...adapter.snapshotRollup(context),
    };
  }
  return rollups as AuditDomainRollup;
}

export function normalizeDomainsRollup(raw: unknown): AuditDomainRollup | null {
  const root = isPlainRecord(raw) ? raw : null;
  if (!root) return null;
  // Require the original core domains; newer domains default cleanly on pre-upgrade snapshots.
  if (!isPlainRecord(root.gslive) || !isPlainRecord(root.gsbuilder)) return null;
  const entries: Record<string, AuditDomainRollup[string]> = {};
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    const spec = adapter.spec;
    const rawSource = root[spec.id];
    const source: Record<string, unknown> = isPlainRecord(rawSource) ? rawSource : {};
    const entry: AuditDomainRollup[string] = {
      id: spec.id,
      label: typeof source.label === 'string' && source.label ? source.label : spec.label,
      managerToolsOrigin:
        typeof source.managerToolsOrigin === 'string' && source.managerToolsOrigin
          ? source.managerToolsOrigin
          : spec.managerToolsOrigin,
      ...(typeof source.upstreamProduct === 'string' && source.upstreamProduct
        ? { upstreamProduct: source.upstreamProduct }
        : spec.upstreamProduct
          ? { upstreamProduct: spec.upstreamProduct }
          : {}),
    };
    for (const key of adapter.rollupKeys) {
      entry[key] = toFiniteNumber(source[key] ?? 0);
    }
    entries[spec.id] = entry;
  }
  return entries as AuditDomainRollup;
}

export function managerToolsBetHistoryUrl(
  domain: AuditDomainId,
  params: {
    from?: number;
    to?: number;
    toTime?: number;
    dateFilterBy?: string;
    eventId?: string;
    betGroupId?: string;
    partnerUserId?: string;
  } = {},
): string {
  const adapter = getDomainAdapter(domain);
  if (adapter?.playerUrl) {
    return adapter.playerUrl(params.partnerUserId ?? '');
  }
  const base = AUDIT_DOMAINS[domain].managerToolsUrl + '#/events/bet-history';
  const qs = buildQueryParams({
    minVolume: 0,
    maxTimeUntilScore: 0,
    from: params.from !== undefined ? Math.floor(params.from) : undefined,
    to: params.to !== undefined ? Math.floor(params.to) : undefined,
    toTime: params.toTime ?? 86399,
    dateFilterBy: params.dateFilterBy ?? 'calcTime',
    eventId: params.eventId || undefined,
    betGroupId: params.betGroupId || undefined,
    partnerUserId: params.partnerUserId || undefined,
  });
  return base + '?' + qs.toString();
}

export { AUDIT_DOMAIN_TABS as AUDIT_DOMAIN_TABS_LIST };
