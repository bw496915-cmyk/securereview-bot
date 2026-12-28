/**
 * Pure CSV/TSV/JSON export normalizers for Fantasy402 Agent Manual v43.0.27 reports:
 *   - §12 Agent Performance (`Customer Performance` — settled W/L, volume, hold %)
 *   - §13 Analysis (`Closing Line Analysis` — 14-day CLV)
 *   - §14 IP Tracker (`Web Access Log` / `Global IP Match` — shared IPs & blocked attempts)
 *   - §17 Deleted Wagers (buyouts & red `"i"` post-start deletion detection)
 *
 * Leaf module: zero I/O, imports only `../core/coerce.ts` and `./math.ts`.
 */
import { isPlainRecord } from '../core/coerce.ts';
import {
  type Fantasy402RiskPitfall,
  type Fantasy402RuleRemediation,
  getFantasy402PitfallsForRemediations,
  getFantasy402RemediationForRules,
} from './fantasy402-manual.ts';
import { round2 } from './math.ts';
import type { PlayerSeverity } from './types.ts';

export type Fantasy402ExportInput = string | readonly Record<string, unknown>[];

type CsvDelimiter = ',' | '\t' | ';';

function parseDelimitedLine(line: string, delimiter: CsvDelimiter): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function detectDelimiter(line: string): CsvDelimiter {
  const tabCount = (line.match(/\t/g) ?? []).length;
  const semiCount = (line.match(/;/g) ?? []).length;
  const commaCount = (line.match(/,/g) ?? []).length;
  if (tabCount >= semiCount && tabCount >= commaCount && tabCount > 0) return '\t';
  if (semiCount > commaCount && semiCount > 0) return ';';
  return ',';
}

function disambiguateHeaders(rawHeaders: readonly string[]): string[] {
  const counts = new Map<string, number>();
  return rawHeaders.map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const norm = trimmed.toLowerCase();
    const seen = (counts.get(norm) ?? 0) + 1;
    counts.set(norm, seen);
    return seen === 1 ? trimmed : `${trimmed}__${seen}`;
  });
}

function parseDelimitedRows(text: string): Record<string, unknown>[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) return [];

  // Skip leading Excel title/banner lines until the first multi-column header row.
  let headerIdx = -1;
  let delimiter: CsvDelimiter = ',';
  for (let i = 0; i < lines.length - 1; i += 1) {
    const candidate = lines[i]!;
    const delim = detectDelimiter(candidate);
    const cols = parseDelimitedLine(candidate, delim);
    if (cols.length >= 2) {
      headerIdx = i;
      delimiter = delim;
      break;
    }
  }
  if (headerIdx === -1) return [];

  // Disambiguate repeated headers (e.g. §13 Closing Line Analysis has two "Customer" columns).
  const headers = disambiguateHeaders(parseDelimitedLine(lines[headerIdx]!, delimiter));
  const rows: Record<string, unknown>[] = [];
  for (let i = headerIdx + 1; i < lines.length; i += 1) {
    const values = parseDelimitedLine(lines[i]!, delimiter);
    const rec: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c += 1) {
      const header = headers[c];
      if (!header) continue;
      rec[header] = values[c] ?? '';
    }
    rows.push(rec);
  }
  return rows;
}

function coerceRows(input: Fantasy402ExportInput): Record<string, unknown>[] {
  if (typeof input === 'string') return parseDelimitedRows(input);
  return input.filter((r): r is Record<string, unknown> => isPlainRecord(r));
}

function normalizeHeaderKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function buildKeyLookup(row: Record<string, unknown>): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const [k, v] of Object.entries(row)) {
    const nk = normalizeHeaderKey(k);
    if (nk && !map.has(nk)) map.set(nk, v);
  }
  return map;
}

