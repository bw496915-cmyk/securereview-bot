import { join } from 'node:path';
import { writeTextAtomic } from './atomic-write.ts';
import { toCsv } from './csv.ts';
import {
  allBrandMapFields,
  buildCustomerAuditByDomain,
  buildCustomerDomainRatings,
  CUSTOMER_DOMAIN_RATING_COLUMNS,
  domainChannelLabel,
  type BrandMapFields,
  type CustomerAuditDomainCoverage,
} from './domain-ratings.ts';
import type { CustomerAuditReport } from './customer-audit.ts';
import type { Fantasy402PlayerRow, Fantasy402Report } from './fantasy402.ts';
import type { PpmPlayerScoreRow, PpmReport } from './ppm.ts';
import type { PlayerScore } from './types.ts';

export type CandidateSeverity = 'high' | 'medium' | 'low' | 'watch' | 'none';

export interface BrandCandidateRow {
  domain: string;
  brandLabel: string;
  brandShortTag: string;
  brandEmoji: string;
  brandAccent: string;
  channel: string;
  source: string;
  playerId: string;
  agent: string;
  severity: CandidateSeverity;
  score: number;
  scoreKind: 'statistical_z' | 'ppm_signal_z' | 'f402_risk_points';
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
  'brandShortTag',
  'brandEmoji',
  'brandAccent',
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
  domain: string;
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
  domain: string;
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

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function normalizeSeverity(value: string | undefined | null): CandidateSeverity {
  const s = (value ?? 'none').toLowerCase();
  if (s === 'high' || s === 'medium' || s === 'low' || s === 'watch') return s;
  return 'none';
}

function gsCandidate(score: PlayerScore, brand: BrandMapFields): BrandCandidateRow {
  return {
    domain: brand.domain,
    brandLabel: brand.label,
    brandShortTag: brand.shortTag,
    brandEmoji: brand.emoji,
    brandAccent: brand.accent,
    channel: 'tickets',
    source: 'gsLive statistical screen',
    playerId: score.playerId,
    agent: score.agent,
    severity: normalizeSeverity(score.severity),
    score: round2(Math.max(score.winZ, score.profitZ)),
    scoreKind: 'statistical_z',
    settledData: 'true',
    tickets: score.tickets,
    legs: 0,
    riskUsd: round2(score.risk),
    profitUsd: round2(score.profit),
    roi: Number.isFinite(score.roi) ? round2(score.roi) : null,
    openRiskUsd: 0,
    flags: score.flags,
    evidence:
      'winZ=' +
      round2(score.winZ) +
      ';profitZ=' +
      round2(score.profitZ) +
      ';winQ=' +
      score.winQ +
      ';profitQ=' +
      score.profitQ,
  };
}

function ppmChannel(player: PpmPlayerScoreRow): string {
  const first = player.qualificationChannels
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)[0];
  return first || 'model_ev';
}

function ppmCandidate(player: PpmPlayerScoreRow, brand: BrandMapFields): BrandCandidateRow {
  return {
    domain: brand.domain,
    brandLabel: brand.label,
    brandShortTag: brand.shortTag,
    brandEmoji: brand.emoji,
    brandAccent: brand.accent,
    channel: ppmChannel(player),
    source: 'gsBuilder PPM screen',
    playerId: player.playerId,
    agent: player.agent,
    severity: normalizeSeverity(player.severity),
    score: round2(Math.max(player.winZ, player.profitZ, player.evAlphaZ)),
    scoreKind: 'ppm_signal_z',
    settledData: 'true',
    tickets: player.tickets,
    legs: player.legs,
    riskUsd: round2(player.risk),
    profitUsd: round2(player.profit),
    roi: Number.isFinite(player.roi) ? round2(player.roi) : null,
    openRiskUsd: 0,
    flags: player.qualificationChannels,
    evidence:
      'winZ=' +
      round2(player.winZ) +
      ';profitZ=' +
      round2(player.profitZ) +
      ';evAlphaZ=' +
      round2(player.evAlphaZ) +
      ';positiveEvLegs=' +
      player.positiveEvLegs,
  };
}

function f402Severity(player: Fantasy402PlayerRow): CandidateSeverity {
  const flags = player.customerFlagsCount;
  const context = player.contextFlagsCount;
  const alert = player.alertWriterWagers;
  const blocked = player.blockedWriterWagers;
  const crossWriter = player.crossWriterWagers;
  if (blocked > 0 || flags >= 3) return 'high';
  if (flags > 0 || alert >= 3 || crossWriter >= 2) return 'medium';
  if (context > 0 || alert > 0 || crossWriter > 0) return 'watch';
  return 'none';
}

