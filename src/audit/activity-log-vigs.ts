import { isPlainRecord } from '../core/coerce.ts';
import { detectManagerToolsErrorEnvelope } from './manager-tools-supplement.ts';

/**
 * Pure normalizers for the remaining two Manager Tools read-only surfaces:
 *   - `/manager-tools/reports/activityLog/` (cursor-paginated `nextCursor`, 5 numeric `0|1` include* flags)
 *   - `/manager-tools/vigs/` (`GET ?groupId=`, sentinel `"*"` = Blocked, vig -> American-style price formula)
 */

export interface ActivityLogQueryFlags {
  readonly includeBulk?: boolean;
  readonly includeBotGrants?: boolean;
  readonly includeProfileChanges?: boolean;
  readonly includeUnchanged?: boolean;
  readonly includePlatformWide?: boolean;
}

export interface ActivityLogQueryParams {
  readonly partnerId?: string | number;
  readonly playerId?: string | number;
  readonly playerName?: string;
  readonly limit?: number;
  readonly cursor?: string | null;
  readonly includeBulk?: 0 | 1;
  readonly includeBotGrants?: 0 | 1;
  readonly includeProfileChanges?: 0 | 1;
  readonly includeUnchanged?: 0 | 1;
  readonly includePlatformWide?: 0 | 1;
}

function toFlagBit(flag: boolean | undefined): 0 | 1 | undefined {
  if (flag === undefined) return undefined;
  return flag ? 1 : 0;
}

/**
 * Encodes `activityLog` query params matching upstream `lln()`:
 * converts boolean `include*` flags to `0 | 1` and drops nullish/empty values.
 */
export function buildActivityLogQueryParams(
  input: ActivityLogQueryFlags & {
    readonly partnerId?: string | number | null;
    readonly playerId?: string | number | null;
    readonly playerName?: string | null;
    readonly limit?: number | null;
    readonly cursor?: string | null;
  },
): ActivityLogQueryParams {
  const out: Record<string, string | number> = {};
  if (input.partnerId !== null && input.partnerId !== undefined && String(input.partnerId) !== '') {
    out.partnerId = input.partnerId;
  }
  if (input.playerId !== null && input.playerId !== undefined && String(input.playerId) !== '') {
    out.playerId = input.playerId;
  }
  if (typeof input.playerName === 'string' && input.playerName.trim() !== '') {
    out.playerName = input.playerName.trim();
  }
  if (typeof input.limit === 'number' && Number.isInteger(input.limit) && input.limit > 0) {
    out.limit = input.limit;
  }
  if (typeof input.cursor === 'string' && input.cursor !== '') {
    out.cursor = input.cursor;
  }
  const bulk = toFlagBit(input.includeBulk);
  const botGrants = toFlagBit(input.includeBotGrants);
  const profileChanges = toFlagBit(input.includeProfileChanges);
  const unchanged = toFlagBit(input.includeUnchanged);
  const platformWide = toFlagBit(input.includePlatformWide);
  if (bulk !== undefined) out.includeBulk = bulk;
  if (botGrants !== undefined) out.includeBotGrants = botGrants;
  if (profileChanges !== undefined) out.includeProfileChanges = profileChanges;
  if (unchanged !== undefined) out.includeUnchanged = unchanged;
  if (platformWide !== undefined) out.includePlatformWide = platformWide;
  return out;
}

export interface NormalizedActivityLogRow {
  readonly summary: string;
  readonly firstChange: unknown;
  readonly changeCount: number;
  readonly moreChanges: number;
}

export interface NormalizedActivityLogPage {
  readonly rows: readonly NormalizedActivityLogRow[];
  readonly nextCursor: string | null;
  readonly blockedReason: string | null;
}

/**
 * Normalizes one cursor-paginated `/manager-tools/reports/activityLog/` page,
 * mirroring upstream `dln()` (`moreChanges = first ? max(changeCount, changes.length) - 1 : 0`)
 * and distinguishing `{ e: 1, r: [], d }` RBAC errors from empty pages.
 */
