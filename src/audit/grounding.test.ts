import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { formatCoverageLines } from '../cli/data.ts';
import { buildDeterministicManifest } from '../core/artifact-provenance.ts';
import { buildDataCompletenessAudit } from './data-completeness.ts';
import {
  buildGroundingAccounting,
  buildPlayerGroundingContext,
  GROUNDING_ACCOUNTING_SCHEMA_VERSION,
  isClvMeasured,
} from './grounding.ts';
import { buildSourceCoverage } from './source-coverage.ts';
import { AUDIT_OUTPUT_SCHEMA_VERSION } from './writer-guard.ts';

const NOW_ISO = '2026-12-25T00:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const FRESH_TS = '2026-12-24T23:50:00.000Z';
const STALE_TS = '2026-12-23T00:00:00.000Z';
const WINDOW = { from: '2026-12-20T00:00:00.000Z', to: '2026-12-24T23:55:00.000Z' };

function makeHealthyCoverage() {
  return buildSourceCoverage({
    nowMs: NOW_MS,
    reportWindow: WINDOW,
    clvMatchedLegs: 12,
    gsLive: {
      logTimes: [FRESH_TS],
      priceSnapshots: 50,
      eventLogs: 25,
      betLogs: 10,
      activityLogs: 5,
      systemPlayers: 2,
      collectorBundles: 1,
    },
    gsBuilder: { betTimes: [FRESH_TS] },
    customerPatterns: { generatedAt: FRESH_TS, windowDays: 14 },
    customerProfiles: { generatedAt: FRESH_TS },
    fantasy402: { asOf: FRESH_TS },
    wagersByState: { capturedAt: FRESH_TS },
    auditRows: [{ customerId: 'P1', inGsLive: true }],
    harvestRows: [
      {
        customerId: 'P1',
        lifetimeNetUsd: 1200,
        lifetimeVolumeUsd: 10_000,
        measuredClvBps: 85,
        sharpScore: 70,
        measuredDelaySec: 4,
        wagerLimitUsd: 500,
      } as never,
    ],
  });
}

