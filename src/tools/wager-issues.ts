import {
  WAGER_ISSUE_CATEGORIES,
  WAGER_SIGNAL_CATALOG,
  type WagerIssueCategory,
  type WagerSignalInfo,
} from '../audit/audit-tool-definitions.ts';
import { AUDIT_DOMAIN_ADAPTER_LIST, type AuditDomainId } from '../audit/domains.ts';
import { isKnownRelayOrCgnatIp } from '../audit/linkage.ts';
import type { AuditBotStore } from '../bot/store.ts';
import { toFiniteNumber as num } from '../core/coerce.ts';
import { median } from '../core/format-math.ts';
import {
  agentForPlayer,
  numOrNull,
  optEnum,
  optInt,
  optNum,
  optStr,
  percentile,
  primitiveMetrics,
  splitTokens,
  str,
  toolPolicy,
  toSeverityLabel,
  uniqueNonEmpty,
} from './shared.ts';
import type { SeverityLabel } from './types.ts';

export interface WagerIssueFinding {
  category: WagerIssueCategory;
  severity: SeverityLabel;
  domain: AuditDomainId | 'cross-domain';
  code: string;
  title: string;
  message: string;
  playerIds: string[];
  agents: string[];
  ticketIds: string[];
  eventIds: string[];
  ips: string[];
  metrics: Record<string, string | number | null>;
}

export interface WagerIssuesQuery {
  category?: string;
  playerId?: string;
  ip?: string;
  eventId?: string;
  agent?: string;
  domain?: string;
  minSeverity?: string;
  minConfidence?: number;
  code?: string;
  query?: string;
  limit?: number;
  policyProfile?: string;
  policyOverrides?: Record<string, unknown>;
}

const SEVERITY_RANK: Record<SeverityLabel, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};

function signalInfo(code: string): WagerSignalInfo {
  return (
    WAGER_SIGNAL_CATALOG[code] ?? {
      label: code,
      meaning: `Rule/signal code ${code} from loaded audit outputs.`,
      recommendation:
        'Inspect the row metrics, related tickets and player dossier for corroboration.',
    }
  );
}

function categorizeGsIssue(code: string): WagerIssueCategory {
  if (
    code === 'LOW_TIME_UNTIL_SCORE' ||
    code === 'ACCEPT_DELAY_BYPASS' ||
    code === 'BET_LOGGED_AFTER_RESULT'
  ) {
    return 'past_posting';
  }
  if (
    code === 'ACCEPT_LATENCY_SPIKE' ||
    code === 'SUPPLEMENTAL_CONFIRMATION_MISMATCH' ||
    code === 'SGP_STALE_CORRELATION'
  ) {
    return 'slow_feed';
  }
  if (
    code === 'EXTREME_ODDS_MOVEMENT' ||
    code === 'MISSING_EVENT_METADATA' ||
    code === 'MANUAL_LINE_WAGER'
  ) {
    return 'other_flags';
  }
  return 'system_error';
}

function categorizePpmIssue(code: string): WagerIssueCategory {
  if (code === 'PPM_REVERSED_CREDIT_REGRADE' || code === 'PPM_PAYOUT_EXCEEDS_TO_WIN') {
    return 'system_error';
  }
  return 'other_flags';
}

function categorizeF402Rule(rule: string): WagerIssueCategory {
  if (rule === 'clone_bet' || rule === 'batch_replay') return 'sharp_copy';
  return 'other_flags';
}

