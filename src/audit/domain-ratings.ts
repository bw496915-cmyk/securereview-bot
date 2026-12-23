import { AUDIT_DOMAIN_LIST, getDomainBranding, type AuditDomainId } from './domains.ts';
import type { CustomerAuditReport, CustomerAuditRow } from './customer-audit.ts';

export type DomainRatingTier = 'high' | 'medium' | 'watch' | 'none' | 'not_present';

export interface BrandMapFields {
  domain: string;
  label: string;
  shortLabel: string;
  shortTag: string;
  chipLabel: string;
  emoji: string;
  accent: string;
  surface: string;
  badgeBg: string;
  badgeText: string;
  textOnAccent: string;
  cssGradient: string;
}

export function brandMapFields(domain: string): BrandMapFields | null {
  const b = getDomainBranding(domain);
  if (!b) return null;
  return {
    domain: b.domain,
    label: b.label,
    shortLabel: b.shortLabel,
    shortTag: b.shortTag,
    chipLabel: b.chipLabel,
    emoji: b.emoji,
    accent: b.accent,
    surface: b.surface,
    badgeBg: b.badgeBg,
    badgeText: b.badgeText,
    textOnAccent: b.textOnAccent,
    cssGradient: b.cssGradient,
  };
}

export function allBrandMapFields(): BrandMapFields[] {
  return AUDIT_DOMAIN_LIST.map((spec) => brandMapFields(spec.id)).filter(
    (b): b is BrandMapFields => b !== null,
  );
}

export function domainChannelLabel(domain: string): string {
  switch (domain) {
    case 'gslive':
      return 'gsLive tickets';
    case 'gsbuilder':
      return 'gsBuilder PPM legs';
    case 'fantasy402':
      return 'Fantasy402 open ticker';
    default:
      return domain;
  }
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function customerDomainPresent(row: CustomerAuditRow, domain: string): boolean {
  if (domain === 'gslive') return row.inGsLive === 'true';
  if (domain === 'gsbuilder') return row.inGsBuilder === 'true';
  if (domain === 'fantasy402') return row.inF402Live === 'true';
  return false;
}

export function customerDomainSeverity(row: CustomerAuditRow, domain: string): string {
  if (!customerDomainPresent(row, domain)) return 'absent';
  if (domain === 'gslive') return (row.gsSeverity || 'none').toLowerCase();
  if (domain === 'gsbuilder') return (row.ppmSeverity || 'none').toLowerCase();
  if (domain === 'fantasy402') {
    const flags = num(row.f402Flags);
    const context = num(row.f402ContextFlags);
    const alert = num(row.f402AlertWagers);
    const blocked = num(row.f402BlockedWagers);
    const crossWriter = num(row.f402CrossWriterWagers);
    if (blocked > 0 || flags >= 3) return 'high';
    if (flags > 0 || alert >= 3 || crossWriter >= 2) return 'medium';
    if (context > 0 || alert > 0 || crossWriter > 0) return 'watch';
    return 'none';
  }
  return 'none';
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
  domain: string;
  brand: BrandMapFields;
  channel: string;
  customersPresent: number;
  tiers: { high: number; medium: number; watch: number; none: number };
  settledDataAvailable: boolean;
  note: string;
}

export function buildCustomerAuditByDomain(
  rows: readonly CustomerAuditRow[],
): Record<string, CustomerAuditDomainCoverage> {
  const out: Record<string, CustomerAuditDomainCoverage> = {};
  for (const spec of AUDIT_DOMAIN_LIST) {
    const brand = brandMapFields(spec.id);
    if (!brand) continue;
    const tiers = { high: 0, medium: 0, watch: 0, none: 0 };
    let present = 0;
    for (const row of rows) {
      if (!customerDomainPresent(row, spec.id)) continue;
      present += 1;
      const tier = customerDomainTier(row, spec.id);
      if (tier !== 'not_present') tiers[tier] += 1;
    }
    out[spec.id] = {
      domain: spec.id,
      brand,
      channel: domainChannelLabel(spec.id),
      customersPresent: present,
      tiers,
      settledDataAvailable: spec.id !== 'fantasy402',
      note:
        spec.id === 'fantasy402'
          ? 'Open ticker exposure and routing/integrity flags only; settled W/L is never fabricated.'
          : spec.id === 'gsbuilder'
            ? 'PPM leg-level win/profit/EV screen; corroborated with customer-patterns when available.'
            : 'Settled ticket-level win/profit Z-score and CUSUM screen with BH-FDR control.',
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
  domain: string;
  brandLabel: string;
  brandShortTag: string;
  brandEmoji: string;
  brandAccent: string;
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
  'brandShortTag',
  'brandEmoji',
  'brandAccent',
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
    for (const spec of AUDIT_DOMAIN_LIST) {
      const brand = brandMapFields(spec.id);
      if (!brand) continue;
      const present = customerDomainPresent(row, spec.id);
      let activity = 0;
      let exposure = 0;
      let flags = '';
      if (present && spec.id === 'gslive') {
        activity = num(row.gsTickets);
        exposure = num(row.gsProfit);
        flags =
          'throttle=' +
          (row.gsThrottle || 'n/a') +
          ';profileSwitched=' +
          (row.gsProfileSwitched || 'false');
      } else if (present && spec.id === 'gsbuilder') {
        activity = num(row.ppmLegs);
        exposure = num(row.ppmProfit);
        flags = 'posEvLegs=' + num(row.ppmPosEvLegs);
      } else if (present && spec.id === 'fantasy402') {
        activity = num(row.f402Wagers);
        exposure = num(row.f402OpenRisk);
        flags = [
          row.f402Rules ? 'rules=' + row.f402Rules : '',
          'alert=' + num(row.f402AlertWagers),
          'blocked=' + num(row.f402BlockedWagers),
          'crossWriter=' + num(row.f402CrossWriterWagers),
        ]
          .filter(Boolean)
          .join(';');
      }
      out.push({
        customerId: row.customerId,
        agent: row.agent,
        masterAgent: row.masterAgent,
        overallTier: row.tier,
        overallScore: row.auditScore,
        domain: spec.id,
        brandLabel: brand.label,
        brandShortTag: brand.shortTag,
        brandEmoji: brand.emoji,
        brandAccent: brand.accent,
        channel: domainChannelLabel(spec.id),
        present: present ? 'true' : 'false',
        domainTier: customerDomainTier(row, spec.id),
        domainSeverity: customerDomainSeverity(row, spec.id),
        activity,
        profitOrOpenRiskUsd: exposure,
        flags,
      });
    }
  }
  return out;
}

export function isAuditDomainIdForRating(value: string): value is AuditDomainId {
  return AUDIT_DOMAIN_LIST.some((spec) => spec.id === value);
}
