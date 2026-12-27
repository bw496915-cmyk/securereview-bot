import { describe, expect, test } from 'bun:test';

import { buildBetlogMetaReport } from './betlog-meta.ts';
import { buildDataCompletenessAudit } from './data-completeness.ts';
import { buildDashboardHtml } from './html.ts';
import type { LoadedInput } from './load.ts';
import type { MicrostructureReport } from './microstructure.ts';
import type { PpmPlayerScoreRow, PpmReport } from './ppm.ts';
import type { NormalizedTicket, PlayerScore } from './types.ts';

function statusById(report: ReturnType<typeof buildDataCompletenessAudit>, id: string): string {
  return report.checks.find((c) => c.id === id)?.status ?? 'missing';
}

describe('buildDataCompletenessAudit', () => {
  test('scores healthy bundle-enriched run high with bundle_enriched trader coverage', () => {
    const report = buildDataCompletenessAudit({
      nowIso: '2026-12-24T08:00:00.000Z',
      runSummary: {
        inputFiles: { bundles: ['gslive-audit-bundle-2026-12-24.json'] },
        tickets: 1000,
        clvSnapshots: 500,
        clvMatchedLegs: 600,
        clvCoverageRate: 0.6,
        reconciliationGatePassed: true,
        droppedBetRows: 0,
        settlementLegs: 1000,
        settlementCovered: 980,
        settlementCoverageRate: 0.98,
        settlementMismatches: 0,
        registryObservedMarkets: 20,
        registryUnsupportedObservedMarkets: 0,
        ppmLegs: 500,
        gsLiveAndGsBuilderFlaggedOverlap: 2,
        crossDomainUniqueFlaggedPlayers: 12,
        domains: {
          gslive: {
            tickets: 1000,
            legs: 1100,
            scoredPlayers: 100,
            playerAlerts: 5,
            deterministicIssues: 1,
          },
          gsbuilder: {
            tickets: 250,
            legs: 500,
            players: 50,
            overlapPlayers: 20,
            gsliveFlaggedOverlap: 2,
            sharpCandidates: 6,
            issues: 2,
          },
          fantasy402: {
            wagers: 50,
            legs: 80,
            customers: 20,
            flaggedCustomers: 3,
            flagsCount: 4,
            bridgeJobsOk: 6,
            bridgeJobsTotal: 6,
          },
        },
      },
      ppmSummary: { enriched50ColLegs: 480, uncorrelatedOddsLegs: 10 },
      betlogSummary: {
        bundlesLoaded: 1,
        betLogTicketsLoaded: 12,
        eventLogTicketsLoaded: 10,
        activityLogRowsLoaded: 20,
        systemPlayersLoaded: 5,
      },
      customerAuditSummary: { customerPatternsStale: false, customerPatternsAgeDays: 0.2 },
    });

    expect(report.generatedAt).toBe('2026-12-24T08:00:00.000Z');
    expect(statusById(report, 'platform_rollup_legs')).toBe('ok');
    expect(statusById(report, 'flagged_overlap_dedup')).toBe('ok');
    expect(statusById(report, 'gslive_deep_collector')).toBe('ok');
    expect(statusById(report, 'clv_coverage')).toBe('ok');
    expect(statusById(report, 'reconciliation_gate')).toBe('ok');
    expect(statusById(report, 'settlement_oracle_coverage')).toBe('ok');
    expect(statusById(report, 'ppm_enrichment')).toBe('ok');
    expect(statusById(report, 'fantasy402_upstream_feeds')).toBe('warn'); // open-only settled W/L
    expect(report.counts.critical).toBe(0);
    expect(report.counts.ok).toBe(7);
    expect(report.counts.warn).toBe(1);
    expect(report.counts.info).toBe(1);
    expect(report.scorePct).toBe(93);
    expect(report.traderActionsCoverage.mode).toBe('bundle_enriched');
    expect(report.traderActionsCoverage.missingFeeds).toEqual([]);
  });

  test('flags degraded standalone run matching live audit gaps', () => {
    const report = buildDataCompletenessAudit({
      runSummary: {
        inputFiles: { bundles: [] },
        tickets: 45393,
        clvSnapshots: 0,
        clvMatchedLegs: 0,
        clvCoverageRate: 0,
        reconciliationGatePassed: false,
        reconciliationGateReason: 'reconciliation mismatches: 46',
        reportReconciliation: { mismatches: 21 },
        summaryReconciliationMismatches: 25,
        droppedBetRows: 0,
        settlementLegs: 48968,
        settlementCovered: 46335,
        settlementCoverageRate: 0.9462,
        settlementMismatches: 0,
        registryObservedMarkets: 83,
        registryUnsupportedObservedMarkets: 49,
        ppmLegs: 49838,
        domains: {
          gslive: {
            tickets: 45393,
            scoredPlayers: 3144,
            playerAlerts: 10,
            deterministicIssues: 323,
          },
          gsbuilder: {
            tickets: 22256,
            legs: 49838,
            players: 2303,
            overlapPlayers: 1402,
            sharpCandidates: 77,
            issues: 466,
          },
          fantasy402: {
            wagers: 339,
            customers: 154,
            flaggedCustomers: 19,
            flagsCount: 33,
            bridgeJobsOk: 5,
            bridgeJobsTotal: 6,
          },
        },
      },
      ppmSummary: { enriched50ColLegs: 5985, uncorrelatedOddsLegs: 3952 },
      betlogSummary: {
        bundlesLoaded: 0,
        betLogTicketsLoaded: 0,
        eventLogTicketsLoaded: 0,
        activityLogRowsLoaded: 0,
        systemPlayersLoaded: 0,
      },
      crossDomainSummary: {
        bridge: { jobsOk: 5, jobsTotal: 6, failingJobs: 'wagers-by-state' },
        pending: {
          sportsText: 'unknown: $11,347 (105)',
          topAgentsText: 'unassigned: $24,952 (191)',
        },
      },
      customerAuditSummary: {
        customerPatternsStale: true,
        customerPatternsAgeDays: 8.27,
        customerPatternsPnlInconsistentRows: 44,
        customerPatternsPnlCheckedRows: 50,
      },
    });

    expect(statusById(report, 'platform_rollup_legs')).toBe('warn');
    expect(statusById(report, 'flagged_overlap_dedup')).toBe('warn');
    expect(statusById(report, 'gslive_deep_collector')).toBe('warn');
    expect(statusById(report, 'clv_coverage')).toBe('critical');
    expect(statusById(report, 'reconciliation_gate')).toBe('critical');
    expect(statusById(report, 'settlement_oracle_coverage')).toBe('warn');
    expect(statusById(report, 'ppm_enrichment')).toBe('warn');
    expect(statusById(report, 'fantasy402_upstream_feeds')).toBe('critical');
    expect(report.counts.critical).toBe(3);
    expect(report.counts.warn).toBe(5);
    expect(report.counts.info).toBe(1);
    expect(report.scorePct).toBe(37);
    expect(report.traderActionsCoverage.mode).toBe('standalone_metadata_only');
    expect(report.traderActionsCoverage.missingFeeds).toEqual([
      'betLogs',
      'eventLogs',
      'activityLog',
      'systemPlayers',
      'clvSnapshots',
    ]);
  });

  test('handles empty/null input safely', () => {
    const empty = buildDataCompletenessAudit();
    expect(empty.counts.total).toBe(9);
    expect(empty.scorePct).toBeGreaterThanOrEqual(0);
    expect(empty.scorePct).toBeLessThanOrEqual(100);
    expect(empty.traderActionsCoverage.mode).toBe('standalone_metadata_only');
    expect(statusById(empty, 'metadata_dictionary_health')).toBe('info');
  });

  test('Check #9 tracks metadata coverage, dictionary conflicts, Check #6 scoreVerifiable rate, and session denials', () => {
    const okReport = buildDataCompletenessAudit({
      runSummary: {
        settlementLegs: 1000,
        settlementCovered: 490,
        settlementCoverageRate: 0.49,
        settlementDirectSettledLegs: 500,
        settlementScoreVerifiableLegs: 500,
        settlementScoreVerifiableCoverageRate: 0.98,
        settlementMismatches: 0,
        registryObservedMarkets: 10,
        registryUnsupportedObservedMarkets: 0,
        rbacBlockedReports: { usersEv: 'Not permitted' },
      },
      metadataCoverage: {
        loaded: true,
        sourceFile: 'mt-meta.json',
        sportsCount: 14,
        syntheticSportsCount: 8,
        leaguesCount: 500,
        countriesCount: 383,
        leagueDeclarationsCount: 42,
        marketTemplatesCount: 2913,
        statIdsCount: 202,
        marketCategoriesCount: 8,
        leagueMarketOverridesCount: 10,
        sportMarketOverridesCount: 5,
        sportPeriodsCount: 10,
        permittedReports: ['users', 'summary'],
        deniedReports: ['users-ev', 'events-ev'],
      },
      dictionarySummary: {
        totalRows: 100,
        canonical: 90,
        domainSpecific: 10,
        conflict: 0,
        misdefined: 0,
        missing: 0,
        unsupported: 0,
      },
    });
    expect(statusById(okReport, 'settlement_oracle_coverage')).toBe('ok');
    expect(statusById(okReport, 'metadata_dictionary_health')).toBe('ok');
    expect(okReport.checks.find((c) => c.id === 'settlement_oracle_coverage')?.observed).toContain(
      'scoreVerifiable=490/500 (98.0%)',
    );
    expect(okReport.rbacMatrix.observedDeniedOnSession).toEqual([
      'events-ev',
      'users-ev',
      'usersEv',
    ]);

    const missingMeta = buildDataCompletenessAudit({
      metadataCoverage: { loaded: false },
    });
    expect(statusById(missingMeta, 'metadata_dictionary_health')).toBe('warn');

    const dictConflict = buildDataCompletenessAudit({
      metadataCoverage: { loaded: true, marketTemplatesCount: 10 },
      dictionarySummary: { totalRows: 50, canonical: 45, conflict: 2, misdefined: 3 },
    });
    expect(statusById(dictConflict, 'metadata_dictionary_health')).toBe('warn');
    expect(
      dictConflict.checks.find((c) => c.id === 'metadata_dictionary_health')?.observed,
    ).toContain('misdefined=3, conflict=2');
  });
});

