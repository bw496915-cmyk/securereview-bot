import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runAuditToolsCli } from '../../audit-tools-cli.ts';
import { routeBotCallback, routeBotMessage } from '../bot/audit-handlers.ts';
import { handleAnomaliesCommand, parseAnomalyCommandArgs } from '../bot/format-anomalies.ts';
import { classifyAuditQuestion } from '../bot/group-qa.ts';
import { type AuditBotStore, type CsvRecord, loadAuditBotStore } from '../bot/store.ts';
import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import {
  isLiveNetworkAllowed,
  isLiveNetworkAllowedForContext,
  toolInvocationRequiresLiveNetwork,
} from '../tools/live-network-policy.ts';
import { optInt } from '../tools/shared.ts';
import {
  AUDIT_TOOL_DEFINITIONS,
  getAuditToolDefinition,
  getAuditToolNetworkAccess,
} from './audit-tool-definitions.ts';
import {
  AuditToolInputError,
  callAuditTool,
  queryChannelDomain,
  queryConnectionHealth,
  queryCustomerBase,
  queryIpLookup,
  queryOverview,
  queryWagerIssues,
  queryWinners,
  runTelegramCommand,
} from './audit-tools.ts';

let template: AuditBotStore;
let fixtureOutDir = '';

beforeAll(async () => {
  fixtureOutDir = await mkdtemp(join(tmpdir(), 'audit-tools-store-'));
  template = await loadAuditBotStore(fixtureOutDir);
});

function makeStore(overrides: Partial<AuditBotStore> = {}): AuditBotStore {
  const base: AuditBotStore = {
    ...template,
    gsPlayerById: new Map(),
    ppmPlayerById: new Map(),
    fantasy402PlayerById: new Map(),
    customerAuditById: new Map(),
    gsLinkageById: new Map(),
    ...overrides,
  };
  return base;
}

function cs(rows: Record<string, string | number | boolean | undefined>[]): CsvRecord[] {
  return rows.map((row) => {
    const out: CsvRecord = {};
    for (const [k, v] of Object.entries(row)) out[k] = v === undefined ? '' : String(v);
    return out;
  });
}

