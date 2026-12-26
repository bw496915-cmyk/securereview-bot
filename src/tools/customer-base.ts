import { CUSTOMER_RULE_INFO } from '../audit/customer-audit.ts';
import { tierForScore } from '../audit/policy.ts';
import { toFiniteNumber as num } from '../core/coerce.ts';
import type { CsvRecord } from '../core/csv.ts';
import { type CustomerAuditStoreSlice, readCustomerAuditRows } from './customer-audit-rows.ts';
import { numOrNull, optEnum, optInt, optNum, optStr, str, toolPolicy } from './shared.ts';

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
  store: CustomerAuditStoreSlice,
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

export async function loadAndQueryCustomerBase(
  outDir: string,
  input: Record<string, unknown> = {},
  options: { now?: () => number } = {},
): Promise<Record<string, unknown>> {
  const slice = await readCustomerAuditRows(outDir, { includeSummary: true, now: options.now });
  return queryCustomerBase(slice, input);
}
