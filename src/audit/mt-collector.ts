import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';

import { UpstreamRateLimitError } from '../core/api-rate-limit.ts';
import { coerceText, isPlainRecord as isRecord } from '../core/coerce.ts';
import { fetchManagerToolsJson, type ManagerToolsDomain } from '../mcp/manager-tools-session.ts';
import { MANAGER_TOOLS_RBAC_ENDPOINTS } from './data-completeness.ts';
import { GANCHROW_DOMAINS, type GanchrowFlavor } from './ganchrow-flavors.ts';
import {
  isRbacPermissionErrorMessage,
  OPTIONAL_RBAC_REPORT_KEYS,
} from './manager-tools-supplement.ts';

export const AGENT_OK_ENDPOINT_IDS: readonly string[] = MANAGER_TOOLS_RBAC_ENDPOINTS.filter(
  (entry) => entry.access === 'agent-ok',
).map((entry) => entry.id);

export const BLOCKED_AGENT_ENDPOINT_IDS: readonly string[] = MANAGER_TOOLS_RBAC_ENDPOINTS.filter(
  (entry) => entry.access !== 'agent-ok',
).map((entry) => entry.id);

const DEFAULT_PARTNER_ID = 118;
const DEFAULT_LOOKBACK_DAYS = 7;
const DEFAULT_DATE_FILTER_BYS = ['calcTime', 'logTime'] as const;
const DEFAULT_MAX_LOG_BETS = 250;
const DEFAULT_MAX_EVENT_LOGS = 80;
const DEFAULT_LOG_CONCURRENCY = 4;
const MIN_SPLIT_SPAN_SECONDS = 7200;
const RETRIABLE_SPLIT_STATUSES = new Set([413, 500, 502, 503, 504]);
const RETRIABLE_SPLIT_MESSAGE_RE = /HTTP (50[0234]|413)\b|tooMuchData|timeout|aborted/i;

const REPORT_SPECS = [
  { key: 'events', kind: 'events-report' },
  { key: 'users', kind: 'users-report' },
  { key: 'summary', kind: 'summary-report' },
  { key: 'openBets', kind: 'open-bet-report' },
  { key: 'bettorReport', kind: 'bettor-report' },
  { key: 'eventsEv', kind: 'events-ev-report' },
  { key: 'usersEv', kind: 'users-ev-report' },
  { key: 'summaryEv', kind: 'summary-ev-report' },
  { key: 'vigsReport', kind: 'vigs-report' },
] as const;

type ReportCollectorKey = (typeof REPORT_SPECS)[number]['key'];

export interface ManagerToolsCollectOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  fromUnix?: number;
  toUnix?: number;
  partnerId?: number;
  dateFilterBys?: readonly string[];
  maxLogBets?: number;
  maxEventLogs?: number;
  logConcurrency?: number;
  maxBetChunks?: number;
  onProgress?: (message: string) => void;
  nowIso?: string;
  metadataPermissions?: Readonly<Record<string, boolean>>;
}

export interface ManagerToolsCollectorSource {
  collectorVersion: 'mt-collector-v1';
  domain: ManagerToolsDomain;
  flavor: GanchrowFlavor;
  origin: string;
  fromUnix: number;
  toUnix: number;
  partnerId: number;
  agentOnlyRbac: true;
  collectedAt: string;
}

export interface ManagerToolsCollectorBundle {
  domain: ManagerToolsDomain;
  flavor: GanchrowFlavor;
  metadata: null;
  events: unknown;
  users: unknown;
  summary: unknown;
  openBets: unknown;
  bettorReport: unknown;
  eventsEv: unknown;
  usersEv: unknown;
  summaryEv: unknown;
  vigsReport: unknown;
  groupSettings: unknown;
  partnerConfig: unknown;
  reportPeriods: unknown;
  betLogs: Record<string, unknown[]>;
  eventLogs: Record<string, unknown[]>;
  priceSnapshots: unknown[];
  reportErrors: Record<string, string>;
  rbacBlockedReports?: Record<string, string>;
  bets: Record<string, unknown>[];
  source: ManagerToolsCollectorSource;
}

async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  const limit = Math.max(1, Math.min(12, Math.floor(concurrency)));
  let cursor = 0;
  const runners: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) {
    runners.push(
      (async () => {
        while (cursor < items.length) {
          const index = cursor;
          cursor += 1;
          await worker(items[index]!, index);
        }
      })(),
    );
  }
  await Promise.all(runners);
}

