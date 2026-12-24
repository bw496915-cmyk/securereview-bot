import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildBrandCandidateReport, writeBrandCoverageOutputs } from './brand-candidates.ts';
import type { CustomerAuditReport, CustomerAuditRow } from './customer-audit.ts';
import {
  allBrandMapFields,
  buildCustomerDomainRatings,
  customerDomainTier,
  getBrandMapFields,
} from './domain-ratings.ts';
import { AUDIT_DOMAIN_BRANDING } from './domains.ts';
import type { Fantasy402PlayerRow, Fantasy402Report } from './fantasy402.ts';
import { sanitizeDisplaySourcePath } from './html.ts';
import type { PpmPlayerScoreRow, PpmReport } from './ppm.ts';
import type { PlayerScore } from './types.ts';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

function auditRow(overrides: Record<string, unknown> = {}): CustomerAuditRow {
  return {
    customerId: 'CUST1',
    agent: 'AG1',
    masterAgent: 'MASTER1',
    baseStem: 'CUST1',
    handles: 'CUST1',
    domainsCount: 3,
    inGsLive: 'true',
    inGsBuilder: 'true',
    inF402Live: 'true',
    inCustomerPatterns: 'true',
    cpStyles: '',
    cpSharpAxis: 0,
    cpClvBps: '',
    cpBetCount: 0,
    cpHandleUsd: 0,
    cpNetUsd: '',
    cpHoldPct: '',
    cpPnlConsistent: '',
    cpBetCountCapped: '',
    cpLastBetAt: '',
    cpRingId: '',
    gsSeverity: 'high',
    gsTickets: 22,
    gsProfit: 1000,
    gsWinZ: 3.7,
    gsThrottle: 'unthrottled_sharp',
    gsMaxDelaySec: 4,
    gsSuppRejected: 0,
    gsRegrades: 0,
    gsProfileSwitched: 'false',
    gsRingId: '',
    ppmSeverity: 'low',
    ppmLegs: 12,
    ppmProfit: 250,
    ppmPosEvLegs: 4,
    f402Wagers: 5,
    f402OpenRisk: 700,
    f402AlertWagers: 2,
    f402BlockedWagers: 0,
    f402CrossWriterWagers: 0,
    f402Flags: 1,
    f402ContextFlags: 0,
    f402Rules: 'clone_bet',
    auditScore: 60,
    tier: 'high',
    ruleCount: 2,
    rules: 'closing_line_sharp;statistical_edge_gslive',
    reasons: 'test',
    priorityRank: 1,
    ...overrides,
  };
}