export function normalizeActivityLogPage(raw: unknown): NormalizedActivityLogPage {
  const err = detectManagerToolsErrorEnvelope(raw);
  if (err) {
    return {
      rows: [],
      nextCursor: null,
      blockedReason: err.message || `error e=${err.code}`,
    };
  }
  if (!isPlainRecord(raw)) {
    return { rows: [], nextCursor: null, blockedReason: null };
  }
  const rawRows = Array.isArray(raw.rows) ? raw.rows : [];
  const rows: NormalizedActivityLogRow[] = [];
  for (const item of rawRows) {
    if (!isPlainRecord(item)) continue;
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const firstChange: unknown = changes.length > 0 ? changes[0] : null;
    const rawCount =
      typeof item.changeCount === 'number' && Number.isFinite(item.changeCount)
        ? item.changeCount
        : changes.length;
    const summary =
      typeof item.summary === 'string' && item.summary !== ''
        ? item.summary
        : typeof item.actionLabel === 'string'
          ? item.actionLabel
          : '';
    rows.push({
      summary,
      firstChange,
      changeCount: Math.max(rawCount, changes.length),
      moreChanges: firstChange !== null ? Math.max(rawCount, changes.length) - 1 : 0,
    });
  }
  const nextCursor =
    typeof raw.nextCursor === 'string' && raw.nextCursor !== '' ? raw.nextCursor : null;
  return { rows, nextCursor, blockedReason: null };
}

/** Upstream sentinel string representing a blocked vig cell (`CJt = "*"`). */
export const VIG_BLOCKED_SENTINEL = '*';

export function isVigBlockedValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed === VIG_BLOCKED_SENTINEL || trimmed.toUpperCase() === 'BLOCKED';
}

/**
 * Mirrors upstream `bJt(e)` vig -> price conversion:
 *   `0 <= t < 1 ? Math.round(1000 / (2 * t - 1)) / 10 : NaN`
 */
export function convertVigFractionToPrice(raw: unknown): number | null {
  const t =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
  if (!Number.isFinite(t) || t < 0 || t >= 1) return null;
  const denom = 2 * t - 1;
  if (denom === 0) return null;
  return Math.round(1000 / denom) / 10;
}

export interface NormalizedVigEntry {
  readonly blocked: boolean;
  readonly rawValue: string | number | null;
  readonly priceMetric: number | null;
}

export function normalizeVigValue(raw: unknown): NormalizedVigEntry {
  if (raw === null || raw === undefined || raw === '') {
    return { blocked: false, rawValue: null, priceMetric: null };
  }
  if (isVigBlockedValue(raw)) {
    return { blocked: true, rawValue: VIG_BLOCKED_SENTINEL, priceMetric: null };
  }
  if (typeof raw === 'number' || typeof raw === 'string') {
    return {
      blocked: false,
      rawValue: raw,
      priceMetric: convertVigFractionToPrice(raw),
    };
  }
  return { blocked: false, rawValue: null, priceMetric: null };
}

export interface NormalizedVigRow {
  readonly groupKey: string;
  readonly cellKey: string;
  readonly entry: NormalizedVigEntry;
}

export interface NormalizedVigsReport {
  readonly rows: readonly NormalizedVigRow[];
  readonly groups: readonly string[];
  readonly totalCells: number;
  readonly blockedCells: number;
  readonly pricedCells: number;
  readonly blockedReason: string | null;
}

export function emptyVigsReport(blockedReason: string | null = null): NormalizedVigsReport {
  return {
    rows: [],
    groups: [],
    totalCells: 0,
    blockedCells: 0,
    pricedCells: 0,
    blockedReason,
  };
}

const VIG_METADATA_KEYS = new Set([
  'id',
  'groupId',
  'groupName',
  'name',
  'sport',
  'league',
  'market',
  'period',
  'updatedAt',
]);

