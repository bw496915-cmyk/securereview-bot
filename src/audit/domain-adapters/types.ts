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

export interface BrandingContrastViolation {
  readonly pair: 'textOnAccent/accent' | 'badgeText/badgeBg';
  readonly foreground: HexColor;
  readonly background: HexColor;
  readonly ratio: number;
  readonly threshold: number;
}

export interface BrandingContrastReport {
  readonly ok: boolean;
  readonly textOnAccentRatio: number;
  readonly badgeRatio: number;
  readonly violations: readonly BrandingContrastViolation[];
}

/**
 * Validates that a domain's branding palette meets WCAG AA (>= 4.5:1)
 * for both `textOnAccent` on `accent` and `badgeText` on `badgeBg`.
 */
export function validateBrandingContrast(
  branding: Pick<DomainBranding, 'accent' | 'textOnAccent' | 'badgeBg' | 'badgeText'>,
  threshold = MIN_BRAND_CONTRAST_AA,
): BrandingContrastReport {
  const textOnAccentRatio =
    Math.round(contrastRatio(branding.textOnAccent, branding.accent) * 100) / 100;
  const badgeRatio = Math.round(contrastRatio(branding.badgeText, branding.badgeBg) * 100) / 100;
  const violations: BrandingContrastViolation[] = [];

  if (textOnAccentRatio < threshold) {
    violations.push({
      pair: 'textOnAccent/accent',
      foreground: branding.textOnAccent,
      background: branding.accent,
      ratio: textOnAccentRatio,
      threshold,
    });
  }
  if (badgeRatio < threshold) {
    violations.push({
      pair: 'badgeText/badgeBg',
      foreground: branding.badgeText,
      background: branding.badgeBg,
      ratio: badgeRatio,
      threshold,
    });
  }

  return {
    ok: violations.length === 0,
    textOnAccentRatio,
    badgeRatio,
    violations,
  };
}

export const DEFAULT_DOMAIN_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 22 12 12 22 2 12 12 2"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/></svg>';

export type DomainBrandingMode = 'dark' | 'light' | 'both';

/**
 * Live consumer map (verify with: grep -rn 'branding\.\(accent\|badgeBg\|badgeText\)' src/):
 *   accent       — dashboard .domain-card (--brand-accent), Mini App .chip, badge gradient start
 *   badgeBg      — badge gradient end, domains.ts cssGradient, dashboard/Mini App
 *   badgeText    — badge glyph fill, Mini App
 *   textOnAccent — showcase + WCAG validator only; not rendered in production today
 *
 * Invariants: every surface hardcodes `color-scheme: dark` (no prefers-color-scheme anywhere).
 * `mode` is enforced as `'dark'` in `resolveDomainBranding()` until `data-domain` is added to
 * `.domain-card` (inline `--brand-accent` currently beats any @media override at the same element).
 */
export interface DomainBranding {
  readonly mode: DomainBrandingMode;
  readonly accent: HexColor;
  readonly surface: HexColor;
  readonly badgeBg: HexColor;
  readonly badgeText: HexColor;
  readonly textOnAccent: HexColor;
  readonly shortTag: string;
  readonly tagline: string;
  readonly iconSvg: string;
}

export interface ResolvedDomainBranding extends DomainBranding {
  readonly domain: string;
  readonly emoji: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly chipLabel: string;
  readonly cssGradient: string;
}

export const AUDIT_DOMAIN_TABS = ['overview', 'chains', 'profiles', 'search', 'ev'] as const;
export type AuditDomainTab = (typeof AUDIT_DOMAIN_TABS)[number];

export interface AuditDomainSpec<Id extends string = string> {
  readonly id: Id;
  readonly emoji: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly longLabel: string;
  readonly description: string;
  readonly managerToolsHost: string;
  readonly managerToolsOrigin: string;
  readonly managerToolsUrl: string;
  readonly bundlePrefix: string;
  readonly legacyBundlePrefixes: readonly string[];
  readonly dossierDir: string;
  readonly aliases: readonly string[];
}

export interface AuditDomainViewSpec {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly description: string;
  readonly tab?: AuditDomainTab;
}

export interface AuditDomainMetricSpec {
  readonly key: string;
  readonly label: string;
  readonly format?: 'count' | 'percent';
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
  readonly runSummary: Record<string, unknown>;
  readonly ppmSummary: Record<string, unknown>;
  readonly fantasy402Summary?: Record<string, unknown>;
  readonly settlementSummary: Record<string, unknown>;
  readonly linkageClusterCount: number;
  readonly ppmSharpCount: number;
  readonly ppmCoBetLinkCount: number;
  readonly ppmDedicatedIpLinkCount: number;
}

export type DomainRollupMetrics = Record<string, number | string>;

export interface DomainAdapter<Id extends string = string> {
  readonly spec: AuditDomainSpec<Id>;
  readonly views: readonly AuditDomainViewSpec[];
  readonly rollupKeys: readonly string[];
  readonly bot: DomainBotSpec;
  readonly miniApp: DomainMiniAppSpec;
  readonly branding: DomainBranding;
  readonly playerUrl?: (playerId: string) => string;
  readonly rollup: (context: DomainRollupContext) => DomainRollupMetrics;
  readonly snapshotRollup: (context: DomainSnapshotContext) => DomainRollupMetrics;
}

export function recordNumber(record: Record<string, unknown>, key: string): number {
  const value = Number(record[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}
