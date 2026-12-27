import { describe, expect, test } from 'bun:test';

import { isBrandIconPath, parseDomainBadgePath, parseReportPath } from '../core/route-contracts.ts';
import { buildBrandCandidateReport } from './brand-candidates.ts';
import type { CustomerAuditRow } from './customer-audit.ts';
import {
  compareBundleFiles,
  extractBundleTimestampOrderKey,
  normalizeDomainSeverity,
  validateBrandingContrast,
} from './domain-adapters/types.ts';
import { renderDomainBadgeImage } from './domain-art.ts';
import {
  buildCustomerAuditByDomain,
  buildCustomerDomainRatings,
  customerDomainPresent,
  customerDomainSeverity,
  customerDomainTier,
  domainChannelLabel,
  getBrandMapFields,
} from './domain-ratings.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAIN_BRANDING,
  buildAuditDomainBundleRegex,
  buildDomainBundleRegex,
  getDomainAdapter,
  isAuditDomainBundleFile,
  isGsLiveBundleFile,
  resolveDomainBranding,
} from './domains.ts';

function blankCustomerRow(): CustomerAuditRow {
  return {
    customerId: 'CONFORMANCE1',
    agent: 'AG',
    masterAgent: 'MASTER',
    baseStem: 'CONFORMANCE1',
    handles: 'CONFORMANCE1',
    domainsCount: 0,
    inGsLive: 'false',
    inGsBuilder: 'false',
    inF402Live: 'false',
    inCustomerPatterns: 'false',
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
    gsSeverity: 'none',
    gsTickets: 0,
    gsProfit: 0,
    gsWinZ: 0,
    gsThrottle: '',
    gsMaxDelaySec: 0,
    gsSuppRejected: 0,
    gsRegrades: 0,
    gsProfileSwitched: 'false',
    gsRingId: '',
    ppmSeverity: 'none',
    ppmLegs: 0,
    ppmProfit: 0,
    ppmPosEvLegs: 0,
    f402Wagers: 0,
    f402OpenRisk: 0,
    f402AlertWagers: 0,
    f402BlockedWagers: 0,
    f402CrossWriterWagers: 0,
    f402Flags: 0,
    f402ContextFlags: 0,
    f402Rules: '',
    auditScore: 0,
    tier: 'none',
    ruleCount: 0,
    rules: '',
    reasons: '',
    priorityRank: 0,
  };
}