function pickField(lookup: Map<string, unknown>, aliases: readonly string[]): unknown {
  for (const alias of aliases) {
    const nk = normalizeHeaderKey(alias);
    if (lookup.has(nk)) {
      const v = lookup.get(nk);
      if (typeof v === 'string') {
        if (v.trim() !== '') return v;
      } else if (typeof v === 'number') {
        if (Number.isFinite(v)) return v;
      } else if (typeof v === 'boolean') {
        return v;
      }
    }
  }
  return undefined;
}

function readString(lookup: Map<string, unknown>, aliases: readonly string[]): string {
  const v = pickField(lookup, aliases);
  if (v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return String(v);
  return '';
}

function readNumber(lookup: Map<string, unknown>, aliases: readonly string[]): number | null {
  const v = pickField(lookup, aliases);
  if (v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (!s) return null;
  let neg = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[$,%\s,]/g, '').replace(/\u2212/g, '-');
  if (!s) return null;
  const parsed = Number(s);
  if (!Number.isFinite(parsed)) return null;
  return neg ? -Math.abs(parsed) : parsed;
}

function readBool(lookup: Map<string, unknown>, aliases: readonly string[]): boolean {
  const v = pickField(lookup, aliases);
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    return s === 'true' || s === 'yes' || s === 'y' || s === '1' || s === 'i';
  }
  return false;
}

function isSummaryRow(customerId: string): boolean {
  const upper = customerId.trim().toUpperCase();
  return !upper || upper === 'TOTAL' || upper === 'TOTALS' || upper === 'GRAND TOTAL';
}