describe('trader-actions accuracy and dashboard rendering', () => {
  test('formats negative PPM EV cleanly, inherits gsLive delay/collar, and avoids redundant PLAYER_* assignment text', () => {
    const tickets: NormalizedTicket[] = [
      {
        ticketId: 'T1',
        playerId: 'DUAL_NEG_EV',
        userId: 'U1',
        agent: 'AG1',
        profile: 'PLAYER_DUAL_NEG_EV',
        type: '0',
        isFree: false,
        hasTeaser: false,
        hasIfBet: false,
        bet: 100,
        risk: 100,
        toWin: 100,
        groupResult: 1200,
        odds: 2,
        finalOdds: 2,
        state: '2',
        legCount: 1,
        settlement: 'win',
        logTime: 1797138000,
        calcTime: 1797138500,
        legs: [
          {
            betId: 'B1',
            eventId: 'E1',
            sportGroup: 'NBA',
            sportName: 'Basketball',
            leagueName: 'NBA',
            marketId: '1',
            marketKind: 'moneyline',
            marketName: 'ML',
            period: 'm',
            periodGroup: 'game',
            selection: '1',
            line: null,
            odds: 2,
            openingOdds: 2,
            isWin: '1',
            state: '2',
            live: true,
            delay: 9,
            accept: '1',
            acceptLatencySeconds: 9.2,
            gradeLatencySeconds: 1,
            wagerLimit: 350,
            feedSource: 'omega',
            supplementalConfirmationState: '',
            hasCorrelatedLegGroup: false,
            isMarketSet: false,
            ipAddress: '1.2.3.4',
            logTime: 1797138000,
            eventStartTime: 1797138000,
            calcTime: 1797138500,
          } as unknown as NormalizedTicket['legs'][number],
        ],
      } as unknown as NormalizedTicket,
      {
        ticketId: 'T2',
        playerId: 'PPM_ONLY_CUSTOM',
        userId: 'U2',
        agent: 'AG2',
        profile: 'PLAYER_PPM_ONLY_CUSTOM',
        type: '0',
        isFree: false,
        hasTeaser: false,
        hasIfBet: false,
        bet: 50,
        risk: 50,
        toWin: 50,
        groupResult: -40,
        odds: 2,
        finalOdds: 2,
        state: '2',
        legCount: 1,
        settlement: 'loss',
        logTime: 1797138000,
        calcTime: 1797138500,
        legs: [
          {
            betId: 'B2',
            eventId: 'E2',
            sportGroup: 'NFL',
            sportName: 'Football',
            leagueName: 'NFL',
            marketId: '2',
            marketKind: 'spread',
            marketName: 'Spread',
            period: 'm',
            periodGroup: 'game',
            selection: '1',
            line: -3,
            odds: 2,
            openingOdds: 2,
            isWin: '0',
            state: '2',
            live: true,
            delay: 7,
            accept: '1',
            acceptLatencySeconds: 7.5,
            gradeLatencySeconds: 1,
            wagerLimit: 225,
            feedSource: 'omega',
            supplementalConfirmationState: '',
            hasCorrelatedLegGroup: false,
            isMarketSet: false,
            ipAddress: '5.6.7.8',
            logTime: 1797138000,
            eventStartTime: 1797138000,
            calcTime: 1797138500,
          } as unknown as NormalizedTicket['legs'][number],
        ],
      } as unknown as NormalizedTicket,
    ];

    const playerScores = [
      {
        playerId: 'DUAL_NEG_EV',
        userId: 'U1',
        agent: 'AG1',
        severity: 'high',
        tickets: 10,
        wins: 8,
        losses: 2,
        risk: 1000,
        profit: 1200,
        roi: 1.2,
        winZ: 3.1,
        profitZ: 3.2,
        winQ: 0.01,
        profitQ: 0.01,
        flags: '',
      },
      {
        playerId: 'PPM_ONLY_CUSTOM',
        userId: 'U2',
        agent: 'AG2',
        severity: 'none',
        tickets: 1,
        wins: 0,
        losses: 1,
        risk: 50,
        profit: -40,
        roi: -0.8,
        winZ: 0,
        profitZ: 0,
        winQ: 1,
        profitQ: 1,
        flags: '',
      },
    ] as unknown as PlayerScore[];

    const ppmSharpRows: PpmPlayerScoreRow[] = [
      {
        playerId: 'DUAL_NEG_EV',
        agent: 'AG1',
        severity: 'medium',
        primaryProfile: 'PLAYER_DUAL_NEG_EV',
        profileSwitched: false,
        legs: 15,
        positiveEvLegs: 4,
        evSum: -120.4,
        profit: 900,
        avgStake: 60,
        maxDelaySec: 9,
        gsliveProfit: 1200,
        combinedProfit: 2100,
        topMarketId: '2630',
        topMarket: 'TD',
        sameAgentPeers: '',
      } as unknown as PpmPlayerScoreRow,
      {
        playerId: 'PPM_ONLY_CUSTOM',
        agent: 'AG2',
        severity: 'high',
        primaryProfile: 'PLAYER_PPM_ONLY_CUSTOM',
        profileSwitched: false,
        legs: 20,
        positiveEvLegs: 6,
        evSum: 80,
        profit: 1500,
        avgStake: 40,
        maxDelaySec: 0,
        gsliveProfit: -40,
        combinedProfit: 1460,
        topMarketId: '88',
        topMarket: 'REC YDS',
        sameAgentPeers: '',
      } as unknown as PpmPlayerScoreRow,
    ];

    const loaded = {
      rawBets: [],
      duplicateLegsSkipped: 0,
      droppedBetRows: 0,
      eventMap: new Map(),
      metadata: {},
      usersReport: [],
      summaryReport: [],
      priceSnapshots: [],
      betLogs: {},
      eventLogs: {},
      activityLog: [],
      systemPlayers: [],
      openBets: [],
      bettorReport: [],
      usersEvReport: [],
      eventsEvReport: [],
      summaryEvReport: [],
      reportErrors: {},
      source: null,
      files: {
        bets: ['bets.json'],
        events: 'events.json',
        metadata: 'mt-meta.json',
        bundles: [],
        users: 'none',
        summary: 'none',
        priceSnapshots: 'none',
        betLogs: 'none',
        eventLogs: 'none',
        activityLog: 'none',
        systemPlayers: 'none',
      },
      betFileStats: [],
    } as unknown as LoadedInput;

    const micro = {
      players: [
        {
          playerId: 'DUAL_NEG_EV',
          lastOfferedLimit: 350,
          avgOfferedLimit: 350,
          maxLimitShare: 0.5,
        },
        {
          playerId: 'PPM_ONLY_CUSTOM',
          lastOfferedLimit: 225,
          avgOfferedLimit: 225,
          maxLimitShare: 0.4,
        },
      ],
    } as unknown as MicrostructureReport;

    const ppmReport = {
      summary: { legs: 35, tickets: 20, players: 2, sharpCandidates: 2, issues: 0 },
      players: ppmSharpRows,
      sharpPlayers: ppmSharpRows,
      coBetLinks: [],
    } as unknown as PpmReport;

    const betlogReport = buildBetlogMetaReport(
      tickets,
      playerScores,
      loaded,
      undefined,
      ppmReport,
      micro,
    );
    const dual = betlogReport.traderActions.find((a) => a.targetId === 'DUAL_NEG_EV')!;
    const ppmOnly = betlogReport.traderActions.find((a) => a.targetId === 'PPM_ONLY_CUSTOM')!;

    expect(dual.recommendedActionSpec).not.toContain('+EV $-');
    expect(dual.recommendedActionSpec).toContain('4 +EV legs, net EV -$120');

    expect(ppmOnly.currentCollar).toBe(225);
    expect(ppmOnly.currentDelaySec).toBe(7);
    expect(ppmOnly.maxLimitShare).toBe(0.4);
    expect(ppmOnly.recommendedActionSpec).toContain(
      'Tighten PLAYER_PPM_ONLY_CUSTOM override on PPM',
    );
    expect(ppmOnly.recommendedActionSpec).not.toContain('Assign PLAYER_PPM_ONLY_CUSTOM');

    const html = buildDashboardHtml({
      summary: {
        generatedAt: '2026-12-24T00:00:00.000Z',
        dataDir: 'data',
        outDir: 'out',
        inputFiles: { bets: [], events: '', metadata: '', bundles: [], users: '', summary: '' },
        rawLegs: 2,
        duplicateLegsSkipped: 0,
        tickets: 2,
        freeTickets: 0,
        settledTickets: 2,
        scoredTickets: 2,
        scoredPlayers: 2,
        playerEvidenceRows: 0,
        forensicRows: 0,
        oddsBucketRows: 0,
        accountLinkageRows: 0,
        reconciliationDiagnosticRows: 0,
        statisticsRows: 0,
        summaryReconciliationSegments: 0,
        summaryReconciliationMismatches: 0,
        summaryReconciliationProfitDiff: 0,
        summaryReconciliationLegDiff: 0,
        patternRows: 0,
        patternCatalogRows: 0,
        replayCutoffs: 0,
        replayAlertInstances: 0,
        replayObservableAlertInstances: 0,
        replaySnapshotRows: 0,
        predictionRows: 0,
        predictionBacktestInstances: 0,
        predictionBacktestAuc: 0,
        snapshotPredictionRows: 0,
        snapshotPredictionBacktestInstances: 0,
        snapshotPredictionBacktestAuc: 0,
        dossierCount: 1,
        agentCount: 2,
        deterministicIssues: 0,
        playerAlerts: 1,
        pricingExceptions: 0,
        analysisFrom: '2026-12-23T00:00:00.000Z',
        analysisTo: '2026-12-24T00:00:00.000Z',
        reportReconciliation: null,
        reconciliationGatePassed: false,
        settlementLegs: 2,
        settlementCovered: 2,
        settlementMismatches: 0,
        settlementCoverageRate: 1,
        clvSnapshots: 0,
        clvMatchedLegs: 0,
        clvCoverageRate: 0,
        clvAverage: 0,
        priceMovementRows: 0,
        registryTemplates: 0,
        registryObservedMarkets: 0,
        registrySupportedObservedMarkets: 0,
        registryUnsupportedObservedMarkets: 0,
        domains: {
          gslive: {
            id: 'gslive',
            label: 'gsLive',
            managerToolsOrigin: 'https://plive.sportswidgets.pro',
            tickets: 2,
            legs: 2,
            settledTickets: 2,
            scoredTickets: 2,
            scoredPlayers: 2,
            playerAlerts: 1,
            dossierCount: 1,
            deterministicIssues: 0,
            pricingExceptions: 0,
            linkageClusters: 0,
            settlementCoverageRate: 1,
            settlementMismatches: 0,
          },
          gsbuilder: {
            id: 'gsbuilder',
            label: 'gsBuilder',
            managerToolsOrigin: 'https://ppm.sportswidgets.pro',
            legs: 35,
            tickets: 20,
            players: 2,
            overlapPlayers: 2,
            gsliveFlaggedOverlap: 1,
            positiveEvLegs: 10,
            sharpCandidates: 2,
            coBetLinks: 0,
            dedicatedIpLinks: 0,
            issues: 0,
          },
          fantasy402: {
            id: 'fantasy402',
            label: 'Fantasy402',
            managerToolsOrigin: 'https://fantasy402.com',
            wagers: 10,
            legs: 14,
            countedWagers: 10,
            openRisk: 0,
            customers: 5,
            agents: 0,
            flaggedCustomers: 1,
            flagsCount: 1,
            crossWriterWagers: 0,
            overlapGsLive: 0,
            overlapGsBuilder: 0,
            overlapPlayers: 0,
            crossDomainFlaggedPlayers: 0,
            pendingRisk: 0,
            pendingWagers: 0,
            bridgeJobsOk: 0,
            bridgeJobsTotal: 0,
            gatesPass: 0,
            gatesFail: 0,
            r2Fresh: 0,
            r2Total: 0,
            siblingLinkCustomers: 0,
          },
        },
        issueCounts: {},
      },
      issues: [],
      playerScores,
      marketScores: [],
      playerEvidence: [],
      agentSummary: [],
      reconciliation: null,
      reconciliationDiagnostics: [],
      playerForensics: [],
      oddsBuckets: [],
      accountLinkage: [],
      betlogMetaReport: betlogReport,
    });

    expect(html).toContain('id="data-completeness"');
    expect(html).toContain('id="tbl-data-completeness"');
    expect(html).toContain('>mixed</span>');
    expect(html).toContain('— (1.40/wgr)');
    expect(html).toContain('data-trader-coverage="standalone"');
  });

  test('Check #7 surfaces gsBuilder JSON bundle telemetry and downgrades ok to warn on reportErrors', () => {
    const clean = buildDataCompletenessAudit({
      runSummary: {
        ppmLegs: 100,
        ppmSourceMode: 'json',
        ppmBundlesLoaded: 2,
        ppmBetLogTicketsLoaded: 12,
        ppmEventLogTicketsLoaded: 5,
      },
      ppmSummary: {
        enriched50ColLegs: 95,
        uncorrelatedOddsLegs: 4,
        sourceMode: 'json',
        bundlesLoaded: 2,
        betLogTicketsLoaded: 12,
        eventLogTicketsLoaded: 5,
      },
    });
    const cleanCheck = clean.checks.find((c) => c.id === 'ppm_enrichment')!;
    expect(cleanCheck.status).toBe('ok');
    expect(cleanCheck.observed).toContain('mode=json');
    expect(cleanCheck.observed).toContain('bundles=2');
    expect(cleanCheck.observed).toContain('betLogs=12');
    expect(cleanCheck.observed).toContain('eventLogs=5');

    const degraded = buildDataCompletenessAudit({
      runSummary: { ppmLegs: 100 },
      ppmSummary: {
        enriched50ColLegs: 95,
        sourceMode: 'json',
        bundlesLoaded: 1,
        reportErrors: { vigsReport: 'HTTP 503', 'betLog:B1': 'HTTP 404' },
      },
    });
    const degradedCheck = degraded.checks.find((c) => c.id === 'ppm_enrichment')!;
    expect(degradedCheck.status).toBe('warn');
    expect(degradedCheck.observed).toContain('errors=2');
    expect(degradedCheck.impact).toContain('vigsReport');
    expect(degradedCheck.remediation).toContain('betLog:B1');
  });
});