function buildWagerFindings(store: AuditBotStore): WagerIssueFinding[] {
  const findings: WagerIssueFinding[] = [];

  for (const row of store.issues) {
    const code = str(row.code) || 'UNKNOWN';
    findings.push({
      category: categorizeGsIssue(code),
      severity: toSeverityLabel(row.severity, 'medium'),
      domain: 'gslive',
      code,
      title: signalInfo(code).label,
      message: str(row.message),
      playerIds: uniqueNonEmpty([row.playerId]),
      agents: uniqueNonEmpty([agentForPlayer(store, str(row.playerId))]),
      ticketIds: uniqueNonEmpty([row.ticketId, row.betId && `bet:${row.betId}`]),
      eventIds: uniqueNonEmpty([row.eventId]),
      ips: [],
      metrics: primitiveMetrics(row.evidence, {
        sport: str(row.sport),
        marketKind: str(row.marketKind),
        market: str(row.market),
      }),
    });
  }

  for (const row of store.gsEvidence) {
    const delay = num(row.configuredDelay);
    const acc = numOrNull(row.acceptLatencySec);
    if (delay <= 0 || acc === null || acc < -1) continue;
    const delta = acc - delay;
    if (delta >= -2) continue;
    const pid = str(row.playerId);
    findings.push({
      category: 'past_posting',
      severity: 'medium',
      domain: 'gslive',
      code: 'ACCEPT_DELAY_BYPASS_EVIDENCE',
      title: signalInfo('ACCEPT_DELAY_BYPASS_EVIDENCE').label,
      message: `Evidence sample accepted in ${acc}s vs ${delay}s configured delay (delta ${Math.round(delta * 100) / 100}s).`,
      playerIds: uniqueNonEmpty([pid]),
      agents: uniqueNonEmpty([str(row.agent), agentForPlayer(store, pid)]),
      ticketIds: uniqueNonEmpty([row.ticketId, row.ticketNumber]),
      eventIds: uniqueNonEmpty([row.ticketEventId]),
      ips: [],
      metrics: {
        configuredDelay: delay,
        acceptLatencySec: acc,
        deltaSec: Math.round(delta * 100) / 100,
        bet: numOrNull(row.bet),
        groupResult: numOrNull(row.groupResult),
        acceptMode: str(row.acceptMode),
        supplementalState: str(row.supplementalState),
        feedSource: str(row.feedSource),
        isMaxLimit: str(row.isMaxLimit),
      },
    });
  }

  for (const row of store.ppmIssues) {
    const code = str(row.code) || 'UNKNOWN';
    findings.push({
      category: categorizePpmIssue(code),
      severity: toSeverityLabel(row.severity, 'medium'),
      domain: 'gsbuilder',
      code,
      title: signalInfo(code).label,
      message: str(row.message),
      playerIds: uniqueNonEmpty([row.playerId]),
      agents: uniqueNonEmpty([agentForPlayer(store, str(row.playerId))]),
      ticketIds: uniqueNonEmpty([row.ticket, row.legId]),
      eventIds: uniqueNonEmpty([row.eventId]),
      ips: [],
      metrics: {
        sport: str(row.sport),
        league: str(row.league),
        marketId: str(row.marketId),
        marketKind: str(row.marketKind),
        risk: numOrNull(row.risk),
        toWin: numOrNull(row.toWin),
        result: numOrNull(row.result),
        ev: numOrNull(row.ev),
      },
    });
  }

  for (const row of store.fantasy402Flags) {
    const code = str(row.rule || row.code) || 'UNKNOWN';
    findings.push({
      category: categorizeF402Rule(code),
      severity: toSeverityLabel(row.severity, 'low'),
      domain: 'fantasy402',
      code,
      title: signalInfo(code).label,
      message: str(row.message),
      playerIds: uniqueNonEmpty(splitTokens(row.playerIds || row.playerId)),
      agents: uniqueNonEmpty([row.agent]),
      ticketIds: uniqueNonEmpty(splitTokens(row.wagerNumbers)),
      eventIds: uniqueNonEmpty([row.eventId]),
      ips: [],
      metrics: {
        market: str(row.market),
        marketId: str(row.marketId),
        crossDomainFlagged: str(row.crossDomainFlagged),
      },
    });
  }

  for (const r of store.ppmCoBetLinks) {
    const conf = num(r.confidenceScore);
    const dedIp = str(r.ipCrossRefStatus) === 'dedicated_ip_match';
    findings.push({
      category: 'sharp_copy',
      severity: dedIp && conf >= 80 ? 'high' : conf >= 60 ? 'medium' : 'low',
      domain: 'gsbuilder',
      code: 'PPM_COBET_FOLLOWER_LINK',
      title: signalInfo('PPM_COBET_FOLLOWER_LINK').label,
      message: `${str(r.sharpPlayerId)} -> ${str(r.peerPlayerId)}: ${str(r.matchingPlays)} matching plays, ${str(r.timingRole)}, med delta ${str(r.medianDeltaSec)}s, mechanism=${str(r.mechanism)}.`,
      playerIds: uniqueNonEmpty([r.sharpPlayerId, r.peerPlayerId]),
      agents: uniqueNonEmpty([r.sharpAgent, r.peerAgent]),
      ticketIds: [],
      eventIds: [],
      ips: uniqueNonEmpty([...splitTokens(r.dedicatedSharedIps), ...splitTokens(r.relaySharedIps)]),
      metrics: {
        sharpPlayerId: str(r.sharpPlayerId),
        peerPlayerId: str(r.peerPlayerId),
        matchingPlays: numOrNull(r.matchingPlays),
        distinctEvents: numOrNull(r.distinctEvents),
        syncWithin60s: numOrNull(r.syncWithin60s),
        syncWithin300s: numOrNull(r.syncWithin300s),
        peerBeforeCount: numOrNull(r.peerBeforeCount),
        peerAfterCount: numOrNull(r.peerAfterCount),
        medianDeltaSec: numOrNull(r.medianDeltaSec),
        timingRole: str(r.timingRole),
        mechanism: str(r.mechanism),
        confidenceScore: numOrNull(r.confidenceScore),
        ipCrossRefStatus: str(r.ipCrossRefStatus),
        dedicatedSharedIps: str(r.dedicatedSharedIps),
        relaySharedIps: str(r.relaySharedIps),
        sameAgent: str(r.sameAgent),
        sameHandleStem: str(r.sameHandleStem),
        worseForFollowerCount: numOrNull(r.worseForFollowerCount),
        sharedCombinedProfit: numOrNull(r.sharedCombinedProfit),
      },
    });

    const status = str(r.ipCrossRefStatus);
    const hasDed = str(r.dedicatedSharedIps).trim() !== '';
    const hasRelay = str(r.relaySharedIps).trim() !== '';
    if (hasDed || hasRelay || status === 'dedicated_ip_match' || status === 'relay_ip_match') {
      const isDed = hasDed || status === 'dedicated_ip_match';
      const code = isDed ? 'IP_DEDICATED_MATCH' : 'IP_RELAY_MATCH';
      findings.push({
        category: 'ip_match',
        severity: isDed ? 'medium' : 'low',
        domain: 'gsbuilder',
        code,
        title: signalInfo(code).label,
        message: `PPM ${str(r.sharpPlayerId)} & ${str(r.peerPlayerId)} share ${isDed ? 'dedicated' : 'relay/NAT'} IP(s): ${isDed ? str(r.dedicatedSharedIps) : str(r.relaySharedIps)} (${str(r.matchingPlays)} matching plays, ${str(r.timingRole)}).`,
        playerIds: uniqueNonEmpty([r.sharpPlayerId, r.peerPlayerId]),
        agents: uniqueNonEmpty([r.sharpAgent, r.peerAgent]),
        ticketIds: [],
        eventIds: [],
        ips: uniqueNonEmpty([
          ...splitTokens(r.dedicatedSharedIps),
          ...splitTokens(r.relaySharedIps),
        ]),
        metrics: {
          sharedIpClass: isDed ? 'dedicated' : 'relay_or_nat',
          matchingPlays: numOrNull(r.matchingPlays),
          medianDeltaSec: numOrNull(r.medianDeltaSec),
          timingRole: str(r.timingRole),
          confidenceScore: numOrNull(r.confidenceScore),
          sameAgent: str(r.sameAgent),
        },
      });
    }
  }

  for (const c of store.ppmCoBetChains) {
    findings.push({
      category: 'sharp_copy',
      severity: num(c.memberCount) >= 4 || num(c.tightSync60s) >= 10 ? 'high' : 'medium',
      domain: 'gsbuilder',
      code: 'PPM_FIRING_CHAIN',
      title: signalInfo('PPM_FIRING_CHAIN').label,
      message: `${str(c.label)}: firing order ${str(c.firingSummary)} (${str(c.memberCount)} accounts, ${str(c.tightSync60s)} tight syncs <=60s).`,
      playerIds: uniqueNonEmpty(splitTokens(c.membersOrdered)),
      agents: uniqueNonEmpty(splitTokens(c.agents)),
      ticketIds: [],
      eventIds: [],
      ips: uniqueNonEmpty([...splitTokens(c.dedicatedIps), ...splitTokens(c.relayIps)]),
      metrics: {
        chainId: str(c.chainId),
        firingSummary: str(c.firingSummary),
        memberCount: numOrNull(c.memberCount),
        sharpCount: numOrNull(c.sharpCount),
        shadowCount: numOrNull(c.shadowCount),
        totalEdgeMatches: numOrNull(c.totalEdgeMatches),
        tightSync60s: numOrNull(c.tightSync60s),
        combinedProfit: numOrNull(c.combinedProfit),
      },
    });
  }

  for (const c of store.linkageClusters) {
    findings.push({
      category: 'sharp_copy',
      severity: num(c.flaggedCount) >= 3 ? 'high' : 'medium',
      domain: 'gslive',
      code: 'GS_LINKAGE_RING',
      title: signalInfo('GS_LINKAGE_RING').label,
      message: `${str(c.label)}: ${str(c.memberCount)} accounts (${str(c.shadowCount)} unflagged shadow peers), combined P&L ${str(c.combinedProfit)}.`,
      playerIds: uniqueNonEmpty(splitTokens(c.members)),
      agents: uniqueNonEmpty(splitTokens(c.agents)),
      ticketIds: [],
      eventIds: [],
      ips: uniqueNonEmpty(splitTokens(c.dedicatedIps)),
      metrics: {
        clusterId: str(c.clusterId),
        memberCount: numOrNull(c.memberCount),
        flaggedCount: numOrNull(c.flaggedCount),
        shadowCount: numOrNull(c.shadowCount),
        combinedProfit: numOrNull(c.combinedProfit),
        combinedRoi: numOrNull(c.combinedRoi),
        signals: str(c.signals),
      },
    });
  }

  for (const e of store.linkageEdges) {
    const ded = splitTokens(e.dedicatedIps);
    const relay = splitTokens(e.relayIps);
    if (ded.length === 0 && relay.length === 0) continue;
    const isDed = ded.length > 0;
    const code = isDed ? 'IP_DEDICATED_MATCH' : 'IP_RELAY_MATCH';
    findings.push({
      category: 'ip_match',
      severity: isDed ? 'medium' : 'low',
      domain: 'gslive',
      code,
      title: signalInfo(code).label,
      message: `gsLive edge ${str(e.playerA)} <-> ${str(e.playerB)} via ${isDed ? 'dedicated' : 'relay/NAT'} IP(s) (${ded.concat(relay).join(', ')}), confidence ${str(e.confidenceScore)}%, signal=${str(e.primarySignal)}.`,
      playerIds: uniqueNonEmpty([e.playerA, e.playerB]),
      agents: uniqueNonEmpty([e.agentA, e.agentB]),
      ticketIds: [],
      eventIds: [],
      ips: uniqueNonEmpty([...ded, ...relay]),
      metrics: {
        sharedIpClass: isDed ? 'dedicated' : 'relay_or_nat',
        dedicatedIps: str(e.dedicatedIps),
        relayIps: str(e.relayIps),
        confidenceScore: numOrNull(e.confidenceScore),
        confidenceTier: str(e.confidenceTier),
        primarySignal: str(e.primarySignal),
        combinedProfit: numOrNull(e.combinedProfit),
        syncCoBets: numOrNull(e.syncCoBets),
        minCoBetDeltaSec: numOrNull(e.minCoBetDeltaSec),
      },
    });
  }

  for (const sp of store.linkageShadowPeers) {
    const ips = splitTokens(sp.sharedDedicatedIps);
    if (ips.length === 0) continue;
    findings.push({
      category: 'ip_match',
      severity: num(sp.profit) > 0 ? 'medium' : 'low',
      domain: 'gslive',
      code: 'IP_DEDICATED_MATCH',
      title: signalInfo('IP_DEDICATED_MATCH').label,
      message: `Shadow/unflagged peer ${str(sp.playerId)} (${str(sp.agent)}) shares dedicated IP(s) ${ips.join(', ')} with flagged players ${str(sp.linkedFlaggedPlayers)}.`,
      playerIds: uniqueNonEmpty([sp.playerId, ...splitTokens(sp.linkedFlaggedPlayers)]),
      agents: uniqueNonEmpty([sp.agent]),
      ticketIds: [],
      eventIds: [],
      ips: uniqueNonEmpty(ips),
      metrics: {
        sharedIpClass: 'dedicated',
        shadowPlayerId: str(sp.playerId),
        linkedFlaggedPlayers: str(sp.linkedFlaggedPlayers),
        profit: numOrNull(sp.profit),
        roi: numOrNull(sp.roi),
        maxConfidence: numOrNull(sp.maxConfidence),
        whyUnflagged: str(sp.whyUnflagged),
      },
    });
  }

  for (const ev of store.ppmCoBetEvidence) {
    const ips = uniqueNonEmpty(splitTokens(ev.sharedIp));
    if (ips.length === 0) continue;
    findings.push({
      category: 'ip_match',
      severity: 'low',
      domain: 'gsbuilder',
      code: 'IP_CO_BET_EVIDENCE_PLAY',
      title: signalInfo('IP_CO_BET_EVIDENCE_PLAY').label,
      message: `Shared-IP play on event ${str(ev.eventId)}: leader ${str(ev.leaderId)} at ${str(ev.leaderBetTimeIso)} vs follower ${str(ev.followerId)} at ${str(ev.followerBetTimeIso)} (delta ${str(ev.deltaSec)}s).`,
      playerIds: uniqueNonEmpty([ev.sharpPlayerId, ev.peerPlayerId, ev.leaderId, ev.followerId]),
      agents: uniqueNonEmpty([ev.leaderAgent, ev.followerAgent]),
      ticketIds: [],
      eventIds: uniqueNonEmpty([ev.eventId]),
      ips,
      metrics: {
        pairKey: str(ev.pairKey),
        leaderId: str(ev.leaderId),
        followerId: str(ev.followerId),
        deltaSec: numOrNull(ev.deltaSec),
        leaderOdds: numOrNull(ev.leaderOdds),
        followerOdds: numOrNull(ev.followerOdds),
        oddsMove: numOrNull(ev.oddsMove),
        priceImpact: str(ev.priceImpact),
        sport: str(ev.sport),
        league: str(ev.league),
      },
    });
  }

  for (const r of store.playerBetlogMeta) {
    const minDelay = num(r.minDelaySec);
    const medAcc = num(r.medianAcceptLatencySec);
    const overrun = num(r.acceptOverrunLegs);
    const suppRej = num(r.suppRejectedLegs);
    const nonOmega = num(r.nonOmegaFeedLegs);
    const medianOverrun = minDelay > 0 ? medAcc - minDelay : 0;
    if (overrun <= 0 && suppRej < 3 && nonOmega < 2 && medianOverrun <= 3) continue;
    findings.push({
      category: 'slow_feed',
      severity: suppRej >= 10 || medianOverrun > 15 ? 'high' : 'medium',
      domain: 'gslive',
      code: 'FEED_PROFILE_LATENCY_PROFILE',
      title: signalInfo('FEED_PROFILE_LATENCY_PROFILE').label,
      message: `${str(r.playerId)} (profile ${str(r.primaryProfile)}): median accept ${medAcc}s vs min delay ${minDelay}s, overruns=${overrun}, suppRejected=${suppRej}, nonOmegaLegs=${nonOmega}.`,
      playerIds: uniqueNonEmpty([r.playerId]),
      agents: uniqueNonEmpty([r.agent]),
      ticketIds: [],
      eventIds: [],
      ips: [],
      metrics: {
        throttleStatus: str(r.throttleStatus),
        primaryProfile: str(r.primaryProfile),
        minDelaySec: minDelay,
        maxDelaySec: num(r.maxDelaySec),
        medianAcceptLatencySec: medAcc,
        maxAcceptLatencySec: num(r.maxAcceptLatencySec),
        acceptOverrunLegs: overrun,
        suppTriggerShare: numOrNull(r.suppTriggerShare),
        suppRejectedLegs: suppRej,
        nonOmegaFeedLegs: nonOmega,
        tickets: num(r.tickets),
        profit: num(r.profit),
      },
    });
  }

  const f402 = store.fantasy402Summary;
  const jobsTotal = num(f402.bridgeJobsTotal);
  if (jobsTotal > 0 && num(f402.bridgeJobsOk) < jobsTotal) {
    findings.push({
      category: 'system_error',
      severity: 'high',
      domain: 'fantasy402',
      code: 'F402_BRIDGE_JOBS_FAILING',
      title: signalInfo('F402_BRIDGE_JOBS_FAILING').label,
      message: `Fantasy402 bridge jobs OK ${str(f402.bridgeJobsOk)}/${str(jobsTotal)} as of ${str(f402.asOf)}.`,
      playerIds: [],
      agents: [],
      ticketIds: [],
      eventIds: [],
      ips: [],
      metrics: {
        bridgeJobsOk: num(f402.bridgeJobsOk),
        bridgeJobsTotal: jobsTotal,
        asOf: str(f402.asOf),
        source: str(f402.source),
      },
    });
  }
  if (num(f402.gatesFail) > 0) {
    findings.push({
      category: 'system_error',
      severity: 'high',
      domain: 'fantasy402',
      code: 'F402_RECON_GATES_FAILING',
      title: signalInfo('F402_RECON_GATES_FAILING').label,
      message: `Fantasy402 reconciliation gates failing: ${str(f402.gatesFail)} failed, ${str(f402.gatesPass)} passed.`,
      playerIds: [],
      agents: [],
      ticketIds: [],
      eventIds: [],
      ips: [],
      metrics: {
        gatesPass: num(f402.gatesPass),
        gatesFail: num(f402.gatesFail),
        gatesSkipped: num(f402.gatesSkipped),
      },
    });
  }
  if (num(f402.r2Total) > 0 && num(f402.r2Fresh) < num(f402.r2Total)) {
    findings.push({
      category: 'system_error',
      severity: 'medium',
      domain: 'fantasy402',
      code: 'F402_R2_SNAPSHOTS_STALE',
      title: signalInfo('F402_R2_SNAPSHOTS_STALE').label,
      message: `R2 snapshots fresh ${str(f402.r2Fresh)}/${str(f402.r2Total)} — stale ops data may skew flags.`,
      playerIds: [],
      agents: [],
      ticketIds: [],
      eventIds: [],
      ips: [],
      metrics: { r2Fresh: num(f402.r2Fresh), r2Total: num(f402.r2Total) },
    });
  }
  if (num(store.settlementSummary.mismatches) > 0) {
    findings.push({
      category: 'system_error',
      severity: 'high',
      domain: 'gslive',
      code: 'SETTLEMENT_ORACLE_MISMATCH',
      title: signalInfo('SETTLEMENT_ORACLE_MISMATCH').label,
      message: `Independent settlement oracle found ${str(store.settlementSummary.mismatches)} mismatches across ${str(store.settlementSummary.covered)} covered legs.`,
      playerIds: [],
      agents: [],
      ticketIds: [],
      eventIds: [],
      ips: [],
      metrics: {
        mismatches: num(store.settlementSummary.mismatches),
        covered: num(store.settlementSummary.covered),
        legs: num(store.settlementSummary.legs),
        coverageRate: numOrNull(store.settlementSummary.coverageRate),
      },
    });
  }

  if (store.connectionAudit) {
    for (const cf of store.connectionAudit.findings) {
      if (cf.severity !== 'critical' && cf.severity !== 'high') continue;
      findings.push({
        category: 'system_error',
        severity: cf.severity === 'critical' ? 'critical' : 'high',
        domain: 'cross-domain',
        code: 'INFRA_CONNECTION_AUDIT',
        title: signalInfo('INFRA_CONNECTION_AUDIT').label,
        message: `${cf.title} — ${cf.detail}`.slice(0, 420),
        playerIds: [],
        agents: [],
        ticketIds: [],
        eventIds: [],
        ips: [],
        metrics: {
          findingId: cf.id,
          infraCategory: cf.category,
          targetDomain: cf.domain,
          recommendation: cf.recommendation.slice(0, 240),
        },
      });
    }
  }

  return findings;
}

