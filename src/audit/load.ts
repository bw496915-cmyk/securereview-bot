import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { coerceText as textOf, isPlainRecord as isRecord } from '../core/coerce.ts';
import {
  emptyVigsReport,
  type NormalizedVigsReport,
  normalizeVigsReport,
} from './activity-log-vigs.ts';
import type { PriceSnapshotRow } from './clv.ts';
import { compareBundleFiles } from './domain-adapters/types.ts';
import { detectDomainFromHostOrFlavor, isGsLiveBundleFile } from './domains.ts';
import {
  type GroupSettingRow,
  type GroupSettingSchemaRow,
  normalizeManagerToolsSupplement,
  splitRbacReportErrors,
} from './manager-tools-supplement.ts';
import type {
  ActivityLogEntry,
  BetLogEntry,
  CollectorSource,
  EventLogAuditSummary,
  EventLogEntry,
  EventRecord,
  RawBet,
  ReportingMetadata,
  SummaryReportRow,
  SystemPlayerRow,
  UserReportRow,
} from './types.ts';

/**
 * Agent-OK Manager Tools supplement subset (`sample-confirmed` / `bundle-confirmed`).
 * Staff-gated keys (`warehouseLines`, `botDelay`, `playerRatings`, `partnerRatingTranches`)
 * are intentionally excluded here so agent runs never depend on 403 endpoints.
 */
export interface AgentSafeSupplement {
  readonly groupSettings: GroupSettingRow[];
  readonly groupSettingSchemas: GroupSettingSchemaRow[];
  readonly partnerConfig: Record<string, unknown> | null;
  readonly reportPeriods: string[];
  readonly vigs: NormalizedVigsReport;
  readonly blockedEndpoints: Readonly<Record<string, string>>;
}

export interface LoadedInput {
  rawBets: RawBet[];
  duplicateLegsSkipped: number;
  droppedBetRows: number;
  eventMap: Map<string, EventRecord>;
  metadata: ReportingMetadata;
  usersReport: UserReportRow[];
  summaryReport: SummaryReportRow[];
  priceSnapshots: PriceSnapshotRow[];
  betLogs: Record<string, BetLogEntry[]>;
  eventLogs: Record<string, EventLogEntry[]>;
  activityLog: ActivityLogEntry[];
  systemPlayers: SystemPlayerRow[];
  openBets: Record<string, unknown>[];
  bettorReport: Record<string, unknown>[];
  usersEvReport: UserReportRow[];
  eventsEvReport: Record<string, unknown>[];
  summaryEvReport: SummaryReportRow[];
  reportErrors: Record<string, string>;
  rbacBlockedReports: Record<string, string>;
  agentSupplement?: AgentSafeSupplement;
  source: CollectorSource | null;
  files: {
    bets: string[];
    events: string;
    metadata: string;
    bundles: string[];
    users: string;
    summary: string;
    priceSnapshots: string;
    betLogs: string;
    eventLogs: string;
    activityLog: string;
    systemPlayers: string;
  };
  betFileStats: Array<{ file: string; rows: number; bytes: number; modifiedAt: string }>;
}

interface BundleFile {
  file: string;
  bytes: number;
  modifiedAt: string;
  metadata: ReportingMetadata | null;
  events: EventRecord[];
  bets: RawBet[];
  users: UserReportRow[];
  summary: SummaryReportRow[];
  priceSnapshots: PriceSnapshotRow[];
  betLogs: Record<string, BetLogEntry[]>;
  eventLogs: Record<string, EventLogEntry[]>;
  activityLog: ActivityLogEntry[];
  systemPlayers: SystemPlayerRow[];
  openBets: Record<string, unknown>[];
  bettorReport: Record<string, unknown>[];
  usersEvReport: UserReportRow[];
  eventsEvReport: Record<string, unknown>[];
  summaryEvReport: SummaryReportRow[];
  reportErrors: Record<string, string>;
  rbacBlockedReports: Record<string, string>;
  agentSupplement: AgentSafeSupplement;
  source: CollectorSource | null;
}