function rowGroupKey(item: Record<string, unknown>, fallback: string): string {
  for (const key of ['groupId', 'groupName', 'id', 'name', 'sport', 'market']) {
    const val = item[key];
    if (typeof val === 'string' && val.trim() !== '') return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return fallback;
}

function finalizeVigsReport(rows: NormalizedVigRow[]): NormalizedVigsReport {
  const groupSet = new Set<string>();
  let blockedCells = 0;
  let pricedCells = 0;
  for (const row of rows) {
    if (row.groupKey) groupSet.add(row.groupKey);
    if (row.entry.blocked) blockedCells += 1;
    if (row.entry.priceMetric !== null) pricedCells += 1;
  }
  return {
    rows,
    groups: [...groupSet].sort((a, b) => a.localeCompare(b)),
    totalCells: rows.length,
    blockedCells,
    pricedCells,
    blockedReason: null,
  };
}

function pushVigMap(
  rows: NormalizedVigRow[],
  groupKey: string,
  map: Record<string, unknown>,
  depth = 0,
): void {
  for (const [key, val] of Object.entries(map)) {
    if (val === null || val === undefined || val === '') continue;
    if (typeof val === 'string' || typeof val === 'number') {
      const entry = normalizeVigValue(val);
      if (entry.blocked || entry.rawValue !== null) {
        rows.push({ groupKey, cellKey: key, entry });
      }
    } else if (depth < 1 && isPlainRecord(val)) {
      pushVigMap(rows, groupKey === 'default' ? key : `${groupKey}:${key}`, val, depth + 1);
    }
  }
}

/**
 * Pure normalizer for `/manager-tools/vigs/` payloads (array rows or 1–2 level maps).
 * Detects `{ e: 1, r: [], d }` RBAC envelopes, preserves `"*"` / `"BLOCKED"` sentinels,
 * and computes `bJt` price metrics for numeric vig fractions.
 */
export function normalizeVigsReport(raw: unknown): NormalizedVigsReport {
  const err = detectManagerToolsErrorEnvelope(raw);
  if (err) {
    return emptyVigsReport(err.message || `error e=${err.code}`);
  }
  if (raw === null || raw === undefined) return emptyVigsReport();

  const rows: NormalizedVigRow[] = [];

  const unwrap = (value: unknown): unknown => {
    if (!isPlainRecord(value)) return value;
    if (Array.isArray(value.r)) return value.r;
    if (isPlainRecord(value.r)) return value.r;
    if (Array.isArray(value.data)) return value.data;
    if (isPlainRecord(value.data)) return value.data;
    return value;
  };

  const payload = unwrap(raw);
  if (Array.isArray(payload)) {
    for (let i = 0; i < payload.length; i += 1) {
      const item: unknown = payload[i];
      if (!isPlainRecord(item)) continue;
      const gKey = rowGroupKey(item, `row_${i}`);
      const nested =
        (isPlainRecord(item.vigs) ? item.vigs : null) ??
        (isPlainRecord(item.cells) ? item.cells : null) ??
        (isPlainRecord(item.markets) ? item.markets : null);
      if (nested) {
        pushVigMap(rows, gKey, nested, 0);
        continue;
      }
      if ('vig' in item || 'value' in item) {
        const cellKey =
          (typeof item.market === 'string' && item.market.trim()) ||
          (typeof item.period === 'string' && item.period.trim()) ||
          'vig';
        const rawCell = 'vig' in item ? item.vig : item.value;
        const entry = normalizeVigValue(rawCell);
        if (entry.blocked || entry.rawValue !== null) {
          rows.push({ groupKey: gKey, cellKey, entry });
        }
        continue;
      }
      for (const [key, val] of Object.entries(item)) {
        if (VIG_METADATA_KEYS.has(key)) continue;
        if (typeof val !== 'string' && typeof val !== 'number') continue;
        const entry = normalizeVigValue(val);
        if (entry.blocked || entry.rawValue !== null) {
          rows.push({ groupKey: gKey, cellKey: key, entry });
        }
      }
    }
    return finalizeVigsReport(rows);
  }

  if (isPlainRecord(payload)) {
    pushVigMap(rows, 'default', payload, 0);
    return finalizeVigsReport(rows);
  }

  return emptyVigsReport();
}
