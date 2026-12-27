import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { parseRetryAfterMs, UpstreamRateLimitError } from '../core/api-rate-limit.ts';
import {
  escapeHtmlBasic,
  isPlainRecord as isRecord,
  toFiniteNumber as num,
} from '../core/coerce.ts';
import {
  buildQueryParams,
  buildRemoteTlsFetchOptions,
  requireRemoteHttpUrl,
  resolveSameOriginSafeRedirect,
} from '../core/remote-url.ts';
import { writeTextAtomic } from './atomic-write.ts';
import { toCsv } from './csv.ts';
import { AUDIT_DOMAINS } from './domains.ts';
import {
  type Fantasy402ExportInput,
  type NormalizedFantasy402ClvReport,
  type NormalizedFantasy402CustomerPerformanceReport,
  type NormalizedFantasy402DeletedWagersReport,
  type NormalizedFantasy402IpTrackerReport,
  normalizeFantasy402ClosingLineAnalysis,
  normalizeFantasy402CustomerPerformance,
  normalizeFantasy402DeletedWagers,
  normalizeFantasy402IpTracker,
} from './fantasy402-exports.ts';
import {
  FANTASY402_ACCESS_PORTALS,
  FANTASY402_MANUAL_METADATA,
  getFantasy402PitfallsForRemediations,
  getFantasy402RemediationForRules,
} from './fantasy402-manual.ts';
import { round2 } from './math.ts';
import { parseCompositeSports } from './sport-league.ts';

type EnvLike = Record<string, string | undefined>;

export interface Fantasy402Bundle {
  version: 1;
  fetchedAt: string;
  sourceUrl: string;
  liveWagers: Record<string, unknown> | null;
  liveBets: Record<string, unknown> | null;
  kpis: Record<string, unknown> | null;
}

export type Fantasy402WagerRow = {
  wagerNumber: string;
  playerId: string;
  agent: string;
  wagerType: string;
  risk: number;
  toWin: number;
  volume: number;
  writer: string;
  legsCount: number;
  sport: string;
  sports?: readonly string[];
  rawSport?: string;
  summary: string;
  insertedAt: string;
  live: string;
  volumeDiffers: string;
};

export type Fantasy402PlayerRow = {
  playerId: string;
  agent: string;
  wagers: number;
  openRisk: number;
  toWin: number;
  volume: number;
  volumeMismatches: number;
  legsCount: number;
  gsliveWriterWagers: number;
  gsbuilderWriterWagers: number;
  internetWriterWagers: number;
  alertWriterWagers: number;
  blockedWriterWagers: number;
  crossWriterWagers: number;
  flagsCount: number;
  customerFlagsCount: number;
  contextFlagsCount: number;
  flagRules: string;
  inGsLive: string;
  inGsBuilder: string;
  gsLiveSeverity: string;
  gsBuilderSeverity: string;
  crossDomainSeverity: string;
  domainsActive: number;
  siblingIds: string;
};

export type Fantasy402FlagRow = {
  code: string;
  rule: string;
  severity: string;
  playerId: string;
  playerIds: string;
  agent: string;
  wagerNumbers: string;
  eventId: string;
  marketId: string;
  market: string;
  message: string;
  crossDomainFlagged: number;
};

export type CrossDomainConnectionRow = {
  kind: string;
  sourceDomain: string;
  targetDomain: string;
  entityId: string;
  agent: string;
  severity: string;
  openRisk: number;
  wagers: number;
  detail: string;
};

export type Fantasy402Summary = {
  wagers: number;
  countedWagers: number;
  excludedWagers: number;
  openRisk: number;
  openToWin: number;
  excludedRisk: number;
  volume: number;
  volumeMismatches: number;
  customers: number;
  agents: number;
  legs: number;
  liveWagers: number;
  pregameWagers: number;
  flagsCount: number;
  flaggedCustomers: number;
  contextOnlyFlagCustomers: number;
  highSeverityFlags: number;
  gsliveWriterWagers: number;
  gsbuilderWriterWagers: number;
  internetWriterWagers: number;
  crossWriterWagers: number;
  crossWriterRisk: number;
  overlapGsLive: number;
  overlapGsBuilder: number;
  overlapPlayers: number;
  crossDomainFlaggedPlayers: number;
  multiDomainCustomers: number;
  pendingWagers: number;
  pendingRisk: number;
  pendingToWin: number;
  bridgeJobsOk: number;
  bridgeJobsTotal: number;
  gatesPass: number;
  gatesFail: number;
  gatesSkipped: number;
  r2Fresh: number;
  r2Total: number;
  siblingLinkCustomers: number;
  asOf: string;
  source: string;
};

export interface CrossDomainSummary {
  generatedAt: string;
  asOf: string | null;
  domains: string[];
  overlap: {
    f402Customers: number;
    f402WithGsLive: number;
    f402WithGsBuilder: number;
    threeWay: number;
    f402Only: number;
    gsLiveCustomers: number;
    gsBuilderCustomers: number;
    gsLiveWithGsBuilder: number;
    unionPlayers: number;
    multiDomainPlayers: number;
  };
  flags: {
    f402Flags: number;
    flaggedCustomers: number;
    contextOnlyFlagCustomers: number;
    crossDomainFlaggedCustomers: number;
    topCrossDomainFlagged: Array<{
      playerId: string;
      agent: string;
      flagRules: string;
      gsLiveSeverity: string;
      gsBuilderSeverity: string;
      openRisk: number;
      crossWriterWagers: number;
    }>;
  };
  agents: {
    f402Agents: number;
    withGsLive: number;
    withGsBuilder: number;
    withBoth: number;
    topShared: string[];
  };
  writerFlow: {
    gsliveWagers: number;
    gsliveRisk: number;
    gsbuilderWagers: number;
    gsbuilderRisk: number;
    internetWagers: number;
    alertWagers: number;
    blockedWagers: number;
  };
  weblog: {
    lineShoppers: number;
    crossOfficeBeards: number;
    botRingAccounts: number;
    executionSnipers: number;
    sniperTwins: number;
  };
  bridge: {
    jobsOk: number;
    jobsTotal: number;
    failingJobs: string;
    jobsText: string;
    gatesPass: number;
    gatesFail: number;
    gatesSkipped: number;
    failedGates: string;
    gatePassRate: number;
    r2Fresh: number;
    r2Total: number;
    r2Feeds: Array<{
      key: string;
      state: string;
      ageSeconds: number;
      stale: boolean;
      reason: string;
    }>;
  };
  pending: {
    wagers: number;
    risk: number;
    toWin: number;
    sportsText: string;
    topAgentsText: string;
  };
  topFlags: Array<{
    rule: string;
    severity: string;
    players: string;
    message: string;
    crossDomainFlagged: number;
  }>;
  topPlayers: Array<{
    playerId: string;
    agent: string;
    openRisk: number;
    wagers: number;
    flagsCount: number;
    crossDomainSeverity: string;
  }>;
}

export interface Fantasy402ManualExportsLoadedFiles {
  readonly closingLineAnalysis: string | null;
  readonly deletedWagers: string | null;
  readonly customerPerformance: string | null;
  readonly ipTracker: string | null;
}

export interface Fantasy402ManualExportsBundle {
  readonly loadedFiles: Fantasy402ManualExportsLoadedFiles;
  readonly closingLineAnalysis: NormalizedFantasy402ClvReport | null;
  readonly deletedWagers: NormalizedFantasy402DeletedWagersReport | null;
  readonly customerPerformance: NormalizedFantasy402CustomerPerformanceReport | null;
  readonly ipTracker: NormalizedFantasy402IpTrackerReport | null;
}

export interface Fantasy402ManualExportsSummary {
  readonly loadedFiles: Fantasy402ManualExportsLoadedFiles;
  readonly closingLineAnalysis: NormalizedFantasy402ClvReport['summary'] | null;
  readonly deletedWagers: NormalizedFantasy402DeletedWagersReport['summary'] | null;
  readonly customerPerformance: NormalizedFantasy402CustomerPerformanceReport['summary'] | null;
  readonly ipTracker: NormalizedFantasy402IpTrackerReport['summary'] | null;
}

export const FANTASY402_MANUAL_EXPORT_PATTERNS = {
  closingLineAnalysis: /^(?:f402-|fantasy402-)?(?:closing-line|clv|analysis).*\.(?:csv|tsv|json)$/i,
  deletedWagers: /^(?:f402-|fantasy402-)?deleted-wagers.*\.(?:csv|tsv|json)$/i,
  customerPerformance:
    /^(?:f402-|fantasy402-)?(?:customer-performance|agent-performance).*\.(?:csv|tsv|json)$/i,
  ipTracker: /^(?:f402-|fantasy402-)?ip-tracker.*\.(?:csv|tsv|json)$/i,
} as const;

export function summarizeFantasy402ManualExports(
  bundle: Fantasy402ManualExportsBundle | null | undefined,
): Fantasy402ManualExportsSummary | null {
  if (!bundle) return null;
  return {
    loadedFiles: bundle.loadedFiles,
    closingLineAnalysis: bundle.closingLineAnalysis?.summary ?? null,
    deletedWagers: bundle.deletedWagers?.summary ?? null,
    customerPerformance: bundle.customerPerformance?.summary ?? null,
    ipTracker: bundle.ipTracker?.summary ?? null,
  };
}

