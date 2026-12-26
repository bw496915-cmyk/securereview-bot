import { buildCustomerFlagBreakdown } from '../bot/player-explainer.ts';
import {
  type AuditBotStore,
  type CsvRecord,
  getOrBuildStoreProfilingDataset,
} from '../bot/store.ts';
import { toFiniteNumber as num } from '../core/coerce.ts';
import {
  buildManagerToolsApplyPlan,
  checkManagerToolsSession,
  fetchManagerToolsJson,
  getManagerToolsAuthStatusAsync,
  inspectManagerToolsEnvMetadata,
  type ManagerToolsDomain,
  probeManagerToolsSession,
  pruneManagerToolsSessions,
  readAllStoredManagerToolsSessions,
} from '../mcp/manager-tools-session.ts';
import type { McpEnv } from '../mcp/types.ts';
import {
  assertLiveNetworkAllowed,
  isLiveNetworkAllowedForContext,
} from '../tools/live-network-policy.ts';
import { dispatchExtractedAuditTool } from '../tools/registry.ts';
import {
  isPlainObject,
  numOrNull,
  optBool,
  optEnum,
  optInt,
  optNum,
  optStr,
  optStringArray,
  str,
  toolPolicy,
} from '../tools/shared.ts';
import { type AuditToolContext, AuditToolInputError, type BotRouterFn } from '../tools/types.ts';
import { AUDIT_TOOL_DEFINITIONS, getAuditToolDefinition } from './audit-tool-definitions.ts';
import { parseCodebaseInsightsOptions, queryCodebaseInsights } from './codebase-insights.ts';
import { CUSTOMER_RULE_INFO } from './customer-audit.ts';
import { buildDataCompletenessAudit } from './data-completeness.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  getDomainAdapterByCommand,
  normalizeAuditDomain,
} from './domains.ts';
import {
  buildFantasy402ManualSummary,
  getFantasy402RemediationForRules,
} from './fantasy402-manual.ts';
import {
  buildGroundingAccounting,
  buildPlayerGroundingContext,
  type LifetimeFieldsObservation,
} from './grounding.ts';
import { queryLookalikesTool } from './lookalikes-tool.ts';
import type { IncludeLookalikesOptions } from './lookalikes-tool.ts';
import {
  countManagerToolsPermissions,
  evaluateManagerToolsFeatureAccess,
  evaluateManagerToolsPermission,
  formatManagerToolsChannelLabel,
  MANAGER_TOOLS_PERMISSION_KEYS,
  resolveManagerToolsDomainScope,
} from './manager-tools-contract.ts';
import { buildPlatformRollup } from './platform-rollup.ts';
import { AUDIT_POLICIES, simulatePolicyOnCustomers, tierForScore } from './policy.ts';
import { buildCrossDomainPlayerProfile, resolveProfileIdentity } from './profiling-engine.ts';
import {
  aggregateSlices,
  SLICE_DIMENSIONS,
  SLICE_SORT_FIELDS,
  type SliceDimension,
  type SliceDomainScope,
  type SliceSortField,
} from './slice-analytics.ts';
import { normalizeSourceCoverageReport } from './source-coverage.ts';

export {
  AuditToolInputError,
  type AuditToolContext,
  type BotRouterFn,
  type SeverityLabel,
} from '../tools/types.ts';
export { queryConnectionHealth, queryIpLookup } from '../tools/network-tools.ts';
export {
  queryWagerIssues,
  type SlowFeedContext,
  type WagerIssueFinding,
  type WagerIssuesQuery,
  type WagerIssuesResult,
} from '../tools/wager-issues.ts';