function resolvePartnerId(requested: number | undefined, partnerConfig: unknown): number {
  if (typeof requested === 'number' && Number.isFinite(requested) && requested > 0) {
    return Math.floor(requested);
  }
  if (Array.isArray(partnerConfig) && partnerConfig.length > 0 && isRecord(partnerConfig[0])) {
    const parsed = Number(partnerConfig[0].id);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return DEFAULT_PARTNER_ID;
}

function extractBetRowsFromResponse(data: unknown): Record<string, unknown>[] {
  if (isRecord(data) && isRecord(data.r) && Array.isArray(data.r.bets)) {
    return data.r.bets.filter(isRecord);
  }
  if (isRecord(data) && Array.isArray(data.bets)) {
    return data.bets.filter(isRecord);
  }
  throw new Error('Unexpected getBetReport response shape (expected { r: { bets: [...] } })');
}

function scoreBetPriority(row: Record<string, unknown>): number {
  let score = 0;
  if (coerceText(row.manualLogExists) === '1') score += 520;
  if (typeof row.adminUser === 'string' && row.adminUser.trim() !== '') score += 500;
  if (Number(row.reversedCredit ?? 0) > 0) score += 420;
  if (coerceText(row.isWin) === '-2') score += 360;
  const state = coerceText(row.state);
  if (state === '-1' || state === '3') score += 310;
  if (coerceText(row.isSuspectedBot) === '1') score += 260;
  const delay = Number(row.delay ?? 0);
  if (delay >= 15) score += 230;
  else if (delay >= 10) score += 150;
  if (Number(row.bet ?? 0) >= 250) score += 110;
  return score;
}

function formatBundleStamp(nowIso: string): string {
  const date = new Date(nowIso);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError(`Invalid timestamp for bundle filename: ${nowIso}`);
  }
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

/**
 * Collects an agent-RBAC-safe Manager Tools bundle for `gslive` or `gsbuilder`
 * using only `agent-ok` endpoints (`partnerConfig`, `groupSettings`, `reportPeriods`,
 * date-windowed `reports/?kind=...`, and `POST /manager-tools/ajax.php` for
 * `getBetReport`, `getBetLog`, and `getEventLog`).
 *
 * Strictly never calls any `agent-403` or `staff-only` endpoint.
 */
export async function collectManagerToolsDomain(
  domain: ManagerToolsDomain,
  options: ManagerToolsCollectOptions = {},
): Promise<ManagerToolsCollectorBundle> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    throw new TypeError(`Invalid nowIso timestamp: ${nowIso}`);
  }
  // Default collection windows snap to whole UTC hours so Manager Tools'
  // hourly-rollup `/manager-tools/reports/` tables align cleanly with `getBetReport`.
  const toUnix =
    options.toUnix !== undefined
      ? Math.floor(options.toUnix)
      : Math.floor(nowMs / 3_600_000) * 3600;
  const fromUnix =
    options.fromUnix !== undefined
      ? Math.floor(options.fromUnix)
      : toUnix - DEFAULT_LOOKBACK_DAYS * 86_400;
  if (!Number.isFinite(fromUnix) || !Number.isFinite(toUnix) || toUnix < fromUnix) {
    throw new Error(`Invalid time window: fromUnix=${fromUnix}, toUnix=${toUnix}`);
  }

  const maxLogBets = Math.max(0, Math.floor(options.maxLogBets ?? DEFAULT_MAX_LOG_BETS));
  const maxEventLogs = Math.max(0, Math.floor(options.maxEventLogs ?? DEFAULT_MAX_EVENT_LOGS));
  const maxBetChunks = Math.max(1, Math.floor(options.maxBetChunks ?? 16));
  const progress = options.onProgress;
  const logConcurrency = Math.max(
    1,
    Math.min(12, Math.floor(options.logConcurrency ?? DEFAULT_LOG_CONCURRENCY)),
  );
  const dateFilterBys =
    options.dateFilterBys && options.dateFilterBys.length > 0
      ? options.dateFilterBys
      : DEFAULT_DATE_FILTER_BYS;

  const abortController = new AbortController();
  const reqOpts = {
    env: options.env,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    signal: abortController.signal,
  };

  const reportErrors: Record<string, string> = {};
  const rbacBlockedReports: Record<string, string> = {};
  let abortedReason: string | null = null;
  const tripAbort = (reason: string): void => {
    if (abortedReason === null) {
      abortedReason = reason;
      reportErrors._aborted = reason;
      abortController.abort(new Error(reason));
    }
  };
  const checkFatal = (res: {
    ok: boolean;
    authExpired?: boolean;
    httpStatus: number | null;
    error?: string | null;
  }): boolean => {
    if (!res.ok && (res.httpStatus === 429 || res.authExpired)) {
      tripAbort(res.error ?? `HTTP ${res.httpStatus ?? 'unknown'}`);
      return true;
    }
    return false;
  };

  // Initial auth probe on agent-ok partnerConfig; fail fast if auth expired or rate limited.
  const partnerConfigRes = await fetchManagerToolsJson(
    domain,
    '/manager-tools/partnerConfig/',
    reqOpts,
  );
  if (!partnerConfigRes.ok && partnerConfigRes.httpStatus === 429) {
    throw new UpstreamRateLimitError(
      '/manager-tools/partnerConfig/',
      null,
      partnerConfigRes.error ?? 'Rate limited (HTTP 429) on partnerConfig',
    );
  }
  if (!partnerConfigRes.ok && partnerConfigRes.authExpired) {
    throw new Error(
      partnerConfigRes.error ?? `Manager Tools authentication expired for ${domain}.`,
    );
  }
  if (!partnerConfigRes.ok) {
    reportErrors.partnerConfig =
      partnerConfigRes.error ?? `HTTP ${partnerConfigRes.httpStatus ?? 'unknown'}`;
  }
  const partnerConfig = partnerConfigRes.ok ? partnerConfigRes.data : null;
  const partnerId = resolvePartnerId(options.partnerId, partnerConfig);
  progress?.(
    `partnerConfig: ${partnerConfigRes.ok ? 'ok' : `err (${partnerConfigRes.httpStatus ?? 'unknown'})`} partnerId=${partnerId}`,
  );

  // Remaining standalone agent-ok GET metadata endpoints.
  const [groupSettingsRes, reportPeriodsRes] = await Promise.all([
    fetchManagerToolsJson(domain, '/manager-tools/groups/settings/', reqOpts),
    fetchManagerToolsJson(domain, '/manager-tools/reports/periods/index.php', reqOpts),
  ]);
  if (!groupSettingsRes.ok && !groupSettingsRes.aborted) {
    reportErrors.groupSettings =
      groupSettingsRes.error ?? `HTTP ${groupSettingsRes.httpStatus ?? 'unknown'}`;
    checkFatal(groupSettingsRes);
  }
  if (!reportPeriodsRes.ok && !reportPeriodsRes.aborted) {
    reportErrors.reportPeriods =
      reportPeriodsRes.error ?? `HTTP ${reportPeriodsRes.httpStatus ?? 'unknown'}`;
    checkFatal(reportPeriodsRes);
  }
  const groupSettings = groupSettingsRes.ok ? groupSettingsRes.data : null;
  const reportPeriods = reportPeriodsRes.ok ? reportPeriodsRes.data : null;
  progress?.(
    `metadata: groupSettings=${groupSettingsRes.ok ? 'ok' : 'err'}, reportPeriods=${reportPeriodsRes.ok ? 'ok' : 'err'}`,
  );

  // Date-windowed agent-ok reports via GET /manager-tools/reports/?kind=<kebab-case>&...
  const reportResults: Partial<Record<ReportCollectorKey, unknown>> = {};
  let reportsOk = 0;
  await runPool(REPORT_SPECS, Math.min(logConcurrency, 3), async ({ key, kind }) => {
    if (abortedReason !== null) return;
    const shortKind = kind.endsWith('-report') ? kind.slice(0, -'-report'.length) : kind;
    if (
      options.metadataPermissions?.[kind] === false ||
      options.metadataPermissions?.[shortKind] === false ||
      options.metadataPermissions?.[key] === false
    ) {
      rbacBlockedReports[key] = 'Denied by metadata.reports permission flag';
      reportResults[key] = null;
      return;
    }
    const query = new URLSearchParams({
      kind,
      partnerId: String(partnerId),
      from: String(fromUnix),
      to: String(toUnix),
    });
    const res = await fetchManagerToolsJson(
      domain,
      `/manager-tools/reports/?${query.toString()}`,
      reqOpts,
    );
    if (res.ok) {
      reportResults[key] = res.data;
      reportsOk += 1;
    } else if (!res.aborted) {
      const errMsg = res.error ?? `HTTP ${res.httpStatus ?? 'unknown'}`;
      if (OPTIONAL_RBAC_REPORT_KEYS.has(key) && isRbacPermissionErrorMessage(errMsg)) {
        rbacBlockedReports[key] = errMsg;
      } else {
        reportErrors[key] = errMsg;
      }
      reportResults[key] = null;
      checkFatal(res);
    }
  });
  progress?.(`reports: ${reportsOk}/${REPORT_SPECS.length} ok`);

  // Settled bets via POST /manager-tools/ajax.php { action: 'getBetReport', ... } with half-window split fallback.
  let chunksUsed = 0;
  const fetchBetRange = async (
    startUnix: number,
    endUnix: number,
    dateFilterBy: string,
  ): Promise<Record<string, unknown>[]> => {
    if (abortedReason !== null) {
      throw new Error(abortedReason);
    }
    if (chunksUsed >= maxBetChunks) {
      throw new Error(`Exceeded maxBetChunks budget (${maxBetChunks})`);
    }
    chunksUsed += 1;
    const res = await fetchManagerToolsJson(domain, '/manager-tools/ajax.php', {
      ...reqOpts,
      method: 'POST',
      body: {
        action: 'getBetReport',
        partnerIds: [partnerId],
        from: startUnix,
        to: endUnix,
        dateFilterBy,
      },
    });
    if (res.ok) {
      return extractBetRowsFromResponse(res.data);
    }
    const errMsg = res.error ?? `HTTP ${res.httpStatus ?? 'unknown'}`;
    if (checkFatal(res)) {
      throw new Error(errMsg);
    }
    const retriable =
      (res.httpStatus !== null && RETRIABLE_SPLIT_STATUSES.has(res.httpStatus)) ||
      RETRIABLE_SPLIT_MESSAGE_RE.test(errMsg);
    const span = endUnix - startUnix + 1;
    if (!retriable || span <= MIN_SPLIT_SPAN_SECONDS || chunksUsed + 2 > maxBetChunks) {
      throw new Error(errMsg);
    }
    const mid = startUnix + Math.floor((endUnix - startUnix) / 2);
    const left = await fetchBetRange(startUnix, mid, dateFilterBy);
    const right = await fetchBetRange(mid + 1, endUnix, dateFilterBy);
    return left.concat(right);
  };

  const betsById = new Map<string, Record<string, unknown>>();
  for (const basis of dateFilterBys) {
    if (abortedReason !== null) break;
    try {
      const rows = await fetchBetRange(fromUnix, toUnix, basis);
      for (const row of rows) {
        const id = coerceText(row.id);
        if (!id) continue;
        betsById.set(id, row);
      }
      progress?.(
        `getBetReport(${basis}): ${rows.length} rows (unique=${betsById.size}, chunks=${chunksUsed}/${maxBetChunks})`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      reportErrors[`getBetReport:${basis}`] = msg;
      progress?.(`getBetReport(${basis}): err (${msg.slice(0, 120)})`);
    }
  }
  const bets = [...betsById.values()];

  // Deep logs via POST /manager-tools/ajax.php (getBetLog & getEventLog) with bounded concurrency.
  const betLogs: Record<string, unknown[]> = {};
  const eventLogs: Record<string, unknown[]> = {};

  if (abortedReason === null && (maxLogBets > 0 || maxEventLogs > 0)) {
    const rankedBets = bets
      .filter((row) => coerceText(row.id) !== '')
      .map((row) => ({ row, score: scoreBetPriority(row), stake: Number(row.bet ?? 0) }))
      .sort((a, b) => b.score - a.score || b.stake - a.stake)
      .map((entry) => entry.row);

    const logCandidates = rankedBets.slice(0, maxLogBets);
    await runPool(logCandidates, logConcurrency, async (row) => {
      if (abortedReason !== null) return;
      const betId = coerceText(row.id);
      const res = await fetchManagerToolsJson(domain, '/manager-tools/ajax.php', {
        ...reqOpts,
        method: 'POST',
        body: {
          action: 'getBetLog',
          betId,
          partnerId,
        },
      });
      if (!res.ok) {
        if (!res.aborted) {
          reportErrors[`betLog:${betId}`] = res.error ?? `HTTP ${res.httpStatus ?? 'unknown'}`;
          checkFatal(res);
        }
        return;
      }
      if (isRecord(res.data) && Array.isArray(res.data.r)) {
        betLogs[betId] = res.data.r;
      }
    });

    const seenBuckets = new Set<string>();
    const eventCandidates: Record<string, unknown>[] = [];
    const eventPool = maxLogBets > 0 ? logCandidates : rankedBets;
    for (const row of eventPool) {
      if (abortedReason !== null) break;
      if (eventCandidates.length >= maxEventLogs) break;
      const eId = coerceText(row.eID);
      if (!eId) continue;
      const logTimeNum = Number(row.logTime);
      if (!Number.isFinite(logTimeNum)) continue;
      const bucket = `${eId}:${Math.floor(logTimeNum / 120)}`;
      if (seenBuckets.has(bucket)) continue;
      seenBuckets.add(bucket);
      eventCandidates.push(row);
    }

    if (abortedReason === null) {
      await runPool(eventCandidates, logConcurrency, async (row) => {
        if (abortedReason !== null) return;
        const betId = coerceText(row.id);
        const res = await fetchManagerToolsJson(domain, '/manager-tools/ajax.php', {
          ...reqOpts,
          method: 'POST',
          body: {
            action: 'getEventLog',
            betId,
            eventId: coerceText(row.eID),
            logTime: coerceText(row.logTime),
          },
        });
        if (!res.ok) {
          if (!res.aborted) {
            reportErrors[`eventLog:${betId}`] = res.error ?? `HTTP ${res.httpStatus ?? 'unknown'}`;
            checkFatal(res);
          }
          return;
        }
        if (isRecord(res.data) && Array.isArray(res.data.r)) {
          eventLogs[betId] = res.data.r;
        }
      });
    }
    progress?.(
      `logs: betLogs=${Object.keys(betLogs).length}/${logCandidates.length}, eventLogs=${Object.keys(eventLogs).length}/${eventCandidates.length}`,
    );
  }

  const domainSpec = GANCHROW_DOMAINS[domain];
  return {
    domain,
    flavor: domainSpec.flavor,
    metadata: null,
    events: reportResults.events ?? null,
    users: reportResults.users ?? null,
    summary: reportResults.summary ?? null,
    openBets: reportResults.openBets ?? null,
    bettorReport: reportResults.bettorReport ?? null,
    eventsEv: reportResults.eventsEv ?? null,
    usersEv: reportResults.usersEv ?? null,
    summaryEv: reportResults.summaryEv ?? null,
    vigsReport: reportResults.vigsReport ?? null,
    groupSettings,
    partnerConfig,
    reportPeriods,
    betLogs,
    eventLogs,
    priceSnapshots: [],
    reportErrors,
    ...(Object.keys(rbacBlockedReports).length > 0 ? { rbacBlockedReports } : {}),
    bets,
    source: {
      collectorVersion: 'mt-collector-v1',
      domain,
      flavor: domainSpec.flavor,
      origin: domainSpec.origin,
      fromUnix,
      toUnix,
      partnerId,
      agentOnlyRbac: true,
      collectedAt: nowIso,
    },
  };
}

/**
 * Atomically writes a collected Manager Tools bundle to
 * `gslive-audit-bundle-<YYYYMMDD-HHMMSS>.json` or
 * `gsbuilder-audit-bundle-<YYYYMMDD-HHMMSS>.json`.
 */
export async function saveManagerToolsBundle(
  targetDir: string,
  domain: ManagerToolsDomain,
  bundle: ManagerToolsCollectorBundle | Record<string, unknown>,
  nowIso?: string,
): Promise<string> {
  await mkdir(targetDir, { recursive: true });
  const prefix = GANCHROW_DOMAINS[domain].bundlePrefix;
  const stamp = formatBundleStamp(nowIso ?? new Date().toISOString());
  const targetPath = join(targetDir, `${prefix}${stamp}.json`);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await Bun.write(tmpPath, JSON.stringify(bundle));
    await rename(tmpPath, targetPath);
    return targetPath;
  } catch (error) {
    await Bun.file(tmpPath)
      .delete()
      .catch(() => undefined);
    throw error;
  }
}