describe('isClvMeasured', () => {
  test('returns false when snapshots and matchedLegs are zero or sourceCoverage marks CLV unavailable', () => {
    expect(isClvMeasured({ snapshots: 0, matchedLegs: 0 })).toBe(false);
    expect(isClvMeasured(null)).toBe(false);
    expect(isClvMeasured({ snapshots: 10, matchedLegs: 5 })).toBe(true);

    const noClvCoverage = buildSourceCoverage({
      nowMs: NOW_MS,
      reportWindow: WINDOW,
      gsLive: {
        logTimes: [FRESH_TS],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
    });
    expect(noClvCoverage.clv.available).toBe(false);
    expect(isClvMeasured({ snapshots: 10, matchedLegs: 5 }, noClvCoverage)).toBe(false);
  });
});

describe('buildGroundingAccounting', () => {
  test('discharges D, C, and M when all feeds, witnesses, gates, and staff RBAC are healthy (no F402 loaded)', () => {
    const sc = buildSourceCoverage({
      nowMs: NOW_MS,
      reportWindow: WINDOW,
      clvMatchedLegs: 12,
      gsLive: {
        logTimes: [FRESH_TS],
        priceSnapshots: 50,
        eventLogs: 25,
        betLogs: 10,
        activityLogs: 5,
        systemPlayers: 2,
        collectorBundles: 1,
      },
      gsBuilder: { betTimes: [FRESH_TS] },
      customerPatterns: { generatedAt: FRESH_TS, windowDays: 14 },
      customerProfiles: { generatedAt: FRESH_TS },
      fantasy402: { asOf: FRESH_TS },
      wagersByState: { capturedAt: FRESH_TS },
      auditRows: [{ customerId: 'P1', inGsLive: true }],
      harvestRows: [
        {
          customerId: 'P1',
          lifetimeNetUsd: 1200,
          lifetimeVolumeUsd: 10_000,
          measuredClvBps: 85,
          sharpScore: 70,
          measuredDelaySec: 4,
          wagerLimitUsd: 500,
        } as never,
      ],
    });
    // Simulate a run with no fantasy402 feed loaded while keeping core feeds fresh
    const scNoF402 = {
      ...sc,
      feeds: sc.feeds.map((f) =>
        f.id === 'fantasy402.live' ? { ...f, status: 'missing' as const } : f,
      ),
      // Keep missingFeeds empty to test full D discharge without F402 open-only caveat
      missingFeeds: [],
    };
    const dataCompleteness = buildDataCompletenessAudit({
      runSummary: {
        generatedAt: NOW_ISO,
        tickets: 100,
        clvSnapshots: 50,
        settlementCoverageRate: 1,
        settlementLegs: 100,
        settlementMismatches: 0,
        reconciliationGatePassed: true,
      },
      betlogSummary: { canViewLineHistory: true },
      nowIso: NOW_ISO,
    });

    const report = buildGroundingAccounting({
      runSummary: {
        generatedAt: NOW_ISO,
        reconciliationGatePassed: true,
        settlementCoverageRate: 1,
        settlementLegs: 100,
        settlementMismatches: 0,
        deterministicIssues: 0,
        droppedBetRows: 0,
        fantasy402Wagers: 0,
        clvSnapshots: 50,
        clvMatchedLegs: 12,
        profilingFingerprint: 'abc123',
      },
      sourceCoverage: scNoF402,
      dataCompleteness,
      nowIso: NOW_ISO,
    });

    expect(report.schemaVersion).toBe(GROUNDING_ACCOUNTING_SCHEMA_VERSION);
    expect(report.faces.determination.status).toBe('discharged');
    expect(report.faces.determination.owes).toBe('witness');
    expect(report.faces.certifiability.status).toBe('discharged');
    expect(report.faces.certifiability.owes).toBe('voucher');
    expect(report.faces.certifiability.writerSchemaVersion).toBe(AUDIT_OUTPUT_SCHEMA_VERSION);
    expect(report.faces.certifiability.profilingFingerprint).toBe('abc123');
    expect(report.faces.monotonicity.status).toBe('discharged');
    expect(report.faces.monotonicity.owes).toBe('watcher');
    expect(report.overallStatus).toBe('discharged');
    expect(report.failClosedScoring.status).toBe('allowed');
  });

  test('keeps M orthogonal to C: stale customerPatterns and window shortfall block M while C stays discharged', () => {
    const sc = buildSourceCoverage({
      nowMs: NOW_MS,
      reportWindow: WINDOW,
      clvMatchedLegs: 12,
      gsLive: {
        logTimes: [FRESH_TS],
        priceSnapshots: 50,
        eventLogs: 25,
        betLogs: 10,
        activityLogs: 5,
        systemPlayers: 2,
        collectorBundles: 1,
      },
      gsBuilder: { betTimes: [STALE_TS] },
      customerPatterns: { generatedAt: STALE_TS, windowDays: 14 },
      customerProfiles: { generatedAt: FRESH_TS },
      fantasy402: { asOf: FRESH_TS },
      wagersByState: { capturedAt: FRESH_TS },
      auditRows: [{ customerId: 'P1', inGsLive: true }],
      harvestRows: [{ customerId: 'P1', lifetimeNet: 500 } as never],
    });

    const report = buildGroundingAccounting({
      runSummary: {
        generatedAt: NOW_ISO,
        reconciliationGatePassed: true,
        settlementCoverageRate: 1,
        settlementLegs: 50,
        settlementMismatches: 0,
        deterministicIssues: 0,
        droppedBetRows: 0,
      },
      sourceCoverage: sc,
      nowIso: NOW_ISO,
    });

    expect(report.faces.monotonicity.status).toBe('blocked');
    expect(report.faces.monotonicity.staleFeeds).toContain('customerPatterns');
    expect(report.faces.monotonicity.sourceWindowShortfalls.length).toBeGreaterThan(0);
    expect(report.faces.certifiability.status).toBe('discharged');
    expect(report.failClosedScoring.status).toBe('suppressed');
    expect(
      report.failClosedScoring.attributedSuppressions.some(
        (s) => s.rule === 'closing_line_sharp' && s.face === 'M',
      ),
    ).toBe(true);
    expect(
      report.failClosedScoring.attributedSuppressions.some(
        (s) => s.rule === 'window-shortfall:source-derived scoring' && s.face === 'M',
      ),
    ).toBe(true);
  });

  test('keeps D orthogonal to M: fresh feeds with missing CLV, unmeasured profiles, F402 open-only, and agent-only RBAC degrade D while M stays discharged', () => {
    const sc = buildSourceCoverage({
      nowMs: NOW_MS,
      reportWindow: WINDOW,
      gsLive: {
        logTimes: [FRESH_TS],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      gsBuilder: { betTimes: [FRESH_TS] },
      customerPatterns: { generatedAt: FRESH_TS, windowDays: 14 },
      customerProfiles: { generatedAt: FRESH_TS },
      fantasy402: { asOf: FRESH_TS },
      wagersByState: { capturedAt: FRESH_TS },
      auditRows: [
        { customerId: 'P1', inGsLive: true },
        { customerId: 'P2', inGsLive: true },
      ],
      harvestRows: [
        {
          customerId: 'P1',
          lifetimeNet: 0,
          lifetimeVolume: 0,
          measuredClvBps: 0,
          sharpScore: 0,
          measuredDelaySec: 0,
          wagerLimitUsd: 0,
        } as never,
      ],
    });
    const dataCompleteness = buildDataCompletenessAudit({
      runSummary: {
        generatedAt: NOW_ISO,
      },
      betlogSummary: { canViewLineHistory: false },
      nowIso: NOW_ISO,
    });

    const report = buildGroundingAccounting({
      runSummary: {
        generatedAt: NOW_ISO,
        reconciliationGatePassed: true,
        settlementCoverageRate: 1,
        settlementLegs: 10,
        settlementMismatches: 0,
        fantasy402Wagers: 42,
      },
      sourceCoverage: sc,
      dataCompleteness,
      nowIso: NOW_ISO,
    });

    expect(report.faces.monotonicity.status).toBe('discharged');
    expect(report.faces.determination.status).toBe('degraded');
    expect(report.faces.determination.missingWitnesses).toContain('clv:priceSnapshots+eventLogs');
    expect(report.faces.determination.missingWitnesses).toContain('profiles:low_match_rate');
    expect(report.faces.determination.missingWitnesses).toContain(
      'profiles:lifetime_fields_unmeasured',
    );
    expect(report.faces.determination.missingWitnesses).toContain('fantasy402:settled_wl_absent');
    expect(report.faces.determination.missingWitnesses).toContain(
      'managerTools:agent_403_endpoints',
    );
    expect(report.faces.determination.rbacBlockedEndpoints.length).toBeGreaterThan(0);
    expect(report.faces.determination.unmeasuredPlaceholders.length).toBe(2);
    expect(
      report.failClosedScoring.attributedSuppressions.some(
        (s) => s.rule === 'profile_derived_signals' && s.face === 'D',
      ),
    ).toBe(true);
    expect(
      report.failClosedScoring.attributedSuppressions.some(
        (s) => s.rule === 'lifetime_profitability_signals' && s.face === 'D',
      ),
    ).toBe(true);
    expect(report.overallStatus).toBe('degraded');
  });

  test('blocks C independently when reconciliation gate fails, settlement mismatches, or collector errors exist', () => {
    const sc = makeHealthyCoverage();
    const report = buildGroundingAccounting({
      runSummary: {
        generatedAt: NOW_ISO,
        reconciliationGatePassed: false,
        reconciliationGateReason: 'mismatches=3',
        settlementMismatches: 2,
        reportErrors: { summary: 'timeout' },
      },
      sourceCoverage: sc,
      nowIso: NOW_ISO,
    });

    expect(report.faces.monotonicity.status).toBe('discharged');
    expect(report.faces.certifiability.status).toBe('blocked');
    expect(report.faces.certifiability.reconciliationGatePassed).toBe(false);
    expect(report.faces.certifiability.settlementMismatches).toBe(2);
    expect(report.faces.certifiability.reportErrorKeys).toEqual(['summary']);
    expect(report.overallStatus).toBe('blocked');
  });

  test('blocks M and D and suppresses scoring when sourceCoverage is missing', () => {
    const report = buildGroundingAccounting({
      runSummary: {
        generatedAt: NOW_ISO,
        reconciliationGatePassed: true,
      },
      nowIso: NOW_ISO,
    });

    expect(report.faces.monotonicity.status).toBe('blocked');
    expect(report.faces.monotonicity.sourceCoverageStatus).toBe('unavailable');
    expect(report.faces.determination.status).toBe('blocked');
    expect(report.faces.determination.missingWitnesses).toContain('sourceCoverage:absent');
    expect(report.faces.certifiability.status).toBe('discharged');

    const unrecordedGate = buildGroundingAccounting({
      runSummary: { generatedAt: NOW_ISO },
      nowIso: NOW_ISO,
    });
    expect(unrecordedGate.faces.certifiability.status).toBe('blocked');
    expect(unrecordedGate.faces.certifiability.summary).toContain(
      'reconciliation gate not recorded in run_summary',
    );
    expect(report.failClosedScoring.status).toBe('suppressed');
    expect(report.failClosedScoring.attributedSuppressions).toEqual([
      {
        rule: 'sourceCoverage:unavailable',
        face: 'M',
        reason: 'sourceCoverage missing from run_summary; file mtimes cannot certify freshness',
      },
    ]);
    expect(report.overallStatus).toBe('blocked');
  });

  test('buildPlayerGroundingContext scopes suppressions and unmeasured caveats per player', () => {
    const sc = buildSourceCoverage({
      nowMs: NOW_MS,
      reportWindow: WINDOW,
      gsLive: {
        logTimes: [STALE_TS],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      gsBuilder: { betTimes: [FRESH_TS] },
      customerPatterns: { generatedAt: FRESH_TS, windowDays: 14 },
      fantasy402: { asOf: FRESH_TS },
      auditRows: [{ customerId: 'P1', inGsLive: true }],
      harvestRows: [{ customerId: 'P1', lifetimeNetUsd: 0 } as never],
    });
    const report = buildGroundingAccounting({
      runSummary: {
        generatedAt: NOW_ISO,
        reconciliationGatePassed: false,
        reconciliationGateReason: 'mismatch=1',
        fantasy402Wagers: 5,
      },
      sourceCoverage: sc,
      nowIso: NOW_ISO,
    });

    const ppmOnly = buildPlayerGroundingContext(report, {
      inGsLive: false,
      inGsBuilder: true,
      inF402Live: false,
      lifetimeFieldsObservation: 'observed_nonzero',
    });
    expect(ppmOnly.lifetimeFieldsObservation).toBe('observed_nonzero');
    expect(
      ppmOnly.applicableSuppressions.some((s) => s.rule === 'gsLive.bets-derived scoring'),
    ).toBe(false);
    expect(ppmOnly.unmeasuredSignals).toContain(
      'clv:unavailable (opening->accepted price-movement proxy only)',
    );
    expect(ppmOnly.unmeasuredSignals.some((s) => s.includes('fantasy402'))).toBe(false);
    expect(ppmOnly.unmeasuredSignals.some((s) => s.includes('lifetimeFields'))).toBe(false);
    expect(ppmOnly.caveats.some((c) => c.startsWith('Certifiability (C) blocked:'))).toBe(true);
    expect(ppmOnly.caveats.some((c) => c.startsWith('Monotonicity (M) blocked:'))).toBe(true);

    const gsAndF402 = buildPlayerGroundingContext(report, {
      inGsLive: true,
      inGsBuilder: false,
      inF402Live: true,
      lifetimeFieldsObservation: 'unmeasured_placeholder',
    });
    expect(gsAndF402.lifetimeFieldsObservation).toBe('unmeasured_placeholder');
    expect(
      gsAndF402.applicableSuppressions.some((s) => s.rule === 'gsLive.bets-derived scoring'),
    ).toBe(true);
    expect(gsAndF402.unmeasuredSignals).toContain(
      'fantasy402:open_liability_only (no settled W/L feed)',
    );
    expect(gsAndF402.unmeasuredSignals).toContain(
      'customerProfiles.lifetimeFields:unmeasured_placeholder (zeros are unmeasured placeholders, not $0)',
    );

    const absentProfile = buildPlayerGroundingContext(report, {
      inGsLive: true,
      lifetimeFieldsObservation: 'absent',
    });
    expect(absentProfile.lifetimeFieldsObservation).toBe('absent');
    expect(absentProfile.unmeasuredSignals).toContain(
      'customerProfiles.lifetimeFields:absent (no harvest profile record for player)',
    );
  });

  test('grounding docs stay aligned with D/C/M, LifetimeFieldsObservation, CLI C hint, and DeterministicManifest contracts', async () => {
    const docsDir = join(import.meta.dirname, '..', '..', 'docs', 'architecture');
    const verificationDoc = await Bun.file(join(docsDir, 'grounding-and-verification.md')).text();
    const receiptsDoc = await Bun.file(join(docsDir, 'grounding-and-receipts.md')).text();

    for (const doc of [verificationDoc, receiptsDoc]) {
      for (const term of [
        'Determination',
        'Certifiability',
        'Monotonicity',
        'witness',
        'voucher',
        'watcher',
      ]) {
        expect(doc).toContain(term);
      }
    }

    for (const state of ['observed_nonzero', 'unmeasured_placeholder', 'absent']) {
      expect(verificationDoc).toContain(state);
    }

    const cliHint = 'pass runSummary or run `securereview data status` with run_summary.json for C';
    const cliText = formatCoverageLines(makeHealthyCoverage()).join('\n');
    expect(cliText).toContain(cliHint);
    expect(verificationDoc).toContain(cliHint);

    const manifest = buildDeterministicManifest({
      bunLockSha256: '0'.repeat(64),
      artifacts: { 'run_summary.json': new Uint8Array([1]) },
    });
    for (const key of Object.keys(manifest)) {
      expect(receiptsDoc).toContain(`"${key}"`);
    }
    expect(receiptsDoc).toContain('PLAYER_EXAMPLE');
    expect(receiptsDoc).toContain('only on sources you have permission to read');
  });
});
