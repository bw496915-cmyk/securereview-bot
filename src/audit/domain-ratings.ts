import type { CustomerAuditReport, CustomerAuditRow } from './customer-audit.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAIN_LIST,
  type AuditDomainId,
  getDomainAdapter,
  getDomainBranding,
  type ResolvedDomainBranding,
} from './domains.ts';

export type DomainRatingTier = 'high' | 'medium' | 'watch' | 'none' | 'not_present';

export type BrandMapFields = ResolvedDomainBranding<AuditDomainId>;

export function getBrandMapFields(domain: string): BrandMapFields | null {
  return getDomainBranding(domain);
}

export function allBrandMapFields(): BrandMapFields[] {
  return AUDIT_DOMAIN_LIST.map((spec) => getBrandMapFields(spec.id)).filter(
    (b): b is BrandMapFields => b !== null,
  );
}

export function domainChannelLabel(domain: string): string {
  const brand = getDomainBranding(domain);
  if (!brand) return domain;
  return getDomainAdapter(brand.domain)?.spec.channelLabel ?? brand.domain;
}

function adapterForDomain(domain: string) {
  const brand = getDomainBranding(domain);
  return brand ? getDomainAdapter(brand.domain) : undefined;
}

export function customerDomainPresent(row: CustomerAuditRow, domain: string): boolean {
  return adapterForDomain(domain)?.customer.presence(row) ?? false;
}

export function customerDomainSeverity(row: CustomerAuditRow, domain: string): string {
  if (!customerDomainPresent(row, domain)) return 'absent';
  const adapter = adapterForDomain(domain);
  if (!adapter) return 'none';
  return (adapter.customer.severity(row) || 'none').toLowerCase();
}

export function customerDomainTier(row: CustomerAuditRow, domain: string): DomainRatingTier {
  const severity = customerDomainSeverity(row, domain);
  if (severity === 'absent') return 'not_present';
  if (severity === 'high') return 'high';
  if (severity === 'medium') return 'medium';
  if (severity === 'low' || severity === 'watch') return 'watch';
  return 'none';
}

export interface CustomerAuditDomainCoverage {
  domain: AuditDomainId;
  brand: BrandMapFields;
  channel: string;
  customersPresent: number;
  tiers: { high: number; medium: number; watch: number; none: number };
  settledDataAvailable: boolean;
  note: string;
}

export function buildCustomerAuditByDomain(
  rows: readonly CustomerAuditRow[],
): Partial<Record<AuditDomainId, CustomerAuditDomainCoverage>> {
  const out: Partial<Record<AuditDomainId, CustomerAuditDomainCoverage>> = {};
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    const spec = adapter.spec;
    const brand = getBrandMapFields(spec.id);
    if (!brand) continue;
    const tiers = { high: 0, medium: 0, watch: 0, none: 0 };
    let present = 0;
    for (const row of rows) {
      if (!adapter.customer.presence(row)) continue;
      present += 1;
      const tier = customerDomainTier(row, spec.id);
      if (tier !== 'not_present') tiers[tier] += 1;
    }
    out[spec.id] = {
      domain: spec.id,
      brand,
      channel: spec.channelLabel,
      customersPresent: present,
      tiers,
      settledDataAvailable: adapter.customer.settledDataAvailable,
      note: adapter.customer.note,
    };
  }
  return out;
}

export interface CustomerDomainRatingRow {
  customerId: string;
  agent: string;
  masterAgent: string;
  overallTier: string;
  overallScore: number;
  domain: AuditDomainId;
  brandLabel: string;
  brandShortLabel: string;
  brandShortTag: string;
  brandChipLabel: string;
  brandEmoji: string;
  brandAccent: string;
  brandSurface: string;
  brandBadgeBg: string;
  brandBadgeText: string;
  brandTextOnAccent: string;
  brandGradient: string;
  brandIconSvg: string;
  brandTagline: string;
  brandWordmark: string;
  brandManagerToolsHost: string;
  brandManagerToolsOrigin: string;
  brandManagerToolsUrl: string;
  brandBundlePrefix: string;
  brandDossierDir: string;
  brandDossierIndexPath: string;
  tagline: string;
  iconSvg: string;
  managerToolsHost: string;
  managerToolsOrigin: string;
  bundlePrefix: string;
  dossierDir: string;
  dossierIndexPath: string;
  channel: string;
  present: 'true' | 'false';
  domainTier: DomainRatingTier;
  domainSeverity: string;
  activity: number;
  profitOrOpenRiskUsd: number;
  flags: string;
}