function assertGsLiveBundlePayload(file: string, payload: Record<string, unknown>): void {
  const src = isRecord(payload.source) ? payload.source : null;
  const rawDomain =
    typeof payload.domain === 'string' && payload.domain.trim()
      ? payload.domain.trim()
      : src && typeof src.domain === 'string' && src.domain.trim()
        ? src.domain.trim()
        : null;
  const rawFlavor =
    typeof payload.flavor === 'string' && payload.flavor.trim()
      ? payload.flavor.trim()
      : src && typeof src.flavor === 'string' && src.flavor.trim()
        ? src.flavor.trim()
        : null;
  const normDomain = rawDomain ? rawDomain.toLowerCase() : null;
  const normFlavor = rawFlavor ? rawFlavor.toLowerCase() : null;
  if (normDomain && normDomain !== 'gslive') {
    const dest =
      normDomain.includes('fantasy') || normDomain.includes('f402')
        ? 'AUDIT_FANTASY402_DIR / data/fantasy402'
        : 'AUDIT_PPM_DIR / data/ppm';
    throw new Error(
      `Misplaced bundle "${file}" tagged domain="${rawDomain}" inside gsLive intake; move it to ${dest}.`,
    );
  }
  if (normFlavor === 'prematch' && normDomain !== 'gslive') {
    throw new Error(
      `Misplaced bundle "${file}" tagged flavor="${rawFlavor}" inside gsLive intake; move it to AUDIT_PPM_DIR / data/ppm.`,
    );
  }
}

function asRawBet(value: unknown): RawBet | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.betGroupId !== 'string') return null;
  if (typeof value.partnerUserID !== 'string') return null;
  return value as unknown as RawBet;
}

function collectRawBets(rows: unknown[], counter?: { count: number }): RawBet[] {
  const out: RawBet[] = [];
  for (const item of rows) {
    const parsed = asRawBet(item);
    if (parsed) out.push(parsed);
    else if (counter) counter.count++;
  }
  return out;
}

function extractBets(payload: unknown, counter?: { count: number }): RawBet[] {
  if (Array.isArray(payload)) {
    return collectRawBets(payload, counter);
  }
  if (!isRecord(payload)) return [];
  if ('r' in payload && isRecord(payload.r) && Array.isArray(payload.r.bets)) {
    return collectRawBets(payload.r.bets, counter);
  }
  if (Array.isArray(payload.bets)) {
    return collectRawBets(payload.bets, counter);
  }
  const flattened: RawBet[] = [];
  for (const value of Object.values(payload)) {
    if (Array.isArray(value)) flattened.push(...extractBets(value, counter));
  }
  return flattened;
}

function extractEventArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.r)) return value.r;
  if (isRecord(value) && Array.isArray(value.events)) return value.events;
  return [];
}

function extractEvents(payload: unknown): EventRecord[] {
  const events: EventRecord[] = [];
  for (const item of extractEventArray(payload)) {
    if (!isRecord(item) || typeof item.eventId !== 'string') continue;
    events.push({
      eventId: item.eventId,
      sport: typeof item.sport === 'string' ? item.sport : undefined,
      league: typeof item.league === 'string' ? item.league : undefined,
      isMajorLeague: item.isMajorLeague === true,
      team1: typeof item.team1 === 'string' ? item.team1 : undefined,
      team2: typeof item.team2 === 'string' ? item.team2 : undefined,
    });
  }
  return events;
}

function extractUsers(payload: unknown): UserReportRow[] {
  let rows: unknown[] = [];
  if (Array.isArray(payload)) rows = payload;
  else if (isRecord(payload) && Array.isArray(payload.r)) rows = payload.r;
  else if (isRecord(payload) && Array.isArray(payload.users)) rows = payload.users;
  const users: UserReportRow[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    if (row.partnerUserId === undefined && row.userId === undefined) continue;
    users.push(row);
  }
  return users;
}

function extractSummary(payload: unknown): SummaryReportRow[] {
  let rows: unknown[] = [];
  if (Array.isArray(payload)) rows = payload;
  else if (isRecord(payload) && Array.isArray(payload.r)) rows = payload.r;
  else if (isRecord(payload) && Array.isArray(payload.summary)) rows = payload.summary;
  const output: SummaryReportRow[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    if (row.sport === undefined && row.wagerType === undefined && row.groupName === undefined)
      continue;
    output.push(row);
  }
  return output;
}

