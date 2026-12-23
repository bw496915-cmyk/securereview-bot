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

export const DEFAULT_DOMAIN_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 22 12 12 22 2 12 12 2"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/></svg>';

export interface DomainBranding {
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
  readonly cssVars: Readonly<{
    '--domain-accent': HexColor;
    '--domain-surface': HexColor;
    '--domain-badge-bg': HexColor;
    '--domain-badge-text': HexColor;
    '--domain-on-accent': HexColor;
  }>;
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