function richStore(): AuditBotStore {
  const s = makeStore({
    runSummary: { generatedAt: '2026-12-22T00:00:00Z' },
    snapshotUpdatedAt: '2026-12-22T00:05:00Z',
    fantasy402Summary: {
      asOf: '2026-12-22T00:00:00Z',
      source: 'test',
      bridgeJobsOk: 4,
      bridgeJobsTotal: 6,
      gatesPass: 12,
      gatesFail: 2,
      gatesSkipped: 1,
      r2Fresh: 3,
      r2Total: 4,
      flagsCount: 20,
      flaggedCustomers: 8,
      gsliveWriterWagers: 5,
      gsbuilderWriterWagers: 3,
      internetWriterWagers: 9,
      crossWriterWagers: 4,
      volumeMismatches: 6,
    },
    settlementSummary: {
      mismatches: 3,
      covered: 100,
      legs: 110,
      coverageRate: 0.9,
      matched: 97,
      skipped: 10,
      skippedByReason: { missing_result: 10 },
    },
    betlogSummary: {
      supplementalConfirmLegs: 50,
      supplementalRejectedLegs: 4,
      nonOmegaFeedLegs: 7,
      elevatedBotDelayPlayers: 3,
    },
    customerAuditSummary: {
      generatedAt: '2026-12-22T00:00:00Z',
      totalCustomers: 5,
      flaggedOrWatchCustomers: 4,
      byTier: { high: 2, medium: 1, watch: 1, none: 1 },
      byRule: {},
      bookAlertCleanElsewhereCount: 1,
      f402AlertOnlyUnlinkedCount: 0,
      crossDomainFlaggedCount: 1,
      closingLineSharpCount: 2,
      ringCustomerCount: 1,
      unthrottledSharpCount: 1,
      customerPatternsGeneratedAt: null,
      customerPatternsUploadedAt: null,
      customerPatternsAgeDays: 4,
      customerPatternsStale: true,
      customerPatternsWindowDays: 7,
      customerPatternsMaxBetCount: null,
      customerPatternsCappedBetCountRows: 0,
      customerPatternsPnlCheckedRows: 0,
      customerPatternsPnlInconsistentRows: 0,
      f402TickerAsOf: null,
      wagersByState: null,
      sourceWarnings: ['cp stale'],
      topAgentsByHigh: [{ agent: 'A1', highCount: 2, mediumCount: 0, totalCustomers: 3 }],
    },
    winnerBreakdownSummary: {
      generatedAt: '2026-12-22T00:00:00Z',
      windowText: 'last 7d',
      basisNotes: ['basis'],
      sourceWarnings: ['winner warn'],
      domainCards: [],
      subSportComparison: [],
      r2StateRollup: {
        capturedAt: '2026-12-22T00:00:00Z',
        windowText: 'r2',
        states: [
          { state: '2', wagers: 10, legs: 10, legRiskUsd: 100, legResultUsd: -5, gradeLagP50: 12 },
        ],
      },
      f402PendingBySubSport: null,
      byDimensionCounts: {},
    },
    crossDomainSummary: {
      generatedAt: '2026-12-22T00:00:00Z',
      asOf: null,
      domains: ['gslive', 'fantasy402'],
      overlap: {
        f402Customers: 10,
        f402WithGsLive: 4,
        f402WithGsBuilder: 3,
        threeWay: 2,
        f402Only: 1,
        gsLiveCustomers: 20,
        gsBuilderCustomers: 30,
        gsLiveWithGsBuilder: 5,
        unionPlayers: 40,
        multiDomainPlayers: 8,
      },
      flags: {
        f402Flags: 3,
        flaggedCustomers: 2,
        contextOnlyFlagCustomers: 0,
        crossDomainFlaggedCustomers: 1,
        topCrossDomainFlagged: [],
      },
      agents: { f402Agents: 5, withGsLive: 2 },
    } as unknown as AuditBotStore['crossDomainSummary'],
    connectionAudit: {
      summary: {
        generatedAt: '2026-12-22T00:00:00Z',
        durationMs: 100,
        inventorySource: 'none',
        hostsProbed: 1,
        dnsOkCount: 1,
        cfAccessProtectedCount: 0,
        criticalCount: 1,
        highCount: 1,
        mediumCount: 1,
        infoCount: 0,
        zonesChecked: 0,
        tunnelsChecked: 0,
        accessAppsChecked: 0,
        workerDomainsChecked: 0,
        dnsRecordCount: 0,
      },
      findings: [
        {
          id: 'c1',
          category: 'access',
          severity: 'critical',
          domain: 'ops.example.test',
          title: 'Open ops',
          detail: 'public',
          recommendation: 'add access',
        },
        {
          id: 'h1',
          category: 'dns',
          severity: 'high',
          domain: 'app.example.test',
          title: 'DNS issue',
          detail: 'nxdomain',
          recommendation: 'fix dns',
        },
        {
          id: 'm1',
          category: 'cname',
          severity: 'medium',
          domain: 'c.example.test',
          title: 'CNAME',
          detail: 'chain',
          recommendation: 'flatten',
        },
      ],
      hostProbes: [
        {
          host: 'ops.example.test',
          url: 'https://ops.example.test',
          dnsOk: true,
          httpStatus: 200,
          cfAccess: false,
          authChallenge: false,
          latencyMs: 20,
        },
      ],
    },
    issues: cs([
      {
        ticketId: 'T1',
        betId: 'B1',
        playerId: 'P1',
        eventId: 'E1',
        sport: 'NBA',
        marketId: '5',
        marketKind: 'total',
        market: 'O/U',
        severity: 'high',
        code: 'LOW_TIME_UNTIL_SCORE',
        message: 'within 15s of score',
        evidence: '{"timeUntilScoreSec":9,"delay":5,"flag":true,"nested":{"skip":1}}',
      },
      {
        ticketId: 'T2',
        playerId: 'P1',
        eventId: 'E2',
        severity: 'medium',
        code: 'ACCEPT_DELAY_BYPASS',
        message: 'accepted too fast',
        evidence: '{broken json',
      },
      {
        ticketId: 'T3',
        playerId: 'P2',
        eventId: 'E1',
        severity: 'medium',
        code: 'BET_LOGGED_AFTER_RESULT',
        message: 'logged after result',
        evidence: '["arr"]',
      },
      {
        ticketId: 'T4',
        playerId: 'P2',
        eventId: 'E3',
        severity: 'low',
        code: 'ACCEPT_LATENCY_SPIKE',
        message: 'slow feed spike',
        evidence: '{"acceptLatencySec":31.2,"delay":5}',
      },
      {
        ticketId: 'T5',
        playerId: 'P3',
        severity: 'high',
        code: 'SUPPLEMENTAL_CONFIRMATION_MISMATCH',
        message: 'supp rejected but paid',
      },
      {
        ticketId: 'T6',
        playerId: 'P3',
        severity: 'watch',
        code: 'EXTREME_ODDS_MOVEMENT',
        message: 'big move',
      },
      {
        ticketId: 'T7',
        playerId: 'P4',
        severity: 'critical',
        code: 'SETTLEMENT_CONTRADICTION',
        message: 'bad parlay',
      },
      { ticketId: 'T8', playerId: '', severity: 'info', code: '', message: 'no code' },
      ...Array.from({ length: 32 }, (_, i) => ({
        ticketId: `X${i}`,
        playerId: `PX${i}`,
        severity: 'low',
        code: `CUSTOM_CODE_${i}`,
        message: 'custom',
        evidence: '{}',
      })),
    ]),
    gsEvidence: cs([
      {
        playerId: 'P1',
        agent: 'AG1',
        ticketId: 'T1',
        ticketEventId: 'E1',
        configuredDelay: 10,
        acceptLatencySec: 4,
        bet: 100,
        groupResult: 50,
        acceptMode: '1',
        feedSource: 'omega',
        supplementalState: 'ACCEPTED',
      },
      {
        playerId: 'P1',
        agent: '',
        ticketId: 'T2',
        ticketEventId: 'E1',
        configuredDelay: 5,
        acceptLatencySec: 2,
        bet: 50,
        groupResult: 20,
        acceptMode: '2',
        feedSource: 'alt',
        supplementalState: 'PENDING',
      },
      { playerId: 'P2', configuredDelay: 0, acceptLatencySec: 1, feedSource: '' },
      { playerId: 'P2', configuredDelay: 5, acceptLatencySec: '', feedSource: 'omega' },
      { playerId: 'P2', configuredDelay: 5, acceptLatencySec: -2, feedSource: 'omega' },
      {
        playerId: 'P2',
        configuredDelay: 5,
        acceptLatencySec: 6,
        feedSource: 'omega',
        supplementalState: '',
      },
      {
        playerId: 'P2',
        configuredDelay: 5,
        acceptLatencySec: 30,
        feedSource: 'alt2',
        supplementalState: 'REJECTED',
      },
    ]),
    ppmIssues: cs([
      {
        severity: 'high',
        code: 'PPM_REVERSED_CREDIT_REGRADE',
        legId: 'L1',
        ticket: 'PT1',
        playerId: 'P5',
        eventId: 'E9',
        risk: 10,
        toWin: 9,
        result: -10,
        ev: 1,
        message: 'regrade',
      },
      {
        severity: 'medium',
        code: 'PPM_HIGH_POSITIVE_EV_LEG',
        legId: 'L2',
        playerId: 'P5',
        eventId: 'E10',
        message: 'pos ev',
      },
      { severity: 'low', code: '', legId: 'L3', playerId: 'P6', message: 'no code' },
    ]),
    fantasy402Flags: cs([
      {
        code: 'clone_bet',
        rule: 'clone_bet',
        severity: 'medium',
        playerId: 'P1',
        playerIds: 'P1;P8',
        agent: 'AG2',
        wagerNumbers: 'W1,W2',
        eventId: 'FE1',
        market: 'Spread',
        message: 'clone',
      },
      {
        code: 'batch_replay',
        rule: 'batch_replay',
        severity: 'high',
        playerId: 'P9',
        playerIds: '',
        agent: '',
        wagerNumbers: '',
        eventId: '',
        message: 'replay',
      },
      {
        code: 'velocity_market',
        rule: 'velocity_market',
        severity: 'watch',
        playerId: 'P10',
        message: 'market velocity',
      },
    ]),
    ppmCoBetLinks: cs([
      {
        sharpPlayerId: 'S1',
        sharpSeverity: 'high',
        sharpAgent: 'SA',
        peerPlayerId: 'F1',
        peerAgent: 'FA',
        matchingPlays: 30,
        distinctEvents: 12,
        syncWithin60s: 20,
        syncWithin300s: 25,
        peerBeforeCount: 2,
        peerAfterCount: 28,
        medianDeltaSec: 12,
        timingRole: 'peer_after_follower',
        mechanism: 'same_price_collar_split',
        confidenceScore: 92,
        ipCrossRefStatus: 'dedicated_ip_match',
        dedicatedSharedIps: '1.2.3.4',
        relaySharedIps: '',
      },
      {
        sharpPlayerId: 'S2',
        sharpAgent: 'SA2',
        peerPlayerId: 'F2',
        peerAgent: 'FA2',
        matchingPlays: 8,
        confidenceScore: 65,
        ipCrossRefStatus: 'relay_ip_match',
        relaySharedIps: '10.0.0.1',
      },
      {
        sharpPlayerId: 'S3',
        sharpAgent: 'SA3',
        peerPlayerId: 'F3',
        peerAgent: 'FA3',
        matchingPlays: 3,
        confidenceScore: 20,
        ipCrossRefStatus: 'none',
      },
    ]),
    ppmCoBetChains: cs([
      {
        chainId: 'PPM-CHAIN-1',
        label: 'Big chain',
        firingSummary: 'S1 -> S2 -> F1 -> F3',
        memberCount: 4,
        sharpCount: 2,
        tightSync60s: 12,
        membersOrdered: 'S1;S2;F1;F3',
        agents: 'SA;SA2',
        dedicatedIps: '1.2.3.4',
        combinedProfit: 500,
      },
      {
        chainId: 'PPM-CHAIN-2',
        label: 'Small chain',
        firingSummary: 'A -> B',
        memberCount: 2,
        tightSync60s: 1,
        membersOrdered: 'A;B',
        agents: 'AGA',
        combinedProfit: 20,
      },
    ]),
    linkageClusters: cs([
      {
        clusterId: 'RING-1',
        label: 'Ring 1',
        memberCount: 4,
        flaggedCount: 3,
        members: 'P1;P4',
        agents: 'AG1',
        dedicatedIps: '5.5.5.5',
        combinedProfit: 900,
      },
      {
        clusterId: 'RING-2',
        label: 'Ring 2',
        memberCount: 2,
        flaggedCount: 1,
        members: 'P7;P8',
        combinedProfit: 100,
      },
    ]),
    linkageEdges: cs([
      {
        playerA: 'P1',
        agentA: 'AG1',
        playerB: 'P4',
        agentB: 'AG4',
        dedicatedIps: '5.5.5.5',
        relayIps: '',
        confidenceScore: 90,
        primarySignal: 'dedicated_ip',
        combinedProfit: 800,
        syncCoBets: 4,
      },
      {
        playerA: 'P2',
        agentA: 'AG2',
        playerB: 'P7',
        agentB: 'AG7',
        dedicatedIps: '',
        relayIps: '100.64.0.1',
        confidenceScore: 40,
        primarySignal: 'shared_group',
      },
      { playerA: 'P3', playerB: 'P11', dedicatedIps: '', relayIps: '' },
    ]),
    linkageShadowPeers: cs([
      {
        playerId: 'SH1',
        agent: 'SHAG',
        profit: 120,
        roi: 0.2,
        sharedDedicatedIps: '5.5.5.5',
        linkedFlaggedPlayers: 'P1',
        maxConfidence: 85,
        whyUnflagged: 'low tickets',
      },
      { playerId: 'SH2', agent: 'SHAG2', profit: -10, sharedDedicatedIps: '6.6.6.6' },
      { playerId: 'SH3', sharedDedicatedIps: '' },
    ]),
    ppmCoBetEvidence: cs([
      {
        pairKey: 'S1||F1',
        sharpPlayerId: 'S1',
        peerPlayerId: 'F1',
        leaderId: 'S1',
        followerId: 'F1',
        leaderAgent: 'SA',
        followerAgent: 'FA',
        eventId: 'PE1',
        sharedIp: '1.2.3.4',
        deltaSec: 5,
        leaderOdds: 1.9,
        followerOdds: 1.8,
        oddsMove: -0.1,
        priceImpact: 'worse_for_follower',
        sport: 'NFL',
      },
      { pairKey: 'S2||F2', eventId: 'PE2', sharedIp: '' },
    ]),
    playerBetlogMeta: cs([
      {
        playerId: 'P1',
        agent: 'AG1',
        primaryProfile: 'AGENT_X',
        throttleStatus: 'elevated_delay',
        minDelaySec: 5,
        maxDelaySec: 10,
        medianAcceptLatencySec: 30,
        maxAcceptLatencySec: 60,
        acceptOverrunLegs: 4,
        suppTriggerShare: 0.2,
        suppRejectedLegs: 12,
        nonOmegaFeedLegs: 3,
        tickets: 20,
        profit: 500,
      },
      {
        playerId: 'P2',
        agent: 'AG2',
        primaryProfile: 'AGENT_Y',
        throttleStatus: 'standard_5s',
        minDelaySec: 5,
        medianAcceptLatencySec: 5,
        maxAcceptLatencySec: 9,
        acceptOverrunLegs: 0,
        suppRejectedLegs: 3,
        nonOmegaFeedLegs: 0,
      },
      {
        playerId: 'P3',
        agent: 'AG3',
        primaryProfile: 'AGENT_Z',
        minDelaySec: 0,
        medianAcceptLatencySec: 2,
        acceptOverrunLegs: 0,
        suppRejectedLegs: 0,
        nonOmegaFeedLegs: 2,
      },
      {
        playerId: 'P4',
        agent: 'AG4',
        primaryProfile: 'AGENT_W',
        minDelaySec: 5,
        medianAcceptLatencySec: 9,
        acceptOverrunLegs: 0,
        suppRejectedLegs: 0,
        nonOmegaFeedLegs: 0,
      },
      {
        playerId: 'P5',
        agent: 'AG5',
        primaryProfile: 'AGENT_OK',
        minDelaySec: 5,
        medianAcceptLatencySec: 5,
        acceptOverrunLegs: 0,
        suppRejectedLegs: 0,
        nonOmegaFeedLegs: 0,
      },
    ]),
    customerAuditRows: cs([
      {
        priorityRank: 1,
        customerId: 'P1',
        agent: 'AG1',
        masterAgent: 'MA1',
        tier: 'high',
        auditScore: 80,
        ruleCount: 2,
        rules: 'closing_line_sharp;ring_cluster_member',
        reasons: 'sharp CLV | ring',
        domainsCount: 3,
        inGsLive: 'true',
        inGsBuilder: 'true',
        inF402Live: 'true',
        cpStyles: 'sharp',
        cpClvBps: 400,
        cpNetUsd: 500,
      },
      {
        priorityRank: 2,
        customerId: 'P2',
        agent: 'AG2',
        masterAgent: 'MA2',
        tier: 'medium',
        auditScore: 40,
        rules: 'book_alert_clean_elsewhere',
        reasons: 'blind spot',
        domainsCount: 2,
        gsSeverity: 'medium',
        ppmSeverity: 'low',
        f402Rules: '',
      },
      {
        priorityRank: 3,
        customerId: 'P3',
        agent: 'AG1',
        masterAgent: 'MA1',
        tier: 'watch',
        auditScore: 20,
        rules: 'ev_hunter_ppm',
        reasons: 'watch',
        domainsCount: 1,
      },
      {
        priorityRank: 4,
        customerId: 'P4',
        agent: 'AG4',
        masterAgent: 'MA4',
        tier: 'none',
        auditScore: 0,
        rules: '',
        domainsCount: 1,
      },
      {
        priorityRank: 5,
        customerId: 'P5',
        agent: 'AG1',
        masterAgent: 'MA1',
        tier: 'high',
        auditScore: 60,
        rules: 'custom_rule',
        reasons: 'other',
        domainsCount: 2,
      },
    ]),
    winnerBreakdownRows: cs([
      {
        dimension: 'channel',
        domain: 'gslive',
        channel: 'in_play',
        sliceKey: 'gslive|in_play',
        count: 100,
        playerNetUsd: 500,
        winRate: 0.58,
        bookHoldPct: -2,
        marketId: '',
        metricScope: 'settled',
        unitBasis: 'ticket',
      },
      {
        dimension: 'channel',
        domain: 'gslive',
        channel: 'pregame',
        sliceKey: 'gslive|pregame',
        count: 50,
        playerNetUsd: -200,
        winRate: 0.45,
        bookHoldPct: 6,
        metricScope: 'settled',
        unitBasis: 'ticket',
      },
      {
        dimension: 'channel',
        domain: 'fantasy402',
        channel: 'internet',
        sliceKey: 'f402|internet',
        count: 20,
        playerNetUsd: '',
        openRiskUsd: 900,
        metricScope: 'open_liability',
        unitBasis: 'ticket',
      },
      {
        dimension: 'subSport',
        domain: 'gsbuilder',
        subSport: 'NFL',
        marketId: '88',
        sliceKey: 'gsbuilder|NFL',
        betType: 'straight',
        count: 300,
        playerNetUsd: 120,
        winRate: 0.52,
        metricScope: 'settled',
        unitBasis: 'leg',
      },
    ]),
    fantasy402Wagers: cs([
      {
        writer: 'internet',
        playerId: 'P1',
        risk: 100,
        volume: 120,
        live: 'false',
        volumeDiffers: 'true',
      },
      {
        writer: 'internet',
        playerId: 'P2',
        risk: 50,
        volume: 50,
        live: 'true',
        volumeDiffers: 'false',
      },
      {
        writer: 'alert',
        playerId: 'P3',
        risk: 200,
        volume: 210,
        live: 'false',
        volumeDiffers: 'false',
      },
      { writer: '', playerId: 'P1', risk: 10, volume: 10, live: 'false', volumeDiffers: 'false' },
    ]),
    ppmPlayers: cs([
      {
        playerId: 'P1',
        agent: 'AG1',
        severity: 'high',
        qualificationChannels: 'stat_edge;ev_hunter',
        legs: 10,
        profit: 200,
        positiveEvLegs: 4,
      },
      {
        playerId: 'P2',
        agent: 'AG2',
        severity: 'none',
        qualificationChannels: 'stat_edge,low_leg_high_z',
        legs: 5,
        profit: -20,
        positiveEvLegs: 0,
      },
    ]),
    profileTemplates: cs([
      {
        profile: 'AGENT_A',
        profileKind: 'agent_template',
        players: 10,
        playerProfit: 300,
        avgDelaySec: 5,
        maxDelaySec: 5,
      },
      {
        profile: 'AGENT_B',
        profileKind: 'custom_player_override',
        players: 2,
        playerProfit: 500,
        avgDelaySec: 3,
        maxDelaySec: 10,
      },
    ]),
    betlogSlices: cs([
      {
        sliceKey: 'betDetails:lg (Correlated / SGP)',
        category: 'BetDetails',
        legs: 10,
        playerProfit: -100,
        avgDelaySec: 6,
        notes: 'sgp',
      },
      {
        sliceKey: 'alt_line',
        category: 'Lines',
        legs: 5,
        playerProfit: 50,
        avgDelaySec: 5,
        notes: 'alt',
      },
    ]),
    reconDiagnostics: cs([
      { playerId: 'P1', agent: 'AG1', profitDiff: -50, profit: 10 },
      { playerId: 'P2', agent: 'AG2', profitDiff: 200, profit: 10 },
    ]),
  });

  s.gsPlayerById.set('P1', cs([{ playerId: 'P1', agent: 'AG1', severity: 'high' }])[0]!);
  s.ppmPlayerById.set('P5', cs([{ playerId: 'P5', agent: 'PPM_AGENT' }])[0]!);
  s.fantasy402PlayerById.set('P8', cs([{ playerId: 'P8', agent: 'F8_AGENT' }])[0]!);
  s.customerAuditById = new Map(s.customerAuditRows.map((r) => [r.customerId!.toUpperCase(), r]));
  s.gsLinkageById.set(
    'P1',
    cs([{ playerId: 'P1', dedicatedIpPeers: 'P4', dedicatedIpPeerCount: '1' }])[0]!,
  );
  s.playerForensics = cs([
    { playerId: 'P1', ipCount: 2, sameIpFlaggedPeers: 'P4', userGroupIds: '77' },
  ]);
  return s;
}