function mapCustomerRow(r: CsvRecord): Record<string, unknown> {
  return {
    priorityRank: numOrNull(r.priorityRank),
    customerId: str(r.customerId),
    agent: str(r.agent),
    masterAgent: str(r.masterAgent),
    baseStem: str(r.baseStem),
    handles: str(r.handles).split(';').filter(Boolean),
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
  const ruleInfoEntries = sortedRules.slice(0, 20);
  const ruleInfo = Object.fromEntries(
    ruleInfoEntries.map(([code]) => [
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
    topRulesTotal: sortedRules.length,
    topRulesReturned: Math.min(12, sortedRules.length),
    ruleInfo,
    ruleInfoTotal: ruleInfoEntries.length,
    ruleInfoAvailable: sortedRules.length,
    topAgentsTotal: agentStats.size,
    topAgentsReturned: Math.min(10, agentStats.size),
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
    const winnerChannelRows = store.winnerBreakdownRows.filter((r) => {
      if (str(r.dimension) !== 'channel' || str(r.domain) !== id) return false;
      if (!channelFilter) return true;
      return (
        str(r.channel).toLowerCase().includes(channelFilter) ||
        str(r.sliceKey).toLowerCase().includes(channelFilter)
      );
    });
    const winnerChannels = winnerChannelRows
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
      winnerChannelsTotal: winnerChannelRows.length,
      winnerChannelsReturned: winnerChannels.length,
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
      base.manualReference = buildFantasy402ManualSummary();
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
      const profileTemplateRows = store.profileTemplates.filter((p) =>
        channelFilter ? str(p.profile).toLowerCase().includes(channelFilter) : true,
      );
      const profileTemplates = profileTemplateRows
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
      base.profileTemplates = profileTemplates;
      base.profileTemplatesTotal = profileTemplateRows.length;
      base.profileTemplatesReturned = profileTemplates.length;
      const betlogSliceRows = store.betlogSlices.filter((s) =>
        channelFilter
          ? (str(s.sliceKey) + ' ' + str(s.category)).toLowerCase().includes(channelFilter)
          : true,
      );
      const betlogSlices = betlogSliceRows.slice(0, limit).map((s) => ({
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
      base.betlogSlices = betlogSlices;
      base.betlogSlicesTotal = betlogSliceRows.length;
      base.betlogSlicesReturned = betlogSlices.length;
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
            topCrossDomainFlaggedTotal: cross.flags.topCrossDomainFlagged.length,
            topCrossDomainFlaggedReturned: Math.min(10, cross.flags.topCrossDomainFlagged.length),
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
  const runSummary = store.runSummary;
  const gatePassed =
    typeof runSummary.reconciliationGatePassed === 'boolean'
      ? runSummary.reconciliationGatePassed
      : null;
  const gateReason =
    typeof runSummary.reconciliationGateReason === 'string'
      ? runSummary.reconciliationGateReason
      : null;
  const reportErrors =
    isPlainObject(runSummary.reportErrors) && Object.keys(runSummary.reportErrors).length > 0
      ? (runSummary.reportErrors as Record<string, string>)
      : {};
  const sourceWarnings = [
    ...new Set([
      ...(s?.sourceWarnings ?? []),
      ...(w?.sourceWarnings ?? []),
      ...(gatePassed === false
        ? [`Reconciliation gate failed: ${gateReason ?? 'see run_summary.json'}`]
        : []),
      ...(Object.keys(reportErrors).length > 0
        ? [`Collector reported errors: ${Object.keys(reportErrors).join(', ')}`]
        : []),
    ]),
  ];
  const dataCompleteness = buildDataCompletenessAudit({
    runSummary: store.runSummary,
    ppmSummary: store.ppmSummary,
    betlogSummary: store.betlogSummary,
    fantasy402Summary: store.fantasy402Summary,
    crossDomainSummary: store.crossDomainSummary,
    customerAuditSummary: store.customerAuditSummary,
    profilingSummary: store.profilingSummary,
  });
  const groundingAccounting = buildGroundingAccounting({
    runSummary: store.runSummary,
    sourceCoverage: normalizeSourceCoverageReport(store.runSummary.sourceCoverage),
    dataCompleteness,
    nowIso:
      typeof store.runSummary.generatedAt === 'string'
        ? store.runSummary.generatedAt
        : store.loadedAt,
  });
  return {
    loadedAt: store.loadedAt,
    snapshotUpdatedAt: store.snapshotUpdatedAt,
    reportGeneratedAt: store.runSummary.generatedAt ?? null,
    outDir: store.outDir,
    reconciliationGate: { passed: gatePassed, reason: gateReason },
    dataQuality: {
      reconciliationGatePassed: gatePassed,
      reconciliationGateReason: gateReason,
      reportErrors,
      droppedBetRows: num(runSummary.droppedBetRows),
      duplicateLegsSkipped: num(runSummary.duplicateLegsSkipped),
      clvCoverageRate: numOrNull(runSummary.clvCoverageRate),
      settlementCoverageRate: numOrNull(runSummary.settlementCoverageRate),
      settlementSkipped: num(runSummary.settlementSkipped),
      registryUnsupportedObservedMarkets: num(runSummary.registryUnsupportedObservedMarkets),
      sourceWarnings,
    },
    domains: store.domainsSummary,
    platformRollup: buildPlatformRollup(store.runSummary),
    dataCompleteness,
    groundingAccounting,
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
  const unsupportedFilters = [
    ['playerId', singlePlayerId],
    ['playerIds', playerIds],
    ['agent', optStr(input, 'agent', 80)],
    ['sport', optStr(input, 'sport', 60)],
    ['subSport', optStr(input, 'subSport', 60)],
    ['period', optStr(input, 'period', 40)],
    ['market', optStr(input, 'market', 60)],
    ['marketKind', optStr(input, 'marketKind', 60)],
    ['marketId', optStr(input, 'marketId', 40)],
    ['betType', optStr(input, 'betType', 40)],
    ['profile', optStr(input, 'profile', 80)],
  ]
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name]) => name);
  if (unsupportedFilters.length > 0) {
    throw new AuditToolInputError(
      `slice_analytics CSV fallback cannot apply filters (${unsupportedFilters.join(', ')}); run /runaudit to materialize profiling_legs.json or omit those filters.`,
    );
  }
  const sortColumn: Record<SliceSortField, string> = {
    netUsd: 'playerNetUsd',
    winRate: 'winRate',
    riskUsd: 'settledRiskUsd',
    legs: 'legs',
    latencyP90: 'p90AcceptSec',
    latencyMedian: 'medianAcceptSec',
    slippageBps: 'slippageAvgBps',
    evBps: 'evEdgeBps',
    clvBps: 'clvBpsAvg',
    holdPct: 'bookHoldPct',
  };
  const csvRows = (store.sliceBreakdownRows ?? [])
    .filter((r) => {
      if ((r.dimension ?? '') !== dimension) return false;
      if (scopeDomain !== 'all' && (r.scopeDomain ?? 'all') !== scopeDomain) return false;
      if (num(r.legs) < minCount) return false;
      return true;
    })
    .sort((a, b) => {
      const av = num(a[sortColumn[sortBy]]);
      const bv = num(b[sortColumn[sortBy]]);
      const diff = sortOrder === 'asc' ? av - bv : bv - av;
      if (diff !== 0) return diff;
      return str(a.label).localeCompare(str(b.label));
    });
  return {
    source: 'slice_breakdowns_csv_fallback',
    dimension,
    scopeDomain,
    sortBy,
    sortOrder,
    minCount,
    offset,
    filtersApplied: ['dimension', 'scopeDomain', 'minCount'],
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
  const groundingReport = buildGroundingAccounting({
    runSummary: store.runSummary,
    sourceCoverage: normalizeSourceCoverageReport(store.runSummary.sourceCoverage),
    nowIso:
      typeof store.runSummary.generatedAt === 'string'
        ? store.runSummary.generatedAt
        : store.loadedAt,
  });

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
    const harvest =
      (crossProfile as { harvestProfile?: Record<string, unknown> | null } | null)
        ?.harvestProfile ?? null;
    const lifetimeFieldsObservation: LifetimeFieldsObservation = !harvest
      ? 'absent'
      : Number(harvest.lifetimeNetUsd ?? 0) !== 0 ||
          Number(harvest.lifetimeVolumeUsd ?? 0) !== 0 ||
          Number(harvest.measuredClvBps ?? 0) !== 0
        ? 'observed_nonzero'
        : 'unmeasured_placeholder';
    const grounding = buildPlayerGroundingContext(groundingReport, {
      inGsLive: store.gsPlayerById.has(key),
      inGsBuilder: store.ppmPlayerById.has(key),
      inF402Live: store.fantasy402PlayerById.has(key),
      lifetimeFieldsObservation,
    });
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
      grounding,
      whyFlagged: {
        isFlagged: flagBreakdown.isFlagged,
        headline: flagBreakdown.headline,
        activeDomains: flagBreakdown.activeDomains,
        reasons: flagBreakdown.reasons,
      },
      traderAction: flagBreakdown.traderAction,
      fantasy402Remediation: getFantasy402RemediationForRules([
        ...str(customerAudit?.rules).split(';'),
        ...str(store.fantasy402PlayerById.get(key)?.flagRules).split(';'),
      ]),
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
    [
      'status',
      'diagnose',
      'check',
      'probe',
      'prune',
      'live_meta',
      'permissions',
      'registry',
      'profiles',
      'apply_plan',
    ],
    'status',
  );
  const rawDomain = optStr(input, 'domain', 80);
  const domainArg = resolveManagerToolsDomainScope(rawDomain);
  if (!domainArg) {
    throw new AuditToolInputError(
      '"domain" must be one of: all, gslive, gsbuilder, plive, ppm, live, prematch',
    );
  }
  const limit = optInt(input, 'limit', 1, 200, 25);
  const domains: ManagerToolsDomain[] = domainArg === 'all' ? ['gslive', 'gsbuilder'] : [domainArg];
  const env = ctx.mcpEnv ?? process.env;
  const auth = await Promise.all(domains.map((d) => getManagerToolsAuthStatusAsync(d, env)));

  if (action === 'status') {
    return {
      action,
      auth,
      setupGuide:
        'Add GSLIVE_MT_USERNAME / GSLIVE_MT_PASSWORD / PLIVE_MT_* (LinePros Live) and/or GSBUILDER_MT_* / PPM_MT_* (LinePros Props & SGP) in gitignored .env.local and run `bun run mt:session login --domain=plive` (or set GSLIVE_MT_COOKIE directly). Sessions are cached without passwords in data/mt-sessions.json. Use action="diagnose" (offline secret-free env/session metadata), action="check" (checkSession), action="prune" (remove expired sessions; supports dryRun), action="probe", or action="permissions".',
    };
  }
  if (action === 'diagnose') {
    return {
      action,
      auth,
      envMetadata: domains.map((d) => inspectManagerToolsEnvMetadata(d, env)),
    };
  }
  if (action === 'prune') {
    const dryRun = optBool(input, 'dryRun', false);
    const results = await pruneManagerToolsSessions(domains, {
      dryRun,
      env,
      fetch: ctx.fetch,
    });
    const authAfter = await Promise.all(domains.map((d) => getManagerToolsAuthStatusAsync(d, env)));
    return { action, dryRun, auth: authAfter, results };
  }
  if (action === 'check') {
    const checks = await Promise.all(
      domains.map((d) => checkManagerToolsSession(d, { env, fetch: ctx.fetch })),
    );
    const authAfter = await Promise.all(domains.map((d) => getManagerToolsAuthStatusAsync(d, env)));
    return { action, auth: authAfter, checks };
  }
  if (action === 'permissions') {
    const permissionKey = optStr(input, 'permissionKey', 200);
    const permissionKeys = optStringArray(input, 'permissionKeys', 50, 200);
    const requestedKeys = [...(permissionKey ? [permissionKey] : []), ...(permissionKeys ?? [])];
    const stored = await readAllStoredManagerToolsSessions(env);
    const results = domains.map((domain) => {
      const session = stored[domain] ?? null;
      const permissions = session?.permissions;
      const channel = formatManagerToolsChannelLabel(domain);
      if (!session || permissions === undefined) {
        return {
          domain,
          channel,
          hasStoredSession: Boolean(session),
          hasPermissions: false,
          permissionCount: null,
          evaluation: permissionKey
            ? {
                key: permissionKey,
                allowed: null,
                reason: session ? 'no-captured-permissions' : 'no-stored-session',
                note: 'Run manager_tools_session action=check (or probe with sign-in credentials) to capture the signin payload permissions object.',
              }
            : null,
          evaluations: requestedKeys.map((key) => ({
            key,
            allowed: null,
            reason: session ? 'no-captured-permissions' : 'no-stored-session',
          })),
          featureAccess: null,
          allowedKeys: [],
        };
      }
      return {
        domain,
        channel,
        hasStoredSession: true,
        hasPermissions: true,
        permissionCount: countManagerToolsPermissions(permissions),
        evaluation: permissionKey
          ? evaluateManagerToolsPermission(permissions, permissionKey)
          : null,
        evaluations: requestedKeys.map((key) => evaluateManagerToolsPermission(permissions, key)),
        featureAccess: evaluateManagerToolsFeatureAccess(permissions),
        allowedKeys: MANAGER_TOOLS_PERMISSION_KEYS.filter(
          (key) => evaluateManagerToolsPermission(permissions, key).allowed,
        ),
      };
    });
    return {
      action,
      permissionKey: permissionKey ?? null,
      permissionKeys: permissionKeys ?? null,
      ...(requestedKeys.length > 0
        ? {}
        : {
            note: 'Pass permissionKey or permissionKeys (e.g. ["users/find-user","events/last-bets"]) to evaluate paths; featureAccess maps admin capability presets, and allowedKeys lists all 41 known keys granted by the cached session.',
          }),
      results,
    };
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
        const { partnerConfig, groupSettingSchemas, periods } = await Promise.allKeyed({
          partnerConfig: fetchManagerToolsJson(d, '/manager-tools/partnerConfig/', {
            env,
            fetch: ctx.fetch,
          }),
          groupSettingSchemas: fetchManagerToolsJson(d, '/manager-tools/groups/settings/', {
            env,
            fetch: ctx.fetch,
          }),
          periods: fetchManagerToolsJson(d, '/manager-tools/reports/periods/index.php', {
            env,
            fetch: ctx.fetch,
          }),
        });
        const allPartners = Array.isArray(partnerConfig.data)
          ? (partnerConfig.data as unknown[])
          : [];
        const partners = allPartners.slice(0, limit);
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
            count: allPartners.length,
            returned: partners.length,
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
  const definition = getAuditToolDefinition(name);
  if (!definition) {
    throw new AuditToolInputError(
      `Unknown audit tool "${name}". Available tools: ${AUDIT_TOOL_DEFINITIONS.map((t) => t.name).join(', ')}`,
    );
  }
  const input: Record<string, unknown> = args === undefined ? {} : args;
  if (!isPlainObject(input)) {
    throw new AuditToolInputError('"arguments" must be a JSON object');
  }
  const schemaProps = isPlainObject(definition.inputSchema.properties)
    ? definition.inputSchema.properties
    : {};
  const unknownKeys = Object.keys(input).filter((key) => !(key in schemaProps));
  if (unknownKeys.length > 0) {
    throw new AuditToolInputError(
      `Unknown argument(s) for ${name}: ${unknownKeys.join(', ')}. Allowed: ${Object.keys(schemaProps).join(', ') || '(none)'}`,
    );
  }
  const schemaRequired = Array.isArray(definition.inputSchema.required)
    ? (definition.inputSchema.required as unknown[]).filter(
        (key): key is string => typeof key === 'string',
      )
    : [];
  const missingKeys = schemaRequired.filter((key) => input[key] === undefined);
  if (missingKeys.length > 0) {
    throw new AuditToolInputError(
      `Missing required argument(s) for ${name}: ${missingKeys.join(', ')}`,
    );
  }
  // Live probes/session checks are explicit (`live: true` / action check|probe|live_meta)
  // and can be disabled with AUDIT_TOOLS_LIVE_NETWORK=off for offline contexts.
  assertLiveNetworkAllowed(name, input, isLiveNetworkAllowedForContext(ctx.mcpEnv));

  const extracted = await dispatchExtractedAuditTool(name, ctx, input);
  if (extracted.handled) return extracted.value;

  switch (name) {
    case 'overview':
      return queryOverview(ctx.store, input);
    case 'customer_base':
      return queryCustomerBase(ctx.store, input);
    case 'winners':
      return queryWinners(ctx.store, input);
    case 'channel_domain':
      return queryChannelDomain(ctx.store, input);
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