function extractRecordList(payload: unknown, nestedKey?: string): Record<string, unknown>[] {
  let rows: unknown[] = [];
  if (Array.isArray(payload)) rows = payload;
  else if (isRecord(payload)) {
    if (nestedKey && Array.isArray(payload[nestedKey])) rows = payload[nestedKey] as unknown[];
    else if (Array.isArray(payload.rows)) rows = payload.rows;
    else if (Array.isArray(payload.r)) rows = payload.r;
    else if (Array.isArray(payload.pages)) {
      for (const page of payload.pages) {
        if (isRecord(page) && Array.isArray(page.rows)) {
          const pageRows: unknown[] = page.rows;
          rows.push(...pageRows);
        }
      }
    }
  }
  return rows.filter(isRecord);
}

function extractLogMap<T extends Record<string, unknown>>(
  payload: unknown,
  nestedKey?: string,
): Record<string, T[]> {
  const target =
    isRecord(payload) && nestedKey && isRecord(payload[nestedKey])
      ? payload[nestedKey]
      : isRecord(payload)
        ? payload
        : null;
  if (!target) return {};
  const result: Record<string, T[]> = {};
  for (const [key, value] of Object.entries(target)) {
    if (Array.isArray(value)) {
      const entries = value.filter(isRecord) as T[];
      if (entries.length > 0) result[key] = entries;
    } else if (isRecord(value) && Array.isArray(value.r)) {
      const entries = value.r.filter(isRecord) as T[];
      if (entries.length > 0) result[key] = entries;
    }
  }
  return result;
}

function extractActivityLog(payload: unknown): ActivityLogEntry[] {
  return extractRecordList(payload, 'activityLog');
}

function extractSystemPlayers(payload: unknown): SystemPlayerRow[] {
  return extractRecordList(payload, 'systemPlayers');
}

function extractReportErrors(payload: unknown): Record<string, string> {
  if (!isRecord(payload)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === 'string' && v.trim() !== '') out[k] = v;
  }
  return out;
}

function extractPriceSnapshots(payload: unknown): PriceSnapshotRow[] {
  let rows: unknown[] = [];
  if (Array.isArray(payload)) rows = payload;
  else if (isRecord(payload) && Array.isArray(payload.priceSnapshots))
    rows = payload.priceSnapshots;
  else if (isRecord(payload) && Array.isArray(payload.r)) rows = payload.r;
  const output: PriceSnapshotRow[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    output.push(row);
  }
  return output;
}

function isTruthyFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function summarizeEventLogs(
  eventLogs: Readonly<Record<string, readonly EventLogEntry[]>>,
): EventLogAuditSummary {
  const tickets = Object.keys(eventLogs).length;
  let entries = 0;
  let manualEntries = 0;
  let adminBlockedEntries = 0;
  let scoreUpdates = 0;
  let finishedEntries = 0;
  let calculatedEntries = 0;
  let priceTickEntries = 0;
  for (const list of Object.values(eventLogs)) {
    for (const item of list) {
      entries += 1;
      if (isTruthyFlag(item.isManuallyEntered)) manualEntries += 1;
      if (isTruthyFlag(item.isAdminBlocked)) adminBlockedEntries += 1;
      if (typeof item.eventResult === 'string' && item.eventResult.trim() !== '') scoreUpdates += 1;
      if (isTruthyFlag(item.isFinished)) finishedEntries += 1;
      if (isTruthyFlag(item.isCalculated)) calculatedEntries += 1;
      const odds = Number(item.odds ?? item.decimalOdds ?? item.price ?? item.fVal_new);
      if (Number.isFinite(odds) && odds > 1) priceTickEntries += 1;
    }
  }
  return {
    tickets,
    entries,
    manualEntries,
    adminBlockedEntries,
    scoreUpdates,
    finishedEntries,
    calculatedEntries,
    priceTickEntries,
  };
}