export interface SlowFeedContext {
  note: string;
  feedSourcesFromEvidence: Array<{
    feedSource: string;
    evidenceRows: number;
    medianAcceptSec: number;
    p90AcceptSec: number;
    overDelay20sCount: number;
    underDelay2sCount: number;
    suppNonAcceptedCount: number;
  }>;
  topProfileLatencyOutliers: Array<{
    playerId: string;
    agent: string;
    profile: string;
    throttleStatus: string;
    minDelaySec: number;
    medianAcceptLatencySec: number;
    maxAcceptLatencySec: number;
    acceptOverrunLegs: number;
    suppRejectedLegs: number;
    nonOmegaFeedLegs: number;
  }>;
  gradeLagP50ByState: {
    capturedAt: string | null;
    windowText: string;
    states: Array<{
      state: string;
      wagers: number;
      gradeLagP50: number | null;
    }>;
  } | null;
  betlogHeadline: {
    supplementalConfirmLegs: number;
    supplementalRejectedLegs: number;
    nonOmegaFeedLegs: number;
    elevatedBotDelayPlayers: number;
    heavyBotDelayPlayers: number;
    unthrottledSharpWinners: number;
  };
}

export interface WagerIssuesResult {
  policy: {
    profile: string;
    wagerMinSeverity: string;
    wagerMinConfidence: number;
  };
  generatedAt: unknown;
  loadedAt: string;
  filters: {
    category: WagerIssueCategory | 'all';
    playerId: string | null;
    ip: string | null;
    eventId: string | null;
    agent: string | null;
    domain: string;
    minSeverity: string;
    minConfidence: number | null;
    code: string | null;
    query: string | null;
    limit: number;
  };
  totalMatched: number;
  returned: number;
  byCategory: Record<WagerIssueCategory, number>;
  categoryTotals: Record<WagerIssueCategory, number>;
  severityCounts: Record<SeverityLabel, number>;
  byCode: Array<{
    code: string;
    category: WagerIssueCategory;
    count: number;
    label: string;
  }>;
  byCodeTotal: number;
  byCodeReturned: number;
  topPlayers: Array<{ playerId: string; count: number; agent: string }>;
  topPlayersTotal: number;
  topPlayersReturned: number;
  topIps: Array<{ ip: string; count: number; isKnownRelayOrCgnat: boolean }>;
  topIpsTotal: number;
  topIpsReturned: number;
  signalInfo: Record<string, WagerSignalInfo>;
  signalInfoTotal: number;
  signalInfoOmitted: number;
  slowFeedContext: SlowFeedContext;
  findings: WagerIssueFinding[];
}

