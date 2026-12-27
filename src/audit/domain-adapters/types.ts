import type { CustomerAuditReport, CustomerAuditRow } from '../customer-audit.ts';
import type { Fantasy402Report } from '../fantasy402.ts';
import type { LinkageReport } from '../linkage.ts';
import type { PpmReport } from '../ppm.ts';
import type { SettlementOracleSummary } from '../settlement-oracle.ts';
import type {
  AuditIssue,
  AuditOptions,
  MarketScore,
  NormalizedTicket,
  PlayerScore,
} from '../types.ts';

export type HexColor = `#${string}`;

export function isHexColor(value: unknown): value is HexColor {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

/**
 * Canonicalizes a #RGB or #RRGGBB hex accent to lowercase #rrggbb using Bun.color(input, 'hex').
 * Returns null for invalid or non-hex colors (Bun.color returns null rather than throwing).
 * Note: Bun.color(c, 'hex') also expands 3-digit hex and strips alpha.
 */
export function normalizeAccentHexInput(input: string): HexColor | null {
  const trimmed = input.trim();
  if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) return null;
  const hex = Bun.color(trimmed, 'hex');
  return isHexColor(hex) ? hex : null;
}

/** WCAG 2.1 AA minimum contrast ratio for normal text. */
export const MIN_BRAND_CONTRAST_AA = 4.5;