describe('domain adapter pipeline conformance', () => {
  test('every adapter resolves a complete brand view and valid WCAG tokens', () => {
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      const brand = resolveDomainBranding(adapter);
      expect(brand.domain).toBe(adapter.spec.id);
      expect(brand.assets.iconSvg).toBe(adapter.branding.iconSvg);
      expect(brand.assets.wordmark.length).toBeGreaterThan(0);
      expect(brand.assets.rasterLogoSource).toBe('icon-svg');
      expect(brand.assets.badgePath).toContain(adapter.spec.id);
      expect(brand.links.dossierIndexPath).toBe(adapter.miniApp.dossierIndexPath);
      expect(brand.bundlePrefix).toBe(adapter.spec.bundlePrefix);
      expect(brand.views.length).toBeGreaterThan(0);
      expect(brand.metrics.length).toBeGreaterThan(0);
      const contrast = validateBrandingContrast(brand);
      expect(contrast.ok).toBe(true);
      expect(contrast.textOnSurfaceRatio).toBeGreaterThanOrEqual(4.5);
      expect(contrast.accentOnSurfaceRatio).toBeGreaterThanOrEqual(4.5);
      expect(contrast.mutedOnSurfaceRatio).toBeGreaterThanOrEqual(4.5);
      expect(getBrandMapFields(adapter.spec.id)?.assets.iconSvg).toBe(adapter.branding.iconSvg);
    }
  });

  test('customer rating pipeline covers every adapter via hooks without domain switches', () => {
    const row = blankCustomerRow();
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      expect(customerDomainPresent(row, adapter.spec.id)).toBe(false);
      expect(customerDomainSeverity(row, adapter.spec.id)).toBe('absent');
      expect(customerDomainTier(row, adapter.spec.id)).toBe('not_present');
      const channel = domainChannelLabel(adapter.spec.id);
      expect(channel.length).toBeGreaterThan(0);
      expect(channel).toBe(adapter.spec.channelLabel);
    }
    const coverage = buildCustomerAuditByDomain([row]);
    expect(Object.keys(coverage).sort()).toEqual(
      AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.spec.id).sort(),
    );
    const ratings = buildCustomerDomainRatings({
      summary: { totalCustomers: 1, generatedAt: '2026-01-01T00:00:00.000Z' },
      rows: [row],
    } as never);
    expect(ratings).toHaveLength(AUDIT_DOMAIN_ADAPTER_LIST.length);
    expect(new Set(ratings.map((rating) => rating.domain)).size).toBe(
      AUDIT_DOMAIN_ADAPTER_LIST.length,
    );
    for (const rating of ratings) {
      expect(rating.iconSvg).toContain('<svg ');
      expect(rating.tagline.length).toBeGreaterThan(0);
      expect(rating.dossierIndexPath).toContain('/reports/');
    }
  });

  test('brand coverage/candidate pipeline runs for every adapter with complete brand metadata', () => {
    const report = buildBrandCandidateReport({
      playerScores: [],
      customerAuditReport: {
        summary: { totalCustomers: 1, generatedAt: '2026-01-01T00:00:00.000Z' },
        rows: [blankCustomerRow()],
      } as never,
    });
    expect(report.brands).toHaveLength(AUDIT_DOMAIN_ADAPTER_LIST.length);
    expect(report.brandMap).toHaveLength(AUDIT_DOMAIN_ADAPTER_LIST.length);
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      const entry = report.brands.find((item) => item.domain === adapter.spec.id);
      expect(entry).toBeDefined();
      expect(entry!.brand.assets.wordmark.length).toBeGreaterThan(0);
      expect(entry!.brand.dossierIndexPath).toBe(adapter.miniApp.dossierIndexPath);
      expect(entry!.settledDataAvailable).toBe(adapter.customer.settledDataAvailable);
      expect(adapter.extractCandidates({ playerScores: [] })).toEqual([]);
    }
  });

  test('bundle matcher derives every canonical and legacy prefix from the adapter registry', () => {
    const regex = buildAuditDomainBundleRegex();
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      for (const prefix of [adapter.spec.bundlePrefix, ...adapter.spec.legacyBundlePrefixes]) {
        const file = prefix + '2026-01-01.json';
        expect(regex.test(file)).toBe(true);
        expect(isAuditDomainBundleFile(file)).toBe(true);
      }
    }
    expect(isAuditDomainBundleFile('not-a-bundle.json')).toBe(false);
    expect(AUDIT_DOMAIN_ADAPTER_LIST.some((a) => getDomainAdapter(a.spec.id) === a)).toBe(true);
  });

  test('every adapter renders a distinct raster badge derived from its iconSvg', async () => {
    const hashes = new Set<string>();
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      const brand = AUDIT_DOMAIN_BRANDING[adapter.spec.id];
      const badge = await renderDomainBadgeImage(adapter.spec.id, { format: 'png', size: 64 });
      expect(badge).not.toBeNull();
      expect(badge!.bytes.length).toBeGreaterThan(100);
      hashes.add(new Bun.CryptoHasher('sha256').update(badge!.bytes).digest('hex'));
      expect(brand.assets.iconSvg).toBe(adapter.branding.iconSvg);
    }
    expect(hashes.size).toBe(AUDIT_DOMAIN_ADAPTER_LIST.length);
  });
});