export interface Fantasy402Report {
  summary: Fantasy402Summary;
  crossDomain: CrossDomainSummary;
  wagers: Fantasy402WagerRow[];
  players: Fantasy402PlayerRow[];
  flags: Fantasy402FlagRow[];
  connections: CrossDomainConnectionRow[];
  manualExports?: Fantasy402ManualExportsSummary | null;
}

export interface Fantasy402PeerContext {
  gslivePlayers: ReadonlyMap<string, { severity: string }>;
  gsbuilderPlayers: ReadonlyMap<string, { severity: string }>;
  gsliveAgents: ReadonlySet<string>;
  gsbuilderAgents: ReadonlySet<string>;
}

export const F402_WAGER_COLUMNS: readonly (keyof Fantasy402WagerRow)[] = [
  'wagerNumber',
  'playerId',
  'agent',
  'wagerType',
  'risk',
  'toWin',
  'volume',
  'writer',
  'legsCount',
  'sport',
  'summary',
  'insertedAt',
  'live',
  'volumeDiffers',
];

export const F402_PLAYER_COLUMNS: readonly (keyof Fantasy402PlayerRow)[] = [
  'playerId',
  'agent',
  'wagers',
  'openRisk',
  'toWin',
  'volume',
  'volumeMismatches',
  'legsCount',
  'gsliveWriterWagers',
  'gsbuilderWriterWagers',
  'internetWriterWagers',
  'alertWriterWagers',
  'blockedWriterWagers',
  'crossWriterWagers',
  'flagsCount',
  'customerFlagsCount',
  'contextFlagsCount',
  'flagRules',
  'inGsLive',
  'inGsBuilder',
  'gsLiveSeverity',
  'gsBuilderSeverity',
  'crossDomainSeverity',
  'domainsActive',
  'siblingIds',
];

export const F402_FLAG_COLUMNS: readonly (keyof Fantasy402FlagRow)[] = [
  'code',
  'rule',
  'severity',
  'playerId',
  'playerIds',
  'agent',
  'wagerNumbers',
  'eventId',
  'marketId',
  'market',
  'crossDomainFlagged',
  'message',
];

export const CROSS_DOMAIN_CONNECTION_COLUMNS: readonly (keyof CrossDomainConnectionRow)[] = [
  'kind',
  'sourceDomain',
  'targetDomain',
  'entityId',
  'agent',
  'severity',
  'openRisk',
  'wagers',
  'detail',
];

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value.trim() || fallback;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function isExcludedWriter(writer: string): boolean {
  return writer === 'alert' || writer === 'blocked';
}

function normalizeSeverity(value: unknown): string {
  const s = str(value).toLowerCase();
  if (s === 'critical' || s === 'high') return 'high';
  if (s === 'warn' || s === 'warning' || s === 'medium' || s === 'error') return 'medium';
  if (s === 'low') return 'low';
  return 'watch';
}

function isPeerFlagged(severity: string): boolean {
  // Peer statistical flag = low/medium/high (matches playerAlerts definition).
  // 'watch' is exploratory context and must NOT escalate F402 crossDomainSeverity or crossDomainFlaggedPlayers.
  const s = severity.toLowerCase();
  return s === 'low' || s === 'medium' || s === 'high';
}

// Market-level flow surges (velocity_market) describe book-wide market movement, not a specific
// customer's integrity pattern. They are reported as context, separate from customer-targeted flags.
export const F402_CONTEXT_ONLY_RULES: ReadonlySet<string> = new Set(['velocity_market']);

export function isCustomerTargetedF402Rule(rule: string): boolean {
  const r = rule.trim();
  return r.length > 0 && !F402_CONTEXT_ONLY_RULES.has(r);
}

export function getF402FlagCounts(row: {
  flagsCount?: unknown;
  customerFlagsCount?: unknown;
  contextFlagsCount?: unknown;
  flagRules?: unknown;
}): { customer: number; context: number } {
  const rules = str(row.flagRules)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  if (row.customerFlagsCount !== undefined && row.customerFlagsCount !== '') {
    const customer = num(row.customerFlagsCount);
    const context = num(row.contextFlagsCount);
    return {
      customer,
      context: Math.max(context, rules.filter((r) => !isCustomerTargetedF402Rule(r)).length),
    };
  }
  if (rules.length > 0) {
    const context = rules.filter((r) => !isCustomerTargetedF402Rule(r)).length;
    return { customer: rules.length - context, context };
  }
  const total = num(row.flagsCount);
  return { customer: total, context: 0 };
}

function lookupPeer(
  map: ReadonlyMap<string, { severity: string }>,
  playerKey: string,
): { severity: string } | undefined {
  return map.get(playerKey) ?? map.get(playerKey.toUpperCase());
}

export function emptyFantasy402PeerContext(): Fantasy402PeerContext {
  return {
    gslivePlayers: new Map(),
    gsbuilderPlayers: new Map(),
    gsliveAgents: new Set(),
    gsbuilderAgents: new Set(),
  };
}

export type Fantasy402MoneyUnit = 'cents' | 'dollars';

/**
 * Detect whether F402 ticker amounts are cents (legacy/current) or dollars.
 * An explicit per-wager/bundle `amountUnit`/`currencyUnit` wins; otherwise a book whose
 * amounts never reach 1000 units is treated as dollars so small dollar tickets are not
 * divided by 100 into pennies.
 */
export function detectFantasy402MoneyUnit(rawWagers: readonly unknown[]): Fantasy402MoneyUnit {
  let maxAmount = 0;
  for (const item of rawWagers) {
    if (!isRecord(item)) continue;
    const unitRaw =
      item.amountUnit ?? item.currencyUnit ?? item.moneyUnit ?? item.units ?? undefined;
    if (typeof unitRaw === 'string' && unitRaw.trim()) {
      const unit = unitRaw.trim().toLowerCase();
      if (unit === 'dollars' || unit === 'dollar' || unit === 'usd') return 'dollars';
      if (unit === 'cents' || unit === 'cent') return 'cents';
    }
    for (const key of ['amountWagered', 'toWinAmount', 'volumeAmount']) {
      const value = Number(item[key]);
      if (Number.isFinite(value) && value > maxAmount) maxAmount = value;
    }
  }
  return maxAmount >= 1000 ? 'cents' : 'dollars';
}

function normalizeWager(
  raw: Record<string, unknown>,
  moneyUnit: Fantasy402MoneyUnit = 'cents',
): Fantasy402WagerRow | null {
  const divisor = moneyUnit === 'cents' ? 100 : 1;
  const wagerNumber = str(raw.wagerNumber);
  const customerId = str(raw.customerId) || str(raw.login);
  if (!wagerNumber && !customerId) return null;
  const legs = asArray(raw.legs).filter(isRecord);
  const sports = [...new Set(legs.map((l) => str(l.sport)).filter(Boolean))];
  const firstLeg = legs[0];
  const firstDesc = firstLeg ? str(firstLeg.raw) || str(firstLeg.pick) : '';
  const summary = firstDesc
    ? firstDesc + (legs.length > 1 ? ` (+${legs.length - 1} legs)` : '')
    : str(raw.shortDesc) || str(raw.wagerType);
  const rawSport =
    sports.slice(0, 3).join('/') + (sports.length > 3 ? ` +${sports.length - 3}` : '');
  const parsedSport = parseCompositeSports(sports.join('/'));
  return {
    wagerNumber,
    playerId: customerId,
    agent: str(raw.agentLogin) || str(raw.agentId) || '-',
    wagerType: str(raw.wagerType) || str(raw.descCode) || '-',
    risk: round2(num(raw.amountWagered) / divisor),
    toWin: round2(num(raw.toWinAmount) / divisor),
    volume: round2(num(raw.volumeAmount) / divisor),
    writer: (str(raw.writer) || str(raw.ticketWriter) || 'unknown').toLowerCase(),
    legsCount: legs.length || num(raw.legsCount) || 1,
    sport: parsedSport.canonicalSport === 'UNKNOWN' ? rawSport : parsedSport.canonicalSport,
    ...(parsedSport.sports.length > 0 ? { sports: parsedSport.sports } : {}),
    ...(parsedSport.isComposite ? { rawSport } : {}),
    summary: summary.slice(0, 110),
    insertedAt: str(raw.insertedAt),
    live: raw.live === true || raw.live === 'true' ? 'true' : 'false',
    volumeDiffers: raw.volumeDiffers === true || raw.volumeDiffers === 'true' ? 'true' : 'false',
  };
}

function formatLabelBreakdown(
  map: Map<string, { count: number; riskCents: number }>,
  limit = 5,
): string {
  return [...map.entries()]
    .sort((a, b) => b[1].riskCents - a[1].riskCents || b[1].count - a[1].count)
    .slice(0, limit)
    .map(([k, v]) => {
      const rounded = Math.round(v.riskCents / 100);
      return `${k}: $${(rounded === 0 ? 0 : rounded).toLocaleString('en-US')} (${v.count})`;
    })
    .join(' · ');
}