export const CUSTOMER_DOMAIN_RATING_COLUMNS: readonly (keyof CustomerDomainRatingRow)[] = [
  'customerId',
  'agent',
  'masterAgent',
  'overallTier',
  'overallScore',
  'domain',
  'brandLabel',
  'brandShortLabel',
  'brandShortTag',
  'brandChipLabel',
  'brandEmoji',
  'brandAccent',
  'brandSurface',
  'brandBadgeBg',
  'brandBadgeText',
  'brandTextOnAccent',
  'brandGradient',
  'brandIconSvg',
  'brandTagline',
  'brandWordmark',
  'brandManagerToolsHost',
  'brandManagerToolsOrigin',
  'brandManagerToolsUrl',
  'brandBundlePrefix',
  'brandDossierDir',
  'brandDossierIndexPath',
  'tagline',
  'iconSvg',
  'managerToolsHost',
  'managerToolsOrigin',
  'bundlePrefix',
  'dossierDir',
  'dossierIndexPath',
  'channel',
  'present',
  'domainTier',
  'domainSeverity',
  'activity',
  'profitOrOpenRiskUsd',
  'flags',
];

export function buildCustomerDomainRatings(report: CustomerAuditReport): CustomerDomainRatingRow[] {
  const out: CustomerDomainRatingRow[] = [];
  for (const row of report.rows) {
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      const spec = adapter.spec;
      const brand = getBrandMapFields(spec.id);
      if (!brand) continue;
      const present = adapter.customer.presence(row);
      const detail = present
        ? adapter.customer.activity(row)
        : { activity: 0, exposure: 0, flags: '' };
      out.push({
        customerId: row.customerId,
        agent: row.agent,
        masterAgent: row.masterAgent,
        overallTier: row.tier,
        overallScore: row.auditScore,
        domain: spec.id,
        brandLabel: brand.label,
        brandShortLabel: brand.shortLabel,
        brandShortTag: brand.shortTag,
        brandChipLabel: brand.chipLabel,
        brandEmoji: brand.emoji,
        brandAccent: brand.accent,
        brandSurface: brand.surface,
        brandBadgeBg: brand.badgeBg,
        brandBadgeText: brand.badgeText,
        brandTextOnAccent: brand.textOnAccent,
        brandGradient: brand.cssGradient,
        brandIconSvg: brand.assets.iconSvg,
        brandTagline: brand.tagline,
        brandWordmark: brand.assets.wordmark,
        brandManagerToolsHost: brand.managerToolsHost,
        brandManagerToolsOrigin: brand.managerToolsOrigin,
        brandManagerToolsUrl: brand.managerToolsUrl,
        brandBundlePrefix: brand.bundlePrefix,
        brandDossierDir: brand.dossierDir,
        brandDossierIndexPath: brand.dossierIndexPath,
        tagline: brand.tagline,
        iconSvg: brand.assets.iconSvg,
        managerToolsHost: brand.managerToolsHost,
        managerToolsOrigin: brand.managerToolsOrigin,
        bundlePrefix: brand.bundlePrefix,
        dossierDir: brand.dossierDir,
        dossierIndexPath: brand.dossierIndexPath,
        channel: spec.channelLabel,
        present: present ? 'true' : 'false',
        domainTier: customerDomainTier(row, spec.id),
        domainSeverity: customerDomainSeverity(row, spec.id),
        activity: detail.activity,
        profitOrOpenRiskUsd: detail.exposure,
        flags: detail.flags,
      });
    }
  }
  return out;
}

export function isAuditDomainIdForRating(value: string): value is AuditDomainId {
  return AUDIT_DOMAIN_LIST.some((spec) => spec.id === value);
}