function derivePriceSnapshotsFromEventLogs(
  eventLogs: Record<string, EventLogEntry[]>,
  rawBets: readonly RawBet[],
): PriceSnapshotRow[] {
  if (Object.keys(eventLogs).length === 0) return [];
  const betsById = new Map<string, RawBet>();
  for (const bet of rawBets) betsById.set(bet.id, bet);
  const snapshots: PriceSnapshotRow[] = [];
  for (const [betId, entries] of Object.entries(eventLogs)) {
    const bet = betsById.get(betId);
    let parsedBd: Record<string, unknown> | null = null;
    if (bet && typeof bet.betDetails === 'string') {
      try {
        const obj: unknown = JSON.parse(bet.betDetails);
        if (isRecord(obj)) parsedBd = obj;
      } catch {
        parsedBd = null;
      }
    }
    for (const item of entries) {
      const oddsRaw = item.odds ?? item.decimalOdds ?? item.price ?? item.fVal_new;
      const odds = Number(oddsRaw);
      if (!Number.isFinite(odds) || odds <= 1) continue;
      const eventId = textOf(item.eventId ?? bet?.eID);
      const marketId = textOf(item.marketId ?? parsedBd?.m);
      if (!eventId || !marketId) continue;
      const lineNum = Number(item.line ?? parsedBd?.k ?? Number.NaN);
      snapshots.push({
        eventId,
        marketId,
        period: textOf(item.period ?? bet?.period) || 'm',
        selection: textOf(item.selection ?? parsedBd?.sk),
        line: Number.isFinite(lineNum) ? lineNum : undefined,
        odds,
        capturedAt: (item.timestamp ?? item.time ?? item.logTime ?? bet?.eventStartTime) as
          string | number | undefined,
        source: 'eventLog:' + betId,
      });
    }
  }
  return snapshots;
}

function extractMetadata(value: unknown): ReportingMetadata | null {
  if (!isRecord(value)) return null;
  return value;
}

function extractSource(
  value: unknown,
  bundleRoot?: Record<string, unknown>,
): CollectorSource | null {
  const record = isRecord(value) ? value : null;
  const source: CollectorSource = {};
  if (record && typeof record.collectorVersion === 'string') {
    source.collectorVersion = record.collectorVersion;
  }
  const rawFlavor =
    record && typeof record.flavor === 'string'
      ? record.flavor
      : bundleRoot && typeof bundleRoot.flavor === 'string'
        ? bundleRoot.flavor
        : undefined;
  if (rawFlavor !== undefined) source.flavor = rawFlavor;
  if (record && typeof record.origin === 'string') source.origin = record.origin;
  const rawDomain =
    record && typeof record.domain === 'string'
      ? record.domain
      : bundleRoot && typeof bundleRoot.domain === 'string'
        ? bundleRoot.domain
        : undefined;
  if (rawDomain !== undefined) {
    source.domain = detectDomainFromHostOrFlavor(rawDomain);
  } else if (source.origin || source.flavor) {
    source.domain = detectDomainFromHostOrFlavor(source.origin || source.flavor);
  }
  if (record && record.partnerId !== undefined && Number.isFinite(Number(record.partnerId))) {
    source.partnerId = Number(record.partnerId);
  }
  if (record && record.fromUnix !== undefined && Number.isFinite(Number(record.fromUnix))) {
    source.fromUnix = Number(record.fromUnix);
  }
  if (record && record.toUnix !== undefined && Number.isFinite(Number(record.toUnix))) {
    source.toUnix = Number(record.toUnix);
  }
  if (record && typeof record.from === 'string') source.from = record.from;
  if (record && typeof record.to === 'string') source.to = record.to;
  if (record && typeof record.dateFilterBy === 'string') source.dateFilterBy = record.dateFilterBy;
  if (record && isRecord(record.basisCounts)) {
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(record.basisCounts)) {
      if (Number.isFinite(Number(v))) counts[k] = Number(v);
    }
    source.basisCounts = counts;
  }
  if (record && record.chunks !== undefined && Number.isFinite(Number(record.chunks))) {
    source.chunks = Number(record.chunks);
  }
  if (
    record &&
    record.activityPagesFetched !== undefined &&
    Number.isFinite(Number(record.activityPagesFetched))
  ) {
    source.activityPagesFetched = Number(record.activityPagesFetched);
  }
  if (record && typeof record.collectedAt === 'string') {
    source.collectedAt = record.collectedAt;
  }
  if (record && typeof record.agentOnlyRbac === 'boolean') {
    source.agentOnlyRbac = record.agentOnlyRbac;
  }
  return Object.keys(source).length > 0 ? source : null;
}

function parseUnixBoundary(value: unknown): number | null {
  let numeric: number;
  if (typeof value === 'number') {
    numeric = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    if (/^\d+(?:\.\d+)?$/.test(text)) {
      numeric = Number(text);
    } else {
      const parsed = Date.parse(text);
      if (!Number.isFinite(parsed)) return null;
      numeric = parsed;
    }
  } else {
    return null;
  }
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : Math.floor(numeric);
}