function f402Channel(player: Fantasy402PlayerRow): string {
  if (player.blockedWriterWagers > 0) return 'blocked_writer';
  if (player.alertWriterWagers > 0) return 'alert_writer';
  if (player.crossWriterWagers > 0) return 'cross_writer';
  if (player.customerFlagsCount > 0) return 'customer_flags';
  return 'context_flags';
}

function f402Candidate(player: Fantasy402PlayerRow, brand: BrandMapFields): BrandCandidateRow {
  const severity = f402Severity(player);
  const riskPoints =
    player.customerFlagsCount * 10 +
    player.alertWriterWagers * 2 +
    player.blockedWriterWagers * 5 +
    player.contextFlagsCount * 2 +
    player.crossWriterWagers * 2;
  return {
    domain: brand.domain,
    brandLabel: brand.label,
    brandShortTag: brand.shortTag,
    brandEmoji: brand.emoji,
    brandAccent: brand.accent,
    channel: f402Channel(player),
    source: 'Fantasy402 risk / routing flags (open-only)',
    playerId: player.playerId,
    agent: player.agent,
    severity,
    score: riskPoints,
    scoreKind: 'f402_risk_points',
    settledData: 'false',
    tickets: 0,
    legs: player.legsCount,
    riskUsd: 0,
    profitUsd: 0,
    roi: null,
    openRiskUsd: round2(player.openRisk),
    flags: player.flagRules,
    evidence:
      'wagers=' +
      player.wagers +
      ';openRisk=' +
      round2(player.openRisk) +
      ';alert=' +
      player.alertWriterWagers +
      ';blocked=' +
      player.blockedWriterWagers +
      ';crossWriter=' +
      player.crossWriterWagers +
      ';crossDomainSeverity=' +
      player.crossDomainSeverity,
  };
}

export function buildBrandCandidateReport(input: BuildBrandCandidateInput): BrandCandidateReport {
  const brandMap = allBrandMapFields();
  const byDomain = new Map(brandMap.map((b) => [b.domain, b]));
  const candidates: BrandCandidateRow[] = [];

  const gsBrand = byDomain.get('gslive');
  if (gsBrand) {
    for (const score of input.playerScores) {
      if (normalizeSeverity(score.severity) === 'none') continue;
      candidates.push(gsCandidate(score, gsBrand));
    }
  }

  const gsBuilderBrand = byDomain.get('gsbuilder');
  if (gsBuilderBrand && input.ppmReport) {
    for (const player of input.ppmReport.sharpPlayers) {
      const severity = normalizeSeverity(player.severity);
      if (severity === 'none') continue;
      candidates.push(ppmCandidate(player, gsBuilderBrand));
    }
  }

  const f402Brand = byDomain.get('fantasy402');
  if (f402Brand && input.fantasy402Report) {
    for (const player of input.fantasy402Report.players) {
      if (f402Severity(player) === 'none') continue;
      candidates.push(f402Candidate(player, f402Brand));
    }
  }

  candidates.sort((a, b) => {
    const sev = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
    if (sev !== 0) return sev;
    if (b.score !== a.score) return b.score - a.score;
    return a.domain.localeCompare(b.domain) || a.playerId.localeCompare(b.playerId);
  });

  const auditByDomain: Record<string, CustomerAuditDomainCoverage> = input.customerAuditReport
    ? buildCustomerAuditByDomain(input.customerAuditReport.rows)
    : {};

  const brands: BrandCoverageEntry[] = brandMap.map((brand) => {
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
      settledDataAvailable: brand.domain !== 'fantasy402',
      note:
        audit?.note ??
        (brand.domain === 'fantasy402'
          ? 'Open ticker exposure and routing/integrity flags only; settled W/L is never fabricated.'
          : 'Settled screen; brand-map metadata attached from AUDIT_DOMAIN_BRANDING.'),
    };
  });

  const channelMap = new Map<string, BrandChannelCoverage>();
  for (const c of candidates) {
    const key = c.domain + '|' + c.channel;
    let row = channelMap.get(key);
    if (!row) {
      row = {
        domain: c.domain,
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
    ? input.customerAuditReport.rows.filter(
        (r) => r.inGsLive === 'true' || r.inGsBuilder === 'true' || r.inF402Live === 'true',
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
