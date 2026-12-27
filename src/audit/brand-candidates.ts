import { join } from 'node:path';

import { writeTextAtomic } from './atomic-write.ts';
import { toCsv } from './csv.ts';
import type { CustomerAuditReport } from './customer-audit.ts';
import type { DomainCandidateSeverity } from './domain-adapters/types.ts';
import {
  allBrandMapFields,
  type BrandMapFields,
  buildCustomerAuditByDomain,
  buildCustomerDomainRatings,
  CUSTOMER_DOMAIN_RATING_COLUMNS,
  type CustomerAuditDomainCoverage,
  domainChannelLabel,
} from './domain-ratings.ts';
import { AUDIT_DOMAIN_ADAPTER_LIST, type AuditDomainId, getDomainBranding } from './domains.ts';
import type { Fantasy402Report } from './fantasy402.ts';
import type { PpmReport } from './ppm.ts';
import type { PlayerScore } from './types.ts';

export type CandidateSeverity = DomainCandidateSeverity;

export interface BrandCandidateRow {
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
  // Flat aliases from the same resolved brand view (stable CSV/API field names).
  tagline: string;
  iconSvg: string;
  managerToolsHost: string;
  managerToolsOrigin: string;
  bundlePrefix: string;
  dossierDir: string;
  dossierIndexPath: string;
  channel: string;
  source: string;
  playerId: string;
  agent: string;
  severity: CandidateSeverity;
  score: number;
  scoreKind: string;
  settledData: 'true' | 'false';
  tickets: number;
  legs: number;
  riskUsd: number;
  profitUsd: number;
  roi: number | null;
  openRiskUsd: number;
  flags: string;
  evidence: string;
}

export const BRAND_CANDIDATE_COLUMNS: readonly (keyof BrandCandidateRow)[] = [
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
  'source',
  'playerId',
  'agent',
  'severity',
  'score',
  'scoreKind',
  'settledData',
  'tickets',
  'legs',
  'riskUsd',
  'profitUsd',
  'roi',
  'openRiskUsd',
  'flags',
  'evidence',
];

export interface BrandCoverageEntry {
  domain: AuditDomainId;
  brand: BrandMapFields;
  channel: string;
  customersPresent: number;
  customerTiers: { high: number; medium: number; watch: number; none: number };
  candidates: number;
  candidateTiers: { high: number; medium: number; low: number; watch: number };
  settledDataAvailable: boolean;
  note: string;
}

export interface BrandChannelCoverage {
  domain: AuditDomainId;
  brand: BrandMapFields;
  brandLabel: string;
  brandShortTag: string;
  brandEmoji: string;
  brandAccent: string;
  channel: string;
  candidates: number;
  high: number;
  medium: number;
  low: number;
  watch: number;
}

export interface BrandCandidateReport {
  generatedAt: string | null;
  brandMap: BrandMapFields[];
  totals: {
    brands: number;
    customersChecked: number;
    customersWithAnyDomain: number;
    candidates: number;
    settledCandidates: number;
    openOnlyCandidates: number;
  };
  brands: BrandCoverageEntry[];
  channels: BrandChannelCoverage[];
  candidates: BrandCandidateRow[];
}

export interface BuildBrandCandidateInput {
  playerScores: readonly PlayerScore[];
  ppmReport?: PpmReport | null;
  fantasy402Report?: Fantasy402Report | null;
  customerAuditReport?: CustomerAuditReport | null;
  generatedAt?: string | null;
}

const SEVERITY_ORDER: Record<string, number> = {
  high: 0,
  medium: 1,
  low: 2,
  watch: 3,
  none: 4,
};

function toCandidateRow(
  domain: AuditDomainId,
  brand: BrandMapFields,
  evidence: ReturnType<(typeof AUDIT_DOMAIN_ADAPTER_LIST)[number]['extractCandidates']>[number],
): BrandCandidateRow {
  return {
    domain,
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
    channel: evidence.channel,
    source: evidence.source,
    playerId: evidence.playerId,
    agent: evidence.agent,
    severity: evidence.severity,
    score: evidence.score,
    scoreKind: evidence.scoreKind,
    settledData: evidence.settledData,
    tickets: evidence.tickets,
    legs: evidence.legs,
    riskUsd: evidence.riskUsd,
    profitUsd: evidence.profitUsd,
    roi: evidence.roi,
    openRiskUsd: evidence.openRiskUsd,
    flags: evidence.flags,
    evidence: evidence.evidence,
  };
}