export function buildFantasy402Report(
  bundle: Fantasy402Bundle | null,
  peers: Fantasy402PeerContext,
  manualExports?: Fantasy402ManualExportsBundle | null,
): Fantasy402Report {
  const liveWagersRaw = bundle ? asRecord(bundle.liveWagers) : {};
  const liveBetsRaw = bundle ? asRecord(bundle.liveBets) : {};
  const kpisRaw = bundle ? asRecord(bundle.kpis) : {};

  const rawWagers = asArray(liveWagersRaw.wagers).filter(isRecord);
  const moneyUnit = detectFantasy402MoneyUnit(rawWagers);
  const wagers: Fantasy402WagerRow[] = [];
  const seenWagers = new Set<string>();
  for (const item of rawWagers) {
    const row = normalizeWager(item, moneyUnit);
    if (!row) continue;
    const dedupeKey = row.wagerNumber || `${row.playerId}:${row.insertedAt}:${row.risk}`;
    if (seenWagers.has(dedupeKey)) continue;
    seenWagers.add(dedupeKey);
    wagers.push(row);
  }

  const wagerByNumber = new Map<string, Fantasy402WagerRow>();
  for (const w of wagers) {
    if (w.wagerNumber) wagerByNumber.set(String(w.wagerNumber), w);
  }

  const flags: Fantasy402FlagRow[] = [];
  const flagRulesByPlayer = new Map<string, Set<string>>();
  const flagsCountByPlayer = new Map<string, number>();
  const customerFlagsCountByPlayer = new Map<string, number>();
  const contextFlagsCountByPlayer = new Map<string, number>();
  let highSeverityFlags = 0;
  for (const rawFlag of asArray(liveWagersRaw.flags).filter(isRecord)) {
    const rule = str(rawFlag.rule) || 'unknown_rule';
    const severity = normalizeSeverity(rawFlag.severity);
    if (severity === 'high') highSeverityFlags += 1;
    const evidence = asRecord(rawFlag.evidence);
    const wagerNumbersRaw = asArray(rawFlag.wagerNumbers).length
      ? asArray(rawFlag.wagerNumbers)
      : asArray(evidence.wagerNumbers);
    const wagerNumbers = wagerNumbersRaw.map((n) => str(n)).filter(Boolean);
    const linkedWagers = wagerNumbers
      .map((n) => wagerByNumber.get(n))
      .filter((w): w is Fantasy402WagerRow => Boolean(w));
    const playerIds = [...new Set(linkedWagers.map((w) => w.playerId.toUpperCase()))];
    const displayPlayerIds = [...new Set(linkedWagers.map((w) => w.playerId))];
    const agents = [...new Set(linkedWagers.map((w) => w.agent).filter((a) => a && a !== '—'))];
    const targetedRule = isCustomerTargetedF402Rule(rule);
    for (const pid of playerIds) {
      flagsCountByPlayer.set(pid, (flagsCountByPlayer.get(pid) ?? 0) + 1);
      if (targetedRule) {
        customerFlagsCountByPlayer.set(pid, (customerFlagsCountByPlayer.get(pid) ?? 0) + 1);
      } else {
        contextFlagsCountByPlayer.set(pid, (contextFlagsCountByPlayer.get(pid) ?? 0) + 1);
      }
      const set = flagRulesByPlayer.get(pid) ?? new Set<string>();
      set.add(rule);
      flagRulesByPlayer.set(pid, set);
    }
    const gsFlaggedCount = displayPlayerIds.filter((id) => {
      const gs = lookupPeer(peers.gslivePlayers, id);
      const pm = lookupPeer(peers.gsbuilderPlayers, id);
      return Boolean((gs && isPeerFlagged(gs.severity)) || (pm && isPeerFlagged(pm.severity)));
    }).length;
    const event = str(evidence.event);
    const market = str(evidence.market);
    const sides = Array.isArray(evidence.sides)
      ? evidence.sides
          .map((s) => str(s))
          .filter(Boolean)
          .join(' vs ')
      : '';
    const marketId = linkedWagers[0]?.summary.match(/#(\d+)/)?.[1] ?? '';
    const message =
      (sides || market || event || 'Flagged pattern') +
      (playerIds.length ? ` · ${playerIds.length} account(s)` : '') +
      (gsFlaggedCount > 0 ? ` · ${gsFlaggedCount} flagged on gsLive/PPM` : '');
    flags.push({
      code: rule,
      rule,
      severity,
      playerId: displayPlayerIds[0] ?? '',
      playerIds: displayPlayerIds.join(';'),
      agent: agents.slice(0, 3).join(';') || '—',
      wagerNumbers: wagerNumbers.join(';'),
      eventId: marketId,
      marketId,
      market: market || event,
      message,
      crossDomainFlagged: gsFlaggedCount,
    });
  }

  const byPlayer = new Map<string, Fantasy402PlayerRow & { _agents: Map<string, number> }>();
  let countedWagers = 0;
  let openRiskCents = 0;
  let openToWinCents = 0;
  let excludedWagers = 0;
  let excludedRisk = 0;
  let volumeCents = 0;
  let volumeMismatches = 0;
  let legsTotal = 0;
  let liveWagers = 0;
  let pregameWagers = 0;
  let writerGslive = 0;
  let writerGsbuilder = 0;
  let writerInternet = 0;
  let writerAlert = 0;
  let writerBlocked = 0;
  let gsliveRiskCents = 0;
  let gsbuilderRiskCents = 0;
  let crossWriterRisk = 0;

  for (const w of wagers) {
    const key = w.playerId.toUpperCase();
    let entry = byPlayer.get(key);
    if (!entry) {
      entry = {
        playerId: w.playerId,
        agent: w.agent,
        wagers: 0,
        openRisk: 0,
        toWin: 0,
        volume: 0,
        volumeMismatches: 0,
        legsCount: 0,
        gsliveWriterWagers: 0,
        gsbuilderWriterWagers: 0,
        internetWriterWagers: 0,
        alertWriterWagers: 0,
        blockedWriterWagers: 0,
        crossWriterWagers: 0,
        flagsCount: 0,
        customerFlagsCount: 0,
        contextFlagsCount: 0,
        flagRules: '',
        inGsLive: 'false',
        inGsBuilder: 'false',
        gsLiveSeverity: 'absent',
        gsBuilderSeverity: 'absent',
        crossDomainSeverity: 'none',
        domainsActive: 1,
        siblingIds: '',
        _agents: new Map(),
      };
      byPlayer.set(key, entry);
    }
    entry.wagers += 1;
    entry.legsCount += w.legsCount;
    legsTotal += w.legsCount;
    entry._agents.set(w.agent, (entry._agents.get(w.agent) ?? 0) + 1);

    if (w.live === 'true') {
      liveWagers += 1;
    } else {
      pregameWagers += 1;
    }
    if (w.volumeDiffers === 'true') {
      volumeMismatches += 1;
      entry.volumeMismatches += 1;
    }
    const riskCents = Math.round(w.risk * 100);
    const toWinCents = Math.round(w.toWin * 100);
    if (isExcludedWriter(w.writer)) {
      excludedWagers += 1;
      excludedRisk += riskCents;
      if (w.writer === 'alert') {
        writerAlert += 1;
        entry.alertWriterWagers += 1;
      }
      if (w.writer === 'blocked') {
        writerBlocked += 1;
        entry.blockedWriterWagers += 1;
      }
    } else {
      countedWagers += 1;
      openRiskCents += riskCents;
      openToWinCents += toWinCents;
      volumeCents += Math.round(w.volume * 100);
      entry.openRisk = round2(entry.openRisk + w.risk);
      entry.toWin = round2(entry.toWin + w.toWin);
      entry.volume = round2(entry.volume + w.volume);
    }
    if (w.writer === 'gslive') {
      writerGslive += 1;
      gsliveRiskCents += riskCents;
      entry.gsliveWriterWagers += 1;
    } else if (w.writer === 'gsbuilder') {
      writerGsbuilder += 1;
      gsbuilderRiskCents += riskCents;
      entry.gsbuilderWriterWagers += 1;
    } else if (w.writer === 'internet') {
      writerInternet += 1;
      entry.internetWriterWagers += 1;
    }
    if (w.writer === 'gslive' || w.writer === 'gsbuilder') {
      crossWriterRisk += riskCents;
      entry.crossWriterWagers += 1;
    }
  }

  const f402Customers = byPlayer.size;
  let overlapGsLive = 0;
  let overlapGsBuilder = 0;
  let overlapThreeWay = 0;
  let multiDomainCustomers = 0;
  let crossDomainFlaggedPlayers = 0;
  let contextOnlyFlagCustomers = 0;
  const flaggedCustomerKeys = new Set<string>();
  const crossDomainFlaggedTop: CrossDomainSummary['flags']['topCrossDomainFlagged'] = [];

  const players: Fantasy402PlayerRow[] = [];
  // Sibling sub-account handles (e.g. HANDLE_0 vs HANDLE_1) share a base stem but remain distinct accounts.
  const baseStem = (id: string): string => {
    const s = id.trim().toUpperCase().replace(/_\d+$/, '');
    return s || id.trim().toUpperCase();
  };
  const idsByStem = new Map<string, Set<string>>();
  const addStemId = (id: string): void => {
    const clean = id.trim().toUpperCase();
    if (!clean) return;
    const st = baseStem(clean);
    const set = idsByStem.get(st) ?? new Set<string>();
    set.add(clean);
    idsByStem.set(st, set);
  };
  for (const e of byPlayer.values()) addStemId(e.playerId);
  for (const k of peers.gslivePlayers.keys()) addStemId(k);
  for (const k of peers.gsbuilderPlayers.keys()) addStemId(k);
  let siblingLinkCustomers = 0;

  for (const entry of byPlayer.values()) {
    const key = entry.playerId.toUpperCase();
    const gs = lookupPeer(peers.gslivePlayers, key);
    const pm = lookupPeer(peers.gsbuilderPlayers, key);
    const inGs = Boolean(gs);
    const inPpm = Boolean(pm);
    if (inGs) overlapGsLive += 1;
    if (inPpm) overlapGsBuilder += 1;
    if (inGs && inPpm) overlapThreeWay += 1;
    const domainsActive = 1 + (inGs ? 1 : 0) + (inPpm ? 1 : 0);
    if (domainsActive >= 2) multiDomainCustomers += 1;

    entry.agent = [...entry._agents.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? entry.agent;
    entry.flagsCount = flagsCountByPlayer.get(key) ?? 0;
    entry.customerFlagsCount = customerFlagsCountByPlayer.get(key) ?? 0;
    entry.contextFlagsCount = contextFlagsCountByPlayer.get(key) ?? 0;
    entry.flagRules = [...(flagRulesByPlayer.get(key) ?? new Set<string>())].join(';');
    entry.inGsLive = inGs ? 'true' : 'false';
    entry.inGsBuilder = inPpm ? 'true' : 'false';
    entry.gsLiveSeverity = gs?.severity ?? 'absent';
    entry.gsBuilderSeverity = pm?.severity ?? 'absent';
    entry.domainsActive = domainsActive;
    const siblings = [...(idsByStem.get(baseStem(key)) ?? new Set<string>())]
      .filter((id) => id !== key)
      .sort();
    entry.siblingIds = siblings.join(';');
    if (siblings.length > 0) siblingLinkCustomers += 1;
    if (entry.customerFlagsCount > 0) flaggedCustomerKeys.add(key);
    else if (entry.contextFlagsCount > 0) contextOnlyFlagCustomers += 1;

    const gsFlag = gs ? isPeerFlagged(gs.severity) : false;
    const pmFlag = pm ? isPeerFlagged(pm.severity) : false;
    if (entry.customerFlagsCount > 0 && (gsFlag || pmFlag)) {
      crossDomainFlaggedPlayers += 1;
      crossDomainFlaggedTop.push({
        playerId: entry.playerId,
        agent: entry.agent,
        flagRules: entry.flagRules,
        gsLiveSeverity: entry.gsLiveSeverity,
        gsBuilderSeverity: entry.gsBuilderSeverity,
        openRisk: entry.openRisk,
        crossWriterWagers: entry.crossWriterWagers,
      });
    }

    // crossDomainSeverity reflects cross-book flags and customer-targeted F402 integrity flags.
    // Pure account overlap (domainsActive >= 2) or normal risk-weighted volume (volumeMismatches)
    // never drives crossDomainSeverity.
    if (entry.customerFlagsCount > 0 && (gsFlag || pmFlag)) {
      entry.crossDomainSeverity = 'high';
    } else if (
      entry.customerFlagsCount > 0 ||
      (entry.crossWriterWagers >= 3 && (gsFlag || pmFlag))
    ) {
      entry.crossDomainSeverity = 'medium';
    } else if (gsFlag || pmFlag || (entry.crossWriterWagers >= 3 && domainsActive >= 2)) {
      entry.crossDomainSeverity = 'watch';
    } else {
      entry.crossDomainSeverity = 'none';
    }
    players.push(entry);
  }

  players.sort((a, b) => {
    const rank = (s: string): number =>
      s === 'high' ? 4 : s === 'medium' ? 3 : s === 'low' ? 2 : s === 'watch' ? 1 : 0;
    return (
      rank(b.crossDomainSeverity) - rank(a.crossDomainSeverity) ||
      b.flagsCount - a.flagsCount ||
      b.openRisk - a.openRisk
    );
  });
  crossDomainFlaggedTop.sort(
    (a, b) => b.crossWriterWagers - a.crossWriterWagers || b.openRisk - a.openRisk,
  );

  const f402Agents = new Set<string>();
  for (const row of players) {
    if (row.agent && row.agent !== '—') f402Agents.add(row.agent.toUpperCase());
  }
  let agWithGs = 0;
  let agWithPpm = 0;
  let agWithBoth = 0;
  const sharedAgents: string[] = [];
  for (const ag of f402Agents) {
    const inGs = peers.gsliveAgents.has(ag);
    const inPpm = peers.gsbuilderAgents.has(ag);
    if (inGs) agWithGs += 1;
    if (inPpm) agWithPpm += 1;
    if (inGs && inPpm) agWithBoth += 1;
    if (inGs || inPpm) sharedAgents.push(ag);
  }
  sharedAgents.sort();

  // Full cross-domain overlap context (gsLive ↔ gsBuilder beyond fantasy402)
  let gsLiveWithGsBuilder = 0;
  for (const gsKey of peers.gslivePlayers.keys()) {
    if (lookupPeer(peers.gsbuilderPlayers, gsKey)) gsLiveWithGsBuilder += 1;
  }
  const unionKeys = new Set<string>();
  for (const k of peers.gslivePlayers.keys()) unionKeys.add(k.toUpperCase());
  for (const k of peers.gsbuilderPlayers.keys()) unionKeys.add(k.toUpperCase());
  for (const k of byPlayer.keys()) unionKeys.add(k.toUpperCase());
  let multiDomainPlayers = 0;
  for (const k of unionKeys) {
    const count =
      (byPlayer.has(k) ? 1 : 0) +
      (lookupPeer(peers.gslivePlayers, k) ? 1 : 0) +
      (lookupPeer(peers.gsbuilderPlayers, k) ? 1 : 0);
    if (count >= 2) multiDomainPlayers += 1;
  }

  // Bridge jobs, gates, R2 pipeline freshness from KPIs
  const bridgeRaw = asRecord(kpisRaw.bridge);
  const jobsRaw = asArray(bridgeRaw.jobs).filter(isRecord);
  const jobsOk = jobsRaw.filter((j) => j.ok === true).length;
  const failingJobs = jobsRaw
    .filter((j) => j.ok !== true)
    .map((j) => str(j.id) || str(j.label))
    .filter(Boolean)
    .join(';');
  const jobsText = jobsRaw.length
    ? jobsRaw
        .map(
          (j) =>
            `${str(j.ok === true ? '✅' : '❌')} ${str(j.label || j.id)} (${Math.round(num(j.durationMs))}ms)`,
        )
        .join(' · ')
    : 'No bridge job telemetry';

  let gatesPass = 0;
  let gatesFail = 0;
  let gatesSkipped = 0;
  const failedGateNames: string[] = [];
  const artifacts = asRecord(bridgeRaw.artifacts);
  for (const [artifactKey, artifactVal] of Object.entries(artifacts)) {
    const art = asRecord(artifactVal);
    const gates = art.gates;
    const entries: Array<{ id: string; status: string }> = [];
    if (Array.isArray(gates)) {
      for (const g of gates.filter(isRecord)) {
        entries.push({ id: str(g.gate || g.id || g.name), status: str(g.status).toLowerCase() });
      }
    } else if (isRecord(gates)) {
      for (const [gk, gv] of Object.entries(gates)) {
        entries.push({
          id: gk,
          status:
            typeof gv === 'string' ? gv.toLowerCase() : str(asRecord(gv).status).toLowerCase(),
        });
      }
    }
    for (const entry of entries) {
      if (entry.status === 'pass' || entry.status === 'ok') gatesPass += 1;
      else if (entry.status === 'skipped' || entry.status === 'skip') gatesSkipped += 1;
      else {
        gatesFail += 1;
        failedGateNames.push(`${artifactKey}:${entry.id}`);
      }
    }
  }
  const gateDenom = gatesPass + gatesFail;
  const gatePassRate = gateDenom > 0 ? gatesPass / gateDenom : 0;

  const pipelineR2 = asRecord(asRecord(kpisRaw.pipeline).r2);
  const r2Feeds: CrossDomainSummary['bridge']['r2Feeds'] = [];
  for (const [key, value] of Object.entries(pipelineR2)) {
    const rec = asRecord(value);
    r2Feeds.push({
      key,
      state: str(rec.state, 'unknown'),
      ageSeconds: Math.round(num(rec.ageSeconds)),
      stale: rec.stale === true || rec.dataStale === true,
      reason: str(rec.reason),
    });
  }
  r2Feeds.sort((a, b) => a.key.localeCompare(b.key));
  const r2Fresh = r2Feeds.filter((f) => f.state === 'fresh' && !f.stale).length;

  const weblogFlags = asRecord(asRecord(kpisRaw.weblog).flags);
  const weblog: CrossDomainSummary['weblog'] = {
    lineShoppers: num(weblogFlags.lineShoppers),
    crossOfficeBeards: num(weblogFlags.crossOfficeBeards),
    botRingAccounts: num(weblogFlags.botRingAccounts),
    executionSnipers: num(weblogFlags.executionSnipers),
    sniperTwins: num(weblogFlags.sniperTwins),
  };

  // Pending liability breakdown from /api/live-bets
  const lbSummary = asRecord(liveBetsRaw.summary);
  const pendingWagers = num(lbSummary.totalPending) || num(lbSummary.totalGames);
  const pendingRiskCents = num(lbSummary.totalWagered);
  const pendingToWinCents = num(lbSummary.totalToWin);
  const bySport = asRecord(lbSummary.bySubSport);
  const sportMap = new Map<string, { count: number; riskCents: number }>();
  for (const [sport, v] of Object.entries(bySport)) {
    const rec = asRecord(v);
    sportMap.set(sport, { count: num(rec.games), riskCents: num(rec.wagered) });
  }
  const pendingSportsText = formatLabelBreakdown(sportMap);
  const byAgentPending = asRecord(lbSummary.byAgent);
  const agentMap = new Map<string, { count: number; riskCents: number }>();
  for (const [ag, v] of Object.entries(byAgentPending)) {
    const rec = asRecord(v);
    agentMap.set(ag, { count: num(rec.games), riskCents: num(rec.wagered) });
  }
  const pendingTopAgentsText = formatLabelBreakdown(agentMap, 6);

  const asOf =
    str(asRecord(liveWagersRaw.freshness).asOf) ||
    str(kpisRaw.generatedAt) ||
    bundle?.fetchedAt ||
    '';
  const summary: Fantasy402Summary = {
    wagers: wagers.length,
    countedWagers,
    excludedWagers,
    openRisk: round2(openRiskCents / 100),
    openToWin: round2(openToWinCents / 100),
    excludedRisk: round2(excludedRisk / 100),
    volume: round2(volumeCents / 100),
    volumeMismatches,
    customers: f402Customers,
    agents: f402Agents.size,
    legs: legsTotal,
    liveWagers,
    pregameWagers,
    flagsCount: flags.length,
    flaggedCustomers: flaggedCustomerKeys.size,
    contextOnlyFlagCustomers,
    highSeverityFlags,
    gsliveWriterWagers: writerGslive,
    gsbuilderWriterWagers: writerGsbuilder,
    internetWriterWagers: writerInternet,
    crossWriterWagers: writerGslive + writerGsbuilder,
    crossWriterRisk: round2(crossWriterRisk / 100),
    overlapGsLive,
    overlapGsBuilder,
    overlapPlayers: overlapThreeWay,
    crossDomainFlaggedPlayers,
    multiDomainCustomers,
    pendingWagers,
    pendingRisk: round2(pendingRiskCents / 100),
    pendingToWin: round2(pendingToWinCents / 100),
    bridgeJobsOk: jobsOk,
    bridgeJobsTotal: jobsRaw.length,
    gatesPass,
    gatesFail,
    gatesSkipped,
    r2Fresh,
    r2Total: r2Feeds.length,
    siblingLinkCustomers,
    asOf,
    source: str(asRecord(liveWagersRaw.provenance).source, bundle?.sourceUrl ?? ''),
  };

  const crossDomain: CrossDomainSummary = {
    generatedAt: new Date().toISOString(),
    asOf: asOf || null,
    domains: ['gslive', 'gsbuilder', 'fantasy402'],
    overlap: {
      f402Customers,
      f402WithGsLive: overlapGsLive,
      f402WithGsBuilder: overlapGsBuilder,
      threeWay: overlapThreeWay,
      f402Only: f402Customers - multiDomainCustomers,
      gsLiveCustomers: peers.gslivePlayers.size,
      gsBuilderCustomers: peers.gsbuilderPlayers.size,
      gsLiveWithGsBuilder,
      unionPlayers: unionKeys.size,
      multiDomainPlayers,
    },
    flags: {
      f402Flags: flags.length,
      flaggedCustomers: flaggedCustomerKeys.size,
      contextOnlyFlagCustomers,
      crossDomainFlaggedCustomers: crossDomainFlaggedPlayers,
      topCrossDomainFlagged: crossDomainFlaggedTop.slice(0, 25),
    },
    agents: {
      f402Agents: f402Agents.size,
      withGsLive: agWithGs,
      withGsBuilder: agWithPpm,
      withBoth: agWithBoth,
      topShared: sharedAgents.slice(0, 15),
    },
    writerFlow: {
      gsliveWagers: writerGslive,
      gsliveRisk: round2(gsliveRiskCents / 100),
      gsbuilderWagers: writerGsbuilder,
      gsbuilderRisk: round2(gsbuilderRiskCents / 100),
      internetWagers: writerInternet,
      alertWagers: writerAlert,
      blockedWagers: writerBlocked,
    },
    weblog,
    bridge: {
      jobsOk,
      jobsTotal: jobsRaw.length,
      failingJobs,
      jobsText,
      gatesPass,
      gatesFail,
      gatesSkipped,
      failedGates: failedGateNames.join(';'),
      gatePassRate,
      r2Fresh,
      r2Total: r2Feeds.length,
      r2Feeds,
    },
    pending: {
      wagers: pendingWagers,
      risk: round2(pendingRiskCents / 100),
      toWin: round2(pendingToWinCents / 100),
      sportsText: pendingSportsText || 'No pending sport breakdown',
      topAgentsText: pendingTopAgentsText || 'No pending agent breakdown',
    },
    topFlags: flags.slice(0, 20).map((f) => ({
      rule: f.rule,
      severity: f.severity,
      players: f.playerIds,
      message: f.message,
      crossDomainFlagged: f.crossDomainFlagged,
    })),
    topPlayers: players.slice(0, 20).map((p) => ({
      playerId: p.playerId,
      agent: p.agent,
      openRisk: p.openRisk,
      wagers: p.wagers,
      flagsCount: p.flagsCount,
      crossDomainSeverity: p.crossDomainSeverity,
    })),
  };

  const connections: CrossDomainConnectionRow[] = [];
  for (const p of players) {
    const inGs = p.inGsLive === 'true';
    const inPpm = p.inGsBuilder === 'true';
    if (!inGs && !inPpm) continue;
    const targets = [
      ...(inGs ? [{ domain: 'gslive', sev: p.gsLiveSeverity }] : []),
      ...(inPpm ? [{ domain: 'gsbuilder', sev: p.gsBuilderSeverity }] : []),
    ];
    for (const t of targets) {
      const tFlagged = isPeerFlagged(t.sev);
      connections.push({
        kind:
          p.customerFlagsCount > 0 && tFlagged
            ? 'flag_overlap'
            : p.customerFlagsCount > 0
              ? 'f402_pattern_overlap'
              : 'player_overlap',
        sourceDomain: 'fantasy402',
        targetDomain: t.domain,
        entityId: p.playerId,
        agent: p.agent,
        severity: p.crossDomainSeverity,
        openRisk: p.openRisk,
        wagers: p.wagers,
        detail: `Active on fantasy402 + ${t.domain} (${t.sev}) · f402 open risk $${p.openRisk} · ${p.customerFlagsCount} customer flags / ${p.contextFlagsCount} context flags (${p.flagRules || 'none'}) · writer links gslive=${p.gsliveWriterWagers}, gsbuilder=${p.gsbuilderWriterWagers}`,
      });
    }
  }
  connections.sort((a, b) => b.openRisk - a.openRisk);

  const manualExportsSummary = summarizeFantasy402ManualExports(manualExports);
  return manualExportsSummary
    ? {
        summary,
        crossDomain,
        wagers,
        players,
        flags,
        connections,
        manualExports: manualExportsSummary,
      }
    : { summary, crossDomain, wagers, players, flags, connections };
}

async function readManualExportInput(
  dir: string,
  fileName: string | undefined,
): Promise<Fantasy402ExportInput | null> {
  if (!fileName) return null;
  const filePath = join(dir, fileName);
  const file = Bun.file(filePath);
  if (!(await file.exists())) return null;
  try {
    if (fileName.toLowerCase().endsWith('.json')) {
      const parsed: unknown = await file.json();
      if (parsed === null) return null;
      if (Array.isArray(parsed)) return parsed.filter(isRecord);
      if (isRecord(parsed)) {
        for (const key of ['rows', 'data', 'items', 'records']) {
          const val = parsed[key];
          if (Array.isArray(val)) return val.filter(isRecord);
        }
      }
      return null;
    }
    return await file.text();
  } catch {
    return null;
  }
}

/**
 * Loads optional Fantasy402 v43.0.27 manual exports (§12, §13, §14, §17) from `dir`.
 * Picks the lexicographically latest matching `.csv`/`.tsv`/`.json` per report slot.
 */
export async function loadFantasy402ManualExports(
  dir?: string,
): Promise<Fantasy402ManualExportsBundle | null> {
  if (!dir || !existsSync(dir)) return null;
  const files = await readdir(dir).catch(() => [] as string[]);
  const latestMatch = (pattern: RegExp): string | undefined =>
    files
      .filter((name) => pattern.test(name))
      .sort()
      .reverse()[0];

  const clvFile = latestMatch(FANTASY402_MANUAL_EXPORT_PATTERNS.closingLineAnalysis);
  const deletedFile = latestMatch(FANTASY402_MANUAL_EXPORT_PATTERNS.deletedWagers);
  const perfFile = latestMatch(FANTASY402_MANUAL_EXPORT_PATTERNS.customerPerformance);
  const ipFile = latestMatch(FANTASY402_MANUAL_EXPORT_PATTERNS.ipTracker);
  if (!clvFile && !deletedFile && !perfFile && !ipFile) return null;

  const [clvInput, deletedInput, perfInput, ipInput] = await Promise.all([
    readManualExportInput(dir, clvFile),
    readManualExportInput(dir, deletedFile),
    readManualExportInput(dir, perfFile),
    readManualExportInput(dir, ipFile),
  ]);

  const closingLineAnalysis = clvInput ? normalizeFantasy402ClosingLineAnalysis(clvInput) : null;
  const deletedWagers = deletedInput ? normalizeFantasy402DeletedWagers(deletedInput) : null;
  const customerPerformance = perfInput ? normalizeFantasy402CustomerPerformance(perfInput) : null;
  const ipTracker = ipInput ? normalizeFantasy402IpTracker(ipInput) : null;
  if (!closingLineAnalysis && !deletedWagers && !customerPerformance && !ipTracker) return null;

  return {
    loadedFiles: {
      closingLineAnalysis: closingLineAnalysis ? (clvFile ?? null) : null,
      deletedWagers: deletedWagers ? (deletedFile ?? null) : null,
      customerPerformance: customerPerformance ? (perfFile ?? null) : null,
      ipTracker: ipTracker ? (ipFile ?? null) : null,
    },
    closingLineAnalysis,
    deletedWagers,
    customerPerformance,
    ipTracker,
  };
}

export async function loadFantasy402Bundle(dir?: string): Promise<Fantasy402Bundle | null> {
  if (!dir || !existsSync(dir)) return null;
  const liveBundlePath = join(dir, 'live-bundle.json');
  const liveBundleParsed: unknown = await Bun.file(liveBundlePath)
    .json()
    .catch(() => null);
  if (isRecord(liveBundleParsed)) {
    return liveBundleParsed as unknown as Fantasy402Bundle;
  }

  const files = await readdir(dir).catch(() => [] as string[]);
  const bundleFiles = files
    .filter((name) => /^(?:fantasy402|f402)-bundle-.*\.json$/i.test(name))
    .sort()
    .reverse();
  for (const name of bundleFiles) {
    const bundleFile = Bun.file(join(dir, name));
    if (!(await bundleFile.exists())) continue;
    let parsed: unknown;
    try {
      parsed = await bundleFile.json();
    } catch {
      continue;
    }
    if (isRecord(parsed)) {
      const rec = asRecord(parsed);
      return {
        version: 1,
        fetchedAt: str(rec.fetchedAt, new Date().toISOString()),
        sourceUrl: str(rec.sourceUrl),
        liveWagers: rec.liveWagers ? asRecord(rec.liveWagers) : parsed.wagers ? rec : null,
        liveBets: rec.liveBets ? asRecord(rec.liveBets) : null,
        kpis: rec.kpis ? asRecord(rec.kpis) : null,
      };
    }
  }

  const findLatest = (prefixes: readonly string[]): string | undefined =>
    files
      .filter(
        (name) => prefixes.some((p) => name.toLowerCase().startsWith(p)) && name.endsWith('.json'),
      )
      .sort()
      .reverse()[0];

  const readOptionalJsonRecord = async (
    name: string | undefined,
  ): Promise<Record<string, unknown> | null> => {
    if (!name) return null;
    const file = Bun.file(join(dir, name));
    if (!(await file.exists())) return null;
    try {
      const parsed: unknown = await file.json();
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const liveWagers = await readOptionalJsonRecord(findLatest(['live-wagers', 'f402-live-wagers']));
  const liveBets = await readOptionalJsonRecord(findLatest(['live-bets', 'f402-live-bets']));
  const kpis = await readOptionalJsonRecord(findLatest(['kpis', 'f402-kpis']));
  if (!liveWagers && !liveBets && !kpis) return null;
  return {
    version: 1,
    fetchedAt: new Date().toISOString(),
    sourceUrl: 'local-files',
    liveWagers,
    liveBets,
    kpis,
  };
}

export function cloudflareAccessHeadersFromEnv(
  env: EnvLike,
  prefix = 'FANTASY402',
): Record<string, string> {
  const idNames = [
    `${prefix}_CF_ACCESS_CLIENT_ID`,
    'BOOKDESKOPS_CF_ACCESS_CLIENT_ID',
    'CF_ACCESS_CLIENT_ID',
  ];
  const secretNames = [
    `${prefix}_CF_ACCESS_CLIENT_SECRET`,
    'BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET',
    'CF_ACCESS_CLIENT_SECRET',
  ];
  const firstVal = (names: readonly string[]): string | undefined => {
    for (const n of names) {
      const v = env[n]?.trim();
      if (v) return v;
    }
    return undefined;
  };
  const clientId = firstVal(idNames);
  const clientSecret = firstVal(secretNames);
  if (clientId && clientSecret) {
    return { 'CF-Access-Client-Id': clientId, 'CF-Access-Client-Secret': clientSecret };
  }
  const bearer = env[`${prefix}_AUTH_TOKEN`]?.trim() || env.BOOKDESKOPS_AUTH_TOKEN?.trim();
  return bearer ? { Authorization: 'Bearer ' + bearer } : {};
}

export type Fantasy402BridgeSource = 'file' | 'cache' | 'auto';

export interface Fantasy402BridgeHealth {
  readonly degraded: boolean;
  readonly liveOk: boolean;
  readonly liveStatus: string | null;
  readonly diagnosticCode: string | null;
  readonly diagnosticMessage: string | null;
}

/**
 * Resolves the bridge `?source=` mode. Defaults to `'file'` so SecureBot reads the bridge's
 * cached snapshot instead of triggering live upstream Fantasy402 replay (`auto`) on every poll.
 */
export function resolveFantasy402BridgeSource(
  explicit?: string,
  env: EnvLike = process.env,
): Fantasy402BridgeSource {
  const raw = (explicit ?? env.FANTASY402_BRIDGE_SOURCE ?? '').trim().toLowerCase();
  if (raw === 'file' || raw === 'cache' || raw === 'auto') return raw;
  return 'file';
}

/**
 * Inspects embedded `live` / `livePending` health blocks returned by the Fantasy402 bridge so
 * callers detect silent HTTP-200 file fallbacks (e.g. `transport_unavailable`).
 */
export function inspectFantasy402BridgeHealth(bundle: Fantasy402Bundle): Fantasy402BridgeHealth {
  const candidates: unknown[] = [
    bundle.liveWagers?.live,
    bundle.liveBets?.live,
    bundle.kpis?.live,
    bundle.kpis?.livePending,
  ];
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const ok = candidate.ok;
    const status = typeof candidate.status === 'string' ? candidate.status : null;
    if (ok === false || status === 'unavailable') {
      const diagnostic = isRecord(candidate.diagnostic) ? candidate.diagnostic : null;
      return {
        degraded: true,
        liveOk: false,
        liveStatus: status,
        diagnosticCode: typeof diagnostic?.code === 'string' ? diagnostic.code : null,
        diagnosticMessage: typeof diagnostic?.message === 'string' ? diagnostic.message : null,
      };
    }
  }
  return {
    degraded: false,
    liveOk: true,
    liveStatus: null,
    diagnosticCode: null,
    diagnosticMessage: null,
  };
}

export const FANTASY402_ALLOW_LIVE_ENV = 'FANTASY402_ALLOW_LIVE';

export function isFantasy402LivePaused(env: EnvLike = process.env): boolean {
  const raw = env[FANTASY402_ALLOW_LIVE_ENV]?.trim().toLowerCase();
  return raw !== '1' && raw !== 'true';
}

export function assertFantasy402LiveAllowed(
  env: EnvLike = process.env,
  context = 'Fantasy402 API/bridge',
): void {
  if (isFantasy402LivePaused(env)) {
    throw new Error(
      `[PAUSED] ${context} is paused. Set ${FANTASY402_ALLOW_LIVE_ENV}=1 to re-enable live Fantasy402 requests.`,
    );
  }
}

const PAUSED_FANTASY402_BRIDGE_HOSTS = new Set<string>([
  'dashboard.bookdeskops.com',
  'ticker.bookdeskops.com',
  'feeds.bookdeskops.com',
  'desk.bookdeskops.com',
  'desk-ws.bookdeskops.com',
  'portal.bookdeskops.com',
  'ads.bookdeskops.com',
  'terminal.factory-wager.com',
]);

/**
 * Returns true if the given hostname or URL points at Fantasy402 itself
 * (`fantasy402.com`, `*.fantasy402.com`, `fantasy402.net`, `*.fantasy402.net`),
 * a known Fantasy402 bridge/poller/proxy host (`dashboard.bookdeskops.com`,
 * `ticker.bookdeskops.com`, `feeds.bookdeskops.com`, `desk.bookdeskops.com`,
 * `desk-ws.bookdeskops.com`, `portal.bookdeskops.com`, `ads.bookdeskops.com`,
 * `terminal.factory-wager.com`), or the configured `FANTASY402_BRIDGE_URL` origin.
 */
export function isFantasy402Host(hostOrUrl: string, env: EnvLike = process.env): boolean {
  const raw = hostOrUrl.trim().toLowerCase();
  if (!raw) return false;
  let host: string;
  try {
    host = raw.includes('://') ? new URL(raw).hostname.toLowerCase() : (raw.split('/')[0] ?? raw);
  } catch {
    host = raw.split('/')[0] ?? raw;
  }
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  if (!host) return false;
  if (
    host === 'fantasy402.com' ||
    host.endsWith('.fantasy402.com') ||
    host === 'fantasy402.net' ||
    host.endsWith('.fantasy402.net') ||
    host === 'bookdeskops.com' ||
    host.endsWith('.bookdeskops.com')
  ) {
    return true;
  }
  if (PAUSED_FANTASY402_BRIDGE_HOSTS.has(host)) return true;
  const rawBridge = (env.FANTASY402_BRIDGE_URL ?? 'https://dashboard.bookdeskops.com').trim();
  try {
    const bridgeHost = new URL(rawBridge).hostname.toLowerCase().replace(/\.$/, '');
    if (bridgeHost && host === bridgeHost) return true;
  } catch {
    // Ignore malformed custom bridge URL when matching hosts.
  }
  return false;
}

export async function fetchFantasy402Bundle(
  options: {
    baseUrl?: string;
    source?: Fantasy402BridgeSource;
    env?: EnvLike;
    fetch?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<Fantasy402Bundle> {
  const env = options.env ?? process.env;
  assertFantasy402LiveAllowed(env, 'fetchFantasy402Bundle');
  const rawBaseUrl = (
    options.baseUrl ??
    env.FANTASY402_BRIDGE_URL ??
    'https://dashboard.bookdeskops.com'
  )
    .trim()
    .replace(/\/+$/, '');
  const parsedBaseUrl = requireRemoteHttpUrl(rawBaseUrl, {
    allowHttp: true,
    label: 'FANTASY402_BRIDGE_URL',
  });
  const baseUrl = rawBaseUrl;
  const source = resolveFantasy402BridgeSource(options.source, env);
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...cloudflareAccessHeadersFromEnv(env),
  };

  const expectedOrigin = parsedBaseUrl.origin;
  const abortController = new AbortController();
  const fatal: { error: Error | null } = { error: null };
  const makeRequestSignal = (): AbortSignal => {
    const signals: AbortSignal[] = [abortController.signal, AbortSignal.timeout(timeoutMs)];
    if (options.signal) signals.push(options.signal);
    return AbortSignal.any(signals);
  };
  const abortSiblings = (err: Error): Error => {
    fatal.error ??= err;
    if (!abortController.signal.aborted) {
      abortController.abort(err);
    }
    return err;
  };

  const getJson = async (path: string): Promise<Record<string, unknown>> => {
    let targetUrl = baseUrl + path;
    for (let hop = 0; hop <= 2; hop += 1) {
      const res = await fetchImpl(targetUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: makeRequestSignal(),
        ...buildRemoteTlsFetchOptions(targetUrl),
      });
      if (res.status === 429) {
        const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
        await res.text().catch(() => '');
        throw abortSiblings(new UpstreamRateLimitError(path, retryAfterMs));
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')?.trim();
        await res.text().catch(() => '');
        if (loc && hop < 2) {
          const next = resolveSameOriginSafeRedirect(loc, targetUrl, expectedOrigin);
          if (next) {
            const requestedSource = new URL(targetUrl).searchParams.get('source');
            if (requestedSource && !next.searchParams.has('source')) {
              next.searchParams.set('source', requestedSource);
            }
            targetUrl = next.toString();
            continue;
          }
        }
        throw abortSiblings(
          new Error(
            `Fantasy402 bridge ${path} failed (HTTP ${res.status}, redirect/Access login response)`,
          ),
        );
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const text = await res.text();
      if (!res.ok || contentType.includes('text/html') || text.trimStart().startsWith('<')) {
        throw abortSiblings(
          new Error(
            `Fantasy402 bridge ${path} failed (HTTP ${res.status}${contentType.includes('text/html') ? ', HTML/Access login response' : ''})`,
          ),
        );
      }
      const parsed = JSON.parse(text) as unknown;
      if (!isRecord(parsed)) {
        throw abortSiblings(new Error(`Fantasy402 bridge ${path} returned non-object JSON`));
      }
      if (parsed.success === false) {
        throw abortSiblings(
          new Error(
            `Fantasy402 bridge ${path} returned success=false: ${str(parsed.error, 'unknown error')}`,
          ),
        );
      }
      return parsed;
    }
    throw abortSiblings(new Error(`Fantasy402 bridge ${path} failed (too many redirects)`));
  };

  let liveWagers: Record<string, unknown>;
  let liveBets: Record<string, unknown>;
  let kpis: Record<string, unknown>;
  try {
    ({ liveWagers, liveBets, kpis } = await Promise.allKeyed({
      liveWagers: getJson(`/api/live-wagers?${buildQueryParams({ source })}`),
      liveBets: getJson(`/api/live-bets?${buildQueryParams({ source })}`),
      kpis: getJson('/api/kpis'),
    }));
  } catch (err) {
    if (fatal.error) throw fatal.error;
    throw err;
  }

  return {
    version: 1,
    fetchedAt: new Date().toISOString(),
    sourceUrl: baseUrl,
    liveWagers,
    liveBets,
    kpis,
  };
}

export async function saveFantasy402Bundle(dir: string, bundle: Fantasy402Bundle): Promise<string> {
  await mkdir(dir, { recursive: true });
  const target = join(dir, 'live-bundle.json');
  await writeTextAtomic(target, JSON.stringify(bundle));
  return target;
}

function escHtml(value: unknown): string {
  return escapeHtmlBasic(str(value));
}

function moneyText(v: number): string {
  return '$' + Math.round(v).toLocaleString('en-US');
}

export function buildFantasy402HtmlReport(report: Fantasy402Report): string {
  const s = report.summary;
  const c = report.crossDomain;
  const sevBadge = (sev: string): string => {
    const color =
      sev === 'high'
        ? '#ef4444'
        : sev === 'medium'
          ? '#f59e0b'
          : sev === 'watch'
            ? '#38bdf8'
            : '#64748b';
    return `<span style="color:${color};font-weight:600">${escHtml(sev)}</span>`;
  };
  const remediationRules = [
    ...report.flags.map((f) => f.rule),
    ...(s.crossWriterWagers > 0 ? ['cross_domain_unthrottled'] : []),
  ];
  const remediations = getFantasy402RemediationForRules(remediationRules);
  const pitfalls = getFantasy402PitfallsForRemediations(remediations);
  const remediationHtml =
    remediations.length > 0
      ? `<h2>🛠 Recommended Fantasy402 Controls (v${FANTASY402_MANUAL_METADATA.softwareVersion})</h2>
<div class="card"><ul>
${remediations
  .map(
    (r) =>
      `<li><b>${escHtml(r.manualRef)}</b> — ${escHtml(r.action)}<br><span class="muted">Paths: ${escHtml(r.controlPaths.join(' · '))}</span></li>`,
  )
  .join('')}
</ul>${
          pitfalls.length > 0
            ? `<p class="muted" style="margin-bottom:4px"><b>Known platform pitfalls:</b></p><ul>${pitfalls
                .map(
                  (p) =>
                    `<li><code>${escHtml(p.id)}</code> (${escHtml(p.severity)}, ${escHtml(p.manualRef)}) — ${escHtml(p.summary)}</li>`,
                )
                .join('')}</ul>`
            : ''
        }</div>`
      : '';
  const alternatePortalHosts = FANTASY402_ACCESS_PORTALS.filter(
    (portal) => portal.classification === 'unverified_alternate',
  ).map((portal) => portal.hosts[0] ?? portal.id);
  const alternatePortalNotice =
    alternatePortalHosts.length > 0
      ? `<div class="muted">Unverified alternate login host observed outside official metadata: ${escHtml(alternatePortalHosts.join(', '))} - verify ownership before entering credentials.</div>`
      : '';
  const manualExportItems: string[] = [];
  if (report.manualExports) {
    const me = report.manualExports;
    if (me.customerPerformance) {
      const cp = me.customerPerformance;
      manualExportItems.push(
        `<li><b>§12 Customer Performance</b> (<code>${escHtml(me.loadedFiles.customerPerformance ?? '')}</code>) — ${cp.players} players · Net ${moneyText(cp.totalNetUsd)} · Volume ${moneyText(cp.totalVolumeUsd)} · Hold ${cp.overallHoldPct !== null ? cp.overallHoldPct.toFixed(2) + '%' : 'n/a'} · Live-only ${cp.liveBettingOnlyPlayers}</li>`,
      );
    }
    if (me.closingLineAnalysis) {
      const clv = me.closingLineAnalysis;
      manualExportItems.push(
        `<li><b>§13 Closing Line Analysis</b> (<code>${escHtml(me.loadedFiles.closingLineAnalysis ?? '')}</code>) — ${clv.players} players · ${clv.totalBets} bets · Sharp CLV ${clv.sharpClvPlayers} · Avg beat ${clv.avgBeatLinePct.toFixed(1)}% · Net ${moneyText(clv.totalWinLossUsd)}</li>`,
      );
    }
    if (me.ipTracker) {
      const ip = me.ipTracker;
      manualExportItems.push(
        `<li><b>§14 IP Tracker</b> (<code>${escHtml(me.loadedFiles.ipTracker ?? '')}</code>) — ${ip.totalEvents} events · ${ip.sharedIpCount} shared IPs · ${ip.totalBlockedAttempts} blocked attempts (changed line ${ip.changedLineAttempts}, over limit ${ip.overLimitAttempts})</li>`,
      );
    }
    if (me.deletedWagers) {
      const dw = me.deletedWagers;
      manualExportItems.push(
        `<li><b>§17 Deleted Wagers</b> (<code>${escHtml(me.loadedFiles.deletedWagers ?? '')}</code>) — ${dw.totalDeleted} deleted (${dw.buyoutDeleted} buyouts) · <b>${dw.postStartDeleted} post-start</b> (${moneyText(dw.postStartRiskUsd)} risk)</li>`,
      );
    }
  }
  const manualExportsHtml =
    manualExportItems.length > 0
      ? `<h2>📥 Fantasy402 Manual Exports (v${FANTASY402_MANUAL_METADATA.softwareVersion})</h2>
<div class="card"><ul>${manualExportItems.join('')}</ul></div>`
      : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fantasy402 Domain &amp; Cross-Domain Audit</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#0a0e17;color:#e5e7eb;margin:0;padding:24px;line-height:1.45}
h1,h2{margin:0 0 10px}h2{margin-top:28px;font-size:17px;color:#93c5fd}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px}
.card{background:#111827;border:1px solid #1f2937;border-radius:10px;padding:12px}
.kpi{font-size:24px;font-weight:700}.muted{color:#94a3b8;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #1f2937;vertical-align:top}th{color:#93a4b8}
a{color:#60a5fa;text-decoration:none}code{color:#e5e7eb}
</style></head><body>
<h1>🔵 Fantasy402 Domain &amp; Cross-Domain Audit</h1>
<div class="muted">Observed: ${escHtml(s.asOf || 'n/a')} · Source: <code>${escHtml(s.source || 'local')}</code> · <a href="${AUDIT_DOMAINS.fantasy402.managerToolsUrl}">Open fantasy402.com Manager ↗</a> · <a href="${FANTASY402_MANUAL_METADATA.loginUrl}">Agent Login</a> - <a href="${FANTASY402_MANUAL_METADATA.manualUrl}">Agent Manual v${FANTASY402_MANUAL_METADATA.softwareVersion} (PDF) ↗</a></div>
${alternatePortalNotice}
<div class="grid" style="margin-top:14px">
  <div class="card"><div class="muted">Counted Open Risk</div><div class="kpi">${moneyText(s.openRisk)}</div><div class="muted">${s.countedWagers} counted wagers / ${s.wagers} total</div></div>
  <div class="card"><div class="muted">Customers / Agents</div><div class="kpi">${s.customers} / ${s.agents}</div><div class="muted">Active in snapshot</div></div>
  <div class="card"><div class="muted">Customer-Targeted Flags</div><div class="kpi">${s.flaggedCustomers}</div><div class="muted">accounts (+${s.contextOnlyFlagCustomers} context-only market-velocity)</div></div>
  <div class="card"><div class="muted">3-Way Overlap</div><div class="kpi">${s.overlapPlayers}</div><div class="muted">fantasy402 ∩ gsLive ∩ gsBuilder</div></div>
  <div class="card"><div class="muted">Cross-Domain Writer Flow</div><div class="kpi">${s.crossWriterWagers}</div><div class="muted">${s.gsliveWriterWagers} gsLive · ${s.gsbuilderWriterWagers} gsBuilder</div></div>
  <div class="card"><div class="muted">Bridge Gates / R2 SLA</div><div class="kpi">${s.gatesPass}p / ${s.gatesFail}f</div><div class="muted">${s.r2Fresh}/${s.r2Total} R2 feeds fresh · jobs ${s.bridgeJobsOk}/${s.bridgeJobsTotal}</div></div>
</div>
<h2>🕸 Cross-Domain Overlap &amp; Writer Connections</h2>
<div class="card">
  <p>Fantasy402 ↔ gsLive overlap: <b>${c.overlap.f402WithGsLive}</b> · Fantasy402 ↔ gsBuilder overlap: <b>${c.overlap.f402WithGsBuilder}</b> · gsLive ↔ gsBuilder overlap: <b>${c.overlap.gsLiveWithGsBuilder}</b></p>
  <p>Fantasy402-only customers (in neither gsLive nor gsBuilder): <b>${c.overlap.f402Only}</b> · Cross-domain flagged customers (f402 flags ∩ gsLive/PPM flags): <b>${c.flags.crossDomainFlaggedCustomers}</b></p>
  <p class="muted">Weblog cross-domain signals — cross-office beards: <b>${c.weblog.crossOfficeBeards}</b>, bot rings: <b>${c.weblog.botRingAccounts}</b>, execution snipers: <b>${c.weblog.executionSnipers}</b>, line shoppers: <b>${c.weblog.lineShoppers}</b></p>
</div>
<h2>🚨 Top Cross-Domain Flagged Accounts</h2>
<div class="card" style="overflow-x:auto"><table><thead><tr><th>Player</th><th>Agent</th><th>Fantasy402 Flags</th><th>gsLive</th><th>gsBuilder</th><th>Open Risk</th></tr></thead><tbody>
${c.flags.topCrossDomainFlagged.map((p) => `<tr><td><code>${escHtml(p.playerId)}</code></td><td>${escHtml(p.agent)}</td><td>${escHtml(p.flagRules)}</td><td>${sevBadge(p.gsLiveSeverity)}</td><td>${sevBadge(p.gsBuilderSeverity)}</td><td>${moneyText(p.openRisk)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No cross-domain flagged accounts.</td></tr>'}
</tbody></table></div>
<h2>⚠️ Fantasy402 Rule Flags (resolved via wager numbers)</h2>
<div class="card" style="overflow-x:auto"><table><thead><tr><th>Rule</th><th>Severity</th><th>Players</th><th>Agents</th><th>Context</th></tr></thead><tbody>
${
  report.flags
    .slice(0, 80)
    .map(
      (f) =>
        `<tr><td><code>${escHtml(f.rule)}</code></td><td>${sevBadge(f.severity)}</td><td><code>${escHtml(f.playerIds)}</code></td><td>${escHtml(f.agent)}</td><td>${escHtml(f.message)}</td></tr>`,
    )
    .join('') || '<tr><td colspan="5" class="muted">No rule flags loaded.</td></tr>'
}
</tbody></table></div>
${remediationHtml}
${manualExportsHtml}
<h2>📡 Bridge &amp; R2 Pipeline Health</h2>
<div class="card"><p class="muted">${escHtml(c.bridge.jobsText)}</p><ul>
${c.bridge.r2Feeds.map((r) => `<li><code>${escHtml(r.key)}</code> — ${escHtml(r.state)} (${r.ageSeconds}s) — ${escHtml(r.reason)}</li>`).join('')}
</ul>${c.bridge.failedGates ? `<p style="color:#ef4444">Failed gates: ${escHtml(c.bridge.failedGates)}</p>` : '<p style="color:#34d399">All reported bridge gates passing.</p>'}</div>
</body></html>`;
}

export async function writeFantasy402Outputs(
  outDir: string,
  report: Fantasy402Report,
): Promise<void> {
  const f402Dir = join(outDir, 'fantasy402');
  await mkdir(f402Dir, { recursive: true });
  await Promise.all([
    writeTextAtomic(
      join(outDir, 'fantasy402_summary.json'),
      JSON.stringify(report.summary, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(outDir, 'cross_domain_audit.json'),
      JSON.stringify(report.crossDomain, null, 2) + '\n',
    ),
    writeTextAtomic(
      join(outDir, 'fantasy402_wagers.csv'),
      toCsv(F402_WAGER_COLUMNS, report.wagers),
    ),
    writeTextAtomic(
      join(outDir, 'fantasy402_players.csv'),
      toCsv(F402_PLAYER_COLUMNS, report.players),
    ),
    writeTextAtomic(join(outDir, 'fantasy402_flags.csv'), toCsv(F402_FLAG_COLUMNS, report.flags)),
    writeTextAtomic(
      join(outDir, 'cross_domain_connections.csv'),
      toCsv(CROSS_DOMAIN_CONNECTION_COLUMNS, report.connections),
    ),
    writeTextAtomic(join(f402Dir, 'index.html'), buildFantasy402HtmlReport(report)),
    ...(report.manualExports
      ? [
          writeTextAtomic(
            join(outDir, 'fantasy402_manual_exports.json'),
            JSON.stringify(report.manualExports, null, 2) + '\n',
          ),
        ]
      : []),
  ]);
}
