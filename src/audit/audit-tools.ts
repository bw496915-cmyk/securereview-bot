import type { BotResponse, BotRouteContext } from '../bot/bot-types.ts';
import { median } from '../core/format-math.ts';
export type BotRouterFn = (
  text: string,
  store: AuditBotStore,
  ctx?: BotRouteContext,
) => BotResponse;
import { buildCustomerFlagBreakdown } from '../bot/player-explainer.ts';
import {
  type AuditBotStore,
  type CsvRecord,
  getOrBuildStoreProfilingDataset,
} from '../bot/store.ts';
import { toFiniteNumber as num } from '../core/coerce.ts';
import { runCloudflareConnectionAudit } from '../mcp/cloudflare-audit.ts';
import {
  buildManagerToolsApplyPlan,
  checkManagerToolsSession,
  fetchManagerToolsJson,
  getManagerToolsAuthStatusAsync,
  type ManagerToolsDomain,
  probeManagerToolsSession,
} from '../mcp/manager-tools-session.ts';
import type { McpEnv } from '../mcp/types.ts';
import {
  AUDIT_TOOL_DEFINITIONS,
  getAuditToolDefinition,
  WAGER_ISSUE_CATEGORIES,
  WAGER_SIGNAL_CATALOG,
  type WagerIssueCategory,
  type WagerSignalInfo,
} from './audit-tool-definitions.ts';
import { parseCodebaseInsightsOptions, queryCodebaseInsights } from './codebase-insights.ts';
import { CUSTOMER_RULE_INFO } from './customer-audit.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  getDomainAdapterByCommand,
  normalizeAuditDomain,
} from './domains.ts';
import { classifySharedIp, isKnownRelayOrCgnatIp } from './linkage.ts';
import { queryLookalikesTool } from './lookalikes-tool.ts';
import type { IncludeLookalikesOptions } from './lookalikes-tool.ts';
import {
  AUDIT_POLICIES,
  policyFromToolInput,
  simulatePolicyOnCustomers,
  tierForScore,
} from './policy.ts';
import { buildCrossDomainPlayerProfile, resolveProfileIdentity } from './profiling-engine.ts';
import {
  aggregateSlices,
  SLICE_DIMENSIONS,
  SLICE_SORT_FIELDS,
  type SliceDimension,
  type SliceDomainScope,
  type SliceSortField,
} from './slice-analytics.ts';

export class AuditToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditToolInputError';
  }
}

export interface AuditToolContext {
  store: AuditBotStore;
  mcpEnv?: McpEnv;
  fetch?: typeof fetch;
  routeBot?: BotRouterFn;
}

export type SeverityLabel = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface WagerIssueFinding {
  category: WagerIssueCategory;
  severity: SeverityLabel;
  domain: 'gslive' | 'gsbuilder' | 'fantasy402' | 'cross-domain';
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optStr(args: Record<string, unknown>, key: string, maxLength = 200): string | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new AuditToolInputError(`"${key}" must be a string`);
  }
  const text = String(raw).trim();
  if (text.length > maxLength) {
    throw new AuditToolInputError(`"${key}" exceeds ${maxLength} characters`);
  }
  return text || undefined;
}

function optEnum(
  args: Record<string, unknown>,
  key: string,
  allowed: readonly string[],
  fallback: string,
): string {
  const raw = optStr(args, key, 60);
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  const match = allowed.find((candidate) => candidate.toLowerCase() === lower);
  if (!match) {
    throw new AuditToolInputError(`"${key}" must be one of: ${allowed.join(', ')}`);
  }
  return match;
}

function optNum(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number | undefined,
): number | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new AuditToolInputError(`"${key}" must be a number between ${min} and ${max}`);
  }
  return n;
}

function toolPolicy(input: Record<string, unknown>) {
  try {
    return policyFromToolInput(input);
  } catch (err) {
    throw new AuditToolInputError(err instanceof Error ? err.message : String(err));
  }
}

function optInt(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = optNum(args, key, min, max, fallback) ?? fallback;
  return Math.floor(n);
}

function optBool(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true') return true;
    if (s === 'false') return false;
  }
  throw new AuditToolInputError(`"${key}" must be a boolean`);
}

function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function splitTokens(value: unknown): string[] {
  return str(value)
    .split(/[;,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function uniqueNonEmpty(values: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    const s = str(v).trim();
    if (!s) continue;
    const key = s.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function agentForPlayer(store: AuditBotStore, playerId: string): string {
  const upper = playerId.trim().toUpperCase();
  if (!upper) return '';
  const fromGs = store.gsPlayerById.get(upper)?.agent;
  if (fromGs) return fromGs;
  const fromPpm = store.ppmPlayerById.get(upper)?.agent;
  if (fromPpm) return fromPpm;
  const fromF402 = store.fantasy402PlayerById.get(upper)?.agent;
  if (fromF402) return fromF402;
  return store.customerAuditById.get(upper)?.agent ?? '';
}

function toSeverityLabel(raw: unknown, fallback: SeverityLabel = 'low'): SeverityLabel {
  const s = str(raw).trim().toLowerCase();
  if (s === 'critical' || s === 'high' || s === 'medium' || s === 'low' || s === 'info') return s;
  if (s === 'watch') return 'low';
  return fallback;
}

function primitiveMetrics(
  raw: unknown,
  extra: Record<string, string | number | null> = {},
): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = { ...extra };
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isPlainObject(parsed)) {
        let added = 0;
        for (const [k, v] of Object.entries(parsed)) {
          if (added >= 12) break;
          if (typeof v === 'string' || typeof v === 'number') {
            out[k] =
              typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10000) / 10000 : v;
            added += 1;
          } else if (typeof v === 'boolean') {
            out[k] = String(v);
            added += 1;
          }
        }
      }
    } catch {
      // Ignore malformed embedded evidence JSON — base columns remain authoritative.
    }
  }
  return out;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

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
  if (code === 'ACCEPT_LATENCY_SPIKE' || code === 'SUPPLEMENTAL_CONFIRMATION_MISMATCH') {
    return 'slow_feed';
  }
  if (code === 'EXTREME_ODDS_MOVEMENT' || code === 'MISSING_EVENT_METADATA') return 'other_flags';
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
  topPlayers: Array<{ playerId: string; count: number; agent: string }>;
  topIps: Array<{ ip: string; count: number; isKnownRelayOrCgnat: boolean }>;
  signalInfo: Record<string, WagerSignalInfo>;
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
    ['all', 'gslive', 'gsbuilder', 'fantasy402', 'cross-domain'],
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
    topPlayers,
    topIps,
    signalInfo: Object.fromEntries(presentCodes),
    slowFeedContext: buildSlowFeedContext(store),
    findings: filtered.slice(0, limit),
  };
}

function mapCustomerRow(r: CsvRecord): Record<string, unknown> {
  return {
    priorityRank: numOrNull(r.priorityRank),
    customerId: str(r.customerId),
    agent: str(r.agent),
    masterAgent: str(r.masterAgent),
    baseStem: str(r.baseStem),
    tier: str(r.tier),
    auditScore: num(r.auditScore),
    ruleCount: num(r.ruleCount),
    rules: str(r.rules).split(';').filter(Boolean),
    reasons: str(r.reasons),
    domainsCount: num(r.domainsCount),
    inGsLive: str(r.inGsLive) === 'true',
    inGsBuilder: str(r.inGsBuilder) === 'true',
    inF402Live: str(r.inF402Live) === 'true',
    inCustomerPatterns: str(r.inCustomerPatterns) === 'true',
    cpStyles: str(r.cpStyles),
    cpSharpAxis: num(r.cpSharpAxis),
    cpClvBps: numOrNull(r.cpClvBps),
    cpNetUsd: numOrNull(r.cpNetUsd),
    gsSeverity: str(r.gsSeverity),
    gsProfit: num(r.gsProfit),
    gsThrottle: str(r.gsThrottle),
    ppmSeverity: str(r.ppmSeverity),
    ppmProfit: num(r.ppmProfit),
    ppmPosEvLegs: num(r.ppmPosEvLegs),
    f402Wagers: num(r.f402Wagers),
    f402OpenRisk: num(r.f402OpenRisk),
    f402AlertWagers: num(r.f402AlertWagers),
    f402BlockedWagers: num(r.f402BlockedWagers),
    f402CrossWriterWagers: num(r.f402CrossWriterWagers),
    f402Flags: num(r.f402Flags),
    f402Rules: str(r.f402Rules),
  };
}