/** WCAG relative luminance from linearized sRGB channels. */
export function relativeLuminance(hex: string): number {
  const c = Bun.color(hex, '{rgb}');
  if (!c) throw new Error(`Invalid color hex: ${hex}`);
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG contrast ratio in range [1, 21]. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export type BrandingContrastPair =
  'textOnAccent/accent' | 'badgeText/badgeBg' | 'text/surface' | 'accent/surface' | 'muted/surface';

export interface BrandingContrastViolation {
  readonly pair: BrandingContrastPair;
  readonly foreground: HexColor;
  readonly background: HexColor;
  readonly ratio: number;
  readonly threshold: number;
}

export interface BrandingContrastReport {
  readonly ok: boolean;
  readonly textOnAccentRatio: number;
  readonly badgeRatio: number;
  readonly textOnSurfaceRatio: number;
  readonly accentOnSurfaceRatio: number;
  readonly mutedOnSurfaceRatio: number;
  readonly violations: readonly BrandingContrastViolation[];
}

export interface BrandingContrastPalette {
  readonly accent: HexColor;
  readonly textOnAccent: HexColor;
  readonly badgeBg: HexColor;
  readonly badgeText: HexColor;
  readonly surface?: HexColor;
  readonly text?: HexColor;
  readonly muted?: HexColor;
}

export const DEFAULT_DOMAIN_TEXT: HexColor = '#e9edf5';
export const DEFAULT_DOMAIN_MUTED: HexColor = '#8f9bb0';
export const DEFAULT_DOMAIN_SURFACE: HexColor = '#141820';

/**
 * Validates WCAG AA contrast for every foreground/background pair rendered by the
 * dashboard, badges and Mini App: textOnAccent/accent, badgeText/badgeBg,
 * text/surface, accent/surface and muted/surface.
 */
export function validateBrandingContrast(
  branding: BrandingContrastPalette,
  threshold = MIN_BRAND_CONTRAST_AA,
): BrandingContrastReport {
  const surface = branding.surface ?? DEFAULT_DOMAIN_SURFACE;
  const text = branding.text ?? DEFAULT_DOMAIN_TEXT;
  const muted = branding.muted ?? DEFAULT_DOMAIN_MUTED;
  const round = (value: number) => Math.round(value * 100) / 100;
  const textOnAccentRatio = round(contrastRatio(branding.textOnAccent, branding.accent));
  const badgeRatio = round(contrastRatio(branding.badgeText, branding.badgeBg));
  const textOnSurfaceRatio = round(contrastRatio(text, surface));
  const accentOnSurfaceRatio = round(contrastRatio(branding.accent, surface));
  const mutedOnSurfaceRatio = round(contrastRatio(muted, surface));
  const violations: BrandingContrastViolation[] = [];

  const add = (
    pair: BrandingContrastPair,
    foreground: HexColor,
    background: HexColor,
    ratio: number,
  ) => {
    if (ratio < threshold) {
      violations.push({ pair, foreground, background, ratio, threshold });
    }
  };

  add('textOnAccent/accent', branding.textOnAccent, branding.accent, textOnAccentRatio);
  add('badgeText/badgeBg', branding.badgeText, branding.badgeBg, badgeRatio);
  add('text/surface', text, surface, textOnSurfaceRatio);
  add('accent/surface', branding.accent, surface, accentOnSurfaceRatio);
  add('muted/surface', muted, surface, mutedOnSurfaceRatio);

  return {
    ok: violations.length === 0,
    textOnAccentRatio,
    badgeRatio,
    textOnSurfaceRatio,
    accentOnSurfaceRatio,
    mutedOnSurfaceRatio,
    violations,
  };
}

export const DEFAULT_DOMAIN_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 22 12 12 22 2 12 12 2"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/></svg>';

/**
 * The product currently ships a single dark surface contract. The previous
 * 'light' | 'both' union promised themes that had no token set or data-domain
 * CSS overrides; keep this narrowed until a real light token set exists.
 */
export type DomainBrandingMode = 'dark';

/** Per-domain asset contract: inline vector icon + raster logo source/wordmark. */
export interface DomainBrandAssets {
  readonly iconSvg: string;
  readonly wordmark: string;
  /** Source used to rasterize the badge/logo: the adapter iconSvg is canonical. */
  readonly rasterLogoSource: 'icon-svg';
  readonly badgePath: string;
  readonly logoPath: string;
  readonly appIconPath: string;
}

export interface DomainBrandTheme {
  readonly mode: DomainBrandingMode;
  readonly accent: HexColor;
  readonly surface: HexColor;
  readonly badgeBg: HexColor;
  readonly badgeText: HexColor;
  readonly textOnAccent: HexColor;
  readonly text: HexColor;
  readonly muted: HexColor;
  readonly cssGradient: string;
}

export interface DomainBrandLinks {
  readonly managerTools: string;
  readonly managerToolsHost: string;
  readonly managerToolsOrigin: string;
  readonly dossierDir: string;
  readonly dossierIndexPath: string;
}

/**
 * Live consumer map (verify with: grep -rn 'branding\.\(accent\|badgeBg\|badgeText\)' src/):
 *   accent       — dashboard .domain-card (--brand-accent), Mini App .chip, badge gradient start
 *   badgeBg      — badge gradient end, domains.ts cssGradient, dashboard/Mini App
 *   badgeText    — badge glyph fill, Mini App
 *   textOnAccent — button/label foreground on accent fills
 *
 * Invariants: every surface is dark (color-scheme: dark). The token set is
 * validated by validateBrandingContrast() for all rendered pairs.
 */
export interface DomainBranding {
  readonly mode: DomainBrandingMode;
  readonly accent: HexColor;
  readonly surface: HexColor;
  readonly badgeBg: HexColor;
  readonly badgeText: HexColor;
  readonly textOnAccent: HexColor;
  /** Body text token (defaults to the dashboard --text token when omitted). */
  readonly text?: HexColor;
  /** Muted body text token (defaults to the dashboard --muted token when omitted). */
  readonly muted?: HexColor;
  readonly shortTag: string;
  readonly tagline: string;
  readonly iconSvg: string;
  /** Wordmark rendered next to the raster logo/icon. */
  readonly wordmark?: string;
  /** Raster logo source; defaults to the canonical iconSvg. */
  readonly rasterLogoSource?: 'icon-svg';
}

export interface ResolvedDomainBranding<Id extends string = string> extends Omit<
  DomainBranding,
  'text' | 'muted' | 'wordmark' | 'rasterLogoSource'
> {
  readonly domain: Id;
  readonly emoji: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly longLabel: string;
  readonly description: string;
  readonly chipLabel: string;
  readonly cssGradient: string;
  readonly text: HexColor;
  readonly muted: HexColor;
  readonly wordmark: string;
  readonly rasterLogoSource: 'icon-svg';
  readonly managerToolsHost: string;
  readonly managerToolsOrigin: string;
  readonly managerToolsUrl: string;
  /** Verified upstream product/channel label from Manager Tools contracts. */
  readonly upstreamProduct?: string;
  readonly bundlePrefix: string;
  readonly legacyBundlePrefixes: readonly string[];
  readonly dossierDir: string;
  readonly dossierIndexPath: string;
  readonly views: readonly AuditDomainViewSpec[];
  readonly metrics: readonly AuditDomainMetricSpec[];
  readonly rollupKeys: readonly string[];
  readonly theme: DomainBrandTheme;
  readonly assets: DomainBrandAssets;
  readonly links: DomainBrandLinks;
}

export const AUDIT_DOMAIN_TABS = ['overview', 'chains', 'profiles', 'search', 'ev'] as const;
export type AuditDomainTab = (typeof AUDIT_DOMAIN_TABS)[number];

export type Platform = 'ganchrow' | 'fantasy402';
export type PlatformFlavor = 'live' | 'prematch';

export interface AuditDomainSpec<Id extends string = string> {
  readonly id: Id;
  /** Shared backend engine powering this domain. */
  readonly platform?: Platform;
  /** Which surface of the platform this domain exposes. */
  readonly platformFlavor?: PlatformFlavor;
  readonly emoji: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly longLabel: string;
  readonly description: string;
  readonly managerToolsHost: string;
  readonly managerToolsOrigin: string;
  readonly managerToolsUrl: string;
  /** Upstream product/channel label (e.g. LinePros Live, LinePros Props & SGP). */
  readonly upstreamProduct?: string;
  readonly bundlePrefix: string;
  readonly legacyBundlePrefixes: readonly string[];
  readonly dossierDir: string;
  readonly aliases: readonly string[];
  /** Human-readable customer/rating channel label for this domain. */
  readonly channelLabel: string;
  /** Whether the domain exposes settled W/L data (false for open-ticker/risk-only). */
  readonly settledDataAvailable?: boolean;
  /** Optional explanatory note used by customer ratings and brand coverage. */
  readonly auditNote?: string;
}

export interface AuditDomainViewSpec {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly description: string;
  readonly tab?: AuditDomainTab;
}

export type AuditDomainMetricFormat = 'count' | 'percent';

export interface AuditDomainMetricSpec {
  readonly key: string;
  readonly label: string;
  readonly format?: AuditDomainMetricFormat;
}

export interface DomainMiniAppSpec {
  readonly dossierIndexPath: string;
  readonly chipLabel: string;
  readonly metrics: readonly AuditDomainMetricSpec[];
}

export interface DomainBotSpec {
  readonly commandAliases: readonly string[];
  readonly commandDescription: string;
  readonly rollupTitle: string;
  readonly questionHintPattern?: RegExp;
  readonly subviewsHint: string;
}

export interface DomainRollupContext {
  readonly tickets: readonly NormalizedTicket[];
  readonly allTickets: readonly NormalizedTicket[];
  readonly playerScores: readonly PlayerScore[];
  readonly issues: readonly AuditIssue[];
  readonly marketScores: readonly MarketScore[];
  readonly linkageReport: LinkageReport;
  readonly settlementSummary: SettlementOracleSummary;
  readonly ppmReport: PpmReport | null;
  readonly fantasy402Report?: Fantasy402Report | null;
  readonly dossierCount: number;
  readonly options: AuditOptions;
}

export interface DomainSnapshotContext {
  readonly runSummary: Readonly<Record<string, unknown>>;
  readonly ppmSummary: Readonly<Record<string, unknown>>;
  readonly fantasy402Summary?: Readonly<Record<string, unknown>>;
  readonly settlementSummary: Readonly<Record<string, unknown>>;
  readonly linkageClusterCount: number;
  readonly ppmSharpCount: number;
  readonly ppmCoBetLinkCount: number;
  readonly ppmDedicatedIpLinkCount: number;
}

export type DomainRollupMetrics = Record<string, number | string>;

/** Customer-level presence/severity/activity behavior owned by each adapter. */
export interface DomainCustomerActivity {
  readonly activity: number;
  readonly exposure: number;
  readonly flags: string;
}

export type DomainCandidateSeverity = 'high' | 'medium' | 'low' | 'watch' | 'none';

export function normalizeDomainSeverity(value: unknown): DomainCandidateSeverity {
  if (typeof value !== 'string') return 'none';
  const s = value.trim().toLowerCase();
  if (s === 'high' || s === 'medium' || s === 'low' || s === 'watch') return s;
  return 'none';
}

export interface DomainCustomerHooks {
  readonly presence: (row: CustomerAuditRow) => boolean;
  readonly severity: (row: CustomerAuditRow) => DomainCandidateSeverity;
  readonly activity: (row: CustomerAuditRow) => DomainCustomerActivity;
  readonly settledDataAvailable: boolean;
  readonly note: string;
}

/** Adapter-owned candidate evidence, mapped onto BrandCandidateRow by the report builder. */
export interface DomainCandidateEvidence {
  readonly playerId: string;
  readonly agent: string;
  readonly channel: string;
  readonly source: string;
  readonly severity: DomainCandidateSeverity;
  readonly score: number;
  readonly scoreKind: string;
  readonly settledData: 'true' | 'false';
  readonly tickets: number;
  readonly legs: number;
  readonly riskUsd: number;
  readonly profitUsd: number;
  readonly roi: number | null;
  readonly openRiskUsd: number;
  readonly flags: string;
  readonly evidence: string;
}

export interface DomainCandidateContext {
  readonly playerScores: readonly PlayerScore[];
  readonly ppmReport?: PpmReport | null;
  readonly fantasy402Report?: Fantasy402Report | null;
  readonly customerAuditReport?: CustomerAuditReport | null;
}

export interface DomainAdapter<
  Id extends string = string,
  TRollup extends DomainRollupMetrics = DomainRollupMetrics,
> {
  readonly spec: AuditDomainSpec<Id>;
  readonly views: readonly AuditDomainViewSpec[];
  readonly rollupKeys: readonly (keyof TRollup & string)[];
  readonly bot: DomainBotSpec;
  readonly miniApp: DomainMiniAppSpec;
  readonly branding: DomainBranding;
  readonly customer: DomainCustomerHooks;
  readonly extractCandidates: (
    context: DomainCandidateContext,
  ) => readonly DomainCandidateEvidence[];
  readonly playerUrl?: (playerId: string) => string;
  readonly rollup: (context: DomainRollupContext) => TRollup;
  readonly snapshotRollup: (context: DomainSnapshotContext) => TRollup;
}

export function recordNumber(record: Readonly<Record<string, unknown>>, key: string): number {
  const value = Number(record[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}

/** Builds a case-insensitive `*.json` bundle filename matcher from prefixes (longest-first). */
export function buildPrefixBundleRegex(prefixes: readonly string[]): RegExp {
  const clean = [...new Set(prefixes.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (clean.length === 0) return /$^/;
  const escaped = clean.map((prefix) => prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp('^(?:' + escaped.join('|') + ').*\\.json$', 'i');
}

function isValidCalendarStamp(
  yyyy: string,
  mm: string,
  dd: string,
  hh?: string,
  mi?: string,
  ss?: string,
): boolean {
  const y = Number(yyyy);
  const m = Number(mm);
  const d = Number(dd);
  if (y < 1970 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  if (hh !== undefined || mi !== undefined || ss !== undefined) {
    const h = Number(hh ?? 0);
    const n = Number(mi ?? 0);
    const s = Number(ss ?? 0);
    if (h < 0 || h > 23 || n < 0 || n > 59 || s < 0 || s > 59) return false;
  }
  return true;
}

/**
 * Extracts a canonical sortable `YYYYMMDDTHHMMSS` timestamp key from either
 * hyphenated ISO (`2026-12-24T01-02-03Z`, `2026-12-24`) or compact `mt-collector`
 * (`20261224-010203`, `20261224`) bundle filenames. Returns `''` when absent.
 */
export function extractBundleTimestampOrderKey(fileName: string): string {
  const isoMatch = fileName.match(
    /(\d{4})-(\d{2})-(\d{2})(?:[T_ -](\d{2})[:-](\d{2})[:-](\d{2}))?/,
  );
  if (isoMatch) {
    const [, yyyy, mm, dd, hh, mi, ss] = isoMatch;
    if (yyyy && mm && dd && isValidCalendarStamp(yyyy, mm, dd, hh, mi, ss)) {
      return `${yyyy}${mm}${dd}T${hh ?? '00'}${mi ?? '00'}${ss ?? '00'}`;
    }
  }
  const compactMatch = fileName.match(
    /(?<!\d)(\d{4})(\d{2})(\d{2})(?:[-T_](\d{2})(\d{2})(\d{2}))?(?!\d)/,
  );
  if (compactMatch) {
    const [, yyyy, mm, dd, hh, mi, ss] = compactMatch;
    if (yyyy && mm && dd && isValidCalendarStamp(yyyy, mm, dd, hh, mi, ss)) {
      return `${yyyy}${mm}${dd}T${hh ?? '00'}${mi ?? '00'}${ss ?? '00'}`;
    }
  }
  return '';
}

/**
 * Deterministic chronological ordering for collector bundles across hyphenated ISO
 * and compact `mt-collector` stamps, falling back to mtimeMs then filename.
 */
export function compareBundleFiles(
  a: { readonly file: string; readonly mtimeMs?: number },
  b: { readonly file: string; readonly mtimeMs?: number },
): number {
  const ka = extractBundleTimestampOrderKey(a.file);
  const kb = extractBundleTimestampOrderKey(b.file);
  if (ka && kb && ka !== kb) return ka.localeCompare(kb);
  const ma = a.mtimeMs ?? 0;
  const mb = b.mtimeMs ?? 0;
  if (ma !== mb) return ma - mb;
  return a.file.localeCompare(b.file);
}