describe('URLPattern route-contract conformance', () => {
  for (const [domainId, brand] of Object.entries(AUDIT_DOMAIN_BRANDING)) {
    test(`${domainId}: assets.badgePath matches /brand/domains/:domain.:ext`, () => {
      const parsed = parseDomainBadgePath(brand.assets.badgePath);
      expect(parsed).not.toBeNull();
      expect(parsed?.domain).toBe(domainId);
      expect(parsed?.ext).toBe('png');
    });

    if (brand.dossierIndexPath) {
      test(`${domainId}: dossierIndexPath matches /reports/:slug/*`, () => {
        const parsed = parseReportPath(brand.dossierIndexPath);
        expect(parsed).not.toBeNull();
        expect(parsed?.rest.length).toBeGreaterThan(0);
      });
    }
  }

  test('app icon paths match /brand/icon.:ext', () => {
    expect(isBrandIconPath('/brand/icon.png')).toBe(true);
    expect(isBrandIconPath('/brand/icon.webp')).toBe(true);
    expect(isBrandIconPath('/brand/icon.svg')).toBe(false);
  });

  test('bundle timestamp ordering, per-domain matchers, severity normalizer, and rollupKey parity', () => {
    expect(extractBundleTimestampOrderKey('gslive-audit-bundle-2026-12-24T01-02-03Z.json')).toBe(
      '20261224T010203',
    );
    expect(extractBundleTimestampOrderKey('gsbuilder-audit-bundle-20261224-010203.json')).toBe(
      '20261224T010203',
    );
    expect(extractBundleTimestampOrderKey('ppm-audit-bundle-2026-12-23.json')).toBe(
      '20261223T000000',
    );
    expect(extractBundleTimestampOrderKey('arbitrary-12345678.json')).toBe('');

    const sorted = [
      { file: 'gsbuilder-audit-bundle-20261224-010203.json', mtimeMs: 10 },
      { file: 'ppm-audit-bundle-2026-12-23.json', mtimeMs: 99 },
      { file: 'gsbuilder-audit-bundle-2026-12-24T02-00-00Z.json', mtimeMs: 5 },
    ].sort(compareBundleFiles);
    expect(sorted.map((s) => s.file)).toEqual([
      'ppm-audit-bundle-2026-12-23.json',
      'gsbuilder-audit-bundle-20261224-010203.json',
      'gsbuilder-audit-bundle-2026-12-24T02-00-00Z.json',
    ]);

    expect(isGsLiveBundleFile('gslive-audit-bundle-20261224-120000.json')).toBe(true);
    expect(isGsLiveBundleFile('gslive-player-deep-ABC-2026-12-24.json')).toBe(true);
    expect(isGsLiveBundleFile('gsbuilder-audit-bundle-20261224-120000.json')).toBe(false);
    expect(isGsLiveBundleFile('fantasy402-bundle-2026-12-24.json')).toBe(false);

    const builderOnly = buildDomainBundleRegex('gsbuilder', {
      filterLegacy: (p) => p.endsWith('audit-bundle-'),
    });
    expect(builderOnly.test('gsbuilder-audit-bundle-2026-12-24.json')).toBe(true);
    expect(builderOnly.test('ppm-audit-bundle-2026-12-24.json')).toBe(true);
    expect(builderOnly.test('gsbuilder-player-deep-X.json')).toBe(false);

    expect(normalizeDomainSeverity('HIGH')).toBe('high');
    expect(normalizeDomainSeverity('Watch')).toBe('watch');
    expect(normalizeDomainSeverity('critical')).toBe('none');
    expect(normalizeDomainSeverity(undefined)).toBe('none');

    const emptySnapshotCtx = {
      runSummary: {},
      ppmSummary: {},
      fantasy402Summary: {},
      settlementSummary: {},
      linkageClusterCount: 0,
      ppmSharpCount: 0,
      ppmCoBetLinkCount: 0,
      ppmDedicatedIpLinkCount: 0,
    };
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      const snapKeys = Object.keys(adapter.snapshotRollup(emptySnapshotCtx)).sort();
      expect(snapKeys).toEqual([...adapter.rollupKeys].sort());
    }
  });
});