function buildSlowFeedContext(store: AuditBotStore): SlowFeedContext {
  const byFeed = new Map<
    string,
    { latencies: number[]; rows: number; over20: number; under2: number; suppNonAccepted: number }
  >();
  for (const r of store.gsEvidence) {
    const feed = str(r.feedSource) || 'unknown';
    const entry = byFeed.get(feed) ?? {
      latencies: [],
      rows: 0,
      over20: 0,
      under2: 0,
      suppNonAccepted: 0,
    };
    entry.rows += 1;
    const acc = numOrNull(r.acceptLatencySec);
    const delay = num(r.configuredDelay);
    if (acc !== null) {
      entry.latencies.push(acc);
      if (delay > 0 && acc - delay > 20) entry.over20 += 1;
      if (delay > 0 && acc - delay < -2) entry.under2 += 1;
    }
    if (str(r.supplementalState) && str(r.supplementalState) !== 'ACCEPTED') {
      entry.suppNonAccepted += 1;
    }
    byFeed.set(feed, entry);
  }
  const feedSources = [...byFeed.entries()]
    .map(([feedSource, e]) => ({
      feedSource,
      evidenceRows: e.rows,
      medianAcceptSec: Math.round(median(e.latencies) * 100) / 100,
      p90AcceptSec: Math.round(percentile(e.latencies, 90) * 100) / 100,
      overDelay20sCount: e.over20,
      underDelay2sCount: e.under2,
      suppNonAcceptedCount: e.suppNonAccepted,
    }))
    .sort((a, b) => b.p90AcceptSec - a.p90AcceptSec);

  const profileOutliers = [...store.playerBetlogMeta]
    .filter(
      (r) =>
        num(r.acceptOverrunLegs) > 0 ||
        num(r.suppRejectedLegs) >= 3 ||
        num(r.nonOmegaFeedLegs) >= 2,
    )
    .sort(
      (a, b) =>
        num(b.acceptOverrunLegs) +
        num(b.suppRejectedLegs) * 2 +
        num(b.nonOmegaFeedLegs) -
        (num(a.acceptOverrunLegs) + num(a.suppRejectedLegs) * 2 + num(a.nonOmegaFeedLegs)),
    )
    .slice(0, 8)
    .map((r) => ({
      playerId: str(r.playerId),
      agent: str(r.agent),
      profile: str(r.primaryProfile),
      throttleStatus: str(r.throttleStatus),
      minDelaySec: num(r.minDelaySec),
      medianAcceptLatencySec: num(r.medianAcceptLatencySec),
      maxAcceptLatencySec: num(r.maxAcceptLatencySec),
      acceptOverrunLegs: num(r.acceptOverrunLegs),
      suppRejectedLegs: num(r.suppRejectedLegs),
      nonOmegaFeedLegs: num(r.nonOmegaFeedLegs),
    }));

  const r2 = store.winnerBreakdownSummary?.r2StateRollup ?? null;
  return {
    note: 'gsEvidence is a per-player sample for top evidence tickets, not the full ticket stream; full-stream delays/overruns come from player_betlog_meta and betlog_summary.',
    feedSourcesFromEvidence: feedSources,
    topProfileLatencyOutliers: profileOutliers,
    gradeLagP50ByState: r2
      ? {
          capturedAt: r2.capturedAt,
          windowText: r2.windowText,
          states: r2.states.map((s) => ({
            state: s.state,
            wagers: s.wagers,
            gradeLagP50: s.gradeLagP50,
          })),
        }
      : null,
    betlogHeadline: {
      supplementalConfirmLegs: num(store.betlogSummary.supplementalConfirmLegs),
      supplementalRejectedLegs: num(store.betlogSummary.supplementalRejectedLegs),
      nonOmegaFeedLegs: num(store.betlogSummary.nonOmegaFeedLegs),
      elevatedBotDelayPlayers: num(store.betlogSummary.elevatedBotDelayPlayers),
      heavyBotDelayPlayers: num(store.betlogSummary.heavyBotDelayPlayers),
      unthrottledSharpWinners: num(store.betlogSummary.unthrottledSharpWinners),
    },
  };
}