function extendTimeWindow(
  current: { from: number | null; to: number | null },
  from: number | null,
  to: number | null,
): void {
  if (from !== null) current.from = current.from === null ? from : Math.min(current.from, from);
  if (to !== null) current.to = current.to === null ? to : Math.max(current.to, to);
}

function pickFirst(files: string[], candidates: readonly string[]): string | undefined {
  for (const candidate of candidates) {
    if (files.includes(candidate)) return candidate;
  }
  return undefined;
}

export async function loadInput(dataDir: string): Promise<LoadedInput> {
  const entries = await readdir(dataDir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const bundleFilesRaw = files.filter((file) => isGsLiveBundleFile(file));
  const bundleStatsWithNames = await Promise.all(
    bundleFilesRaw.map(async (file) => ({
      file,
      info: await stat(join(dataDir, file)),
    })),
  );
  bundleStatsWithNames.sort((a, b) =>
    compareBundleFiles(
      { file: a.file, mtimeMs: a.info.mtimeMs },
      { file: b.file, mtimeMs: b.info.mtimeMs },
    ),
  );
  const bundleFiles = bundleStatsWithNames.map((entry) => entry.file);
  const metadataFile = pickFirst(files, ['mt-meta.json', 'metadata.json']);
  const eventsFile = pickFirst(files, [
    'events-wide-118.json',
    'events-all-118.json',
    'events.json',
  ]);
  const userFile =
    pickFirst(files, ['users-all-118.json', 'users-wide-118.json', 'users.json']) ??
    files
      .filter((file) => /^users-(?!ev).*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))[0];
  const summaryFile =
    pickFirst(files, ['summary-all-118.json', 'summary-wide-118.json', 'summary.json']) ??
    files
      .filter((file) => /^summary-(?!ev).*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))[0];
  const priceSnapshotFile =
    pickFirst(files, ['price-snapshots.json']) ??
    files
      .filter((file) => /^price-snapshots-.*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))[0];
  const betLogsFile =
    pickFirst(files, ['bet-logs.json', 'betlogs.json']) ??
    files
      .filter((file) => /^bet-?logs-.*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))[0];
  const eventLogsFile =
    pickFirst(files, ['event-logs.json', 'eventlogs.json']) ??
    files
      .filter((file) => /^event-?logs-.*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))[0];
  const activityLogFile =
    pickFirst(files, [
      'activity-logs.json',
      'activity-logs-118.json',
      'activity-log.json',
      'activitylog.json',
    ]) ??
    files
      .filter((file) => /^activity-?logs?-.*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))[0];
  const systemPlayersFile =
    pickFirst(files, ['system-players.json', 'systemplayers.json']) ??
    files
      .filter((file) => /^system-?players-.*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))[0];
  const allBetFiles = files
    .filter((file) => /^bets-.*\.json$/i.test(file))
    .sort((a, b) => a.localeCompare(b));
  const betFiles = allBetFiles;

  if (bundleFiles.length === 0 && betFiles.length === 0) {
    throw new Error(
      'No bet-history files found (expected bets-*.json or a registered domain bundle prefix).',
    );
  }
  if (bundleFiles.length === 0 && !eventsFile) {
    throw new Error('No events file found (expected events-wide-118.json or events-all-118.json).');
  }

  const betDropCounter = { count: 0 };
  const bundles: BundleFile[] = [];
  for (const { file, info } of bundleStatsWithNames) {
    const path = join(dataDir, file);
    const payload = (await Bun.file(path).json()) as unknown;
    if (!isRecord(payload)) throw new Error('Invalid collector bundle: ' + file);
    assertGsLiveBundlePayload(file, payload);
    const agentRaw = normalizeManagerToolsSupplement({
      groupSettings: payload.groupSettings,
      partnerConfig: payload.partnerConfig,
      reportPeriods: payload.reportPeriods,
    });
    const vigs = normalizeVigsReport(payload.vigsReport ?? payload.vigs);
    const { reportErrors: bundleReportErrors, rbacBlockedReports: bundleRbacBlocked } =
      splitRbacReportErrors(extractReportErrors(payload.reportErrors));
    const blockedEndpoints: Record<string, string> = { ...agentRaw.blockedEndpoints };
    if (vigs.blockedReason) blockedEndpoints.vigs = vigs.blockedReason;
    for (const [key, msg] of Object.entries(bundleRbacBlocked)) {
      const mappedKey = key === 'vigsReport' ? 'vigs' : key;
      if (!(mappedKey in blockedEndpoints)) blockedEndpoints[mappedKey] = msg;
    }
    bundles.push({
      file,
      bytes: info.size,
      modifiedAt: info.mtime.toISOString(),
      metadata: extractMetadata(payload.metadata),
      events: extractEvents(payload.events),
      bets: extractBets(payload.bets, betDropCounter),
      users: extractUsers(payload.users),
      summary: extractSummary(payload.summary),
      priceSnapshots: extractPriceSnapshots(payload.priceSnapshots),
      betLogs: extractLogMap<BetLogEntry>(payload.betLogs),
      eventLogs: extractLogMap<EventLogEntry>(payload.eventLogs),
      activityLog: extractActivityLog(payload.activityLog),
      systemPlayers: extractSystemPlayers(payload.systemPlayers),
      openBets: extractRecordList(payload.openBets),
      bettorReport: extractRecordList(payload.bettorReport),
      usersEvReport: extractUsers(payload.usersEv),
      eventsEvReport: extractRecordList(payload.eventsEv),
      summaryEvReport: extractSummary(payload.summaryEv),
      reportErrors: bundleReportErrors,
      rbacBlockedReports: bundleRbacBlocked,
      agentSupplement: {
        groupSettings: agentRaw.groupSettings,
        groupSettingSchemas: agentRaw.groupSettingSchemas,
        partnerConfig: agentRaw.partnerConfig,
        reportPeriods: agentRaw.reportPeriods,
        vigs,
        blockedEndpoints,
      },
      source: extractSource(payload.source, payload),
    });
  }

  const separateMetadata = metadataFile
    ? ((await Bun.file(join(dataDir, metadataFile)).json()) as ReportingMetadata)
    : null;
  const bundleMetadata =
    [...bundles].reverse().find((bundle) => bundle.metadata !== null)?.metadata ?? null;
  const metadata: ReportingMetadata = bundleMetadata ?? separateMetadata ?? {};

  const eventMap = new Map<string, EventRecord>();
  if (eventsFile) {
    const fileEvents = extractEvents(await Bun.file(join(dataDir, eventsFile)).json());
    for (const event of fileEvents) eventMap.set(event.eventId, event);
  }
  for (const bundle of bundles) {
    for (const event of bundle.events) eventMap.set(event.eventId, event);
  }

  const bundleUsers = [...bundles].reverse().find((bundle) => bundle.users.length > 0)?.users ?? [];
  const separateUsers = userFile
    ? extractUsers(await Bun.file(join(dataDir, userFile)).json())
    : [];
  const usersReport = bundleUsers.length > 0 ? bundleUsers : separateUsers;
  const bundleSummary =
    [...bundles].reverse().find((bundle) => bundle.summary.length > 0)?.summary ?? [];
  const separateSummary = summaryFile
    ? extractSummary(await Bun.file(join(dataDir, summaryFile)).json())
    : [];
  const summaryReport = bundleSummary.length > 0 ? bundleSummary : separateSummary;

  const betLogs: Record<string, BetLogEntry[]> = {};
  if (betLogsFile) {
    Object.assign(
      betLogs,
      extractLogMap<BetLogEntry>(await Bun.file(join(dataDir, betLogsFile)).json(), 'betLogs'),
    );
  }
  for (const bundle of bundles) Object.assign(betLogs, bundle.betLogs);

  const eventLogs: Record<string, EventLogEntry[]> = {};
  if (eventLogsFile) {
    Object.assign(
      eventLogs,
      extractLogMap<EventLogEntry>(
        await Bun.file(join(dataDir, eventLogsFile)).json(),
        'eventLogs',
      ),
    );
  }
  for (const bundle of bundles) Object.assign(eventLogs, bundle.eventLogs);

  const activityLog: ActivityLogEntry[] = [];
  if (activityLogFile) {
    activityLog.push(...extractActivityLog(await Bun.file(join(dataDir, activityLogFile)).json()));
  }
  for (const bundle of bundles) activityLog.push(...bundle.activityLog);

  const systemPlayersFromBundle =
    [...bundles].reverse().find((bundle) => bundle.systemPlayers.length > 0)?.systemPlayers ?? [];
  const separateSystemPlayers = systemPlayersFile
    ? extractSystemPlayers(await Bun.file(join(dataDir, systemPlayersFile)).json())
    : [];
  const systemPlayers =
    systemPlayersFromBundle.length > 0 ? systemPlayersFromBundle : separateSystemPlayers;

  const openBets = [...bundles].reverse().find((b) => b.openBets.length > 0)?.openBets ?? [];
  const bettorReport =
    [...bundles].reverse().find((b) => b.bettorReport.length > 0)?.bettorReport ?? [];
  const usersEvReport =
    [...bundles].reverse().find((b) => b.usersEvReport.length > 0)?.usersEvReport ?? [];
  const eventsEvReport =
    [...bundles].reverse().find((b) => b.eventsEvReport.length > 0)?.eventsEvReport ?? [];
  const summaryEvReport =
    [...bundles].reverse().find((b) => b.summaryEvReport.length > 0)?.summaryEvReport ?? [];
  const reportErrors: Record<string, string> = {};
  const rbacBlockedReports: Record<string, string> = {};
  for (const bundle of bundles) {
    Object.assign(reportErrors, bundle.reportErrors);
    Object.assign(rbacBlockedReports, bundle.rbacBlockedReports);
  }

  const reversedBundles = [...bundles].reverse();
  const mergedBlockedEndpoints: Record<string, string> = {};
  for (const bundle of bundles) {
    Object.assign(mergedBlockedEndpoints, bundle.agentSupplement.blockedEndpoints);
  }
  const agentSupplement: AgentSafeSupplement = {
    groupSettings:
      reversedBundles.find((b) => b.agentSupplement.groupSettings.length > 0)?.agentSupplement
        .groupSettings ?? [],
    groupSettingSchemas:
      reversedBundles.find((b) => b.agentSupplement.groupSettingSchemas.length > 0)?.agentSupplement
        .groupSettingSchemas ?? [],
    partnerConfig:
      reversedBundles.find((b) => b.agentSupplement.partnerConfig !== null)?.agentSupplement
        .partnerConfig ?? null,
    reportPeriods:
      reversedBundles.find((b) => b.agentSupplement.reportPeriods.length > 0)?.agentSupplement
        .reportPeriods ?? [],
    vigs:
      reversedBundles.find(
        (b) =>
          b.agentSupplement.vigs.totalCells > 0 || b.agentSupplement.vigs.blockedReason !== null,
      )?.agentSupplement.vigs ?? emptyVigsReport(),
    blockedEndpoints: mergedBlockedEndpoints,
  };

  const source = reversedBundles.find((bundle) => bundle.source !== null)?.source ?? null;

  const seenIds = new Set<string>();
  const rawBets: RawBet[] = [];
  const betFileStats: LoadedInput['betFileStats'] = [];
  let duplicateLegsSkipped = 0;

  const acceptRows = (rows: RawBet[]): number => {
    let accepted = 0;
    for (const row of rows) {
      if (seenIds.has(row.id)) {
        duplicateLegsSkipped += 1;
        continue;
      }
      seenIds.add(row.id);
      rawBets.push(row);
      accepted += 1;
    }
    return accepted;
  };

  for (const bundle of bundles) {
    const accepted = acceptRows(bundle.bets);
    betFileStats.push({
      file: bundle.file,
      rows: accepted,
      bytes: bundle.bytes,
      modifiedAt: bundle.modifiedAt,
    });
  }

  const inferredWindow: { from: number | null; to: number | null } = { from: null, to: null };
  const canonicalWindow: { from: number | null; to: number | null } = { from: null, to: null };

  for (const file of betFiles) {
    const path = join(dataDir, file);
    const { info, payload } = await Promise.allKeyed({
      info: stat(path),
      payload: Bun.file(path).json() as Promise<unknown>,
    });
    if (isRecord(payload)) {
      const from = parseUnixBoundary(payload.from);
      const to = parseUnixBoundary(payload.to);
      extendTimeWindow(inferredWindow, from, to);
      if (/^bets-all(?:-.*)?\.json$/i.test(file)) {
        extendTimeWindow(canonicalWindow, from, to);
      }
    }
    const rows = extractBets(payload, betDropCounter);
    const accepted = acceptRows(rows);
    betFileStats.push({
      file: basename(path),
      rows: accepted,
      bytes: info.size,
      modifiedAt: info.mtime.toISOString(),
    });
  }

  const canonicalValid =
    canonicalWindow.from !== null &&
    canonicalWindow.to !== null &&
    canonicalWindow.from <= canonicalWindow.to;
  const resolvedSource: CollectorSource | null =
    source !== null
      ? source
      : canonicalValid
        ? { fromUnix: canonicalWindow.from!, toUnix: canonicalWindow.to! }
        : inferredWindow.from !== null || inferredWindow.to !== null
          ? {
              ...(inferredWindow.from !== null ? { fromUnix: inferredWindow.from } : {}),
              ...(inferredWindow.to !== null ? { toUnix: inferredWindow.to } : {}),
            }
          : null;

  const bundlePriceSnapshots =
    [...bundles].reverse().find((bundle) => bundle.priceSnapshots.length > 0)?.priceSnapshots ?? [];
  const separatePriceSnapshots = priceSnapshotFile
    ? extractPriceSnapshots(await Bun.file(join(dataDir, priceSnapshotFile)).json())
    : [];
  const explicitSnapshots =
    bundlePriceSnapshots.length > 0 ? bundlePriceSnapshots : separatePriceSnapshots;
  const priceSnapshots =
    explicitSnapshots.length > 0
      ? explicitSnapshots
      : derivePriceSnapshotsFromEventLogs(eventLogs, rawBets);

  const latestBundleName = bundleFiles[bundleFiles.length - 1] ?? 'bundle';

  return {
    rawBets,
    duplicateLegsSkipped,
    droppedBetRows: betDropCounter.count,
    eventMap,
    metadata,
    usersReport,
    summaryReport,
    priceSnapshots,
    betLogs,
    eventLogs,
    activityLog,
    systemPlayers,
    openBets,
    bettorReport,
    usersEvReport,
    eventsEvReport,
    summaryEvReport,
    reportErrors,
    rbacBlockedReports,
    agentSupplement,
    source: resolvedSource,
    files: {
      bets: betFiles,
      events: eventsFile ?? bundleFiles[0] ?? 'bundle',
      metadata: metadataFile ?? latestBundleName,
      bundles: bundleFiles,
      users: bundleUsers.length > 0 ? latestBundleName : (userFile ?? 'none'),
      summary: bundleSummary.length > 0 ? latestBundleName : (summaryFile ?? 'none'),
      priceSnapshots:
        bundlePriceSnapshots.length > 0
          ? latestBundleName
          : (priceSnapshotFile ?? (priceSnapshots.length > 0 ? 'derived:eventLogs' : 'none')),
      betLogs: bundles.some((b) => Object.keys(b.betLogs).length > 0)
        ? latestBundleName
        : (betLogsFile ?? 'none'),
      eventLogs: bundles.some((b) => Object.keys(b.eventLogs).length > 0)
        ? latestBundleName
        : (eventLogsFile ?? 'none'),
      activityLog: bundles.some((b) => b.activityLog.length > 0)
        ? latestBundleName
        : (activityLogFile ?? 'none'),
      systemPlayers:
        systemPlayersFromBundle.length > 0 ? latestBundleName : (systemPlayersFile ?? 'none'),
    },
    betFileStats,
  };
}

export async function fingerprintInputFiles(dataDir: string): Promise<string> {
  const entries = await readdir(dataDir, { withFileTypes: true });
  const relevant = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(
      (file) =>
        /^bets-.*\.json$/i.test(file) ||
        isGsLiveBundleFile(file) ||
        /^users-.*\.json$/i.test(file) ||
        /^summary-.*\.json$/i.test(file) ||
        /^price-snapshots-.*\.json$/i.test(file) ||
        /^bet-?logs.*\.json$/i.test(file) ||
        /^event-?logs.*\.json$/i.test(file) ||
        /^activity-?log.*\.json$/i.test(file) ||
        /^system-?players.*\.json$/i.test(file) ||
        file === 'mt-meta.json' ||
        file === 'events-wide-118.json' ||
        file === 'events-all-118.json',
    )
    .sort((a, b) => a.localeCompare(b));
  const parts = await Promise.all(
    relevant.map(async (file) => {
      const info = await stat(join(dataDir, file));
      return file + ':' + info.size + ':' + info.mtimeMs;
    }),
  );
  return parts.join('|');
}