function parseTimestampMs(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function round2Clean(n: number): number {
  const r = round2(n);
  return r === 0 ? 0 : r;
}

function normalizePctValue(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const hasPercentSign = typeof raw === 'string' && raw.includes('%');
  const num =
    typeof raw === 'number'
      ? Number.isFinite(raw)
        ? raw
        : null
      : typeof raw === 'string'
        ? (() => {
            const cleaned = raw.replace(/[%\s,]/g, '').replace(/\u2212/g, '-');
            if (!cleaned) return null;
            const n = Number(cleaned);
            return Number.isFinite(n) ? n : null;
          })()
        : null;
  if (num === null) return null;
  if (!hasPercentSign && Math.abs(num) <= 1 && num !== 0) {
    return round2(num * 100);
  }
  return round2(num);
}

// ---------------------------------------------------------------------------
// §13 Analysis — Closing Line Analysis (14-day CLV)
// ---------------------------------------------------------------------------

export interface Fantasy402ClvRow {
  readonly customerId: string;
  readonly customerName?: string;
  readonly points: number | null;
  readonly price: number | null;
  readonly beatLine: number;
  readonly totalBets: number;
  readonly beatLinePct: number;
  readonly winLossUsd: number;
  readonly sharpClv: boolean;
}

export interface Fantasy402ClvSummary {
  readonly players: number;
  readonly totalBets: number;
  readonly sharpClvPlayers: number;
  readonly avgBeatLinePct: number;
  readonly totalWinLossUsd: number;
}

export interface Fantasy402ClvOptions {
  readonly minBets?: number;
  readonly minBeatPct?: number;
}

export interface NormalizedFantasy402ClvReport {
  readonly rows: readonly Fantasy402ClvRow[];
  readonly summary: Fantasy402ClvSummary;
}

export function normalizeFantasy402ClosingLineAnalysis(
  input: Fantasy402ExportInput,
  options: Fantasy402ClvOptions = {},
): NormalizedFantasy402ClvReport {
  const minBets = options.minBets ?? 10;
  const minBeatPct = options.minBeatPct ?? 55;
  const rows: Fantasy402ClvRow[] = [];

  for (const raw of coerceRows(input)) {
    const lk = buildKeyLookup(raw);
    const customerId = readString(lk, [
      'customer',
      'customerId',
      'account',
      'accountId',
    ]).toUpperCase();
    if (isSummaryRow(customerId)) continue;
    const totalBets = Math.max(0, Math.round(readNumber(lk, ['totalBets', 'bets']) ?? 0));
    const beatLine = Math.max(0, Math.round(readNumber(lk, ['beatLine', 'beat']) ?? 0));
    const rawPct = pickField(lk, ['percentage', 'pct', 'beatLinePct', 'percent']);
    const derivedPct = totalBets > 0 ? round2((beatLine / totalBets) * 100) : 0;
    const beatLinePct = normalizePctValue(rawPct) ?? derivedPct;
    const winLossUsd = round2(readNumber(lk, ['winLoss', 'winLossUsd', 'net', 'profit']) ?? 0);
    const customerName = readString(lk, ['customer2', 'customerName', 'website', 'name']);
    rows.push({
      customerId,
      ...(customerName ? { customerName } : {}),
      points: readNumber(lk, ['points', 'avgPoints']),
      price: readNumber(lk, ['price', 'avgPrice']),
      beatLine,
      totalBets,
      beatLinePct,
      winLossUsd,
      sharpClv: totalBets >= minBets && beatLinePct >= minBeatPct,
    });
  }

  rows.sort(
    (a, b) =>
      b.beatLinePct - a.beatLinePct ||
      b.totalBets - a.totalBets ||
      a.customerId.localeCompare(b.customerId),
  );
  const totalBets = rows.reduce((sum, r) => sum + r.totalBets, 0);
  const sharpClvPlayers = rows.filter((r) => r.sharpClv).length;
  const totalWinLossUsd = round2(rows.reduce((sum, r) => sum + r.winLossUsd, 0));
  const avgBeatLinePct =
    rows.length > 0 ? round2(rows.reduce((sum, r) => sum + r.beatLinePct, 0) / rows.length) : 0;

  return {
    rows,
    summary: {
      players: rows.length,
      totalBets,
      sharpClvPlayers,
      avgBeatLinePct,
      totalWinLossUsd,
    },
  };
}

// ---------------------------------------------------------------------------
// §17 Deleted Wagers (buyouts & red "i" post-start deletions)
// ---------------------------------------------------------------------------

export interface Fantasy402DeletedWagerRow {
  readonly customerId: string;
  readonly deletedAt: string;
  readonly scheduledAt: string;
  readonly description: string;
  readonly riskUsd: number;
  readonly toWinUsd: number;
  readonly isBuyout: boolean;
  readonly deletedAfterStart: boolean;
}

export interface Fantasy402DeletedWagerSummary {
  readonly totalDeleted: number;
  readonly nonBuyoutDeleted: number;
  readonly buyoutDeleted: number;
  readonly postStartDeleted: number;
  readonly postStartRiskUsd: number;
  readonly totalRiskUsd: number;
  readonly topPostStartPlayers: readonly {
    readonly customerId: string;
    readonly count: number;
    readonly riskUsd: number;
  }[];
}

export interface NormalizedFantasy402DeletedWagersReport {
  readonly rows: readonly Fantasy402DeletedWagerRow[];
  readonly summary: Fantasy402DeletedWagerSummary;
}

export function normalizeFantasy402DeletedWagers(
  input: Fantasy402ExportInput,
): NormalizedFantasy402DeletedWagersReport {
  const rows: Fantasy402DeletedWagerRow[] = [];
  const postStartByPlayer = new Map<string, { count: number; riskUsd: number }>();

  for (const raw of coerceRows(input)) {
    const lk = buildKeyLookup(raw);
    const customerId = readString(lk, [
      'customerId',
      'customer',
      'account',
      'accountId',
    ]).toUpperCase();
    if (isSummaryRow(customerId)) continue;
    const deletedAt = readString(lk, [
      'dateTimeDeleted',
      'deletedAt',
      'deletedTime',
      'dateDeleted',
    ]);
    const scheduledAt = readString(lk, ['scheduled', 'scheduledAt', 'eventTime', 'gameTime']);
    const description = readString(lk, ['wagerDescription', 'description', 'desc']);
    const riskUsd = round2(Math.abs(readNumber(lk, ['risk', 'riskUsd', 'amount']) ?? 0));
    const toWinUsd = round2(Math.abs(readNumber(lk, ['win', 'toWin', 'toWinUsd']) ?? 0));
    const isBuyout =
      readBool(lk, ['buyout', 'isBuyout', 'parlayBuyout']) || /\bbuyout\b/i.test(description);
    const explicitPostStart = readBool(lk, [
      'postOff',
      'afterStart',
      'redInfo',
      'deletedAfterStart',
      'postStart',
    ]);
    const deletedAtMs = parseTimestampMs(deletedAt);
    const scheduledAtMs = parseTimestampMs(scheduledAt);
    const deletedAfterStart =
      explicitPostStart ||
      (deletedAtMs !== null && scheduledAtMs !== null && deletedAtMs > scheduledAtMs);

    rows.push({
      customerId,
      deletedAt,
      scheduledAt,
      description,
      riskUsd,
      toWinUsd,
      isBuyout,
      deletedAfterStart,
    });

    if (deletedAfterStart) {
      const agg = postStartByPlayer.get(customerId) ?? { count: 0, riskUsd: 0 };
      agg.count += 1;
      agg.riskUsd = round2(agg.riskUsd + riskUsd);
      postStartByPlayer.set(customerId, agg);
    }
  }

  const buyoutDeleted = rows.filter((r) => r.isBuyout).length;
  const postStartRows = rows.filter((r) => r.deletedAfterStart);
  const topPostStartPlayers = [...postStartByPlayer.entries()]
    .map(([customerId, agg]) => ({ customerId, count: agg.count, riskUsd: agg.riskUsd }))
    .sort(
      (a, b) =>
        b.count - a.count || b.riskUsd - a.riskUsd || a.customerId.localeCompare(b.customerId),
    );

  return {
    rows,
    summary: {
      totalDeleted: rows.length,
      nonBuyoutDeleted: rows.length - buyoutDeleted,
      buyoutDeleted,
      postStartDeleted: postStartRows.length,
      postStartRiskUsd: round2(postStartRows.reduce((sum, r) => sum + r.riskUsd, 0)),
      totalRiskUsd: round2(rows.reduce((sum, r) => sum + r.riskUsd, 0)),
      topPostStartPlayers,
    },
  };
}

// ---------------------------------------------------------------------------
// §12 Agent Performance — Customer Performance (settled W/L & hold %)
// ---------------------------------------------------------------------------

export interface Fantasy402CustomerPerformanceRow {
  readonly customerId: string;
  readonly agent: string;
  readonly wonUsd: number;
  readonly lostUsd: number;
  readonly netUsd: number;
  readonly volumeUsd: number;
  readonly holdPct: number | null;
  readonly activity: string;
}

export interface Fantasy402CustomerPerformanceSummary {
  readonly players: number;
  readonly totalWonUsd: number;
  readonly totalLostUsd: number;
  readonly totalNetUsd: number;
  readonly totalVolumeUsd: number;
  readonly overallHoldPct: number | null;
  readonly liveBettingOnlyPlayers: number;
}

export interface NormalizedFantasy402CustomerPerformanceReport {
  readonly rows: readonly Fantasy402CustomerPerformanceRow[];
  readonly summary: Fantasy402CustomerPerformanceSummary;
}

export function normalizeFantasy402CustomerPerformance(
  input: Fantasy402ExportInput,
): NormalizedFantasy402CustomerPerformanceReport {
  const rows: Fantasy402CustomerPerformanceRow[] = [];

  for (const raw of coerceRows(input)) {
    const lk = buildKeyLookup(raw);
    const customerId = readString(lk, [
      'customer',
      'customerId',
      'account',
      'accountId',
    ]).toUpperCase();
    if (isSummaryRow(customerId)) continue;
    const agent = readString(lk, ['agent', 'agentId', 'agentLogin']).toUpperCase();
    const wonUsd = round2(Math.abs(readNumber(lk, ['won', 'amountWon', 'wonUsd']) ?? 0));
    const lostUsd = round2(Math.abs(readNumber(lk, ['lost', 'amountLost', 'lostUsd']) ?? 0));
    const netRaw = readNumber(lk, ['net', 'netUsd', 'winLoss', 'profit']);
    const netUsd = netRaw !== null ? round2(netRaw) : round2(wonUsd - lostUsd);
    const volumeUsd = round2(
      Math.abs(readNumber(lk, ['volume', 'volumeUsd', 'handle', 'risk']) ?? 0),
    );
    const holdRaw = pickField(lk, ['holdPct', 'hold', 'holdPercent', 'holdPercentage']);
    const holdPct =
      normalizePctValue(holdRaw) ??
      (volumeUsd > 0 ? round2Clean((-netUsd / volumeUsd) * 100) : null);
    const activity = readString(lk, ['activity', 'activityFilter', 'product', 'category']);

    rows.push({
      customerId,
      agent,
      wonUsd,
      lostUsd,
      netUsd,
      volumeUsd,
      holdPct,
      activity,
    });
  }

  rows.sort(
    (a, b) =>
      b.netUsd - a.netUsd || b.volumeUsd - a.volumeUsd || a.customerId.localeCompare(b.customerId),
  );
  const totalWonUsd = round2(rows.reduce((sum, r) => sum + r.wonUsd, 0));
  const totalLostUsd = round2(rows.reduce((sum, r) => sum + r.lostUsd, 0));
  const totalNetUsd = round2(rows.reduce((sum, r) => sum + r.netUsd, 0));
  const totalVolumeUsd = round2(rows.reduce((sum, r) => sum + r.volumeUsd, 0));
  const overallHoldPct =
    totalVolumeUsd > 0 ? round2Clean((-totalNetUsd / totalVolumeUsd) * 100) : null;
  const liveBettingOnlyPlayers = rows.filter((r) => /live\s*betting/i.test(r.activity)).length;

  return {
    rows,
    summary: {
      players: rows.length,
      totalWonUsd,
      totalLostUsd,
      totalNetUsd,
      totalVolumeUsd,
      overallHoldPct,
      liveBettingOnlyPlayers,
    },
  };
}

// ---------------------------------------------------------------------------
// §14 IP Tracker — Web Access Log / Global IP Match & blocked attempts
// ---------------------------------------------------------------------------

export type Fantasy402BlockedAttemptReason = 'changed_line' | 'over_limit' | 'other';

export interface Fantasy402IpTrackerRow {
  readonly ip: string;
  readonly customerId: string;
  readonly action: string;
  readonly blockedReason: Fantasy402BlockedAttemptReason | null;
  readonly rawBlockedReason: string;
  readonly timestamp: string;
}

export interface Fantasy402SharedIpEntry {
  readonly ip: string;
  readonly accountCount: number;
  readonly customerIds: readonly string[];
}

export interface Fantasy402BlockedAttemptsByPlayer {
  readonly customerId: string;
  readonly changedLine: number;
  readonly overLimit: number;
  readonly other: number;
  readonly total: number;
}

export interface Fantasy402IpTrackerSummary {
  readonly totalEvents: number;
  readonly uniqueIps: number;
  readonly uniqueCustomers: number;
  readonly sharedIpCount: number;
  readonly totalBlockedAttempts: number;
  readonly changedLineAttempts: number;
  readonly overLimitAttempts: number;
}

export interface NormalizedFantasy402IpTrackerReport {
  readonly rows: readonly Fantasy402IpTrackerRow[];
  readonly sharedIps: readonly Fantasy402SharedIpEntry[];
  readonly blockedAttemptsByPlayer: readonly Fantasy402BlockedAttemptsByPlayer[];
  readonly summary: Fantasy402IpTrackerSummary;
}

function classifyBlockedReason(raw: string): Fantasy402BlockedAttemptReason | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s.includes('changed') && s.includes('line')) return 'changed_line';
  if (s.includes('line') && (s.includes('move') || s.includes('shift'))) return 'changed_line';
  if (s.includes('over') && s.includes('limit')) return 'over_limit';
  if (s.includes('exceed') && s.includes('limit')) return 'over_limit';
  return 'other';
}