export function queryWagerIssues(
  store: AuditBotStore,
  input: WagerIssuesQuery = {},
): WagerIssuesResult {
  const args = input as Record<string, unknown>;
  const { policy } = toolPolicy(args);
  const category = optEnum(args, 'category', ['all', ...WAGER_ISSUE_CATEGORIES], 'all') as
    WagerIssueCategory | 'all';
  const playerId = optStr(args, 'playerId', 80)?.toUpperCase();
  const ip = optStr(args, 'ip', 64)?.toLowerCase();
  const eventId = optStr(args, 'eventId', 80);
  const agent = optStr(args, 'agent', 80)?.toLowerCase();
  const domain = optEnum(
    args,
    'domain',
    ['all', ...AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.spec.id), 'cross-domain'],
    'all',
  );
  const minSeverity = optEnum(
    args,
    'minSeverity',
    ['all', 'critical', 'high', 'medium', 'low', 'info'],
    policy.wagerMinSeverity,
  ) as SeverityLabel | 'all';
  const minConfidence =
    args.minConfidence === undefined && policy.wagerMinConfidence > 0
      ? policy.wagerMinConfidence
      : optNum(args, 'minConfidence', 0, 100, undefined);
  const code = optStr(args, 'code', 80)?.toLowerCase();
  const query = optStr(args, 'query', 160)?.toLowerCase();
  const limit = optInt(args, 'limit', 1, 200, 25);
  const minRank = minSeverity === 'all' ? -1 : SEVERITY_RANK[minSeverity];

  const allFindings = buildWagerFindings(store);
  const matchesNonCategoryFilters = (f: WagerIssueFinding): boolean => {
    if (SEVERITY_RANK[f.severity] < minRank) return false;
    if (playerId && !f.playerIds.some((p) => p.toUpperCase() === playerId)) return false;
    if (ip && !f.ips.some((candidate) => candidate.toLowerCase().includes(ip))) return false;
    if (eventId && !f.eventIds.some((ev) => ev === eventId || ev.includes(eventId))) return false;
    if (agent && !f.agents.some((a) => a.toLowerCase().includes(agent))) return false;
    if (domain !== 'all' && f.domain !== domain) return false;
    if (minConfidence !== undefined) {
      const conf = f.metrics.confidenceScore;
      if (typeof conf === 'number' && conf < minConfidence) return false;
    }
    if (code && !f.code.toLowerCase().includes(code)) return false;
    if (query) {
      const hay = [
        f.code,
        f.title,
        f.message,
        f.playerIds.join(' '),
        f.agents.join(' '),
        f.ticketIds.join(' '),
        f.eventIds.join(' '),
        f.ips.join(' '),
        JSON.stringify(f.metrics),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  };

  const categoryTotals: Record<WagerIssueCategory, number> = {
    past_posting: 0,
    sharp_copy: 0,
    ip_match: 0,
    slow_feed: 0,
    system_error: 0,
    other_flags: 0,
  };
  const filtered: WagerIssueFinding[] = [];
  for (const f of allFindings) {
    if (!matchesNonCategoryFilters(f)) continue;
    categoryTotals[f.category] += 1;
    if (category === 'all' || f.category === category) filtered.push(f);
  }

  filtered.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (rankDiff !== 0) return rankDiff;
    const ca = typeof a.metrics.confidenceScore === 'number' ? a.metrics.confidenceScore : 0;
    const cb = typeof b.metrics.confidenceScore === 'number' ? b.metrics.confidenceScore : 0;
    if (cb !== ca) return cb - ca;
    return (
      a.code.localeCompare(b.code) || (a.playerIds[0] ?? '').localeCompare(b.playerIds[0] ?? '')
    );
  });

  const byCategory: Record<WagerIssueCategory, number> = {
    past_posting: 0,
    sharp_copy: 0,
    ip_match: 0,
    slow_feed: 0,
    system_error: 0,
    other_flags: 0,
  };
  const byCodeMap = new Map<
    string,
    { code: string; category: WagerIssueCategory; count: number; label: string }
  >();
  const severityCounts: Record<SeverityLabel, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  const playerCounts = new Map<string, number>();
  const ipCounts = new Map<string, number>();
  const presentCodes = new Map<string, WagerSignalInfo>();

  for (const f of filtered) {
    byCategory[f.category] += 1;
    severityCounts[f.severity] += 1;
    const entry = byCodeMap.get(f.code) ?? {
      code: f.code,
      category: f.category,
      count: 0,
      label: f.title,
    };
    entry.count += 1;
    byCodeMap.set(f.code, entry);
    for (const pid of new Set(f.playerIds)) playerCounts.set(pid, (playerCounts.get(pid) ?? 0) + 1);
    for (const address of new Set(f.ips)) ipCounts.set(address, (ipCounts.get(address) ?? 0) + 1);
    if (presentCodes.size < 30 && !presentCodes.has(f.code)) {
      const info = signalInfo(f.code);
      presentCodes.set(f.code, {
        label: info.label,
        meaning: info.meaning,
        recommendation: info.recommendation,
      });
    }
  }

  const byCode = [...byCodeMap.values()].sort((a, b) => b.count - a.count).slice(0, 20);
  const topPlayers = [...playerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([player, count]) => ({ playerId: player, count, agent: agentForPlayer(store, player) }));
  const topIps = [...ipCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([address, count]) => ({
      ip: address,
      count,
      isKnownRelayOrCgnat: isKnownRelayOrCgnatIp(address),
    }));

  return {
    policy: {
      profile: policy.id,
      wagerMinSeverity: policy.wagerMinSeverity,
      wagerMinConfidence: policy.wagerMinConfidence,
    },
    generatedAt: store.runSummary.generatedAt ?? null,
    loadedAt: store.loadedAt,
    filters: {
      category,
      playerId: playerId ?? null,
      ip: ip ?? null,
      eventId: eventId ?? null,
      agent: agent ?? null,
      domain,
      minSeverity,
      minConfidence: minConfidence ?? null,
      code: code ?? null,
      query: query ?? null,
      limit,
    },
    totalMatched: filtered.length,
    returned: Math.min(limit, filtered.length),
    byCategory,
    categoryTotals,
    severityCounts,
    byCode,
    byCodeTotal: byCodeMap.size,
    byCodeReturned: byCode.length,
    topPlayers,
    topPlayersTotal: playerCounts.size,
    topPlayersReturned: topPlayers.length,
    topIps,
    topIpsTotal: ipCounts.size,
    topIpsReturned: topIps.length,
    signalInfo: Object.fromEntries(presentCodes),
    signalInfoTotal: presentCodes.size,
    signalInfoOmitted: Math.max(0, byCodeMap.size - presentCodes.size),
    slowFeedContext: buildSlowFeedContext(store),
    findings: filtered.slice(0, limit),
  };
}