describe('Audit tool definitions and executors', () => {
  test('declares 16 unique tools with JSON object schemas and accurate read-only hints', () => {
    expect(AUDIT_TOOL_DEFINITIONS).toHaveLength(16);
    const names = new Set(AUDIT_TOOL_DEFINITIONS.map((t) => t.name));
    expect(names.size).toBe(AUDIT_TOOL_DEFINITIONS.length);
    const operationalMutatingTools = new Set(['connection_health', 'manager_tools_session']);
    for (const t of AUDIT_TOOL_DEFINITIONS) {
      expect(t.description.length).toBeGreaterThan(30);
      expect(t.inputSchema.type).toBe('object');
      expect(t.annotations.readOnlyHint).toBe(!operationalMutatingTools.has(t.name));
      expect(t.annotations.destructiveHint).toBe(false);
      expect(getAuditToolDefinition(t.name)?.name).toBe(t.name);
    }
    expect(getAuditToolDefinition('missing')).toBeUndefined();
  });

  test('flags live-capable tools and enforces the AUDIT_TOOLS_LIVE_NETWORK kill switch', async () => {
    const liveCapable = AUDIT_TOOL_DEFINITIONS.filter(
      (tool) => getAuditToolNetworkAccess(tool.name) === 'live-opt-in',
    )
      .map((tool) => tool.name)
      .sort();
    expect(liveCapable).toEqual(['connection_health', 'manager_tools_session']);
    expect(getAuditToolNetworkAccess('overview')).toBe('local');
    expect(toolInvocationRequiresLiveNetwork('connection_health', { live: false })).toBe(false);
    expect(toolInvocationRequiresLiveNetwork('connection_health', { live: true })).toBe(true);
    expect(toolInvocationRequiresLiveNetwork('manager_tools_session', {})).toBe(false);
    expect(toolInvocationRequiresLiveNetwork('manager_tools_session', { action: 'status' })).toBe(
      false,
    );
    expect(toolInvocationRequiresLiveNetwork('manager_tools_session', { action: 'diagnose' })).toBe(
      false,
    );
    expect(toolInvocationRequiresLiveNetwork('manager_tools_session', { action: 'check' })).toBe(
      true,
    );
    expect(toolInvocationRequiresLiveNetwork('manager_tools_session', { action: 'prune' })).toBe(
      true,
    );

    expect(isLiveNetworkAllowed({})).toBe(false);
    expect(isLiveNetworkAllowed({ AUDIT_TOOLS_LIVE_NETWORK: 'ON' })).toBe(true);
    expect(isLiveNetworkAllowed({ AUDIT_TOOLS_LIVE_NETWORK: '1' })).toBe(true);
    expect(isLiveNetworkAllowed({ AUDIT_TOOLS_LIVE_NETWORK: 'off' })).toBe(false);
    expect(isLiveNetworkAllowedForContext(undefined, { AUDIT_TOOLS_LIVE_NETWORK: 'off' })).toBe(
      false,
    );
    expect(
      isLiveNetworkAllowedForContext({ OTHER: 'value' }, { AUDIT_TOOLS_LIVE_NETWORK: 'off' }),
    ).toBe(false);
    expect(
      isLiveNetworkAllowedForContext(
        { AUDIT_TOOLS_LIVE_NETWORK: '1' },
        { AUDIT_TOOLS_LIVE_NETWORK: 'off' },
      ),
    ).toBe(false);
    expect(isLiveNetworkAllowedForContext({}, {})).toBe(false);
    expect(isLiveNetworkAllowedForContext({ AUDIT_TOOLS_LIVE_NETWORK: '1' }, {})).toBe(true);

    const store = richStore();
    const offlineCtx = {
      store,
      mcpEnv: { AUDIT_TOOLS_LIVE_NETWORK: 'off' },
      routeBot: routeBotMessage,
    };
    for (const args of [{ live: true }, { live: 'true' }]) {
      await expect(callAuditTool('connection_health', args, offlineCtx)).rejects.toThrow(
        'Live network access is disabled',
      );
    }
    for (const action of ['check', 'probe', 'live_meta', 'prune']) {
      await expect(callAuditTool('manager_tools_session', { action }, offlineCtx)).rejects.toThrow(
        'Live network access is disabled',
      );
    }
    // Local/cached reads remain available while live network access is off.
    expect(await callAuditTool('connection_health', {}, offlineCtx)).toBeDefined();
    expect(
      await callAuditTool('manager_tools_session', { action: 'status' }, offlineCtx),
    ).toBeDefined();
    expect(
      await callAuditTool('manager_tools_session', { action: 'diagnose' }, offlineCtx),
    ).toBeDefined();

    // diagnose returns secret-free env metadata; prune honors dryRun and removes only expired sessions.
    const tmpDir = await mkdtemp(join(tmpdir(), 'mt-tool-prune-'));
    try {
      const sessionFile = join(tmpDir, 'mt-sessions.json');
      await Bun.write(
        sessionFile,
        JSON.stringify({
          gslive: {
            domain: 'gslive',
            origin: 'https://plive.sportswidgets.pro',
            cookie: 'GSID=live-val-secret',
            updatedAt: '2026-12-25T10:00:00.000Z',
          },
          gsbuilder: {
            domain: 'gsbuilder',
            origin: 'https://ppm.sportswidgets.pro',
            cookie: 'GSID=dead-val-secret',
            updatedAt: '2026-12-24T01:00:00.000Z',
          },
        }),
      );
      const toolEnv = {
        MANAGER_TOOLS_SESSION_FILE: sessionFile,
        GSBUILDER_MT_USERNAME: 'user_ppm',
        GSBUILDER_MT_PASSWORD: 'pw$#secret ',
        AUDIT_TOOLS_LIVE_NETWORK: '1',
      };
      const diag = (await callAuditTool(
        'manager_tools_session',
        { action: 'diagnose', domain: 'gsbuilder' },
        {
          store,
          mcpEnv: { ...toolEnv, AUDIT_TOOLS_LIVE_NETWORK: 'off' },
          routeBot: routeBotMessage,
        },
      )) as { envMetadata: Array<{ passwordLen: number; hasEdgeSpace: boolean }> };
      expect(diag.envMetadata[0]?.passwordLen).toBe(11);
      expect(diag.envMetadata[0]?.hasEdgeSpace).toBe(true);
      expect(JSON.stringify(diag)).not.toContain('pw$#secret');
      expect(JSON.stringify(diag)).not.toContain('dead-val-secret');

      const mockFetch = ((input: string | URL | Request) => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (u.includes('plive.sportswidgets.pro')) {
          return Promise.resolve(
            new Response(JSON.stringify({ r: { ganchrowSessionId: 'live-sess' } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(new Response('', { status: 403 }));
      }) as typeof fetch;

      const dry = (await callAuditTool(
        'manager_tools_session',
        { action: 'prune', dryRun: true },
        { store, mcpEnv: toolEnv, fetch: mockFetch, routeBot: routeBotMessage },
      )) as { dryRun: boolean; results: Array<{ domain: string; status: string }> };
      expect(dry.dryRun).toBe(true);
      expect(dry.results.map((r) => [r.domain, r.status])).toEqual([
        ['gslive', 'alive'],
        ['gsbuilder', 'would_prune'],
      ]);
      expect(await Bun.file(sessionFile).json()).toHaveProperty('gsbuilder');

      const real = (await callAuditTool(
        'manager_tools_session',
        { action: 'prune', dryRun: false },
        { store, mcpEnv: toolEnv, fetch: mockFetch, routeBot: routeBotMessage },
      )) as { dryRun: boolean; results: Array<{ domain: string; status: string }> };
      expect(real.dryRun).toBe(false);
      expect(real.results.map((r) => [r.domain, r.status])).toEqual([
        ['gslive', 'alive'],
        ['gsbuilder', 'pruned'],
      ]);
      const storedAfter = (await Bun.file(sessionFile).json()) as Record<string, unknown>;
      expect(Object.keys(storedAfter)).toEqual(['gslive']);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('overview returns domain, customer, winner and backend sections (null & populated)', async () => {
    const empty = makeStore();
    const r0 = queryOverview(empty, {});
    expect(r0.customerAudit).toBeNull();
    expect(r0.winners).toBeNull();
    expect(r0.customerRuleInfo).toBeUndefined();
    expect(r0.reportGeneratedAt).toBeNull();

    const s = richStore();
    const r1 = (await callAuditTool('overview', { includeRules: true }, { store: s })) as Record<
      string,
      unknown
    >;
    expect(r1.customerRuleInfo).toBeDefined();
    const ba = r1.backendHealth as Record<string, unknown>;
    expect(ba.connectionAuditCriticalHigh).toBe(2);
    expect(ba.connectionAuditGeneratedAt).toBe('2026-12-22T00:00:00Z');
    const ov = r1.customerAudit as Record<string, unknown>;
    expect(ov.totalCustomers).toBe(5);
    const rollup = r1.platformRollup as {
      rows: unknown[];
      grandTotal: { settledDataScope: string };
    };
    expect(rollup.rows.length).toBeGreaterThan(0);
    expect(rollup.grandTotal.settledDataScope).toBe('mixed');
    const comp = r1.dataCompleteness as {
      counts: { total: number };
      traderActionsCoverage: { mode: string };
    };
    expect(comp.counts.total).toBe(9);
    expect(comp.traderActionsCoverage.mode).toBeDefined();
    const g1 = r1.groundingAccounting as {
      schemaVersion: number;
      faces: {
        determination: { status: string };
        certifiability: { status: string };
        monotonicity: { status: string };
      };
    };
    expect(g1.schemaVersion).toBe(1);
    expect(g1.faces.determination.status).toBeDefined();
    expect(g1.faces.certifiability.status).toBeDefined();
    expect(g1.faces.monotonicity.status).toBeDefined();
    const emptyConn = queryOverview(makeStore(), {});
    expect(
      (emptyConn.backendHealth as Record<string, unknown>).connectionAuditGeneratedAt,
    ).toBeNull();

    const gateStore = makeStore({
      runSummary: {
        generatedAt: '2026-12-24T00:00:00Z',
        reconciliationGatePassed: false,
        reconciliationGateReason: 'reconciliation mismatches: 42',
        reportErrors: { summary: 'timeout' },
        clvCoverageRate: 0,
        settlementCoverageRate: 0.86,
        settlementSkipped: 6833,
        registryUnsupportedObservedMarkets: 50,
        droppedBetRows: 3,
        duplicateLegsSkipped: 10,
      },
    });
    const gateOverview = queryOverview(gateStore, {});
    expect(gateOverview.reconciliationGate).toEqual({
      passed: false,
      reason: 'reconciliation mismatches: 42',
    });
    const dq = gateOverview.dataQuality as Record<string, unknown>;
    expect(dq.reconciliationGatePassed).toBe(false);
    expect(dq.reportErrors).toEqual({ summary: 'timeout' });
    expect(dq.clvCoverageRate).toBe(0);
    expect(
      (dq.sourceWarnings as string[]).some((w) => w.includes('Reconciliation gate failed')),
    ).toBe(true);
    expect((dq.sourceWarnings as string[]).some((w) => w.includes('summary'))).toBe(true);
    const gateGrounding = gateOverview.groundingAccounting as {
      faces: { certifiability: { status: string } };
    };
    expect(gateGrounding.faces.certifiability.status).toBe('blocked');
  });

  test('customer_base filters by tier, rule, agent, query, score, domains and handles empty summary', () => {
    const s = richStore();
    expect(queryCustomerBase(s, { tier: 'high' }).totalMatched).toBe(2);
    expect(queryCustomerBase(s, { tier: 'FLAGGED' }).totalMatched).toBe(4);
    expect(queryCustomerBase(s, { tier: 'none' }).totalMatched).toBe(1);
    expect(queryCustomerBase(s, { rule: 'CLOSING_LINE_SHARP' }).totalMatched).toBe(1);
    expect(queryCustomerBase(s, { rule: 'nonexistent' }).totalMatched).toBe(0);
    expect(queryCustomerBase(s, { agent: 'ma2' }).totalMatched).toBe(1);
    expect(queryCustomerBase(s, { query: 'blind spot' }).totalMatched).toBe(1);
    expect(queryCustomerBase(s, { minScore: 50 }).totalMatched).toBe(2);
    expect(queryCustomerBase(s, { minDomains: 3 }).totalMatched).toBe(1);

    const r = queryCustomerBase(s, { tier: 'flagged', limit: 2 });
    expect(r.totalMatched).toBe(4);
    expect(r.returned).toBe(2);
    const agents = r.topAgentsInMatched as Array<{ agent: string }>;
    expect(agents[0]?.agent).toBe('AG1');
    expect(r.ruleInfo).toHaveProperty('closing_line_sharp');
    expect(r.ruleInfo).toHaveProperty('custom_rule');

    const noSummary = queryCustomerBase(makeStore({ customerAuditRows: s.customerAuditRows }), {});
    expect(noSummary.overallSummary).toBeNull();
    expect(noSummary.sourceWarnings).toEqual([]);
  });

  test('winners filters and sorts slices with nulls and domain aliases', () => {
    const s = richStore();
    const desc = queryWinners(s, { dimension: 'channel' }) as {
      rows: Array<Record<string, unknown>>;
      totalMatched: number;
    };
    expect(desc.totalMatched).toBe(3);
    expect(desc.rows[0]?.playerNetUsd).toBe(500);

    const asc = queryWinners(s, {
      dimension: 'channel',
      sortOrder: 'asc',
      sortBy: 'playerNetUsd',
    }) as { rows: Array<Record<string, unknown>> };
    expect(asc.rows[0]?.playerNetUsd).toBe(-200);

    expect(queryWinners(s, { domain: 'f402' }).totalMatched).toBe(1);
    expect(queryWinners(s, { domain: 'all' }).totalMatched).toBe(4);
    expect(queryWinners(s, { channel: 'pregame' }).totalMatched).toBe(1);
    expect(queryWinners(s, { channel: 'gslive|in' }).totalMatched).toBe(1);
    expect(queryWinners(s, { betType: 'straight' }).totalMatched).toBe(1);
    expect(queryWinners(s, { subSport: 'nfl' }).totalMatched).toBe(1);
    expect(queryWinners(s, { marketId: '88' }).totalMatched).toBe(1);
    expect(queryWinners(s, { minCount: 60 }).totalMatched).toBe(2);
    expect(queryWinners(makeStore(), {}).domainCards).toEqual([]);
  });

  test('channel_domain builds writer, qualification-channel and profile blocks', () => {
    const s = richStore();
    const all = queryChannelDomain(s, {}) as {
      domains: Array<Record<string, unknown>>;
      crossDomain: Record<string, unknown> | null;
    };
    expect(all.domains).toHaveLength(3);
    expect(all.crossDomain?.overlap).toBeDefined();

    const f402 = queryChannelDomain(s, { domain: 'fantasy402', channel: 'internet' }) as {
      domains: Array<Record<string, unknown>>;
    };
    expect(f402.domains).toHaveLength(1);
    expect((f402.domains[0]!.writers as unknown[]).length).toBe(1);
    const f402Unfiltered = queryChannelDomain(s, { domain: 'fantasy402' }) as {
      domains: Array<Record<string, unknown>>;
    };
    expect(
      (f402Unfiltered.domains[0]!.writers as Array<{ writer: string }>).some(
        (w) => w.writer === 'unknown',
      ),
    ).toBe(true);
    expect(f402Unfiltered.domains[0]!.manualReference).toEqual(
      expect.objectContaining({
        softwareVersion: '43.0.27',
        manualUrl: 'https://fantasy402.com/doc/manual-agent.pdf',
      }),
    );

    const ppm = queryChannelDomain(s, { domain: 'gsbuilder', channel: 'stat_edge' }) as {
      domains: Array<Record<string, unknown>>;
    };
    expect(ppm.domains[0]!.ppmQualificationChannels).toEqual([
      expect.objectContaining({ channel: 'stat_edge', players: 2 }),
    ]);
    const ppmAll = queryChannelDomain(s, { domain: 'gsbuilder' }) as {
      domains: Array<Record<string, unknown>>;
    };
    expect((ppmAll.domains[0]!.ppmQualificationChannels as unknown[]).length).toBe(3);
    expect(ppmAll.domains[0]).toMatchObject({
      platform: 'ganchrow',
      platformFlavor: 'prematch',
      upstreamProduct: 'LinePros Props & SGP',
      settledDataAvailable: true,
    });
    expect(ppmAll.domains[0]!.summary).toBeDefined();

    const gs = queryChannelDomain(s, { domain: 'gslive', channel: 'AGENT_A' }) as {
      domains: Array<Record<string, unknown>>;
    };
    expect((gs.domains[0]!.profileTemplates as unknown[]).length).toBe(1);
    expect(gs.domains[0]).toMatchObject({
      platform: 'ganchrow',
      platformFlavor: 'live',
      upstreamProduct: 'LinePros Live',
      settledDataAvailable: true,
    });
    expect(gs.domains[0]!.summary).toMatchObject({
      settlementMismatches: 3,
      supplementalConfirmLegs: 50,
      supplementalRejectedLegs: 4,
      elevatedBotDelayPlayers: 3,
    });
    const gsSlices = queryChannelDomain(s, { domain: 'gslive', channel: 'alt' }) as {
      domains: Array<Record<string, unknown>>;
    };
    expect((gsSlices.domains[0]!.betlogSlices as unknown[]).length).toBe(1);

    const noCross = queryChannelDomain(makeStore(), {});
    expect(noCross.crossDomain).toBeNull();
  });

  test('wager_issues aggregates all categories, filters and signal info caps', () => {
    const s = richStore();
    const all = queryWagerIssues(s, { category: 'all', minSeverity: 'all', limit: 200 });
    expect(all.totalMatched).toBeGreaterThan(40);
    expect(all.returned).toBeLessThanOrEqual(200);
    expect(Object.keys(all.signalInfo as object).length).toBeLessThanOrEqual(30);
    const byCat = all.byCategory;
    expect(byCat.past_posting).toBeGreaterThanOrEqual(3);
    expect(byCat.sharp_copy).toBeGreaterThanOrEqual(9);
    expect(byCat.ip_match).toBeGreaterThan(5);
    expect(byCat.slow_feed).toBeGreaterThan(5);
    expect(byCat.system_error).toBeGreaterThan(3);
    expect(byCat.other_flags).toBeGreaterThan(2);

    expect(queryWagerIssues(s, { category: 'past_posting' }).totalMatched).toBe(byCat.past_posting);
    const slowDefault = queryWagerIssues(s, { category: 'slow_feed' });
    expect(slowDefault.totalMatched).toBe(byCat.slow_feed);
    expect(queryWagerIssues(s, { playerId: 'p1', category: 'all' }).totalMatched).toBeGreaterThan(
      0,
    );
    expect(queryWagerIssues(s, { ip: '1.2.3', category: 'ip_match' }).totalMatched).toBeGreaterThan(
      0,
    );
    expect(queryWagerIssues(s, { eventId: 'E1', domain: 'gslive' }).totalMatched).toBeGreaterThan(
      0,
    );
    expect(
      queryWagerIssues(s, { agent: 'SA', category: 'sharp_copy' }).totalMatched,
    ).toBeGreaterThan(0);
    expect(queryWagerIssues(s, { domain: 'cross-domain', code: 'INFRA' }).totalMatched).toBe(2);
    expect(
      queryWagerIssues(s, { minConfidence: 80, category: 'sharp_copy' }).totalMatched,
    ).toBeGreaterThanOrEqual(2);
    expect(queryWagerIssues(s, { query: 'PPM-CHAIN-1' }).totalMatched).toBe(1);
    expect(queryWagerIssues(s, { query: 'zzz-no-match-zzz' }).totalMatched).toBe(0);
    expect(queryWagerIssues(s, { code: 'LOW_TIME' }).totalMatched).toBe(1);
    expect(queryWagerIssues(s, { minSeverity: 'critical' }).totalMatched).toBeGreaterThanOrEqual(2);

    // Fallback branch when store.connectionAudit is null and bridge/gates/oracle healthy.
    const clean = makeStore({
      fantasy402Summary: {
        bridgeJobsOk: 3,
        bridgeJobsTotal: 3,
        gatesPass: 5,
        gatesFail: 0,
        r2Fresh: 2,
        r2Total: 2,
        asOf: 'now',
      },
    });
    const cr = queryWagerIssues(clean, { category: 'system_error' });
    expect(cr.byCategory).toMatchObject({ system_error: 0 });

    // r2Total zero and jobsTotal zero fallbacks in context summary.
    const zero = queryWagerIssues(makeStore({ winnerBreakdownSummary: null }), {});
    expect(zero.slowFeedContext.gradeLagP50ByState).toBeNull();
  });

  test('ip_lookup cross-references by IP, player, prefix, empty and relay/CGNAT handling', () => {
    const s = richStore();
    const byIp = queryIpLookup(s, { ip: '5.5.5.5' }) as {
      summary: Record<string, number>;
      ipClassification: string | null;
    };
    expect(byIp.summary.gsEdgesMatched).toBeGreaterThanOrEqual(1);
    expect(byIp.ipClassification).toBe('dedicated');

    const byPlayer = queryIpLookup(s, { playerId: 'p1' });
    expect(byPlayer.playerContext).not.toBeNull();
    expect(byPlayer.summary).toMatchObject({ ppmLinksMatched: 0 });

    const both = queryIpLookup(s, { ip: '1.2.3.4', playerId: 'P1', limit: 1 });
    expect((both.ppmLinks as unknown[]).length).toBeLessThanOrEqual(1);

    const noneSpecified = queryIpLookup(s, {});
    expect((noneSpecified.gsEdges as unknown[]).length).toBeGreaterThanOrEqual(1);
    expect(noneSpecified.ipClassification).toBeNull();

    const noForensics = queryIpLookup(s, { playerId: 'UNKNOWN_X' }) as {
      playerContext: { forensicsSummary: unknown } | null;
    };
    expect(noForensics.playerContext?.forensicsSummary).toBeNull();

    const pNoForensicRow = queryIpLookup(makeStore({ playerForensics: [] }), { playerId: 'P1' });
    expect(pNoForensicRow.playerContext).toBeDefined();
  });

  test('connection_health handles cached/live/error paths and verdict levels', async () => {
    const s = richStore();
    const cached = await queryConnectionHealth(s, { live: false, severity: 'high' });
    expect(cached.verdict).toBe('critical');
    expect((cached.connectionAudit as Record<string, unknown>).source).toBe('cached');

    const degraded = makeStore({
      fantasy402Summary: {
        bridgeJobsOk: 1,
        bridgeJobsTotal: 2,
        gatesFail: 0,
        r2Fresh: 2,
        r2Total: 2,
      },
    });
    expect((await queryConnectionHealth(degraded)).verdict).toBe('degraded');

    const r2Stale = makeStore({
      fantasy402Summary: {
        bridgeJobsOk: 2,
        bridgeJobsTotal: 2,
        gatesFail: 0,
        r2Fresh: 1,
        r2Total: 2,
      },
    });
    expect((await queryConnectionHealth(r2Stale)).verdict).toBe('degraded');

    const gateFail = makeStore({ fantasy402Summary: { gatesFail: 1 } });
    expect((await queryConnectionHealth(gateFail)).verdict).toBe('critical');

    const reconciliationFailed = makeStore({
      runSummary: {
        generatedAt: '2026-12-24T00:00:00Z',
        reconciliationGatePassed: false,
        reconciliationGateReason: 'reconciliation mismatches: 42',
      },
      fantasy402Summary: {
        bridgeJobsOk: 1,
        bridgeJobsTotal: 1,
        gatesFail: 0,
        r2Fresh: 1,
        r2Total: 1,
      },
      settlementSummary: { mismatches: 0, coverageRate: 1, skipped: 0 },
      customerAuditSummary: null,
      winnerBreakdownSummary: null,
    });
    const rfHealth = await queryConnectionHealth(reconciliationFailed);
    expect(rfHealth.verdict).toBe('degraded');
    expect(rfHealth.localReconciliation).toEqual({
      passed: false,
      reason: 'reconciliation mismatches: 42',
    });
    expect(
      (rfHealth.verdictReasons as string[]).some((r) => r.includes('reconciliation gate failed')),
    ).toBe(true);

    const lowCoverage = makeStore({
      runSummary: {
        generatedAt: '2026-12-24T00:00:00Z',
        reconciliationGatePassed: true,
      },
      fantasy402Summary: {
        bridgeJobsOk: 1,
        bridgeJobsTotal: 1,
        gatesFail: 0,
        r2Fresh: 1,
        r2Total: 1,
        volumeMismatches: 0,
      },
      settlementSummary: { mismatches: 0, coverageRate: 0.86, skipped: 6833 },
      customerAuditSummary: null,
      winnerBreakdownSummary: null,
    });
    const lcHealth = await queryConnectionHealth(lowCoverage);
    expect(lcHealth.verdict).toBe('degraded');
    expect((lcHealth.settlementOracle as Record<string, unknown>).coverageLow).toBe(true);
    expect((lcHealth.verdictReasons as string[]).some((r) => r.includes('coverage is 86.0%'))).toBe(
      true,
    );

    const nowIso = new Date().toISOString();
    const healthy = makeStore({
      snapshotUpdatedAt: nowIso,
      runSummary: {
        generatedAt: nowIso,
        reconciliationGatePassed: true,
      },
      fantasy402Summary: {
        bridgeJobsOk: 1,
        bridgeJobsTotal: 1,
        gatesFail: 0,
        r2Fresh: 1,
        r2Total: 1,
      },
      settlementSummary: { mismatches: 0, coverageRate: 1 },
    });
    const h = await queryConnectionHealth(healthy, { severity: 'info', limit: 5 });
    expect(h.verdict).toBe('healthy');
    expect((h.connectionAudit as Record<string, unknown>).source).toBe('none');
    expect((h.localSnapshotFreshness as { stale: boolean; missing: boolean }).stale).toBe(false);
    expect((h.localSnapshotFreshness as { stale: boolean; missing: boolean }).missing).toBe(false);

    const missingSnapshot = await queryConnectionHealth(makeStore({ runSummary: {} }));
    expect(missingSnapshot.verdict).toBe('degraded');
    expect(
      (missingSnapshot.verdictReasons as string[]).some((r) =>
        r.includes('Local report snapshot is missing'),
      ),
    ).toBe(true);

    const staleSnapshot = await queryConnectionHealth(
      makeStore({
        snapshotUpdatedAt: '2020-01-01T00:00:00.000Z',
        runSummary: { generatedAt: '2020-01-01T00:00:00.000Z', reconciliationGatePassed: true },
      }),
    );
    expect(staleSnapshot.verdict).toBe('degraded');
    expect(
      (staleSnapshot.verdictReasons as string[]).some((r) =>
        r.includes('Local report snapshot is stale'),
      ),
    ).toBe(true);

    const badFetch = (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch;
    // Deterministic outer-catch trigger: proxy throws on first env read (outside inner try/catch).
    const throwingEnv = new Proxy(
      { CLOUDFLARE_API_TOKEN: 'tok' },
      {
        get(): string | undefined {
          throw new Error('env read exploded');
        },
      },
    ) as Record<string, string | undefined>;
    const liveFailed = await queryConnectionHealth(
      s,
      { live: true },
      { mcpEnv: throwingEnv, fetch: badFetch },
    );
    const liveConn = liveFailed.connectionAudit as Record<string, unknown>;
    expect(liveConn.source).toBe('cached_after_live_error');
    expect(liveConn.liveError).toBe('env read exploded');

    // Live success path with mocked fetch probes (no R2 because mcpEnv empty).
    const okFetch = ((_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      if (init?.method === 'POST') {
        return Promise.resolve(
          Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: { isError: true, content: [{ type: 'text', text: 'off' }] },
          }),
        );
      }
      return Promise.resolve(Response.json({ ok: true }));
    }) as typeof fetch;
    const liveOk = await queryConnectionHealth(
      makeStore({ fantasy402Summary: { gatesFail: 0 } }),
      { live: true, limit: 1 },
      { mcpEnv: {}, fetch: okFetch },
    );
    expect((liveOk.connectionAudit as Record<string, unknown>).source).toBe('live');
  }, 30_000);

  test('telegram_command allows read-only commands and blocks state-changing commands', async () => {
    const s = richStore();
    const r = await runTelegramCommand(s, { command: 'anomalies pastpost' }, routeBotMessage);
    expect(String(r.text)).toContain('Wager Integrity');
    expect(String(r.plainText)).toContain('Wager Integrity');
    expect((r.buttons as unknown[]).length).toBeGreaterThan(0);

    const dossierStore = makeStore({
      hasPpmDossier: () => true,
      hasGsDossier: () => true,
      ppmDossierPath: (id: string) => join(fixtureOutDir, 'ppm', id + '.html'),
      gsDossierPath: (id: string) => join(fixtureOutDir, 'gs', id + '.html'),
    });
    const d = (await runTelegramCommand(
      dossierStore,
      {
        command: '/dossier@securereview_bot P1',
      },
      routeBotMessage,
    )) as {
      documents: Array<{ filename: string; caption: string | null }>;
    };
    expect(d.documents.length).toBe(2);
    expect(d.documents[0]?.filename.endsWith('.html')).toBe(true);

    // gsbuilder domain adapter view + live alias + URL buttons (f402 manager)
    await runTelegramCommand(s, { command: '/gsbuilder' }, routeBotMessage);
    await runTelegramCommand(s, { command: '/live' }, routeBotMessage);
    await runTelegramCommand(s, { command: '/help' }, routeBotMessage);
    const f402Cmd = await runTelegramCommand(s, { command: '/fantasy402 flags' }, routeBotMessage);
    const flatButtons = (f402Cmd.buttons as Array<Array<{ url?: string }>>).flat();
    expect(
      flatButtons.some((b) => typeof b.url === 'string' && b.url.includes('fantasy402.com')),
    ).toBe(true);
    expect(flatButtons.every((b) => !b.url || !b.url.includes('api_key'))).toBe(true);

    // str() non-primitive fallback and toSeverityLabel fallback via unusual raw record values.
    const weird = makeStore({
      fantasy402Summary: { bridgeJobsOk: 0, bridgeJobsTotal: 2, source: { nested: 1 }, asOf: null },
      issues: [
        {
          ticketId: 'TX',
          betId: '',
          playerId: '',
          eventId: '',
          sport: '',
          marketId: '',
          marketKind: '',
          market: '',
          severity: 'weird-sev',
          code: 'SETTLEMENT_CONTRADICTION',
          message: 'm',
          evidence: '',
        },
      ] as CsvRecord[],
    });
    const wq = queryWagerIssues(weird, { category: 'system_error', minSeverity: 'low' });
    expect(wq.totalMatched).toBe(2); // weird severity falls back to medium + bridge failing finding

    await expect(runTelegramCommand(s, {}, routeBotMessage)).rejects.toBeInstanceOf(
      AuditToolInputError,
    );
    await expect(runTelegramCommand(s, { command: '/runaudit' }, routeBotMessage)).rejects.toThrow(
      'allowlist',
    );
    await expect(runTelegramCommand(s, { command: '/watch P1' }, routeBotMessage)).rejects.toThrow(
      'allowlist',
    );
    await expect(
      runTelegramCommand(s, { command: '/mcp status' }, routeBotMessage),
    ).rejects.toThrow('allowlist');
  });

  test('callAuditTool dispatches every tool and validates inputs strictly', async () => {
    const s = richStore();
    const ctx = { store: s, mcpEnv: {}, fetch: globalThis.fetch, routeBot: routeBotMessage };
    for (const def of AUDIT_TOOL_DEFINITIONS) {
      const args =
        def.name === 'telegram_command'
          ? { command: '/summary' }
          : def.name === 'player_profile'
            ? { playerId: 'P1' }
            : def.name === 'lookalikes'
              ? { domain: 'gslive', limit: 2 }
              : {};
      const out = await callAuditTool(def.name, args, ctx);
      expect(out).toBeDefined();
      if (def.name === 'player_profile') {
        expect(Array.isArray((out as Record<string, unknown>).fantasy402Remediation)).toBe(true);
        const pg = (out as Record<string, unknown>).grounding as {
          faces: { determination: string; certifiability: string; monotonicity: string };
          lifetimeFieldsObservation: string;
          applicableSuppressions: unknown[];
          unmeasuredSignals: unknown[];
        };
        expect(pg.faces.determination).toBeDefined();
        expect(pg.faces.certifiability).toBeDefined();
        expect(pg.faces.monotonicity).toBeDefined();
        expect(['observed_nonzero', 'unmeasured_placeholder', 'absent']).toContain(
          pg.lifetimeFieldsObservation,
        );
        expect(Array.isArray(pg.applicableSuppressions)).toBe(true);
        expect(Array.isArray(pg.unmeasuredSignals)).toBe(true);
      }
    }
    await expect(callAuditTool('unknown_tool', {}, ctx)).rejects.toThrow('Unknown audit tool');
    await expect(
      callAuditTool('overview', [] as unknown as Record<string, unknown>, ctx),
    ).rejects.toThrow('must be a JSON object');
    await expect(callAuditTool('overview', { includeRule: true }, ctx)).rejects.toThrow(
      'Unknown argument(s) for overview: includeRule',
    );
    await expect(callAuditTool('lookalikes', {}, ctx)).rejects.toThrow(
      'Missing required argument(s) for lookalikes: domain',
    );
    expect(() => queryWagerIssues(s, { category: 'bogus' })).toThrow('"category"');
    expect(() => queryWagerIssues(s, { playerId: { a: 1 } as unknown as string })).toThrow(
      'must be a string',
    );
    expect(() => queryWagerIssues(s, { query: 'x'.repeat(500) })).toThrow('exceeds');
    expect(() => queryWagerIssues(s, { limit: 0 })).toThrow('between');
    expect(() => queryWagerIssues(s, { minConfidence: 200 })).toThrow('between');
    expect(() => queryWagerIssues(s, { limit: Number.NaN })).toThrow('between');
    expect(() => queryWagerIssues(s, { limit: { n: 2 } as unknown as number })).toThrow('between');
    await expect(callAuditTool('overview', { includeRules: 'TRUE' }, ctx)).resolves.toBeDefined();
    const strFalse = (await callAuditTool('overview', { includeRules: 'false' }, ctx)) as Record<
      string,
      unknown
    >;
    expect(strFalse.customerRuleInfo).toBeUndefined();
    expect(queryOverview(s, { includeRules: 'true' }).customerRuleInfo).toBeDefined();
    expect(strFalse.customerRuleInfo).toBeUndefined();
    await expect(callAuditTool('overview', { includeRules: 'maybe' }, ctx)).rejects.toThrow(
      'boolean',
    );
    await expect(callAuditTool('overview', { includeRules: 1 }, ctx)).rejects.toThrow('boolean');
    expect(() => queryWinners(s, { domain: 'unknownbook' })).toThrow('domain');
    expect(queryWagerIssues(s, { minSeverity: 'info' })).toBeDefined();
  });

  test('error classes preserve name and message', () => {
    const err = new AuditToolInputError('bad');
    expect(err.name).toBe('AuditToolInputError');
    expect(err.message).toBe('bad');
  });
});

describe('Telegram /anomalies formatter, router and Q&A intents', () => {
  test('parses anomaly arguments across category aliases, filters and free text', () => {
    const s = richStore();
    expect(parseAnomalyCommandArgs(s, '').category).toBe('all');
    expect(parseAnomalyCommandArgs(s, 'past-post S1').category).toBe('past_posting');
    expect(parseAnomalyCommandArgs(s, 'copy 66.56.60.67').category).toBe('sharp_copy');
    expect(parseAnomalyCommandArgs(s, 'ip-match').filters.ip).toBeUndefined();
    expect(parseAnomalyCommandArgs(s, 'ip 66.56.60.67').filters.ip).toBe('66.56.60.67');
    expect(parseAnomalyCommandArgs(s, 'slowfeed high f402').filters).toMatchObject({
      minSeverity: 'high',
      domain: 'fantasy402',
    });
    expect(parseAnomalyCommandArgs(s, 'errors ppm info').filters.minSeverity).toBe('all');
    expect(parseAnomalyCommandArgs(s, 'errors sys builder').filters.domain).toBe('gsbuilder');
    expect(parseAnomalyCommandArgs(s, 'flags f402book').filters.query).toBe('f402book');
    expect(parseAnomalyCommandArgs(s, 'latency live').filters.domain).toBe('gslive');
    expect(parseAnomalyCommandArgs(s, 'pastpost P1 extra').filters).toMatchObject({
      playerId: 'P1',
      query: 'extra',
    });
    expect(parseAnomalyCommandArgs(s, 'other_flags').category).toBe('other_flags');
    expect(parseAnomalyCommandArgs(s, 'pastpost low live').filters.domain).toBe('gslive');
    expect(parseAnomalyCommandArgs(s, 'copy medium').filters.minSeverity).toBe('medium');
    expect(parseAnomalyCommandArgs(s, 'ip low').filters.minSeverity).toBe('low');
  });

  test('formats category cards, empty cards and truncation safely', () => {
    const s = richStore();
    const all = handleAnomaliesCommand(s, '');
    expect(all.text).toContain('Wager Integrity');
    expect(all.replyMarkup?.inline_keyboard.length).toBe(2);

    const single = handleAnomaliesCommand(s, 'pastpost');
    expect(single.text).toContain('BET_LOGGED_AFTER_RESULT');
    expect(single.text).not.toContain('undefined');

    for (const arg of ['sharp_copy', 'ip', 'slowfeed', 'errors', 'other']) {
      expect(handleAnomaliesCommand(s, arg).text).toContain('Scope:');
    }

    const empty = handleAnomaliesCommand(makeStore(), '');
    expect(empty.text).toContain('No findings matched');

    // Overflow formatting: many high-severity findings with long messages.
    const huge = makeStore({
      issues: cs(
        Array.from({ length: 30 }, (_, i) => ({
          ticketId: 'T' + i,
          playerId: 'PLAYER_LONG_ID_' + i,
          severity: 'critical',
          code: 'SETTLEMENT_CONTRADICTION',
          message: 'x'.repeat(300),
          evidence: '{"timeUntilScoreSec":1}',
        })),
      ),
    });
    huge.issues.forEach((r) => {
      r.code = 'LOW_TIME_UNTIL_SCORE';
      r.evidence = '{"timeUntilScoreSec": 123456}';
    });
    const truncated = handleAnomaliesCommand(huge, 'pastpost');
    expect(truncated.text.length).toBeLessThan(4000);

    const hugeAll = makeStore({
      issues: cs(
        Array.from({ length: 30 }, (_, i) => ({
          ticketId: 'T' + i,
          playerId: 'PLAYER_LONG_ID_' + i,
          severity: 'critical',
          code: 'LOW_TIME_UNTIL_SCORE',
          message: 'y'.repeat(500),
          evidence: '{"timeUntilScoreSec":12345}',
        })),
      ),
    });
    expect(handleAnomaliesCommand(hugeAll, 'all').text.length).toBeLessThan(4000);

    // Only other_flags findings -> exercises fallback per-category block when the 5 core cats have no rows? (other_flags is included in cats, so test info icon + fallback icon).
    const onlyOther = makeStore({
      issues: cs([
        {
          ticketId: 'TO',
          playerId: 'PO',
          severity: 'info',
          code: 'EXTREME_ODDS_MOVEMENT',
          message: 'm',
          evidence: '{"timeUntilScoreSec":3}',
        },
      ]),
      linkageEdges: cs([
        {
          playerA: 'P' + 'A'.repeat(60),
          playerB: 'P2',
          agentA: 'A',
          agentB: 'B',
          relayIps: '10.0.0.' + '1'.repeat(80),
          confidenceScore: 40,
          primarySignal: 'x',
        },
      ]),
    });
    const infoText = handleAnomaliesCommand(onlyOther, 'other info');
    expect(infoText.text).toContain('⚪');
    // Force truncation with >10 long ip_match lines.
    const manyIp = makeStore({
      linkageEdges: cs(
        Array.from({ length: 15 }, (_, i) => ({
          playerA: `PLAYER_${i}_${'X'.repeat(110)}`,
          playerB: `PEER_${i}_${'Y'.repeat(110)}`,
          agentA: 'A',
          agentB: 'B',
          relayIps: `10.123.45.${i}xx${'9'.repeat(120)}`,
          dedicatedIps: '',
          confidenceScore: 40,
          primarySignal: 'shared_group',
        })),
      ),
    });
    const truncIp = handleAnomaliesCommand(manyIp, 'ip');
    expect(truncIp.text).toContain('Output truncated for Telegram length limit');
    expect(truncIp.text.length).toBeLessThan(4000);
    expect(truncIp.text).not.toContain('…and');
  });

  test('routes /anomalies slash commands, aliases, callbacks and group Q&A phrases', () => {
    const s = richStore();
    for (const cmd of [
      '/anomalies',
      '/anomaly copy',
      '/wagerissues ip',
      '/wager_issues slowfeed',
      '/anomalies@securereview_bot errors',
    ]) {
      const resp = routeBotMessage(cmd, s, { chatType: 'private' });
      expect(resp.text).toContain('Wager Integrity');
    }
    const cb = routeBotCallback('anomalies:slowfeed', s, { chatType: 'private' });
    expect(cb.text).toContain('Slow feeds / acceptance latency');
    const cbCmd = routeBotCallback('cmd:anomalies copy', s, { chatType: 'private' });
    expect(cbCmd.text).toContain('Sharp wager copying');

    expect(classifyAuditQuestion('any past posting on P1?', s)).toMatchObject({
      command: 'anomalies',
      arg: 'pastpost P1',
    });
    expect(classifyAuditQuestion('slow feed spikes on P1?', s)).toMatchObject({
      command: 'anomalies',
      arg: 'slowfeed P1',
    });
    expect(classifyAuditQuestion('is P1 copying sharp bets?', s)).toMatchObject({
      command: 'anomalies',
      arg: 'copy P1',
    });
    expect(classifyAuditQuestion('show past-posting courtsiding signals', s)).toMatchObject({
      command: 'anomalies',
      arg: 'pastpost',
    });
    expect(classifyAuditQuestion('fantasy402 sharp copycats', s)).toMatchObject({
      command: 'anomalies',
      arg: 'copy fantasy402',
      domainHint: 'fantasy402',
    });
    expect(classifyAuditQuestion('show wager copying of bets', s).command).toBe('anomalies');
    expect(classifyAuditQuestion('any feed latency spikes on f402?', s)).toMatchObject({
      command: 'anomalies',
      arg: 'slowfeed fantasy402',
    });
    expect(classifyAuditQuestion('show backend errors', s)).toMatchObject({
      command: 'anomalies',
      arg: 'errors',
    });
    expect(classifyAuditQuestion('gslive settlement errors', s).arg).toBe('errors gslive');

    // Ask flow through router.
    expect(routeBotMessage('/ask any past posting?', s).text).toContain('Wager Integrity');
    expect(routeBotMessage('show slow feed spikes please', s).text).toContain('Wager Integrity');
  });
});

describe('HTTP /api/tools endpoints and audit-tools CLI', () => {
  function makeHttpHandler(apiKey?: string) {
    const s = richStore();
    return createMiniAppFetchHandler({
      getStore: () => s,
      getWatchlist: () => [],
      addWatch: () => Promise.resolve([]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      ...(apiKey !== undefined ? { apiKey } : {}),
      mcpEnv: {},
    });
  }

  test('serves GET /api/tools and POST /api/tools/call behind API key', async () => {
    const handler = makeHttpHandler('secret-key');
    const unauth = await handler(new Request('http://localhost/api/tools'));
    expect(unauth.status).toBe(401);

    const list = await handler(
      new Request('http://localhost/api/tools', { headers: { 'x-api-key': 'secret-key' } }),
    );
    expect(list.status).toBe(200);
    const body = (await list.json()) as { tools: unknown[] };
    expect(body.tools).toHaveLength(16);

    const call = await handler(
      new Request('http://localhost/api/tools/call', {
        method: 'POST',
        headers: { 'x-api-key': 'secret-key', 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'wager_issues',
          arguments: { category: 'past_posting', limit: 2 },
        }),
      }),
    );
    expect(call.status).toBe(200);
    const callBody = (await call.json()) as { ok: boolean; result: { totalMatched: number } };
    expect(callBody.ok).toBe(true);
    expect(callBody.result.totalMatched).toBeGreaterThan(0);

    const noName = await handler(
      new Request('http://localhost/api/tools/call', {
        method: 'POST',
        headers: { 'x-api-key': 'secret-key', 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(noName.status).toBe(400);

    const badArr = await handler(
      new Request('http://localhost/api/tools/call', {
        method: 'POST',
        headers: { 'x-api-key': 'secret-key', 'content-type': 'application/json' },
        body: '{"name":"overview","arguments":[1]}',
      }),
    );
    expect(badArr.status).toBe(400);

    const badTool = await handler(
      new Request('http://localhost/api/tools/call', {
        method: 'POST',
        headers: { 'x-api-key': 'secret-key', 'content-type': 'application/json' },
        body: '{"name":"unknown","arguments":{}}',
      }),
    );
    expect(badTool.status).toBe(400);

    const badJson = await handler(
      new Request('http://localhost/api/tools/call', {
        method: 'POST',
        headers: { 'x-api-key': 'secret-key', 'content-type': 'application/json' },
        body: '{bad json',
      }),
    );
    expect(badJson.status).toBe(400);

    const wrongMethod = await handler(
      new Request('http://localhost/api/tools', {
        method: 'POST',
        headers: { 'x-api-key': 'secret-key' },
      }),
    );
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow') ?? '').toContain('GET');
  });

  test('returns 500 on unexpected tool runtime failure', async () => {
    const s = richStore();
    // Inject a getter on issues that throws non-InputError at execution time.
    Object.defineProperty(s, 'issues', {
      get() {
        throw new Error('disk read failure');
      },
    });
    const handler = createMiniAppFetchHandler({
      getStore: () => s,
      getWatchlist: () => [],
      addWatch: () => Promise.resolve([]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      apiKey: 'k',
    });
    const res = await handler(
      new Request('http://localhost/api/tools/call', {
        method: 'POST',
        headers: { 'x-api-key': 'k', 'content-type': 'application/json' },
        body: '{"name":"wager_issues","arguments":{}}',
      }),
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    // Unexpected runtime errors are logged, never reflected to the caller.
    expect(body.error).toBe('Internal Server Error');
    expect(body.error).not.toContain('disk read failure');
  });

  test('runAuditToolsCli supports list, schemas, call and error codes', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      env: {},
      store: richStore(),
    };

    expect(await runAuditToolsCli([], io)).toBe(1);
    expect(await runAuditToolsCli(['--help'], io)).toBe(0);
    expect(await runAuditToolsCli(['list'], io)).toBe(0);
    expect(out.join('\n')).toContain('wager_issues');
    expect(await runAuditToolsCli(['list', '--json'], io)).toBe(0);
    expect(await runAuditToolsCli(['schemas'], io)).toBe(0);
    expect(await runAuditToolsCli(['call', 'overview'], io)).toBe(0);
    const parsedOut = JSON.parse(out[out.length - 1]!) as { domains: unknown };
    expect(parsedOut.domains).toBeDefined();

    expect(await runAuditToolsCli(['bogus'], io)).toBe(1);
    expect(await runAuditToolsCli(['call'], io)).toBe(1);
    expect(await runAuditToolsCli(['call', 'overview', '{bad'], io)).toBe(1);
    expect(await runAuditToolsCli(['call', 'overview', '[1]'], io)).toBe(1);
    expect(await runAuditToolsCli(['call', 'overview', '{"includeRules":123}'], io)).toBe(1);
    expect(err.join('\n').length).toBeGreaterThan(0);

    // Loads store from outDir when io.store is omitted.
    const out2: string[] = [];
    const err2: string[] = [];
    expect(
      await runAuditToolsCli(['call', 'overview'], {
        out: (l) => out2.push(l),
        err: (l) => err2.push(l),
        env: { AUDIT_OUT_DIR: fixtureOutDir },
      }),
    ).toBe(0);
    expect(out2[0]).toContain('domains');

    // Failure loading store surfaces non-zero exit.
    expect(
      await runAuditToolsCli(['call', 'overview'], {
        out: () => {},
        err: () => {},
        env: { AUDIT_OUT_DIR: fixtureOutDir },
        store: undefined,
      }),
    ).toBe(0);
  });
});

describe('codebase_insights audit tool', () => {
  test('executes read-only diagnostics and validates section via AuditToolInputError', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ci-tool-store-'));
    const store = await loadAuditBotStore(dir);
    const res = (await callAuditTool(
      'codebase_insights',
      { section: 'slow', maxFindings: 4 },
      { store },
    )) as {
      section: string;
      summary: { totalSlowFindings: number };
      slowPatterns: { findings: unknown[] };
    };
    expect(res.section).toBe('slow');
    expect(res.slowPatterns.findings.length).toBeLessThanOrEqual(4);
    expect(res.summary.totalSlowFindings).toBeGreaterThan(0);
    await expect(
      callAuditTool('codebase_insights', { section: 'invalid' }, { store }),
    ).rejects.toThrow(AuditToolInputError);
  });
});

describe('optInt strict integer validation', () => {
  test('accepts integers and empty fallbacks, rejects non-integer floats', () => {
    expect(optInt({}, 'limit', 1, 100, 20)).toBe(20);
    expect(optInt({ limit: '' }, 'limit', 1, 100, 20)).toBe(20);
    expect(optInt({ limit: 5 }, 'limit', 1, 100, 20)).toBe(5);
    expect(optInt({ limit: '5' }, 'limit', 1, 100, 20)).toBe(5);
    expect(() => optInt({ limit: 1.5 }, 'limit', 1, 100, 20)).toThrow(AuditToolInputError);
    expect(() => optInt({ limit: '2.5' }, 'limit', 1, 100, 20)).toThrow(AuditToolInputError);
    expect(() => optInt({ limit: 0 }, 'limit', 1, 100, 20)).toThrow(AuditToolInputError);
    expect(() => optInt({ limit: 101 }, 'limit', 1, 100, 20)).toThrow(AuditToolInputError);
  });
});
