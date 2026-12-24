import { describe, expect, test } from 'bun:test';

import type { HarvestProfile } from './profiling-data.ts';
import {
  buildSourceCoverage,
  deriveStaleThresholdHours,
  FEED_THRESHOLDS,
  MIN_STALE_THRESHOLD_HOURS,
  normalizeSourceCoverageReport,
  parseCoverageTimestampMs,
  resolveFeedThresholds,
  withProfileCoverage,
} from './source-coverage.ts';

const NOW_MS = Date.parse('2026-12-24T04:36:00.000Z');

function fullHarvest(overrides: Partial<HarvestProfile>): HarvestProfile {
  return {
    customerId: 'X',
    agentId: 'AGENT',
    masterAgent: '',
    contextType: 'CASUAL_SMALL_STAKER',
    status: 'Active',
    measuredClvBps: null,
    rawClvBps: 0,
    sharpScore: 0,
    measuredDelaySec: null,
    wagerLimitUsd: 0,
    lifetimeVolumeUsd: 0,
    lifetimeNetUsd: 0,
    holdPct: 0,
    churnHazard: 0,
    ipSubnet: '',
    sampleTickets: 0,
    sampleRiskUsd: 0,
    sampleNetUsd: 0,
    openPositions: 0,
    openRiskUsd: 0,
    byLeague: [],
    byMarket: [],
    byChannel: [],
    flags: [],
    ...overrides,
  };
}