describe('brand-map coverage and cross-brand candidates', () => {
  test('brand map resolves every audit domain including aliases', () => {
    expect(allBrandMapFields().map((b) => b.domain)).toEqual(['gslive', 'gsbuilder', 'fantasy402']);
    expect(getBrandMapFields('ppm')?.domain).toBe('gsbuilder');
    expect(getBrandMapFields('f402')?.shortTag).toBe(AUDIT_DOMAIN_BRANDING.fantasy402.shortTag);
    expect(getBrandMapFields('not-a-brand')).toBeNull();
  });

  test('per-customer brand/domain ratings cover every domain and mark absence explicitly', () => {
    const row = auditRow();
    expect(customerDomainTier(row, 'gslive')).toBe('high');
    expect(customerDomainTier(row, 'gsbuilder')).toBe('watch');
    expect(customerDomainTier(row, 'fantasy402')).toBe('medium');
    const absent = auditRow({
      customerId: 'CUST2',
      inGsLive: 'false',
      inGsBuilder: 'false',
      inF402Live: 'false',
    });
    expect(customerDomainTier(absent, 'gslive')).toBe('not_present');
    expect(customerDomainTier(absent, 'fantasy402')).toBe('not_present');

    const report = {
      summary: { totalCustomers: 2, generatedAt: '2026-12-23T14:31:00.000Z' },
      rows: [row, absent],
    } as unknown as CustomerAuditReport;
    const ratings = buildCustomerDomainRatings(report);
    expect(ratings).toHaveLength(6);
    const f402 = ratings.find((r) => r.customerId === 'CUST1' && r.domain === 'fantasy402');
    expect(f402?.present).toBe('true');
    expect(f402?.domainTier).toBe('medium');
    expect(f402?.brandShortTag).toBe(AUDIT_DOMAIN_BRANDING.fantasy402.shortTag);
    expect(f402?.brandAccent).toBe(AUDIT_DOMAIN_BRANDING.fantasy402.accent);
    expect(f402?.channel).toBe('Fantasy402 open ticker');
    expect(f402?.profitOrOpenRiskUsd).toBe(700);
    expect(ratings.filter((r) => r.customerId === 'CUST1')).toHaveLength(3);
    expect(ratings.filter((r) => r.customerId === 'CUST1' && r.present === 'false')).toHaveLength(
      0,
    );
  });

  test('unified candidate screen covers gsLive, gsBuilder and F402 with brand metadata and channels', async () => {
    const playerScores = [
      {
        playerId: 'GSL1',
        agent: 'AG1',
        severity: 'high',
        tickets: 25,
        risk: 1000,
        profit: 500,
        roi: 0.5,
        winZ: 3.8,
        profitZ: 3.9,
        winQ: 0.04,
        profitQ: 0.02,
        flags: 'statistical_screen;high_roi',
      } as unknown as PlayerScore,
    ];
    const ppmReport = {
      sharpPlayers: [
        {
          playerId: 'PPM1',
          agent: 'AG2',
          severity: 'medium',
          qualificationChannels: 'ev_hunter;stat_edge',
          tickets: 12,
          legs: 30,
          risk: 900,
          profit: 300,
          roi: 0.33,
          winZ: 2.1,
          profitZ: 2.0,
          evAlphaZ: 2.8,
          positiveEvLegs: 15,
        } as unknown as PpmPlayerScoreRow,
      ],
    } as unknown as PpmReport;
    const fantasy402Report = {
      players: [
        {
          playerId: 'F4021',
          agent: 'AG3',
          wagers: 5,
          legsCount: 8,
          openRisk: 700,
          customerFlagsCount: 1,
          contextFlagsCount: 0,
          alertWriterWagers: 2,
          blockedWriterWagers: 0,
          crossWriterWagers: 0,
          flagRules: 'clone_bet',
          crossDomainSeverity: 'medium',
        } as unknown as Fantasy402PlayerRow,
      ],
    } as unknown as Fantasy402Report;
    const customerAuditReport = {
      summary: { totalCustomers: 2, generatedAt: '2026-12-23T14:31:00.000Z' },
      rows: [
        auditRow(),
        auditRow({
          customerId: 'CUST2',
          inGsLive: 'false',
          inGsBuilder: 'false',
          inF402Live: 'false',
          tier: 'none',
          auditScore: 0,
          gsSeverity: 'none',
          ppmSeverity: 'none',
          f402Flags: 0,
          f402AlertWagers: 0,
        }),
      ],
    } as unknown as CustomerAuditReport;
    const report = buildBrandCandidateReport({
      playerScores,
      ppmReport,
      fantasy402Report,
      customerAuditReport,
      generatedAt: '2026-12-23T14:32:00.000Z',
    });
    expect(report.totals).toEqual({
      brands: 3,
      customersChecked: 2,
      customersWithAnyDomain: 1,
      candidates: 3,
      settledCandidates: 2,
      openOnlyCandidates: 1,
    });
    expect(report.brands.map((b) => b.domain)).toEqual(['gslive', 'gsbuilder', 'fantasy402']);
    expect(report.brands[0]?.brand.accent).toBe(AUDIT_DOMAIN_BRANDING.gslive.accent);
    const channels = report.channels.map((c) => c.channel);
    expect(channels).toContain('tickets');
    expect(channels).toContain('ev_hunter');
    expect(channels).toContain('alert_writer');
    const f402 = report.candidates.find((c) => c.domain === 'fantasy402');
    expect(f402?.settledData).toBe('false');
    expect(f402?.openRiskUsd).toBe(700);
    expect(f402?.brandShortTag).toBe(AUDIT_DOMAIN_BRANDING.fantasy402.shortTag);
    expect(report.candidates.every((c) => c.brandAccent.startsWith('#'))).toBe(true);

    const out = await mkdtemp(join(tmpdir(), 'brand-coverage-'));
    dirs.push(out);
    await writeBrandCoverageOutputs(out, report);
    const coverageJson = JSON.parse(await readFile(join(out, 'brand_coverage.json'), 'utf8')) as {
      brandMap: Array<{ domain: string }>;
    };
    expect(coverageJson.brandMap).toHaveLength(3);
    const csv = await readFile(join(out, 'brand_candidates.csv'), 'utf8');
    expect(csv.split(/\r?\n/)[0]).toContain('brandLabel');
    expect(csv).toContain('F4021');
    expect(csv).toContain('gsBuilder PPM screen');
  });

  test('sanitizeDisplaySourcePath redacts OS home directory usernames before HTML rendering', () => {
    expect(sanitizeDisplaySourcePath('C:\\Users\\bobby\\Downloads')).toBe('~/Downloads');
    expect(sanitizeDisplaySourcePath('C:\\Users\\alice\\dev\\audit')).toBe('~/dev/audit');
    expect(sanitizeDisplaySourcePath('/Users/alice/Downloads')).toBe('~/Downloads');
    expect(sanitizeDisplaySourcePath('/home/ops/data/raw')).toBe('~/data/raw');
    expect(sanitizeDisplaySourcePath('data/raw')).toBe('data/raw');
    expect(sanitizeDisplaySourcePath('')).toBe('n/a');
  });
});