export function buildBrandCandidateReport(input: BuildBrandCandidateInput): BrandCandidateReport {
  const brandMap = allBrandMapFields();
  const byDomain = new Map(brandMap.map((b) => [b.domain, b]));
  const candidates: BrandCandidateRow[] = [];
  const context = {
    playerScores: input.playerScores,
    ppmReport: input.ppmReport,
    fantasy402Report: input.fantasy402Report,
    customerAuditReport: input.customerAuditReport,
  };

  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    const brand = byDomain.get(adapter.spec.id) ?? getDomainBranding(adapter.spec.id);
    if (!brand) continue;
    for (const evidence of adapter.extractCandidates(context)) {
      if (evidence.severity === 'none') continue;
      candidates.push(toCandidateRow(adapter.spec.id, brand, evidence));
    }
  }

  candidates.sort((a, b) => {
    const sev = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
    if (sev !== 0) return sev;
    if (b.score !== a.score) return b.score - a.score;
    return a.domain.localeCompare(b.domain) || a.playerId.localeCompare(b.playerId);
  });

  const auditByDomain: Partial<Record<AuditDomainId, CustomerAuditDomainCoverage>> =
    input.customerAuditReport ? buildCustomerAuditByDomain(input.customerAuditReport.rows) : {};

  const brands: BrandCoverageEntry[] = brandMap.map((brand) => {
    const adapter = AUDIT_DOMAIN_ADAPTER_LIST.find((item) => item.spec.id === brand.domain);
    const audit = auditByDomain[brand.domain];
    const mine = candidates.filter((c) => c.domain === brand.domain);
    const candidateTiers = { high: 0, medium: 0, low: 0, watch: 0 };
    for (const c of mine) {
      if (
        c.severity === 'high' ||
        c.severity === 'medium' ||
        c.severity === 'low' ||
        c.severity === 'watch'
      ) {
        candidateTiers[c.severity] += 1;
      }
    }
    return {
      domain: brand.domain,
      brand,
      channel: domainChannelLabel(brand.domain),
      customersPresent: audit?.customersPresent ?? 0,
      customerTiers: audit?.tiers ?? { high: 0, medium: 0, watch: 0, none: 0 },
      candidates: mine.length,
      candidateTiers,
      settledDataAvailable: adapter?.customer.settledDataAvailable ?? true,
      note:
        audit?.note ??
        adapter?.customer.note ??
        'Settled screen; brand-map metadata attached from AUDIT_DOMAIN_BRANDING.',
    };
  });

  const channelMap = new Map<string, BrandChannelCoverage>();
  for (const c of candidates) {
    const key = c.domain + '|' + c.channel;
    let row = channelMap.get(key);
    if (!row) {
      const brand = byDomain.get(c.domain)!;
      row = {
        domain: c.domain,
        brand,
        brandLabel: c.brandLabel,
        brandShortTag: c.brandShortTag,
        brandEmoji: c.brandEmoji,
        brandAccent: c.brandAccent,
        channel: c.channel,
        candidates: 0,
        high: 0,
        medium: 0,
        low: 0,
        watch: 0,
      };
      channelMap.set(key, row);
    }
    row.candidates += 1;
    if (c.severity === 'high') row.high += 1;
    else if (c.severity === 'medium') row.medium += 1;
    else if (c.severity === 'low') row.low += 1;
    else if (c.severity === 'watch') row.watch += 1;
  }
  const channels = [...channelMap.values()].sort(
    (a, b) =>
      b.candidates - a.candidates ||
      a.domain.localeCompare(b.domain) ||
      a.channel.localeCompare(b.channel),
  );

  const customersChecked = input.customerAuditReport?.summary.totalCustomers ?? 0;
  const customersWithAnyDomain = input.customerAuditReport
    ? input.customerAuditReport.rows.filter((r) =>
        AUDIT_DOMAIN_ADAPTER_LIST.some((adapter) => adapter.customer.presence(r)),
      ).length
    : 0;
  return {
    generatedAt: input.generatedAt ?? input.customerAuditReport?.summary.generatedAt ?? null,
    brandMap,
    totals: {
      brands: brandMap.length,
      customersChecked,
      customersWithAnyDomain,
      candidates: candidates.length,
      settledCandidates: candidates.filter((c) => c.settledData === 'true').length,
      openOnlyCandidates: candidates.filter((c) => c.settledData === 'false').length,
    },
    brands,
    channels,
    candidates,
  };
}

export async function writeBrandCoverageOutputs(
  outDir: string,
  report: BrandCandidateReport,
): Promise<void> {
  await Promise.all([
    writeTextAtomic(join(outDir, 'brand_coverage.json'), JSON.stringify(report, null, 2) + '\n'),
    writeTextAtomic(
      join(outDir, 'brand_candidates.csv'),
      toCsv(BRAND_CANDIDATE_COLUMNS, report.candidates),
    ),
  ]);
}

export function buildCustomerBrandRatingsCsv(report: CustomerAuditReport): string {
  return toCsv(CUSTOMER_DOMAIN_RATING_COLUMNS, buildCustomerDomainRatings(report));
}