describe('source coverage', () => {
  test('uses max record timestamps, reports per-feed status/age/source, and flags window shortfalls', () => {
    const report = buildSourceCoverage({
      nowMs: NOW_MS,
      reportWindow: { from: '2026-12-06T02:00:00.000Z', to: '2026-12-22T01:15:00.000Z' },
      gsLive: {
        logTimes: ['2026-12-22T01:58:30.000Z', '2026-12-06T05:00:03.000Z'],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
        artifactMtime: '2026-12-22T02:05:00.000Z',
      },
      gsBuilder: {
        betTimes: ['2026-12-20T21:04:57.000Z'],
        artifactMtime: '2026-12-22T03:05:56.000Z',
      },
      customerPatterns: {
        generatedAt: '2026-12-15T22:15:18.796Z',
        windowDays: 30,
        artifactMtime: '2026-12-24T04:20:00.000Z',
      },
      customerProfiles: {
        generatedAt: '2026-12-24T00:27:02.227Z',
        artifactMtime: '2026-12-24T00:27:05.000Z',
      },
      fantasy402: {
        asOf: '2026-12-24T04:32:58.000Z',
        source: 'live:/cloud/api/Manager/getBetTicker@2026-12-24T04:32:58.000Z',
        artifactMtime: '2026-12-24T04:33:00.000Z',
        windowFrom: '2026-12-23T23:10:00.000Z',
        windowTo: '2026-12-24T04:31:00.000Z',
      },
      wagersByState: {
        capturedAt: '2026-12-24T04:00:30.000Z',
        artifactMtime: '2026-12-24T04:02:00.000Z',
        windowFrom: '2026-12-17T04:00:00.000Z',
        windowTo: '2026-12-24T04:00:30.000Z',
      },
      auditRows: [],
      harvestRows: [],
    });

    const byId = new Map(report.feeds.map((f) => [f.id, f]));
    expect(report.schemaVersion).toBe(1);
    expect(report.feedMap.gslive).toBe(byId.get('gsLive.bets'));
    expect(report.feedMap['gsLive.bets']).toBe(byId.get('gsLive.bets'));
    expect(report.feedMap.ppm).toBe(byId.get('gsBuilder.bets'));
    expect(report.feedMap['gsBuilder.bets']).toBe(byId.get('gsBuilder.bets'));
    expect(report.feedMap.fantasy402).toBe(byId.get('fantasy402.live'));
    expect(report.feedMap['fantasy402.live']).toBe(byId.get('fantasy402.live'));
    expect(report.feedMap.clv).toBeUndefined();
    expect(report.capabilities.streams.priceSnapshots).toEqual({ present: false, rowCount: 0 });
    expect(report.capabilities.streams.collectorBundle).toEqual({ present: false, rowCount: 0 });
    expect(byId.get('gsLive.bets')).toMatchObject({
      status: 'stale',
      feedKey: 'gslive',
      recordTimeField: 'logTime',
      latestRecordAt: '2026-12-22T01:58:30.000Z',
      artifactMtime: '2026-12-22T02:05:00.000Z',
      coverageSource: 'gslive.bets.logTime',
      sourceWindow: {
        from: '2026-12-06T05:00:03.000Z',
        to: '2026-12-22T01:58:30.000Z',
      },
      windowTo: '2026-12-22T01:58:30.000Z',
      coversReportWindow: true,
    });
    expect(byId.get('gsLive.bets')?.ageHours).toBeGreaterThan(50);
    expect(byId.get('gsLive.bets')?.ageHours).toBeLessThan(51);
    expect(byId.get('gsBuilder.bets')).toMatchObject({
      status: 'stale',
      feedKey: 'ppm',
      recordTimeField: 'betTime',
      latestRecordAt: '2026-12-20T21:04:57.000Z',
      artifactMtime: '2026-12-22T03:05:56.000Z',
      coverageSource: 'ppm.bet-report.betTime',
      coversReportWindow: false,
    });
    expect(byId.get('gsBuilder.bets')?.ageHours).toBeGreaterThan(79);
    expect(byId.get('customerPatterns')).toMatchObject({
      status: 'stale',
      latestRecordAt: '2026-12-15T22:15:18.796Z',
      artifactMtime: '2026-12-24T04:20:00.000Z',
      coverageSource: 'customerPatterns.json.generatedAt',
      coversReportWindow: false,
    });
    // customerProfiles is 4.1h old at NOW_MS; with the cadence-derived 1h R2 threshold it is stale.
    expect(byId.get('customerProfiles')?.status).toBe('stale');
    expect(byId.get('customerProfiles')?.artifactMtime).toBe('2026-12-24T00:27:05.000Z');
    expect(byId.get('customerProfiles')?.coverageSource).toBe(
      'customerProfiles.harvest.generatedAt',
    );
    expect(byId.get('fantasy402.live')).toMatchObject({
      status: 'fresh',
      artifactMtime: '2026-12-24T04:33:00.000Z',
      windowFrom: '2026-12-23T23:10:00.000Z',
      windowTo: '2026-12-24T04:31:00.000Z',
    });
    expect(byId.get('fantasy402.live')?.detail).toContain(
      'live:/cloud/api/Manager/getBetTicker@2026-12-24T04:32:58.000Z',
    );
    expect(byId.get('wagersByState')).toMatchObject({
      status: 'fresh',
      artifactMtime: '2026-12-24T04:02:00.000Z',
      windowFrom: '2026-12-17T04:00:00.000Z',
      windowTo: '2026-12-24T04:00:30.000Z',
    });

    expect(report.status).toBe('stale');
    expect(report.staleFeeds).toContain('gsLive.bets');
    expect(report.staleFeeds).toContain('gsBuilder.bets');
    expect(report.staleFeeds).toContain('customerPatterns');
    expect(report.sourceWindowShortfalls).toContain('gsBuilder.bets');
    expect(report.sourceWindowShortfalls).toContain('customerPatterns');
    expect(report.warnings.join('\n')).toContain('gsLive bets: stale');
    expect(report.warnings.join('\n')).toContain('gsBuilder / PPM bets: stale');
    expect(report.scoring.status).toBe('suppressed');
  });

  test('declares threshold config with rationale and cadence-derived formula', () => {
    expect(FEED_THRESHOLDS.customerProfiles).toMatchObject({
      upstreamCadenceSec: 600,
      missedRefreshesBeforeStale: 6,
      staleThresholdHours: 1,
    });
    expect(FEED_THRESHOLDS.wagersByState.staleThresholdHours).toBe(1);
    expect(FEED_THRESHOLDS.customerProfiles.rationale).toContain('Same 10-min R2 cycle');
    expect(FEED_THRESHOLDS.gslive.upstreamCadenceSec).toBeNull();
    for (const config of Object.values(FEED_THRESHOLDS)) {
      expect(config.rationale.length).toBeGreaterThan(0);
      if (config.upstreamCadenceSec === null) continue;
      expect(
        deriveStaleThresholdHours(config.upstreamCadenceSec, config.missedRefreshesBeforeStale),
      ).toBe(config.staleThresholdHours);
    }
    const resolved = resolveFeedThresholds({ CUSTOMER_AUDIT_REFRESH_MS: '300000' });
    expect(resolved.customerProfiles).toMatchObject({
      upstreamCadenceSec: 300,
      missedRefreshesBeforeStale: 6,
      staleThresholdHours: 0.5,
      rationale: FEED_THRESHOLDS.customerProfiles.rationale,
    });
    expect(resolved.fantasy402).toEqual(FEED_THRESHOLDS.fantasy402);

    // A tiny override clamps to the assertion floor instead of rounding to 0.
    const floored = resolveFeedThresholds({ CUSTOMER_AUDIT_REFRESH_MS: '1' });
    expect(floored.customerProfiles.staleThresholdHours).toBe(MIN_STALE_THRESHOLD_HOURS);
    expect(floored.customerPatterns.staleThresholdHours).toBe(MIN_STALE_THRESHOLD_HOURS);
    expect(floored.wagersByState.staleThresholdHours).toBe(MIN_STALE_THRESHOLD_HOURS);
    expect(
      deriveStaleThresholdHours(
        floored.customerProfiles.upstreamCadenceSec ?? 0,
        floored.customerProfiles.missedRefreshesBeforeStale,
      ),
    ).toBe(MIN_STALE_THRESHOLD_HOURS);
  });

  test('customerProfiles older than 1h fails closed as stale', () => {
    const nowMs = Date.parse('2026-12-24T04:36:00.000Z');
    const report = buildSourceCoverage({
      nowMs,
      env: {},
      gsLive: {
        logTimes: ['2026-12-24T04:30:00.000Z'],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      gsBuilder: { betTimes: ['2026-12-24T04:30:00.000Z'] },
      customerPatterns: { generatedAt: '2026-12-24T04:30:00.000Z', windowDays: 30 },
      customerProfiles: { generatedAt: '2026-12-24T02:36:00.000Z' },
      fantasy402: { asOf: '2026-12-24T04:30:00.000Z' },
      wagersByState: { capturedAt: '2026-12-24T04:30:00.000Z' },
      auditRows: [],
      harvestRows: [],
    });
    const profiles = report.feedMap.customerProfiles;
    expect(profiles?.status).toBe('stale');
    expect(profiles?.ageHours).toBe(2);
    expect(profiles?.staleThresholdHours).toBe(1);
    expect(report.staleFeeds).toContain('customerProfiles');
  });

  test('derives R2 stale thresholds from CUSTOMER_AUDIT_REFRESH_MS and flips feeds at the boundary', () => {
    const base = {
      nowMs: NOW_MS,
      gsLive: {
        logTimes: ['2026-12-24T04:30:00.000Z'],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      gsBuilder: { betTimes: ['2026-12-24T04:30:00.000Z'] },
      customerPatterns: { generatedAt: '2026-12-24T04:00:00.000Z', windowDays: 30 },
      customerProfiles: { generatedAt: '2026-12-24T04:00:00.000Z' },
      fantasy402: { asOf: '2026-12-24T04:30:00.000Z' },
      wagersByState: { capturedAt: '2026-12-24T04:00:30.000Z' },
      auditRows: [],
      harvestRows: [],
    };
    const defaults = buildSourceCoverage({ ...base, env: {} });
    const defaultById = new Map(defaults.feeds.map((f) => [f.id, f]));
    expect(defaultById.get('customerPatterns')?.staleThresholdHours).toBe(1);
    expect(defaultById.get('customerProfiles')?.staleThresholdHours).toBe(1);
    expect(defaultById.get('wagersByState')?.staleThresholdHours).toBe(1);
    expect(defaultById.get('customerProfiles')?.status).toBe('fresh');
    expect(defaultById.get('wagersByState')?.status).toBe('fresh');
    expect(defaults.status).toBe('fresh');

    // 3 minutes × 6 missed refreshes = 18 minutes (0.3h); 36-minute-old caches are stale.
    const faster = buildSourceCoverage({
      ...base,
      env: { CUSTOMER_AUDIT_REFRESH_MS: '180000' },
    });
    const fastById = new Map(faster.feeds.map((f) => [f.id, f]));
    expect(fastById.get('customerPatterns')?.staleThresholdHours).toBeCloseTo(0.3);
    expect(fastById.get('customerProfiles')?.staleThresholdHours).toBeCloseTo(0.3);
    expect(fastById.get('wagersByState')?.staleThresholdHours).toBeCloseTo(0.3);
    expect(fastById.get('customerProfiles')?.status).toBe('stale');
    expect(fastById.get('wagersByState')?.status).toBe('stale');
    expect(faster.status).toBe('stale');
    expect(fastById.get('gsLive.bets')?.staleThresholdHours).toBe(6);
    expect(fastById.get('fantasy402.live')?.staleThresholdHours).toBe(1);
  });

  test('zero price snapshots / event logs reports CLV as unavailable and flags missing streams', () => {
    const report = buildSourceCoverage({
      nowMs: NOW_MS,
      gsLive: {
        logTimes: ['2026-12-22T01:58:30.000Z'],
        priceSnapshots: 0,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      gsBuilder: { betTimes: ['2026-12-20T21:04:57.000Z'] },
      customerPatterns: { generatedAt: '2026-12-15T22:15:18.796Z', windowDays: 30 },
      customerProfiles: { generatedAt: '2026-12-24T00:27:02.227Z' },
      fantasy402: { asOf: '2026-12-24T04:32:58.000Z' },
      wagersByState: { capturedAt: '2026-12-24T04:00:30.000Z' },
      auditRows: [],
      harvestRows: [],
    });

    expect(report.clv).toMatchObject({
      status: 'missing',
      available: false,
      priceSnapshots: 0,
      eventLogs: 0,
    });
    expect(report.clv.message).toContain('no price snapshots / event logs');
    expect(report.capabilities.clv).toMatchObject({
      available: false,
      reason: 'no price snapshots / event logs',
      priceSnapshots: 0,
      eventLogs: 0,
      matchedLegs: null,
    });
    expect(report.capabilities.streams).toMatchObject({
      priceSnapshots: { present: false, rowCount: 0 },
      eventLogs: { present: false, rowCount: 0 },
      betLogs: { present: false, rowCount: 0 },
      activityLogs: { present: false, rowCount: 0 },
      systemPlayers: { present: false, rowCount: 0 },
      collectorBundle: { present: false, rowCount: 0 },
    });
    expect(report.missingStreams).toMatchObject({
      priceSnapshots: 0,
      eventLogs: 0,
      betLogs: 0,
      activityLogs: 0,
      systemPlayers: 0,
      collectorBundle: 0,
    });
    expect(report.missingStreams.missing).toContain('priceSnapshots');
    expect(report.missingStreams.missing).toContain('eventLogs');
    expect(report.missingStreams.missing).toContain('betLogs');
    expect(report.missingStreams.missing).toContain('activityLogs');
    expect(report.missingStreams.missing).toContain('systemPlayers');
    expect(report.missingStreams.missing).toContain('collectorBundle');
    for (const id of [
      'stream.priceSnapshots',
      'stream.eventLogs',
      'stream.betLogs',
      'stream.activityLogs',
      'stream.systemPlayers',
      'stream.collectorBundle',
    ]) {
      expect(report.feeds.find((f) => f.id === id)?.status).toBe('missing');
    }
    const warning = report.warnings.join('\n');
    expect(warning).toContain('CLV unavailable: no price snapshots / event logs');
    expect(warning).toContain('Missing gsLive streams');
  });

  test('sparse profile fill is reported; zero lifetime fields are unmeasured placeholders', () => {
    const harvest = [
      fullHarvest({
        customerId: 'A',
        lifetimeNetUsd: 100,
        measuredClvBps: 250,
        sharpScore: 55,
      }),
      ...Array.from({ length: 10 }, (_, index) => fullHarvest({ customerId: 'Z' + (index + 1) })),
    ];
    const auditRows = [
      { customerId: 'A', inGsLive: true, inGsBuilder: false, inF402Live: false },
      { customerId: 'C', inGsLive: true, inGsBuilder: false, inF402Live: false },
      { customerId: 'D', inGsLive: false, inGsBuilder: true, inF402Live: false },
      { customerId: 'E', inGsLive: true, inGsBuilder: true, inF402Live: false },
      { customerId: 'F', inGsLive: false, inGsBuilder: false, inF402Live: true },
      { customerId: 'G', inGsLive: false, inGsBuilder: false, inF402Live: false },
      { customerId: 'H', inGsLive: true, inGsBuilder: false, inF402Live: true },
    ];
    const report = buildSourceCoverage({
      nowMs: NOW_MS,
      gsLive: {
        logTimes: ['2026-12-24T04:30:00.000Z'],
        priceSnapshots: 1,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      gsBuilder: { betTimes: ['2026-12-24T04:30:00.000Z'] },
      customerPatterns: { generatedAt: '2026-12-24T04:30:00.000Z', windowDays: 30 },
      customerProfiles: { generatedAt: '2026-12-24T04:30:00.000Z', rows: harvest },
      fantasy402: { asOf: '2026-12-24T04:30:00.000Z' },
      wagersByState: { capturedAt: '2026-12-24T04:30:00.000Z' },
      auditRows,
      harvestRows: harvest,
    });

    expect(report.profiles).toMatchObject({
      harvestProfiles: 11,
      auditUniverse: 7,
      profilesMatched: 1,
      matchRatePct: 14.3,
      lifetimeNetNonZero: 1,
      lifetimeVolumeNonZero: 0,
      measuredClvBpsNonZero: 1,
      sharpScoreNonZero: 1,
      measuredDelaySecNonZero: 0,
      wagerLimitUsdNonZero: 0,
      lifetimeFieldsAreUnmeasuredPlaceholders: true,
    });
    expect(report.profiles.missingByDomain).toEqual({
      gsLiveOnly: 1,
      gsBuilderOnly: 1,
      both: 1,
      f402Only: 1,
      noDomain: 1,
      f402PlusOther: 1,
    });
    expect(report.warnings.join('\n')).toContain(
      'Profiles sparse: 1/7 audit customers have a harvest profile (14.3%)',
    );
    expect(report.warnings.join('\n')).toContain('lifetimeNet fill 1/11');
    expect(report.warnings.join('\n')).toContain('lifetimeVolume 0/11');
    expect(report.warnings.join('\n')).toContain('unmeasured placeholders, not $0');
    expect(report.scoring.status).toBe('suppressed');
    expect(report.scoring.reasons.join('\n')).toContain('below the 80% threshold');
    expect(report.scoring.reasons.join('\n')).toContain('lifetimeNet fill');
    expect(report.scoring.suppressedRules).toContain('profile_derived_signals');
    expect(report.scoring.suppressedRules).toContain('lifetime_profitability_signals');

    const final = withProfileCoverage(report, auditRows, harvest);
    expect(final.profiles).toEqual(report.profiles);
    expect(final.scoring).toEqual(report.scoring);
    expect(final.warnings.join('\n')).toContain('Profiles sparse');
  });

  test('profileFallback preserves audit-universe fields but uses live harvest fill metrics', () => {
    const previousHarvest = Array.from({ length: 10 }, (_, index) =>
      fullHarvest({ customerId: 'A' + index, lifetimeNetUsd: 100 }),
    );
    const auditRows = [
      { customerId: 'A0', inGsLive: true, inGsBuilder: false, inF402Live: false },
      { customerId: 'A1', inGsLive: true, inGsBuilder: false, inF402Live: false },
      { customerId: 'A2', inGsLive: false, inGsBuilder: true, inF402Live: false },
    ];
    const baseInput = {
      nowMs: NOW_MS,
      gsLive: {
        logTimes: ['2026-12-24T04:30:00.000Z'],
        priceSnapshots: 1,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 0,
      },
      gsBuilder: { betTimes: ['2026-12-24T04:30:00.000Z'] },
      customerPatterns: { generatedAt: '2026-12-24T04:30:00.000Z', windowDays: 30 },
      fantasy402: { asOf: '2026-12-24T04:30:00.000Z' },
      wagersByState: { capturedAt: '2026-12-24T04:30:00.000Z' },
    };
    const previous = buildSourceCoverage({
      ...baseInput,
      customerProfiles: { generatedAt: '2026-12-24T04:30:00.000Z', rows: previousHarvest },
      auditRows,
      harvestRows: previousHarvest,
    });
    const sparseHarvest = [
      fullHarvest({ customerId: 'A0', lifetimeNetUsd: 100 }),
      ...Array.from({ length: 10 }, (_, index) => fullHarvest({ customerId: 'Z' + index })),
    ];
    const live = buildSourceCoverage({
      ...baseInput,
      customerProfiles: { generatedAt: '2026-12-24T04:30:00.000Z', rows: sparseHarvest },
      profileFallback: previous.profiles,
      auditRows: [],
      harvestRows: sparseHarvest,
    });
    expect(live.profiles).toMatchObject({
      harvestProfiles: 11,
      lifetimeNetNonZero: 1,
      auditUniverse: 3,
      profilesMatched: 3,
      matchRatePct: 100,
    });
    expect(live.profiles.missingByDomain).toEqual(previous.profiles.missingByDomain);
    expect(live.scoring.reasons.join('\n')).toContain('lifetimeNet fill 9.1% (1/11)');
    expect(live.scoring.suppressedRules).toContain('lifetime_profitability_signals');
  });

  test('normalizes legacy sourceCoverage reports into the v1 feedMap/capabilities shape', () => {
    const current = buildSourceCoverage({
      nowMs: NOW_MS,
      gsLive: {
        logTimes: ['2026-12-24T04:30:00.000Z'],
        priceSnapshots: 1,
        eventLogs: 0,
        betLogs: 0,
        activityLogs: 0,
        systemPlayers: 0,
        collectorBundles: 1,
      },
      gsBuilder: { betTimes: ['2026-12-24T04:30:00.000Z'] },
      customerPatterns: { generatedAt: '2026-12-24T04:30:00.000Z', windowDays: 30 },
      customerProfiles: { generatedAt: '2026-12-24T04:30:00.000Z' },
      fantasy402: { asOf: '2026-12-24T04:30:00.000Z' },
      wagersByState: { capturedAt: '2026-12-24T04:30:00.000Z' },
      clvMatchedLegs: 12,
    });
    const legacy = { ...current } as Record<string, unknown>;
    delete legacy.schemaVersion;
    delete legacy.feedMap;
    delete legacy.capabilities;
    legacy.feeds = current.feeds.map((feed) => {
      const copy = { ...feed } as Record<string, unknown>;
      delete copy.feedKey;
      delete copy.recordTimeField;
      delete copy.sourceWindow;
      return copy;
    });
    const normalized = normalizeSourceCoverageReport(legacy);
    expect(normalized?.schemaVersion).toBe(1);
    expect(normalized?.feedMap.gslive?.id).toBe('gsLive.bets');
    expect(normalized?.feedMap['gsLive.bets']?.id).toBe('gsLive.bets');
    expect(normalized?.feeds.find((f) => f.id === 'gsLive.bets')?.sourceWindow).toEqual({
      from: '2026-12-24T04:30:00.000Z',
      to: '2026-12-24T04:30:00.000Z',
    });
    expect(normalized?.capabilities.clv).toMatchObject({
      available: true,
      priceSnapshots: 1,
      eventLogs: 0,
    });
    expect(normalized?.capabilities.streams.priceSnapshots).toEqual({
      present: true,
      rowCount: 1,
    });
    expect(normalized?.capabilities.streams.eventLogs).toEqual({
      present: false,
      rowCount: 0,
    });
    expect(normalizeSourceCoverageReport({})).toBeNull();
  });

  test('parseCoverageTimestampMs handles epoch seconds, numeric strings, ISO and Date-only values', () => {
    expect(parseCoverageTimestampMs(1797904710)).toBe(Date.parse('2026-12-22T01:58:30.000Z'));
    expect(parseCoverageTimestampMs('1797904710')).toBe(Date.parse('2026-12-22T01:58:30.000Z'));
    expect(parseCoverageTimestampMs('2026-12-22T01:58:30.000Z')).toBe(
      Date.parse('2026-12-22T01:58:30.000Z'),
    );
    expect(parseCoverageTimestampMs('2026-12-22 01:58:30')).toBe(
      Date.parse('2026-12-22T01:58:30.000Z'),
    );
    expect(parseCoverageTimestampMs('')).toBeNull();
    expect(parseCoverageTimestampMs(null)).toBeNull();
  });
});