export function queryCustomerBase(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const tier = optEnum(input, 'tier', ['high', 'medium', 'watch', 'none', 'flagged'], '');
  const rule = optStr(input, 'rule', 80)?.toLowerCase();
  const agent = optStr(input, 'agent', 80)?.toLowerCase();
  const query = optStr(input, 'query', 120)?.toLowerCase();
  const minScore = optNum(input, 'minScore', 0, 100_000, undefined);
  const minDomains = optNum(input, 'minDomains', 1, 4, undefined);
  const limit = optInt(input, 'limit', 1, 200, 25);
  const { policy } = toolPolicy(input);
  const effTier = (r: CsvRecord): string => tierForScore(num(r.auditScore), policy.tierCutoffs);

  const matched = store.customerAuditRows.filter((r) => {
    if (tier === 'flagged' && !['high', 'medium', 'watch'].includes(effTier(r))) return false;
    if (tier && tier !== 'flagged' && effTier(r) !== tier) return false;
    if (rule) {
      const rules = str(r.rules)
        .split(';')
        .map((s) => s.trim().toLowerCase());
      if (!rules.includes(rule)) return false;
    }
    if (agent) {
      const a = (str(r.agent) + ' ' + str(r.masterAgent)).toLowerCase();
      if (!a.includes(agent)) return false;
    }
    if (minScore !== undefined && num(r.auditScore) < minScore) return false;
    if (minDomains !== undefined && num(r.domainsCount) < minDomains) return false;
    if (query) {
      const hay = [
        r.customerId,
        r.baseStem,
        r.agent,
        r.masterAgent,
        r.rules,
        r.cpStyles,
        r.f402Rules,
        r.reasons,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const tierCounts = { high: 0, medium: 0, watch: 0, none: 0 };
  const ruleCounts = new Map<string, number>();
  const agentStats = new Map<
    string,
    { agent: string; high: number; medium: number; watch: number; none: number; total: number }
  >();
  for (const r of matched) {
    const t = effTier(r);
    if (t === 'high' || t === 'medium' || t === 'watch' || t === 'none') tierCounts[t] += 1;
    for (const code of str(r.rules).split(';').filter(Boolean)) {
      ruleCounts.set(code, (ruleCounts.get(code) ?? 0) + 1);
    }
    const aName = str(r.agent) || 'UNKNOWN';
    const entry = agentStats.get(aName) ?? {
      agent: aName,
      high: 0,
      medium: 0,
      watch: 0,
      none: 0,
      total: 0,
    };
    if (t === 'high' || t === 'medium' || t === 'watch' || t === 'none') entry[t] += 1;
    entry.total += 1;
    agentStats.set(aName, entry);
  }

  const sortedRules = [...ruleCounts.entries()].sort((a, b) => b[1] - a[1]);
  const ruleInfo = Object.fromEntries(
    sortedRules
      .slice(0, 20)
      .map(([code]) => [
        code,
        CUSTOMER_RULE_INFO[code] ?? { label: code, description: 'Custom audit rule code.' },
      ]),
  );
  const s = store.customerAuditSummary;

  return {
    snapshotLoadedAt: store.loadedAt,
    policy: {
      profile: policy.id,
      baseProfile: policy.baseProfile,
      tierCutoffs: policy.tierCutoffs,
    },
    reclassifiedCount: matched.filter((r) => effTier(r) !== str(r.tier)).length,
    filters: {
      tier: tier || null,
      rule: rule ?? null,
      agent: agent ?? null,
      query: query ?? null,
      minScore: minScore ?? null,
      minDomains: minDomains ?? null,
      limit,
    },
    totalMatched: matched.length,
    returned: Math.min(limit, matched.length),
    matchedTierCounts: tierCounts,
    overallSummary: s
      ? {
          totalCustomers: s.totalCustomers,
          flaggedOrWatchCustomers: s.flaggedOrWatchCustomers,
          byTier: s.byTier,
          bookAlertCleanElsewhereCount: s.bookAlertCleanElsewhereCount,
          crossDomainFlaggedCount: s.crossDomainFlaggedCount,
          closingLineSharpCount: s.closingLineSharpCount,
          ringCustomerCount: s.ringCustomerCount,
          unthrottledSharpCount: s.unthrottledSharpCount,
          customerPatternsAgeDays: s.customerPatternsAgeDays,
          customerPatternsStale: s.customerPatternsStale,
          customerPatternsGeneratedAt: s.customerPatternsGeneratedAt,
          f402TickerAsOf: s.f402TickerAsOf,
        }
      : null,
    topRulesInMatched: sortedRules.slice(0, 12).map(([code, count]) => ({
      rule: code,
      label: CUSTOMER_RULE_INFO[code]?.label ?? code,
      count,
    })),
    ruleInfo,
    topAgentsInMatched: [...agentStats.values()]
      .sort((a, b) => b.high - a.high || b.medium - a.medium || b.total - a.total)
      .slice(0, 10),
    sourceWarnings: s?.sourceWarnings ?? [],
    customers: matched
      .slice(0, limit)
      .map((r) => ({ ...mapCustomerRow(r), baselineTier: str(r.tier), policyTier: effTier(r) })),
  };
}

function mapWinnerRow(r: CsvRecord): Record<string, unknown> {
  return {
    dimension: str(r.dimension),
    domain: str(r.domain),
    sliceKey: str(r.sliceKey),
    marketLabel: str(r.marketLabel),
    channel: str(r.channel),
    betType: str(r.betType),
    subSport: str(r.subSport),
    marketId: str(r.marketId),
    metricScope: str(r.metricScope),
    unitBasis: str(r.unitBasis),
    count: num(r.count),
    wins: numOrNull(r.wins),
    losses: numOrNull(r.losses),
    winRate: numOrNull(r.winRate),
    riskUsd: numOrNull(r.riskUsd),
    playerNetUsd: numOrNull(r.playerNetUsd),
    bookHoldPct: numOrNull(r.bookHoldPct),
    openTickets: num(r.openTickets),
    openRiskUsd: num(r.openRiskUsd),
    openToWinUsd: num(r.openToWinUsd),
    evSumUsd: numOrNull(r.evSumUsd),
    distinctTickets: num(r.distinctTickets),
    customers: num(r.customers),
    sampleFlag: str(r.sampleFlag),
  };
}

export function queryWinners(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const dimensions = [
    'domain',
    'channel',
    'betType',
    'subSport',
    'marketId',
    'subSport_betType',
    'channel_betType',
    'channel_subSport',
    'subSport_marketId',
  ];
  const dimension = optEnum(input, 'dimension', dimensions, '');
  const rawDomain = optStr(input, 'domain', 30)?.toLowerCase();
  const domain = rawDomain && rawDomain !== 'all' ? (normalizeAuditDomain(rawDomain) ?? '') : '';
  if (rawDomain && rawDomain !== 'all' && !domain) {
    throw new AuditToolInputError('"domain" must be gslive, gsbuilder, fantasy402 or all');
  }
  const channel = optStr(input, 'channel', 80)?.toLowerCase();
  const betType = optStr(input, 'betType', 60)?.toLowerCase();
  const subSport = optStr(input, 'subSport', 60)?.toLowerCase();
  const marketId = optStr(input, 'marketId', 40);
  const sortBy = optEnum(
    input,
    'sortBy',
    ['playerNetUsd', 'winRate', 'bookHoldPct', 'count', 'riskUsd', 'openRiskUsd'],
    'playerNetUsd',
  );
  const sortOrder = optEnum(input, 'sortOrder', ['desc', 'asc'], 'desc');
  const { policy } = toolPolicy(input);
  const minCount = optNum(input, 'minCount', 0, 1_000_000_000, policy.winnerMinCount) ?? 0;
  const limit = optInt(input, 'limit', 1, 200, 25);

  const filtered = store.winnerBreakdownRows.filter((r) => {
    if (dimension && str(r.dimension) !== dimension) return false;
    if (domain && str(r.domain) !== domain) return false;
    if (
      channel &&
      !(
        str(r.channel).toLowerCase().includes(channel) ||
        str(r.sliceKey).toLowerCase().includes(channel)
      )
    ) {
      return false;
    }
    if (betType && !str(r.betType).toLowerCase().includes(betType)) return false;
    if (subSport && !str(r.subSport).toLowerCase().includes(subSport)) return false;
    if (marketId && str(r.marketId) !== marketId && str(r.sliceKey) !== marketId) return false;
    if (num(r.count) < minCount) return false;
    return true;
  });

  const sign = sortOrder === 'desc' ? -1 : 1;
  const metricVal = (r: CsvRecord): number => {
    const n = numOrNull(r[sortBy]);
    if (n === null) return sortOrder === 'desc' ? -Number.MAX_VALUE : Number.MAX_VALUE;
    return n;
  };
  const sorted = [...filtered].sort((a, b) => {
    const diff = (metricVal(a) - metricVal(b)) * sign;
    return diff !== 0 ? diff : str(a.sliceKey).localeCompare(str(b.sliceKey));
  });

  const s = store.winnerBreakdownSummary;
  return {
    filters: {
      dimension: dimension || null,
      domain: domain || null,
      channel: channel ?? null,
      betType: betType ?? null,
      subSport: subSport ?? null,
      marketId: marketId ?? null,
      sortBy,
      sortOrder,
      minCount,
      limit,
    },
    totalMatched: sorted.length,
    returned: Math.min(limit, sorted.length),
    policy: { profile: policy.id, winnerMinCount: policy.winnerMinCount },
    windowText: s?.windowText ?? null,
    domainCards: s?.domainCards ?? [],
    subSportComparison: s?.subSportComparison ?? [],
    basisNotes: s?.basisNotes ?? [],
    sourceWarnings: s?.sourceWarnings ?? [],
    rows: sorted.slice(0, limit).map(mapWinnerRow),
  };
}

export function queryChannelDomain(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const domain = optEnum(input, 'domain', ['all', 'gslive', 'gsbuilder', 'fantasy402'], 'all');
  const channelFilter = optStr(input, 'channel', 80)?.toLowerCase();
  const limit = optInt(input, 'limit', 1, 100, 20);

  const targets = AUDIT_DOMAIN_ADAPTER_LIST.filter(
    (adapter) => domain === 'all' || adapter.spec.id === domain,
  );

  const domains = targets.map((adapter) => {
    const id = adapter.spec.id;
    const winnerChannels = store.winnerBreakdownRows
      .filter((r) => {
        if (str(r.dimension) !== 'channel' || str(r.domain) !== id) return false;
        if (!channelFilter) return true;
        return (
          str(r.channel).toLowerCase().includes(channelFilter) ||
          str(r.sliceKey).toLowerCase().includes(channelFilter)
        );
      })
      .sort((a, b) => Math.abs(num(b.playerNetUsd)) - Math.abs(num(a.playerNetUsd)))
      .slice(0, limit)
      .map(mapWinnerRow);

    const base: Record<string, unknown> = {
      id,
      label: adapter.spec.label,
      longLabel: adapter.spec.longLabel,
      description: adapter.spec.description,
      managerToolsHost: adapter.spec.managerToolsHost,
      managerToolsUrl: adapter.spec.managerToolsUrl,
      botSubviewsHint: adapter.bot.subviewsHint,
      views: adapter.views.map((v) => ({
        label: v.label,
        command: v.command,
        description: v.description,
      })),
      stats: { ...store.domainsSummary[id] },
      winnerChannels,
    };

    if (id === 'fantasy402') {
      const byWriter = new Map<
        string,
        {
          writer: string;
          wagers: number;
          riskUsd: number;
          volumeUsd: number;
          customers: Set<string>;
          liveWagers: number;
          volumeMismatches: number;
        }
      >();
      for (const w of store.fantasy402Wagers) {
        const writer = str(w.writer) || 'unknown';
        if (channelFilter && !writer.toLowerCase().includes(channelFilter)) continue;
        const entry = byWriter.get(writer) ?? {
          writer,
          wagers: 0,
          riskUsd: 0,
          volumeUsd: 0,
          customers: new Set<string>(),
          liveWagers: 0,
          volumeMismatches: 0,
        };
        entry.wagers += 1;
        entry.riskUsd += num(w.risk);
        entry.volumeUsd += num(w.volume);
        if (str(w.playerId)) entry.customers.add(str(w.playerId));
        if (str(w.live) === 'true') entry.liveWagers += 1;
        if (str(w.volumeDiffers) === 'true') entry.volumeMismatches += 1;
        byWriter.set(writer, entry);
      }
      base.writers = [...byWriter.values()]
        .sort((a, b) => b.riskUsd - a.riskUsd)
        .map((e) => ({
          writer: e.writer,
          wagers: e.wagers,
          riskUsd: Math.round(e.riskUsd * 100) / 100,
          volumeUsd: Math.round(e.volumeUsd * 100) / 100,
          customers: e.customers.size,
          liveWagers: e.liveWagers,
          volumeMismatches: e.volumeMismatches,
        }));
      base.summary = {
        flagsCount: num(store.fantasy402Summary.flagsCount),
        flaggedCustomers: num(store.fantasy402Summary.flaggedCustomers),
        gsLiveWriterWagers: num(store.fantasy402Summary.gsliveWriterWagers),
        gsBuilderWriterWagers: num(store.fantasy402Summary.gsbuilderWriterWagers),
        internetWriterWagers: num(store.fantasy402Summary.internetWriterWagers),
        crossWriterWagers: num(store.fantasy402Summary.crossWriterWagers),
        volumeMismatches: num(store.fantasy402Summary.volumeMismatches),
      };
    }

    if (id === 'gsbuilder') {
      const byChannel = new Map<
        string,
        {
          channel: string;
          players: number;
          flaggedPlayers: number;
          totalLegs: number;
          totalProfitUsd: number;
          posEvLegs: number;
        }
      >();
      for (const p of store.ppmPlayers) {
        const channels = str(p.qualificationChannels)
          .split(/[;,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const ch of channels) {
          if (channelFilter && !ch.toLowerCase().includes(channelFilter)) continue;
          const entry = byChannel.get(ch) ?? {
            channel: ch,
            players: 0,
            flaggedPlayers: 0,
            totalLegs: 0,
            totalProfitUsd: 0,
            posEvLegs: 0,
          };
          entry.players += 1;
          if (['high', 'medium', 'low'].includes(str(p.severity))) entry.flaggedPlayers += 1;
          entry.totalLegs += num(p.legs);
          entry.totalProfitUsd += num(p.profit);
          entry.posEvLegs += num(p.positiveEvLegs);
          byChannel.set(ch, entry);
        }
      }
      base.ppmQualificationChannels = [...byChannel.values()]
        .sort((a, b) => b.players - a.players)
        .map((c) => ({
          channel: c.channel,
          players: c.players,
          flaggedPlayers: c.flaggedPlayers,
          totalLegs: c.totalLegs,
          totalProfitUsd: Math.round(c.totalProfitUsd * 100) / 100,
          posEvLegs: c.posEvLegs,
        }));
    }

    if (id === 'gslive') {
      base.profileTemplates = store.profileTemplates
        .filter((p) =>
          channelFilter ? str(p.profile).toLowerCase().includes(channelFilter) : true,
        )
        .sort((a, b) => num(b.playerProfit) - num(a.playerProfit))
        .slice(0, limit)
        .map((p) => ({
          profile: str(p.profile),
          profileKind: str(p.profileKind),
          players: num(p.players),
          flaggedPlayers: num(p.flaggedPlayers),
          ringPlayers: num(p.ringPlayers),
          tickets: num(p.tickets),
          avgOfferedLimit: num(p.avgOfferedLimit),
          maxOfferedLimit: num(p.maxOfferedLimit),
          avgDelaySec: num(p.avgDelaySec),
          maxDelaySec: num(p.maxDelaySec),
          maxLimitShare: num(p.maxLimitShare),
          playerProfit: num(p.playerProfit),
          houseHold: num(p.houseHold),
          topWinningPlayer: str(p.topWinningPlayer),
          topWinningProfit: num(p.topWinningProfit),
        }));
      base.betlogSlices = store.betlogSlices
        .filter((s) =>
          channelFilter
            ? (str(s.sliceKey) + ' ' + str(s.category)).toLowerCase().includes(channelFilter)
            : true,
        )
        .slice(0, limit)
        .map((s) => ({
          sliceKey: str(s.sliceKey),
          category: str(s.category),
          legs: num(s.legs),
          players: num(s.players),
          flaggedPlayers: num(s.flaggedPlayers),
          risk: num(s.risk),
          playerProfit: num(s.playerProfit),
          roi: num(s.roi),
          avgDelaySec: num(s.avgDelaySec),
          notes: str(s.notes),
        }));
    }

    return base;
  });

  const cross = store.crossDomainSummary;
  return {
    snapshotLoadedAt: store.loadedAt,
    snapshotUpdatedAt: store.snapshotUpdatedAt,
    filters: { domain, channel: channelFilter ?? null, limit },
    domains,
    crossDomain: cross
      ? {
          generatedAt: cross.generatedAt,
          asOf: cross.asOf,
          overlap: cross.overlap,
          flags: {
            ...cross.flags,
            topCrossDomainFlagged: cross.flags.topCrossDomainFlagged.slice(0, 10),
          },
        }
      : null,
    crossDomainConnectionsCount: store.crossDomainConnections.length,
  };
}

export function queryOverview(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const includeRules = optBool(input, 'includeRules', false);
  const codeCounts = new Map<string, number>();
  for (const r of store.issues) {
    const c = str(r.code) || 'UNKNOWN';
    codeCounts.set(c, (codeCounts.get(c) ?? 0) + 1);
  }
  const s = store.customerAuditSummary;
  const w = store.winnerBreakdownSummary;
  return {
    loadedAt: store.loadedAt,
    snapshotUpdatedAt: store.snapshotUpdatedAt,
    reportGeneratedAt: store.runSummary.generatedAt ?? null,
    outDir: store.outDir,
    domains: store.domainsSummary,
    customerAudit: s
      ? {
          totalCustomers: s.totalCustomers,
          flaggedOrWatchCustomers: s.flaggedOrWatchCustomers,
          byTier: s.byTier,
          bookAlertCleanElsewhereCount: s.bookAlertCleanElsewhereCount,
          crossDomainFlaggedCount: s.crossDomainFlaggedCount,
          closingLineSharpCount: s.closingLineSharpCount,
          ringCustomerCount: s.ringCustomerCount,
          unthrottledSharpCount: s.unthrottledSharpCount,
          customerPatternsStale: s.customerPatternsStale,
          customerPatternsAgeDays: s.customerPatternsAgeDays,
          topAgentsByHigh: s.topAgentsByHigh.slice(0, 5),
        }
      : null,
    winners: w
      ? {
          generatedAt: w.generatedAt,
          windowText: w.windowText,
          domainCards: w.domainCards,
          byDimensionCounts: w.byDimensionCounts,
        }
      : null,
    wagerSignalTotals: {
      gsLiveIssues: store.issues.length,
      gsBuilderPpmIssues: store.ppmIssues.length,
      fantasy402Flags: store.fantasy402Flags.length,
      ppmCoBetLinks: store.ppmCoBetLinks.length,
      ppmCoBetChains: store.ppmCoBetChains.length,
      linkageClusters: store.linkageClusters.length,
      dedicatedIpCoBetLinks: store.ppmCoBetLinks.filter(
        (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
      ).length,
      topGsIssueCodes: [...codeCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([code, count]) => ({ code, count })),
    },
    backendHealth: {
      f402BridgeJobs: `${str(store.fantasy402Summary.bridgeJobsOk)}/${str(store.fantasy402Summary.bridgeJobsTotal)}`,
      f402GatesPassFail: `${str(store.fantasy402Summary.gatesPass)}/${str(store.fantasy402Summary.gatesFail)}`,
      f402R2Fresh: `${str(store.fantasy402Summary.r2Fresh)}/${str(store.fantasy402Summary.r2Total)}`,
      f402AsOf: store.fantasy402Summary.asOf ?? null,
      settlementOracleCoverageRate: numOrNull(store.settlementSummary.coverageRate),
      settlementOracleMismatches: num(store.settlementSummary.mismatches),
      connectionAuditGeneratedAt: store.connectionAudit?.summary.generatedAt ?? null,
      connectionAuditCriticalHigh: store.connectionAudit
        ? store.connectionAudit.summary.criticalCount + store.connectionAudit.summary.highCount
        : null,
    },
    availableTools: AUDIT_TOOL_DEFINITIONS.map((t) => ({
      name: t.name,
      description: t.description.split('.')[0],
    })),
    ...(includeRules ? { customerRuleInfo: CUSTOMER_RULE_INFO } : {}),
  };
}

export function queryIpLookup(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const ipRaw = optStr(input, 'ip', 64);
  const playerRaw = optStr(input, 'playerId', 60)?.toUpperCase();
  const limit = optInt(input, 'limit', 1, 200, 50);
  const ipNeedle = ipRaw?.toLowerCase();

  const rowHasIp = (csv: string | undefined): boolean => {
    if (!ipNeedle) return false;
    return splitTokens(csv).some((tok) => tok.toLowerCase().includes(ipNeedle));
  };

  const matchedPpmLinks = store.ppmCoBetLinks.filter((r) => {
    if (!ipNeedle && !playerRaw) return str(r.dedicatedSharedIps).trim() !== '';
    const byIp = rowHasIp(r.dedicatedSharedIps) || rowHasIp(r.relaySharedIps);
    const byPlayer =
      !!playerRaw &&
      (str(r.sharpPlayerId).toUpperCase() === playerRaw ||
        str(r.peerPlayerId).toUpperCase() === playerRaw);
    return byIp || byPlayer;
  });

  const matchedGsEdges = store.linkageEdges.filter((e) => {
    const byIp = rowHasIp(e.dedicatedIps) || rowHasIp(e.relayIps);
    const byPlayer =
      !!playerRaw &&
      (str(e.playerA).toUpperCase() === playerRaw || str(e.playerB).toUpperCase() === playerRaw);
    if (!ipNeedle && !playerRaw) return str(e.dedicatedIps).trim() !== '';
    return byIp || byPlayer;
  });

  const matchedCoBetPlays = store.ppmCoBetEvidence.filter((ev) => {
    if (!ipNeedle && !playerRaw) return false;
    const byIp = ipNeedle ? str(ev.sharedIp).toLowerCase().includes(ipNeedle) : false;
    const byPlayer =
      !!playerRaw &&
      [ev.sharpPlayerId, ev.peerPlayerId, ev.leaderId, ev.followerId].some(
        (p) => str(p).toUpperCase() === playerRaw,
      );
    return byIp || byPlayer;
  });

  const matchedClusters = store.linkageClusters.filter((c) => {
    const byIp = rowHasIp(c.dedicatedIps);
    const byPlayer =
      !!playerRaw && splitTokens(c.members).some((m) => m.toUpperCase() === playerRaw);
    return byIp || byPlayer;
  });

  const counterpartyMap = new Map<
    string,
    { playerId: string; agents: Set<string>; relations: Set<string>; maxConfidence: number }
  >();
  const touchPlayer = (id: unknown, agent: unknown, rel: string, conf: number): void => {
    const pid = str(id).trim().toUpperCase();
    if (!pid) return;
    const entry = counterpartyMap.get(pid) ?? {
      playerId: str(id).trim(),
      agents: new Set<string>(),
      relations: new Set<string>(),
      maxConfidence: 0,
    };
    if (str(agent)) entry.agents.add(str(agent));
    entry.relations.add(rel);
    entry.maxConfidence = Math.max(entry.maxConfidence, conf);
    counterpartyMap.set(pid, entry);
  };
  for (const r of matchedPpmLinks) {
    touchPlayer(r.sharpPlayerId, r.sharpAgent, 'ppm_cobet', num(r.confidenceScore));
    touchPlayer(r.peerPlayerId, r.peerAgent, 'ppm_cobet', num(r.confidenceScore));
  }
  for (const e of matchedGsEdges) {
    touchPlayer(e.playerA, e.agentA, 'gs_edge', num(e.confidenceScore));
    touchPlayer(e.playerB, e.agentB, 'gs_edge', num(e.confidenceScore));
  }

  let ipClassification: string | null = null;
  let isRelayCgnat: boolean | null = null;
  if (ipRaw && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ipRaw)) {
    isRelayCgnat = isKnownRelayOrCgnatIp(ipRaw);
    const degree = counterpartyMap.size;
    ipClassification = classifySharedIp(ipRaw, degree);
  }

  const accountLinkage = playerRaw ? (store.gsLinkageById.get(playerRaw) ?? null) : null;
  const gsForensic = playerRaw ? (store.gsPlayerById.get(playerRaw) ?? null) : null;

  return {
    query: { ip: ipRaw ?? null, playerId: playerRaw ?? null },
    ipClassification,
    isKnownRelayOrCgnat: isRelayCgnat,
    classificationNote:
      'relay_or_nat / high-degree shared IPs can be shared carrier NAT or corporate egress — require co-bet timing or additional linkage signals.',
    summary: {
      ppmLinksMatched: matchedPpmLinks.length,
      ppmDedicatedLinks: matchedPpmLinks.filter(
        (r) => str(r.ipCrossRefStatus) === 'dedicated_ip_match',
      ).length,
      gsEdgesMatched: matchedGsEdges.length,
      gsDedicatedEdges: matchedGsEdges.filter((e) => str(e.dedicatedIps).trim() !== '').length,
      coBetPlaysMatched: matchedCoBetPlays.length,
      clustersMatched: matchedClusters.length,
      uniquePlayersInvolved: counterpartyMap.size,
    },
    playerContext: playerRaw
      ? {
          accountLinkage,
          gsScore: gsForensic
            ? {
                playerId: gsForensic.playerId,
                agent: gsForensic.agent,
                severity: gsForensic.severity,
                tickets: gsForensic.tickets,
                profit: gsForensic.profit,
              }
            : null,
          forensicsSummary: (() => {
            const f = store.playerForensics.find(
              (row) => str(row.playerId).toUpperCase() === playerRaw,
            );
            return f
              ? {
                  ipCount: num(f.ipCount),
                  sameIpFlaggedPeers: str(f.sameIpFlaggedPeers),
                  userGroupIds: str(f.userGroupIds),
                }
              : null;
          })(),
        }
      : null,
    playersInvolved: [...counterpartyMap.values()]
      .sort((a, b) => b.maxConfidence - a.maxConfidence)
      .slice(0, limit)
      .map((e) => ({
        playerId: e.playerId,
        agents: [...e.agents],
        relations: [...e.relations],
        maxConfidence: e.maxConfidence,
      })),
    ppmLinks: matchedPpmLinks.slice(0, limit).map((r) => ({
      sharpPlayerId: str(r.sharpPlayerId),
      peerPlayerId: str(r.peerPlayerId),
      sharpAgent: str(r.sharpAgent),
      peerAgent: str(r.peerAgent),
      ipCrossRefStatus: str(r.ipCrossRefStatus),
      dedicatedSharedIps: str(r.dedicatedSharedIps),
      relaySharedIps: str(r.relaySharedIps),
      matchingPlays: num(r.matchingPlays),
      medianDeltaSec: numOrNull(r.medianDeltaSec),
      timingRole: str(r.timingRole),
      confidenceScore: numOrNull(r.confidenceScore),
    })),
    gsEdges: matchedGsEdges.slice(0, limit).map((e) => ({
      playerA: str(e.playerA),
      playerB: str(e.playerB),
      agentA: str(e.agentA),
      agentB: str(e.agentB),
      dedicatedIps: str(e.dedicatedIps),
      relayIps: str(e.relayIps),
      confidenceScore: numOrNull(e.confidenceScore),
      primarySignal: str(e.primarySignal),
      syncCoBets: numOrNull(e.syncCoBets),
    })),
    coBetSharedIpPlays: matchedCoBetPlays.slice(0, limit).map((ev) => ({
      eventId: str(ev.eventId),
      sharedIp: str(ev.sharedIp),
      leaderId: str(ev.leaderId),
      followerId: str(ev.followerId),
      leaderBetTimeIso: str(ev.leaderBetTimeIso),
      followerBetTimeIso: str(ev.followerBetTimeIso),
      deltaSec: numOrNull(ev.deltaSec),
      oddsMove: numOrNull(ev.oddsMove),
      priceImpact: str(ev.priceImpact),
      market: str(ev.market),
    })),
    clusters: matchedClusters.slice(0, limit).map((c) => ({
      clusterId: str(c.clusterId),
      label: str(c.label),
      members: str(c.members),
      dedicatedIps: str(c.dedicatedIps),
      combinedProfit: numOrNull(c.combinedProfit),
    })),
  };
}

export async function queryConnectionHealth(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
  ctx?: { mcpEnv?: McpEnv; fetch?: typeof fetch },
): Promise<Record<string, unknown>> {
  const live = optBool(input, 'live', false);
  const severity = optEnum(input, 'severity', ['all', 'critical', 'high', 'medium', 'info'], 'all');
  const limit = optInt(input, 'limit', 1, 200, 25);

  let report = store.connectionAudit;
  let source = report ? 'cached' : 'none';
  let liveError: string | null = null;
  if (live) {
    try {
      report = await runCloudflareConnectionAudit({ env: ctx?.mcpEnv, fetch: ctx?.fetch });
      source = 'live';
    } catch (error) {
      liveError = error instanceof Error ? error.message : String(error);
      source = report ? 'cached_after_live_error' : 'none';
    }
  }

  const connMinRank: Record<string, number> = { all: -1, info: 0, medium: 2, high: 3, critical: 4 };
  const filteredFindings = report
    ? report.findings
        .filter((f) => {
          const rank =
            f.severity === 'critical'
              ? 4
              : f.severity === 'high'
                ? 3
                : f.severity === 'medium'
                  ? 2
                  : 1;
          return rank >= (connMinRank[severity] ?? -1);
        })
        .slice(0, limit)
    : [];

  const f402 = store.fantasy402Summary;
  const bridgeJobsOk = num(f402.bridgeJobsOk);
  const bridgeJobsTotal = num(f402.bridgeJobsTotal);
  const gatesFail = num(f402.gatesFail);
  const r2Fresh = num(f402.r2Fresh);
  const r2Total = num(f402.r2Total);
  const oracleMismatches = num(store.settlementSummary.mismatches);
  const critCount = report ? report.summary.criticalCount : 0;
  const highCount = report ? report.summary.highCount : 0;

  const warnings: string[] = [];
  if (bridgeJobsTotal > 0 && bridgeJobsOk < bridgeJobsTotal) {
    warnings.push(`Fantasy402 bridge jobs OK ${bridgeJobsOk}/${bridgeJobsTotal}.`);
  }
  if (gatesFail > 0)
    warnings.push(`${gatesFail} reconciliation gate(s) failing on Fantasy402 bridge.`);
  if (r2Total > 0 && r2Fresh < r2Total) warnings.push(`R2 snapshots fresh ${r2Fresh}/${r2Total}.`);
  if (oracleMismatches > 0) warnings.push(`Settlement oracle mismatches: ${oracleMismatches}.`);
  if (store.customerAuditSummary?.customerPatternsStale) {
    warnings.push('customer-patterns snapshot is stale relative to policy window.');
  }
  for (const w of store.customerAuditSummary?.sourceWarnings ?? []) warnings.push(w);
  for (const w of store.winnerBreakdownSummary?.sourceWarnings ?? []) warnings.push(w);

  let verdict: 'healthy' | 'degraded' | 'critical' = 'healthy';
  if (critCount > 0 || gatesFail > 0) verdict = 'critical';
  else if (
    highCount > 0 ||
    bridgeJobsOk < bridgeJobsTotal ||
    r2Fresh < r2Total ||
    oracleMismatches > 0 ||
    Boolean(store.customerAuditSummary?.customerPatternsStale)
  ) {
    verdict = 'degraded';
  }

  return {
    verdict,
    verdictReasons: warnings.slice(0, 10),
    bridge: {
      jobsOk: bridgeJobsOk,
      jobsTotal: bridgeJobsTotal,
      gatesPass: num(f402.gatesPass),
      gatesFail,
      gatesSkipped: num(f402.gatesSkipped),
      r2Fresh,
      r2Total,
      asOf: f402.asOf ?? null,
      source: f402.source ?? null,
      volumeMismatches: num(f402.volumeMismatches),
    },
    settlementOracle: {
      legs: num(store.settlementSummary.legs),
      covered: num(store.settlementSummary.covered),
      matched: num(store.settlementSummary.matched),
      mismatches: oracleMismatches,
      coverageRate: numOrNull(store.settlementSummary.coverageRate),
      skipped: num(store.settlementSummary.skipped),
      skippedByReason: store.settlementSummary.skippedByReason ?? {},
    },
    gradeLagStates: store.winnerBreakdownSummary?.r2StateRollup
      ? {
          capturedAt: store.winnerBreakdownSummary.r2StateRollup.capturedAt,
          windowText: store.winnerBreakdownSummary.r2StateRollup.windowText,
          states: store.winnerBreakdownSummary.r2StateRollup.states.map((s) => ({
            state: s.state,
            wagers: s.wagers,
            gradeLagP50: s.gradeLagP50,
          })),
        }
      : null,
    topReconciliationDiscrepancies: [...store.reconDiagnostics]
      .sort((a, b) => Math.abs(num(b.profitDiff)) - Math.abs(num(a.profitDiff)))
      .slice(0, 10)
      .map((r) => ({
        playerId: str(r.playerId),
        agent: str(r.agent),
        reportProfit: num(r.reportProfit),
        calcProfit: num(r.calcProfit),
        profitDiff: num(r.profitDiff),
        legDiff: num(r.legDiff),
        bestMatchingBasis: str(r.bestMatchingBasis),
        causeHint: str(r.causeHint),
      })),
    sourceWarnings: [
      ...new Set([
        ...(store.customerAuditSummary?.sourceWarnings ?? []),
        ...(store.winnerBreakdownSummary?.sourceWarnings ?? []),
      ]),
    ],
    connectionAudit: report
      ? {
          source,
          liveError,
          summary: report.summary,
          hostProbes: report.hostProbes.slice(0, limit),
          findings: filteredFindings,
        }
      : {
          source: 'none',
          liveError,
          message:
            'No cached Cloudflare connection audit report. Call connection_health with { live: true } or run /mcp audit.',
        },
  };
}

const READ_ONLY_BOT_COMMANDS = new Set<string>([
  'summary',
  'report',
  'digest',
  'codehealth',
  'codeinsights',
  'insights',
  'help',
  'about',
  'status',
  'whoami',
  'id',
  'automation',
  'monitor',
  'crossdomain',
  'cross_domain',
  'connections',
  'xdomain',
  'customers',
  'customer_audit',
  'customer-audit',
  'winners',
  'breakdown',
  'breakdowns',
  'actions',
  'asymmetry',
  'asymmetries',
  'betlogs',
  'betlog',
  'micro',
  'microstructure',
  'forensics',
  'player',
  'p',
  'dossier',
  'd',
  'compare',
  'cmp',
  'alerts',
  'players',
  'top',
  'ppm',
  'chains',
  'rings',
  'cobet',
  'linkage',
  'plays',
  'tickets',
  'ip',
  'agent',
  'agents',
  'watchlist',
  'issues',
  'anomalies',
  'anomaly',
  'wagerissues',
  'wager_issues',
  'clusters',
  'ev',
  'pricing',
  'markets',
  'registry',
  'recon',
  'reconcile',
  'settlement',
  'oracle',
  'clv',
  'replay',
  'predictions',
  'prediction',
  'predict',
  'patterns',
  'export',
  'files',
  'policy',
  'lookalikes',
  'slices',
  'slice',
  'profile',
  'profiling',
  'profiles',
  'search',
  'ask',
  'q',
  'question',
  'group',
  'groups',
]);

function decodeHtmlEntities(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

function stripApiKeyFromUrl(url: string): string {
  const cleaned = url.replace(/([?&])api_key=[^&#]*(&|$)/, '$1');
  return cleaned.replace(/\?&/, '?').replace(/[?&]$/, '');
}

function runTelegramCommandInner(
  store: AuditBotStore,
  input: Record<string, unknown>,
  routeBot?: BotRouterFn,
): Record<string, unknown> {
  const raw = optStr(input, 'command', 500);
  if (!raw) throw new AuditToolInputError('"command" is required');
  const withSlash = raw.startsWith('/') ? raw : '/' + raw;
  const parts = withSlash.split(/\s+/);
  const rawHead = parts[0] ?? '/';
  const cmd = rawHead.slice(1).split('@')[0]!.toLowerCase();
  if (!READ_ONLY_BOT_COMMANDS.has(cmd) && !getDomainAdapterByCommand(cmd)) {
    throw new AuditToolInputError(
      `Command /${cmd} is not on the read-only Telegram bot command allowlist.`,
    );
  }
  const arg = parts.slice(1).join(' ').trim();
  const canonical = '/' + cmd + (arg ? ' ' + arg : '');
  if (!routeBot) {
    throw new AuditToolInputError(
      'telegram_command requires router injection (pass routeBot / ctx.routeBot).',
    );
  }
  const resp = routeBot(canonical, store, {
    chatType: 'private',
    groupAdmin: false,
    watchlist: [],
    defaultDomain: 'all',
  });
  const text = resp.text ?? '';
  const plainText = decodeHtmlEntities(text.replace(/<[^>]*>/g, ''));
  const buttons = (resp.replyMarkup?.inline_keyboard ?? []).map((row) =>
    row.map((b) => ({
      text: b.text,
      ...(b.callback_data ? { callback_data: b.callback_data } : {}),
      ...(b.url ? { url: stripApiKeyFromUrl(b.url) } : {}),
    })),
  );
  return {
    command: canonical,
    parseMode: resp.parseMode ?? null,
    text,
    plainText,
    buttons,
    documents: (resp.documents ?? []).map((d) => ({
      filename: d.filename ?? d.path.split(/[\\/]/).pop() ?? '',
      caption: d.caption ?? null,
    })),
  };
}

export function querySliceAnalytics(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const dimension = optEnum(input, 'dimension', SLICE_DIMENSIONS, 'sport_period') as SliceDimension;
  const scopeDomain = optEnum(
    input,
    'scopeDomain',
    ['all', 'gslive', 'gsbuilder', 'fantasy402'],
    'all',
  ) as SliceDomainScope;
  const sortBy = optEnum(input, 'sortBy', SLICE_SORT_FIELDS, 'netUsd') as SliceSortField;
  const sortOrder = optEnum(input, 'sortOrder', ['desc', 'asc'], 'desc') as 'desc' | 'asc';
  const { policy } = toolPolicy(input);
  const minCount = optInt(input, 'minCount', 1, 10_000, policy.sliceMinCount);
  const limit = optInt(input, 'limit', 1, 5000, 25);
  const offset = optInt(input, 'offset', 0, 10_000_000, 0);
  const includeSiblings = optBool(input, 'includeSiblings', true);
  const singlePlayerId = optStr(input, 'playerId', 80);
  const rawPlayerIds = input.playerIds;
  let playerIds: string[] | undefined;
  if (Array.isArray(rawPlayerIds)) {
    playerIds = rawPlayerIds
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().toUpperCase());
  }

  const ds = getOrBuildStoreProfilingDataset(store);
  if (ds) {
    if (singlePlayerId) {
      const resolved = resolveProfileIdentity(ds, singlePlayerId, includeSiblings);
      const ids =
        resolved.identityIds.length > 0 ? resolved.identityIds : [singlePlayerId.toUpperCase()];
      playerIds = playerIds ? [...new Set([...playerIds, ...ids])] : ids;
    }
    const result = aggregateSlices(ds.legs, ds.pipelineClvByBetId, ds.customerClv, {
      dimension,
      scopeDomain,
      playerIds,
      agent: optStr(input, 'agent', 80),
      sport: optStr(input, 'sport', 60),
      subSport: optStr(input, 'subSport', 60),
      period: optStr(input, 'period', 40),
      market: optStr(input, 'market', 60),
      marketKind: optStr(input, 'marketKind', 60),
      marketId: optStr(input, 'marketId', 40),
      betType: optStr(input, 'betType', 40),
      profile: optStr(input, 'profile', 80),
      minCount,
      sortBy,
      sortOrder,
      limit,
      offset,
    });
    return {
      source: 'live_profile_legs',
      dimension,
      scopeDomain,
      sortBy,
      sortOrder,
      minCount,
      policyProfile: policy.id,
      offset,
      returned: result.returned,
      totalSlices: result.totalSlices,
      matchedLegs: result.matchedLegs,
      matchedPlayers: result.matchedPlayers,
      profilingSummary: store.profilingSummary ?? null,
      warnings: ds.warnings,
      rows: result.rows,
    };
  }

  // Fallback to pre-aggregated slice_breakdowns.csv when profiling_legs.json is not present
  const csvRows = (store.sliceBreakdownRows ?? []).filter((r) => {
    if ((r.dimension ?? '') !== dimension) return false;
    if (scopeDomain !== 'all' && (r.scopeDomain ?? 'all') !== scopeDomain) return false;
    if (num(r.legs) < minCount) return false;
    return true;
  });
  return {
    source: 'slice_breakdowns_csv_fallback',
    dimension,
    scopeDomain,
    sortBy,
    sortOrder,
    minCount,
    offset,
    returned: Math.min(limit, Math.max(0, csvRows.length - offset)),
    totalSlices: csvRows.length,
    matchedLegs: csvRows.reduce((s, r) => s + num(r.legs), 0),
    matchedPlayers: null,
    profilingSummary: store.profilingSummary ?? null,
    warnings: [
      'profiling_legs.json not loaded in store; returning pre-aggregated slice_breakdowns.csv rows (run /runaudit to materialize full leg cache).',
    ],
    rows: csvRows.slice(offset, offset + limit),
  };
}

function selectLeaderboardProfiles(
  rows: ReadonlyArray<Record<string, string>>,
  mode: string,
  q: string,
): Record<string, string>[] {
  const n = (v: unknown): number => {
    const parsed = Number(v ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const nullable = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const parsed = Number(v);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const needle = q.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    if (mode === 'multi' && n(r.domainCount) < 2) return false;
    if (
      mode === 'clv' &&
      nullable(r.customerPatternsClvBps) === null &&
      nullable(r.harvestClvBps) === null
    )
      return false;
    if (mode === 'ev' && !(n(r.ppmLegs) >= 5 && nullable(r.ppmEvEdgeBps) !== null)) return false;
    if (mode === 'latency' && !(n(r.gsLegs) >= 5 && nullable(r.gsLatencyP90Sec) !== null))
      return false;
    if (mode === 'slippage' && !(n(r.gsLegs) >= 10 && nullable(r.gsSlippageAvgBps) !== null))
      return false;
    if (
      needle &&
      ![r.playerId, r.canonicalKey, r.agents, r.playerIds]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(needle))
    )
      return false;
    return true;
  });
  return [...filtered].sort((a, b) => {
    if (mode === 'multi') {
      return n(b.domainCount) - n(a.domainCount) || n(b.playerNetUsd) - n(a.playerNetUsd);
    }
    if (mode === 'clv') return n(b.customerPatternsClvBps) - n(a.customerPatternsClvBps);
    if (mode === 'ev') return n(b.ppmEvSumUsd) - n(a.ppmEvSumUsd);
    if (mode === 'latency') return n(b.gsLatencyP90Sec) - n(a.gsLatencyP90Sec);
    if (mode === 'slippage') return n(b.gsSlippageAvgBps) - n(a.gsSlippageAvgBps);
    return n(b.playerNetUsd) - n(a.playerNetUsd);
  });
}

function parseIncludeLookalikes(raw: unknown): IncludeLookalikesOptions | null {
  if (raw === undefined || raw === false || raw === null) return null;
  if (raw === true) return { limit: 5 };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AuditToolInputError('"includeLookalikes" must be a boolean or options object');
  }
  const obj = raw as Record<string, unknown>;
  const limit = optInt(obj, 'limit', 1, 25, 5);
  const excludeSameGroup = optBool(obj, 'excludeSameGroup', false);
  const excludeSingleWinDependent = optBool(obj, 'excludeSingleWinDependent', false);
  const maxTopWinShare = optNum(obj, 'maxTopWinShare', 0, 1, undefined);
  const domRaw = obj.domain;
  const domain =
    domRaw === undefined ? 'gslive' : domRaw === 'gslive' || domRaw === 'gsbuilder' ? domRaw : null;
  if (!domain)
    throw new AuditToolInputError('includeLookalikes.domain must be gslive or gsbuilder');
  return {
    limit,
    excludeSameGroup,
    excludeSingleWinDependent,
    domain,
    ...(maxTopWinShare !== undefined ? { maxTopWinShare } : {}),
  };
}

export function queryLookalikes(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  try {
    return { ...queryLookalikesTool(store, input) };
  } catch (err) {
    throw new AuditToolInputError(err instanceof Error ? err.message : String(err));
  }
}

export function queryPlayerProfile(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const includeSiblings = optBool(input, 'includeSiblings', true);
  const includeLookalikes = parseIncludeLookalikes(input.includeLookalikes);
  const ds = getOrBuildStoreProfilingDataset(store);

  const buildIntegrity = (key: string): Record<string, unknown> => {
    const pIssues = store.issues.filter((r) => str(r.playerId).toUpperCase() === key);
    const issueCodes = [...new Set(pIssues.map((r) => str(r.code)).filter(Boolean))];
    const rRows = store.reconDiagnostics.filter((r) => str(r.playerId).toUpperCase() === key);
    const reconFlags = [
      ...new Set(
        rRows
          .map(
            (r) =>
              str(r.reason) ||
              str(r.causeHint) ||
              str(r.metric) ||
              str(r.code) ||
              'reconciliation_diagnostic',
          )
          .filter(Boolean),
      ),
    ].slice(0, 10);
    const reconMismatch =
      rRows.some(
        (r) =>
          str(r.match) === 'false' ||
          str(r.status).toLowerCase() === 'mismatch' ||
          num(r.mismatches ?? r.mismatchCount ?? r.difference ?? r.profitDiff) !== 0,
      ) || rRows.length > 0;
    const pScore = store.gsPlayerById.get(key);
    const sample = pScore ? num(pScore.tickets) : 0;
    const st = store.gsStatById.get(key);
    const low = st ? fieldVal(st, 'roiCiLow', Number.NaN) : Number.NaN;
    const high = st ? fieldVal(st, 'roiCiHigh', Number.NaN) : Number.NaN;
    const ciStatus =
      sample >= 20 && Number.isFinite(low) && Number.isFinite(high) && high > low
        ? 'ok'
        : 'insufficient_sample';
    return {
      issuesCount: pIssues.length,
      issueCodes,
      reconciliationMismatch: reconMismatch,
      reconFlags,
      ciStatus,
    };
  };

  const buildOne = (rawPlayerId: string): Record<string, unknown> => {
    const key = rawPlayerId.trim().toUpperCase();
    const crossProfile = ds ? buildCrossDomainPlayerProfile(ds, key, { includeSiblings }) : null;
    const csvProfile = store.playerProfileById?.get(key) ?? null;
    const flagBreakdown = buildCustomerFlagBreakdown(store, key);
    const customerAudit = store.customerAuditById.get(key) ?? null;
    const out: Record<string, unknown> = {
      found: Boolean(
        crossProfile?.found ||
        csvProfile ||
        store.gsPlayerById.has(key) ||
        store.ppmPlayerById.has(key) ||
        store.fantasy402PlayerById.has(key) ||
        customerAudit,
      ),
      query: rawPlayerId,
      includeSiblings,
      crossDomainProfile: crossProfile,
      csvProfileFallback: crossProfile?.found ? null : csvProfile,
      whyFlagged: {
        isFlagged: flagBreakdown.isFlagged,
        headline: flagBreakdown.headline,
        activeDomains: flagBreakdown.activeDomains,
        reasons: flagBreakdown.reasons,
      },
      traderAction: flagBreakdown.traderAction,
      asymmetry: flagBreakdown.asymmetry,
      customerAudit,
      integrity: buildIntegrity(key),
    };
    if (includeLookalikes) {
      const lr = queryLookalikesTool(store, {
        domain: includeLookalikes.domain ?? 'gslive',
        anchorPlayerId: key,
        limit: includeLookalikes.limit ?? 5,
        excludeSameGroup: includeLookalikes.excludeSameGroup ?? false,
        excludeSingleWinDependent: includeLookalikes.excludeSingleWinDependent ?? false,
        ...(includeLookalikes.maxTopWinShare !== undefined
          ? { maxTopWinShare: includeLookalikes.maxTopWinShare }
          : {}),
      });
      out.lookalikes = lr.matches;
    }
    return out;
  };

  if (input.playerIds !== undefined) {
    if (!Array.isArray(input.playerIds) || input.playerIds.length === 0) {
      throw new AuditToolInputError('"playerIds" must be a non-empty array of IDs');
    }
    const ids = [
      ...new Set(
        input.playerIds.map((v) => {
          if (typeof v !== 'string' || !v.trim()) {
            throw new AuditToolInputError('"playerIds" entries must be non-empty strings');
          }
          return v.trim().toUpperCase().slice(0, 80);
        }),
      ),
    ];
    if (ids.length > 50) {
      throw new AuditToolInputError('"playerIds" supports at most 50 unique IDs per call');
    }
    const profiles = ids.map((id) => buildOne(id));
    return {
      found: profiles.some((p) => p.found === true),
      mode: 'batch',
      includeSiblings,
      totalRequested: ids.length,
      profiles,
    };
  }

  const playerId = optStr(input, 'playerId', 80);
  if (playerId) return buildOne(playerId);

  const mode = optEnum(input, 'mode', ['top', 'multi', 'clv', 'ev', 'latency', 'slippage'], 'top');
  const limit = optInt(input, 'limit', 1, 200, 25);
  const offset = optInt(input, 'offset', 0, 10_000_000, 0);
  const q = optStr(input, 'q', 80) ?? '';
  const sortBy = optEnum(
    input,
    'sortBy',
    ['netUsd', 'exTopWin', 'nextPosProb', 'exactP'],
    'netUsd',
  );
  const all = selectLeaderboardProfiles(store.playerProfiles ?? [], mode, q);
  if (sortBy !== 'netUsd') {
    const predMap = new Map<string, number>();
    for (const pr of store.playerPredictions) {
      const pid = str(pr.playerId).toUpperCase();
      if (pid) predMap.set(pid, Number(pr.predictedPositiveProb ?? 0));
    }
    all.sort((a, b) => {
      const ak = (a.playerId ?? '').toUpperCase();
      const bk = (b.playerId ?? '').toUpperCase();
      if (sortBy === 'exTopWin') {
        return (
          fieldVal(store.gsForensicById.get(bk), 'profitExcludingTopWin', 0) -
          fieldVal(store.gsForensicById.get(ak), 'profitExcludingTopWin', 0)
        );
      }
      if (sortBy === 'nextPosProb') return (predMap.get(bk) ?? 0) - (predMap.get(ak) ?? 0);
      return (
        num(store.gsStatById.get(ak) ? fieldVal(store.gsStatById.get(ak), 'exactWinP', 1) : 1) -
        num(store.gsStatById.get(bk) ? fieldVal(store.gsStatById.get(bk), 'exactWinP', 1) : 1)
      );
    });
  }
  return {
    found: true,
    mode: 'leaderboard',
    leaderboardMode: mode,
    sortBy,
    totalMatched: all.length,
    offset,
    limit,
    summary: store.profilingSummary ?? null,
    rows: all.slice(offset, offset + limit),
  };
}

function fieldVal(obj: unknown, key: string, fallback: number): number {
  if (!obj || typeof obj !== 'object') return fallback;
  const v = (obj as Record<string, unknown>)[key];
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function queryAuditPolicy(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const { policy } = toolPolicy({
    policyProfile: input.profile ?? input.policyProfile,
    policyOverrides: input.overrides ?? input.policyOverrides,
  });
  const simulate = optBool(input, 'simulate', true);
  return {
    policy,
    presets: Object.values(AUDIT_POLICIES).map((p) => ({
      id: p.id,
      label: p.label,
      description: p.description,
      tierCutoffs: p.tierCutoffs,
      wagerMinSeverity: p.wagerMinSeverity,
      wagerMinConfidence: p.wagerMinConfidence,
      sliceMinCount: p.sliceMinCount,
      winnerMinCount: p.winnerMinCount,
    })),
    precedence:
      'Explicit per-call arguments (tier, minSeverity, minConfidence, minCount, limit) take precedence over policy defaults; policy profile/overrides take precedence over built-in defaults (balanced).',
    basisNotes: [
      'Tiers here are triage priority for manual customer review, never proof of wrongdoing.',
      'customer_base uses policy tierCutoffs on auditScore for tier filters, counts, and policyTier fields.',
      'wager_issues uses policy wagerMinSeverity/wagerMinConfidence only when the caller did not pass them.',
      'slice_analytics and winners use policy sliceMinCount/winnerMinCount defaults when minCount is omitted.',
    ],
    simulation: simulate ? simulatePolicyOnCustomers(store.customerAuditRows, policy) : null,
  };
}

export async function queryManagerToolsSession(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
  ctx: { mcpEnv?: McpEnv; fetch?: typeof fetch } = {},
): Promise<Record<string, unknown>> {
  const action = optEnum(
    input,
    'action',
    ['status', 'check', 'probe', 'live_meta', 'registry', 'profiles', 'apply_plan'],
    'status',
  );
  const domainArg = optEnum(input, 'domain', ['gslive', 'gsbuilder', 'all'], 'all');
  const limit = optInt(input, 'limit', 1, 200, 25);
  const domains: ManagerToolsDomain[] =
    domainArg === 'all' ? ['gslive', 'gsbuilder'] : [domainArg as ManagerToolsDomain];
  const env = ctx.mcpEnv ?? process.env;
  const auth = await Promise.all(domains.map((d) => getManagerToolsAuthStatusAsync(d, env)));

  if (action === 'status') {
    return {
      action,
      auth,
      setupGuide:
        'Add GSLIVE_MT_USERNAME / GSLIVE_MT_PASSWORD (and/or GSBUILDER_MT_*) in gitignored .env.local and run `bun scripts/mt-session.ts login --domain=gslive` (or set GSLIVE_MT_COOKIE directly). Sessions are cached without passwords in data/mt-sessions.json. Use action="check" or action="probe" to verify.',
    };
  }
  if (action === 'check') {
    const checks = await Promise.all(
      domains.map((d) => checkManagerToolsSession(d, { env, fetch: ctx.fetch })),
    );
    return { action, auth, checks };
  }
  if (action === 'probe') {
    const probes = await Promise.all(
      domains.map((d) => probeManagerToolsSession(d, { env, fetch: ctx.fetch })),
    );
    return { action, auth, probes };
  }
  if (action === 'live_meta') {
    const meta = await Promise.all(
      domains.map(async (d) => {
        const [partnerConfig, groupSettingSchemas, periods] = await Promise.all([
          fetchManagerToolsJson(d, '/manager-tools/partnerConfig/', { env, fetch: ctx.fetch }),
          fetchManagerToolsJson(d, '/manager-tools/groups/settings/', { env, fetch: ctx.fetch }),
          fetchManagerToolsJson(d, '/manager-tools/reports/periods/index.php', {
            env,
            fetch: ctx.fetch,
          }),
        ]);
        const partners = Array.isArray(partnerConfig.data)
          ? (partnerConfig.data as unknown[]).slice(0, limit)
          : [];
        const schemas = Array.isArray(groupSettingSchemas.data)
          ? (groupSettingSchemas.data as unknown[])
          : [];
        const periodList = Array.isArray(periods.data) ? (periods.data as unknown[]) : [];
        return {
          domain: d,
          partnerConfig: {
            ok: partnerConfig.ok,
            httpStatus: partnerConfig.httpStatus,
            authExpired: partnerConfig.authExpired,
            permissionDenied: partnerConfig.permissionDenied,
            count: partners.length,
            partners,
            error: partnerConfig.error,
          },
          groupSettingSchemas: {
            ok: groupSettingSchemas.ok,
            httpStatus: groupSettingSchemas.httpStatus,
            authExpired: groupSettingSchemas.authExpired,
            permissionDenied: groupSettingSchemas.permissionDenied,
            count: schemas.length,
            sample: schemas.slice(0, Math.min(limit, 10)),
            error: groupSettingSchemas.error,
          },
          periods: {
            ok: periods.ok,
            httpStatus: periods.httpStatus,
            authExpired: periods.authExpired,
            permissionDenied: periods.permissionDenied,
            count: periodList.length,
            periods: periodList.slice(0, limit),
            error: periods.error,
          },
        };
      }),
    );
    return { action, source: 'live_manager_tools', auth, domains: meta };
  }
  if (action === 'registry') {
    return {
      action,
      source: 'local_snapshot',
      auth,
      registrySummary: {
        templates: store.runSummary.registryTemplates ?? 0,
        observedMarkets: store.runSummary.registryObservedMarkets ?? 0,
        supported: store.runSummary.registrySupportedObservedMarkets ?? 0,
        unsupported: store.runSummary.registryUnsupportedObservedMarkets ?? 0,
      },
      pricingExceptions: store.pricingExceptions.slice(0, limit),
      ppmMarkets: store.ppmMarkets.slice(0, limit),
    };
  }
  if (action === 'profiles') {
    return {
      action,
      source: 'local_snapshot',
      auth,
      totalProfiles: store.profileTemplates.length,
      profiles: store.profileTemplates.slice(0, limit),
    };
  }
  return {
    action,
    auth,
    ...buildManagerToolsApplyPlan(store, limit),
  };
}

export function runTelegramCommand(
  store: AuditBotStore,
  input: Record<string, unknown>,
  routeBot?: BotRouterFn,
): Promise<Record<string, unknown>> {
  return Promise.resolve().then(() => runTelegramCommandInner(store, input, routeBot));
}

export async function callAuditTool(
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: AuditToolContext,
): Promise<unknown> {
  if (!getAuditToolDefinition(name)) {
    throw new AuditToolInputError(
      `Unknown audit tool "${name}". Available tools: ${AUDIT_TOOL_DEFINITIONS.map((t) => t.name).join(', ')}`,
    );
  }
  const input: Record<string, unknown> = args === undefined ? {} : args;
  if (!isPlainObject(input)) {
    throw new AuditToolInputError('"arguments" must be a JSON object');
  }

  switch (name) {
    case 'overview':
      return queryOverview(ctx.store, input);
    case 'customer_base':
      return queryCustomerBase(ctx.store, input);
    case 'winners':
      return queryWinners(ctx.store, input);
    case 'channel_domain':
      return queryChannelDomain(ctx.store, input);
    case 'wager_issues':
      return queryWagerIssues(ctx.store, input);
    case 'ip_lookup':
      return queryIpLookup(ctx.store, input);
    case 'connection_health':
      return queryConnectionHealth(ctx.store, input, { mcpEnv: ctx.mcpEnv, fetch: ctx.fetch });
    case 'slice_analytics':
      return querySliceAnalytics(ctx.store, input);
    case 'player_profile':
      return queryPlayerProfile(ctx.store, input);
    case 'lookalikes':
      return queryLookalikes(ctx.store, input);
    case 'audit_policy':
      return queryAuditPolicy(ctx.store, input);
    case 'telegram_command':
      return runTelegramCommand(ctx.store, input, ctx.routeBot);
    case 'manager_tools_session':
      return queryManagerToolsSession(ctx.store, input, {
        mcpEnv: ctx.mcpEnv,
        fetch: ctx.fetch,
      });
    case 'codebase_insights': {
      const parsed = parseCodebaseInsightsOptions(input);
      if (!parsed.ok) throw new AuditToolInputError(parsed.error);
      return queryCodebaseInsights(parsed.options);
    }
    default:
      throw new AuditToolInputError(`Unsupported audit tool "${name}"`);
  }
}