export function normalizeFantasy402IpTracker(
  input: Fantasy402ExportInput,
): NormalizedFantasy402IpTrackerReport {
  const rows: Fantasy402IpTrackerRow[] = [];
  const customersByIp = new Map<string, Set<string>>();
  const uniqueCustomers = new Set<string>();
  const blockedByPlayer = new Map<
    string,
    { changedLine: number; overLimit: number; other: number }
  >();
  let totalBlockedAttempts = 0;
  let changedLineAttempts = 0;
  let overLimitAttempts = 0;

  for (const raw of coerceRows(input)) {
    const lk = buildKeyLookup(raw);
    const ip = readString(lk, ['ip', 'ipAddress', 'clientIp']);
    const customerId = readString(lk, [
      'customerId',
      'userId',
      'customer',
      'account',
    ]).toUpperCase();
    if (!ip || isSummaryRow(customerId)) continue;
    const action = readString(lk, ['action', 'event', 'type']);
    const rawBlockedReason = readString(lk, ['blockedReason', 'reason', 'blockReason']);
    const blockedReason = classifyBlockedReason(rawBlockedReason);
    const timestamp = readString(lk, ['timestamp', 'dateTime', 'time', 'createdAt']);

    rows.push({
      ip,
      customerId,
      action,
      blockedReason,
      rawBlockedReason,
      timestamp,
    });

    uniqueCustomers.add(customerId);
    const ipSet = customersByIp.get(ip) ?? new Set<string>();
    ipSet.add(customerId);
    customersByIp.set(ip, ipSet);

    if (blockedReason !== null) {
      totalBlockedAttempts += 1;
      const entry = blockedByPlayer.get(customerId) ?? { changedLine: 0, overLimit: 0, other: 0 };
      if (blockedReason === 'changed_line') {
        entry.changedLine += 1;
        changedLineAttempts += 1;
      } else if (blockedReason === 'over_limit') {
        entry.overLimit += 1;
        overLimitAttempts += 1;
      } else {
        entry.other += 1;
      }
      blockedByPlayer.set(customerId, entry);
    }
  }

  const sharedIps: Fantasy402SharedIpEntry[] = [...customersByIp.entries()]
    .filter(([, ids]) => ids.size >= 2)
    .map(([ip, ids]) => ({
      ip,
      accountCount: ids.size,
      customerIds: [...ids].sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => b.accountCount - a.accountCount || a.ip.localeCompare(b.ip));

  const blockedAttemptsByPlayer: Fantasy402BlockedAttemptsByPlayer[] = [
    ...blockedByPlayer.entries(),
  ]
    .map(([customerId, c]) => ({
      customerId,
      changedLine: c.changedLine,
      overLimit: c.overLimit,
      other: c.other,
      total: c.changedLine + c.overLimit + c.other,
    }))
    .sort((a, b) => b.total - a.total || a.customerId.localeCompare(b.customerId));

  return {
    rows,
    sharedIps,
    blockedAttemptsByPlayer,
    summary: {
      totalEvents: rows.length,
      uniqueIps: customersByIp.size,
      uniqueCustomers: uniqueCustomers.size,
      sharedIpCount: sharedIps.length,
      totalBlockedAttempts,
      changedLineAttempts,
      overLimitAttempts,
    },
  };
}

// ---------------------------------------------------------------------------
// Cross-export customer correlation (§12 + §13 + §14 + §17)
// ---------------------------------------------------------------------------

export type Fantasy402ManualSignalCode =
  | 'manual_clv_sharp'
  | 'manual_post_start_deletion'
  | 'manual_blocked_steam_probe'
  | 'manual_shared_ip_ring'
  | 'manual_live_winner';

export type Fantasy402CorrelationTier = Exclude<PlayerSeverity, 'critical' | 'low'>;

export interface Fantasy402ManualExportsCorrelationInput {
  readonly closingLineAnalysis?: NormalizedFantasy402ClvReport | null;
  readonly deletedWagers?: NormalizedFantasy402DeletedWagersReport | null;
  readonly customerPerformance?: NormalizedFantasy402CustomerPerformanceReport | null;
  readonly ipTracker?: NormalizedFantasy402IpTrackerReport | null;
}

export interface Fantasy402CorrelatedCustomer {
  readonly customerId: string;
  readonly score: number;
  readonly tier: Fantasy402CorrelationTier;
  readonly signals: readonly Fantasy402ManualSignalCode[];
  readonly beatLinePct: number | null;
  readonly clvBets: number;
  readonly postStartDeleted: number;
  readonly postStartRiskUsd: number;
  readonly changedLineAttempts: number;
  readonly overLimitAttempts: number;
  readonly sharedIpPeers: number;
  readonly liveOnlyNetUsd: number | null;
  readonly remediations: readonly Fantasy402RuleRemediation[];
  readonly pitfalls: readonly Fantasy402RiskPitfall[];
}

export interface Fantasy402ManualCorrelationSummary {
  readonly totalCustomers: number;
  readonly highTier: number;
  readonly mediumTier: number;
  readonly watchTier: number;
  readonly signalCounts: Readonly<Record<Fantasy402ManualSignalCode, number>>;
}

export interface Fantasy402ManualCorrelationReport {
  readonly customers: readonly Fantasy402CorrelatedCustomer[];
  readonly summary: Fantasy402ManualCorrelationSummary;
}

/**
 * Joins normalized §12, §13, §14, and §17 Fantasy402 exports by uppercase `customerId`,
 * scores converging risk signals, and attaches deduplicated v43.0.27 remediations.
 */
export function correlateFantasy402ManualExports(
  input: Fantasy402ManualExportsCorrelationInput,
): Fantasy402ManualCorrelationReport {
  const clvById = new Map<string, Fantasy402ClvRow>();
  for (const row of input.closingLineAnalysis?.rows ?? []) {
    clvById.set(row.customerId.toUpperCase(), row);
  }

  const perfById = new Map<string, Fantasy402CustomerPerformanceRow>();
  for (const row of input.customerPerformance?.rows ?? []) {
    perfById.set(row.customerId.toUpperCase(), row);
  }

  const postStartById = new Map<string, { count: number; riskUsd: number }>();
  for (const row of input.deletedWagers?.summary.topPostStartPlayers ?? []) {
    postStartById.set(row.customerId.toUpperCase(), { count: row.count, riskUsd: row.riskUsd });
  }

  const blockedById = new Map<string, Fantasy402BlockedAttemptsByPlayer>();
  for (const row of input.ipTracker?.blockedAttemptsByPlayer ?? []) {
    blockedById.set(row.customerId.toUpperCase(), row);
  }

  const sharedPeersById = new Map<string, Set<string>>();
  for (const shared of input.ipTracker?.sharedIps ?? []) {
    for (const id of shared.customerIds) {
      const upper = id.toUpperCase();
      const peers = sharedPeersById.get(upper) ?? new Set<string>();
      for (const peer of shared.customerIds) {
        const peerUpper = peer.toUpperCase();
        if (peerUpper !== upper) peers.add(peerUpper);
      }
      sharedPeersById.set(upper, peers);
    }
  }

  const allIds = new Set<string>();
  for (const k of clvById.keys()) allIds.add(k);
  for (const k of perfById.keys()) allIds.add(k);
  for (const k of postStartById.keys()) allIds.add(k);
  for (const k of blockedById.keys()) allIds.add(k);
  for (const k of sharedPeersById.keys()) allIds.add(k);
  for (const row of input.deletedWagers?.rows ?? []) allIds.add(row.customerId.toUpperCase());
  for (const row of input.ipTracker?.rows ?? []) allIds.add(row.customerId.toUpperCase());

  const signalCounts: Record<Fantasy402ManualSignalCode, number> = {
    manual_clv_sharp: 0,
    manual_post_start_deletion: 0,
    manual_blocked_steam_probe: 0,
    manual_shared_ip_ring: 0,
    manual_live_winner: 0,
  };

  const customers: Fantasy402CorrelatedCustomer[] = [];
  for (const customerId of allIds) {
    const clv = clvById.get(customerId);
    const perf = perfById.get(customerId);
    const postStart = postStartById.get(customerId);
    const blocked = blockedById.get(customerId);
    const peers = sharedPeersById.get(customerId);

    const signals: Fantasy402ManualSignalCode[] = [];
    let score = 0;

    if (clv?.sharpClv === true) {
      signals.push('manual_clv_sharp');
      score += 28;
    }
    if (postStart && postStart.count > 0) {
      signals.push('manual_post_start_deletion');
      score += 35 + (postStart.count >= 2 ? 10 : 0);
    }
    const changedLineAttempts = blocked?.changedLine ?? 0;
    const overLimitAttempts = blocked?.overLimit ?? 0;
    if (changedLineAttempts >= 3 || overLimitAttempts >= 3) {
      signals.push('manual_blocked_steam_probe');
      score += 22;
    }
    const sharedIpPeers = peers?.size ?? 0;
    if (sharedIpPeers >= 1) {
      signals.push('manual_shared_ip_ring');
      score += 20;
    }
    const isLiveWinner =
      perf !== undefined && /live\s*betting/i.test(perf.activity) && perf.netUsd > 0;
    if (isLiveWinner) {
      signals.push('manual_live_winner');
      score += 18;
    }

    for (const s of signals) signalCounts[s] += 1;
    const cappedScore = Math.min(100, score);
    const tier: Fantasy402CorrelationTier =
      cappedScore >= 50
        ? 'high'
        : cappedScore >= 25
          ? 'medium'
          : cappedScore >= 10
            ? 'watch'
            : 'none';
    const remediations = getFantasy402RemediationForRules(signals);
    const pitfalls = getFantasy402PitfallsForRemediations(remediations);

    customers.push({
      customerId,
      score: cappedScore,
      tier,
      signals,
      beatLinePct: clv?.beatLinePct ?? null,
      clvBets: clv?.totalBets ?? 0,
      postStartDeleted: postStart?.count ?? 0,
      postStartRiskUsd: postStart?.riskUsd ?? 0,
      changedLineAttempts,
      overLimitAttempts,
      sharedIpPeers,
      liveOnlyNetUsd: isLiveWinner && perf ? perf.netUsd : null,
      remediations,
      pitfalls,
    });
  }

  customers.sort(
    (a, b) =>
      b.score - a.score ||
      b.postStartDeleted - a.postStartDeleted ||
      (b.beatLinePct ?? -1) - (a.beatLinePct ?? -1) ||
      a.customerId.localeCompare(b.customerId),
  );

  return {
    customers,
    summary: {
      totalCustomers: customers.length,
      highTier: customers.filter((c) => c.tier === 'high').length,
      mediumTier: customers.filter((c) => c.tier === 'medium').length,
      watchTier: customers.filter((c) => c.tier === 'watch').length,
      signalCounts,
    },
  };
}
