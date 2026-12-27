import { isPlainRecord, toFiniteNumber } from '../core/coerce.ts';
import type { Brand } from './branded.ts';
import type { PriceSnapshotRow } from './clv.ts';
import type { MetadataCoverageSummary, ReportingMetadata } from './types.ts';

export type GSLiveSportId = Brand<number, 'GSLiveSportId'>;
export type GSLiveLeagueId = Brand<number, 'GSLiveLeagueId'>;

export interface WarehouseLineSnapshot extends PriceSnapshotRow {
  sportId?: GSLiveSportId;
  leagueId?: GSLiveLeagueId;
}

function readText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return '';
}

/**
 * Pure normalizers for the read-only Manager Tools v2.1-deep collector supplement fields
 * (`warehouseLines`, `botDelay`, `playerRatings`, `partnerRatingTranches`, `groupSettings`,
 * `partnerConfig`, `reportPeriods`). Keeps zero I/O so `load.ts` / `clv.ts` / `betlog-meta.ts`
 * can adopt them cleanly with zero dependency cycles.
 */

export interface BotDelayPolicyRow {
  readonly groupId: string;
  readonly groupName: string;
  readonly delaySec: number | null;
  readonly enforce: boolean | null;
  readonly policy: string;
}

export interface PartnerRatingTrancheRow {
  readonly groupName: string;
  readonly minEv: number | null;
  readonly minWagerCount: number | null;
  readonly rating: string;
}

export interface PlayerRatingRuleRow {
  readonly groupId: string;
  readonly groupName: string;
  readonly rating: string;
}

export interface GroupSleLimits {
  readonly liveDelay?: number;
  readonly liveEventLimit?: number;
  readonly liveBetMinStraight?: number;
  readonly liveBetMaxStraight?: number;
  readonly enableParlays?: boolean;
  readonly blockBetBuilder?: boolean;
  readonly parlayOnly?: boolean;
  readonly sgpParlayOnly?: boolean;
  readonly liveBetMinParlay?: number;
  readonly liveBetMaxParlay?: number;
  readonly sgpLiveBetMaxParlay?: number;
  readonly maxSpreadTotalParlayRatio?: number;
  readonly maxAllowedParlayOdd?: number;
  readonly maxAllowedParlayWinByEvent?: number;
  readonly maxAllowedWinByEvent?: number;
  readonly maxAllowedWinByBet?: number;
  readonly maxBetsAreRisk?: boolean;
}

export interface GroupSettingRow {
  readonly groupId: string;
  readonly groupName: string;
  readonly kind: string;
  readonly isTemplate: boolean;
  readonly isSle: boolean;
  readonly limits?: GroupSleLimits;
}

/**
 * Live `GET /manager-tools/groups/settings/` schema row (`sample-confirmed` 2026-12-23):
 * returns 51 setting-definition records, NOT per-group rows (`/manager-tools/groups/`).
 */
export interface GroupSettingSchemaRow {
  readonly name: string;
  readonly dataType: string;
  readonly defaultValue: unknown;
  readonly comment: string | null;
  readonly groupBy: string;
  readonly order: number | null;
}

export interface ManagerToolsErrorEnvelope {
  readonly code: number;
  readonly message: string;
  readonly isForbidden: boolean;
}

const FORBIDDEN_RE = /not permitted|not available for agent|forbidden|unauthorized/i;

export const OPTIONAL_RBAC_REPORT_KEYS: ReadonlySet<string> = new Set([
  'usersEv',
  'eventsEv',
  'summaryEv',
  'bettorReport',
  'vigsReport',
  'vigs',
  'activityLog',
  'systemPlayers',
  'warehouseLines',
  'botDelay',
  'playerRatings',
  'partnerRatingTranches',
  'fixedOddsParlays',
  'freeBets',
]);

export function isRbacPermissionErrorMessage(message: string): boolean {
  return FORBIDDEN_RE.test(message) || /\bHTTP\s*403\b/i.test(message);
}

export function splitRbacReportErrors(errors: Readonly<Record<string, string>>): {
  reportErrors: Record<string, string>;
  rbacBlockedReports: Record<string, string>;
} {
  const reportErrors: Record<string, string> = {};
  const rbacBlockedReports: Record<string, string> = {};
  for (const [key, msg] of Object.entries(errors)) {
    if (OPTIONAL_RBAC_REPORT_KEYS.has(key) && isRbacPermissionErrorMessage(msg)) {
      rbacBlockedReports[key] = msg;
    } else {
      reportErrors[key] = msg;
    }
  }
  return { reportErrors, rbacBlockedReports };
}

export function summarizeReportingMetadata(
  metadata: ReportingMetadata | null | undefined,
  sourceFile = 'none',
): MetadataCoverageSummary {
  const sportsCount = Object.keys(metadata?.eventsMetadata?.sports ?? {}).length;
  const syntheticSportsCount = Object.keys(metadata?.eventsMetadata?.syntheticSports ?? {}).length;
  const leaguesCount = Object.keys(metadata?.eventsMetadata?.leagues ?? {}).length;
  const countriesCount = Object.keys(metadata?.eventsMetadata?.countries ?? {}).length;
  const leagueDeclarationsCount = Array.isArray(metadata?.leagueDeclarations)
    ? metadata.leagueDeclarations.length
    : 0;
  const marketTemplatesCount = Object.keys(metadata?.marketTemplatesById ?? {}).length;
  const statIdsCount = Object.keys(metadata?.statIds ?? {}).length;
  const marketCategoriesCount = Object.keys(metadata?.marketIdsByCategory ?? {}).length;
  const leagueMarketOverridesCount = Object.keys(metadata?.leagueMarkets?.markets ?? {}).length;
  const sportMarketOverridesCount = Object.keys(
    metadata?.sportOverrideMarkets?.markets ?? {},
  ).length;
  const sportPeriodsCount = Object.keys(metadata?.sportPeriods?.periods ?? {}).length;

  const permittedSet = new Set<string>();
  const deniedSet = new Set<string>();
  const collectFlags = (flags: Record<string, boolean> | undefined): void => {
    for (const [name, allowed] of Object.entries(flags ?? {})) {
      if (allowed === true) permittedSet.add(name);
      else if (allowed === false) deniedSet.add(name);
    }
  };
  collectFlags(metadata?.reports);
  collectFlags(metadata?.permissions?.reports);
  for (const name of deniedSet) permittedSet.delete(name);

  const loaded =
    sportsCount > 0 ||
    syntheticSportsCount > 0 ||
    leaguesCount > 0 ||
    countriesCount > 0 ||
    leagueDeclarationsCount > 0 ||
    marketTemplatesCount > 0 ||
    statIdsCount > 0 ||
    marketCategoriesCount > 0 ||
    leagueMarketOverridesCount > 0 ||
    sportMarketOverridesCount > 0 ||
    sportPeriodsCount > 0 ||
    permittedSet.size > 0 ||
    deniedSet.size > 0;

  return {
    loaded,
    sourceFile,
    sportsCount,
    syntheticSportsCount,
    leaguesCount,
    countriesCount,
    leagueDeclarationsCount,
    marketTemplatesCount,
    statIdsCount,
    marketCategoriesCount,
    leagueMarketOverridesCount,
    sportMarketOverridesCount,
    sportPeriodsCount,
    permittedReports: [...permittedSet].sort((a, b) => a.localeCompare(b)),
    deniedReports: [...deniedSet].sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * Detects the canonical live Manager Tools error envelope (`{ e: 1, r: [], d: "<message>" }`)
 * observed across HTTP 403 responses on `plive.sportswidgets.pro` (`sample-confirmed` 2026-12-23).
 */
export function detectManagerToolsErrorEnvelope(raw: unknown): ManagerToolsErrorEnvelope | null {
  if (!isPlainRecord(raw)) return null;
  const eVal = raw.e;
  const code = typeof eVal === 'number' && Number.isInteger(eVal) ? eVal : null;
  if (code === null || code <= 0) return null;
  const message = readText(raw.d).trim();
  return {
    code,
    message,
    isForbidden: FORBIDDEN_RE.test(message),
  };
}

export interface ManagerToolsSupplementSummary {
  readonly warehouseEvents: number;
  readonly warehouseSnapshots: number;
  readonly botDelayRows: number;
  readonly ratingTranches: number;
  readonly playerRatings: number;
  readonly groupSettings: number;
  readonly groupSettingSchemas: number;
  readonly reportPeriods: number;
  readonly hasPartnerConfig: boolean;
  readonly blockedEndpoints: number;
}

export interface NormalizedManagerToolsSupplement {
  readonly warehouseSnapshots: WarehouseLineSnapshot[];
  readonly botDelay: BotDelayPolicyRow[];
  readonly botDelayByGroup: Map<string, BotDelayPolicyRow>;
  readonly ratingTranches: PartnerRatingTrancheRow[];
  readonly playerRatings: PlayerRatingRuleRow[];
  readonly playerRatingsByGroup: Map<string, PlayerRatingRuleRow>;
  readonly groupSettings: GroupSettingRow[];
  readonly groupSettingsById: Map<string, GroupSettingRow>;
  readonly groupSettingSchemas: GroupSettingSchemaRow[];
  readonly reportPeriods: string[];
  readonly partnerConfig: Record<string, unknown> | null;
  readonly blockedEndpoints: Readonly<Record<string, string>>;
  readonly summary: ManagerToolsSupplementSummary;
}

function unwrapArray(payload: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isPlainRecord(payload)) return [];
  if (detectManagerToolsErrorEnvelope(payload)) return [];
  for (const key of keys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate;
  }
  const nested = payload.r ?? payload.data;
  if (nested !== payload) return unwrapArray(nested, keys);
  return [];
}

function optionalFinite(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function optionalBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return null;
}

function optionalNonNegInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export function asSportId(value: unknown): GSLiveSportId | null {
  const n = optionalNonNegInt(value);
  return n === null ? null : (n as GSLiveSportId);
}

export function asLeagueId(value: unknown): GSLiveLeagueId | null {
  const n = optionalNonNegInt(value);
  return n === null ? null : (n as GSLiveLeagueId);
}

/**
 * Converts `eventsWarehouse/getLines.php?eventId=...` payloads into `WarehouseLineSnapshot[]`
 * (compatible with `PriceSnapshotRow[]` for `buildClvReport()`), preserving upstream
 * `(sportId, leagueId)` scoping with event-level defaults and per-line overrides.
 *
 * Accepts either a keyed map (`{ [eventId]: rawPayload }`) or a raw array of line objects.
 */
export function extractWarehouseLineSnapshots(raw: unknown): {
  eventCount: number;
  snapshots: WarehouseLineSnapshot[];
} {
  const snapshots: WarehouseLineSnapshot[] = [];
  const seenEvents = new Set<string>();

  const pushLine = (
    fallbackEventId: string,
    item: unknown,
    fallbackSportId: GSLiveSportId | null = null,
    fallbackLeagueId: GSLiveLeagueId | null = null,
  ): void => {
    if (!isPlainRecord(item)) return;
    const eventId = readText(item.eventId).trim() || fallbackEventId;
    if (!eventId) return;

    const sportId = asSportId(item.sportId ?? item.sID ?? item.sId) ?? fallbackSportId;
    const leagueId = asLeagueId(item.leagueId ?? item.lID ?? item.lId) ?? fallbackLeagueId;
    const marketId =
      readText(item.marketId).trim() || readText(item.platformWagerType).trim() || '';
    const period = readText(item.period).trim() || readText(item.periodId).trim() || '';
    const line = optionalFinite(item.line ?? item.figure);
    const capturedAtRaw = item.capturedAt ?? item.updatedAt ?? item.timestamp ?? item.time;
    const capturedAt =
      typeof capturedAtRaw === 'number' || typeof capturedAtRaw === 'string'
        ? capturedAtRaw
        : undefined;

    const priceCandidates: Array<{ selection: string; odds: number }> = [];
    if (Array.isArray(item.prices)) {
      for (const entry of item.prices) {
        if (!isPlainRecord(entry)) continue;
        const odds = optionalFinite(entry.odds ?? entry.price ?? entry.decimalOdds);
        const sel =
          readText(entry.selection).trim() ||
          readText(entry.side).trim() ||
          readText(entry.oddsId).trim() ||
          '';
        if (odds !== null && odds > 1) priceCandidates.push({ selection: sel, odds });
      }
    } else if ('price1' in item || 'price2' in item || 'price3' in item) {
      // Exact upstream `eventsWarehouse/getLines.php` wire format: price1/price2/price3 -> oddsId 1/2/3.
      const slots: ReadonlyArray<readonly [unknown, string]> = [
        [item.price1, '1'],
        [item.price2, '2'],
        [item.price3, '3'],
      ];
      for (const [rawOdds, oddsId] of slots) {
        const odds = optionalFinite(rawOdds);
        if (odds !== null && odds > 1) priceCandidates.push({ selection: oddsId, odds });
      }
    } else {
      const directOdds = optionalFinite(
        item.closingOdds ?? item.odds ?? item.decimalOdds ?? item.price,
      );
      const sel =
        readText(item.selection).trim() ||
        readText(item.side).trim() ||
        readText(item.oddsId).trim() ||
        '';
      if (directOdds !== null && directOdds > 1) {
        priceCandidates.push({ selection: sel, odds: directOdds });
      }
    }

    if (priceCandidates.length === 0) return;
    seenEvents.add(eventId);
    for (const candidate of priceCandidates) {
      snapshots.push({
        eventId,
        ...(sportId !== null ? { sportId } : {}),
        ...(leagueId !== null ? { leagueId } : {}),
        marketId,
        period,
        selection: candidate.selection,
        ...(line !== null ? { line } : {}),
        odds: candidate.odds,
        ...(capturedAt !== undefined ? { capturedAt } : {}),
        source: 'eventsWarehouse:getLines',
      });
    }
  };

  if (Array.isArray(raw)) {
    for (const item of raw) pushLine('', item);
  } else if (isPlainRecord(raw)) {
    for (const [eventId, payload] of Object.entries(raw)) {
      const evSportId = isPlainRecord(payload)
        ? asSportId(payload.sportId ?? payload.sID ?? payload.sId)
        : null;
      const evLeagueId = isPlainRecord(payload)
        ? asLeagueId(payload.leagueId ?? payload.lID ?? payload.lId)
        : null;
      const rows = unwrapArray(payload, ['lines', 'rows', 'items', 'markets']);
      if (rows.length > 0) {
        for (const item of rows) pushLine(eventId, item, evSportId, evLeagueId);
      } else if (
        isPlainRecord(payload) &&
        ('odds' in payload || 'prices' in payload || 'price1' in payload || 'price2' in payload)
      ) {
        pushLine(eventId, payload, evSportId, evLeagueId);
      }
    }
  }

  return { eventCount: seenEvents.size, snapshots };
}

export function extractBotDelayPolicies(raw: unknown): BotDelayPolicyRow[] {
  const rows = unwrapArray(raw, ['policies', 'groups', 'rows', 'items']);
  const out: BotDelayPolicyRow[] = [];
  for (const item of rows) {
    if (!isPlainRecord(item)) continue;
    const groupId = readText(item.groupId ?? item.id).trim();
    const groupName = readText(item.groupName ?? item.name).trim();
    if (!groupId && !groupName) continue;
    out.push({
      groupId,
      groupName,
      delaySec: optionalFinite(item.delaySec ?? item.botDelay ?? item.delay),
      enforce: optionalBool(item.enforce ?? item.enforced),
      policy: readText(item.policy ?? item.mode).trim(),
    });
  }
  return out;
}

export function extractPartnerRatingTranches(raw: unknown): PartnerRatingTrancheRow[] {
  const rows = unwrapArray(raw, ['tranches', 'rows', 'items']);
  const out: PartnerRatingTrancheRow[] = [];
  for (const item of rows) {
    if (!isPlainRecord(item)) continue;
    const groupName = readText(item.groupName ?? item.group ?? item.name).trim();
    const rating = readText(item.rating).trim();
    if (!groupName && !rating) continue;
    out.push({
      groupName,
      minEv: optionalFinite(item.minEV ?? item.minEv),
      minWagerCount: optionalFinite(item.minWagerCount),
      rating,
    });
  }
  return out;
}

export function extractPlayerRatings(raw: unknown): PlayerRatingRuleRow[] {
  const rows = unwrapArray(raw, ['playerRatings', 'ratings', 'rows', 'items']);
  const out: PlayerRatingRuleRow[] = [];
  for (const item of rows) {
    if (!isPlainRecord(item)) continue;
    const groupId = readText(item.groupId ?? item.id).trim();
    const groupName = readText(item.groupName ?? item.name).trim();
    const rating = readText(item.rating).trim();
    if (!groupId && !groupName) continue;
    out.push({ groupId, groupName, rating });
  }
  return out;
}

const GROUP_SLE_NUMBER_FIELDS = [
  'liveDelay',
  'liveEventLimit',
  'liveBetMinStraight',
  'liveBetMaxStraight',
  'liveBetMinParlay',
  'liveBetMaxParlay',
  'sgpLiveBetMaxParlay',
  'maxSpreadTotalParlayRatio',
  'maxAllowedParlayOdd',
  'maxAllowedParlayWinByEvent',
  'maxAllowedWinByEvent',
  'maxAllowedWinByBet',
] as const;

const GROUP_SLE_BOOLEAN_FIELDS = [
  'enableParlays',
  'blockBetBuilder',
  'parlayOnly',
  'sgpParlayOnly',
  'maxBetsAreRisk',
] as const;

function groupSettingValue(item: Record<string, unknown>, key: string): unknown {
  for (const candidate of [
    item,
    isPlainRecord(item.sle) ? item.sle : null,
    isPlainRecord(item.settings) ? item.settings : null,
  ]) {
    if (candidate && key in candidate) return candidate[key];
  }
  return undefined;
}

/** Extracts verified Group SLE / parlay / Bet Builder limits if present on a group row. */
export function extractGroupSleLimits(item: Record<string, unknown>): GroupSleLimits | undefined {
  const limits: Record<string, number | boolean> = {};
  for (const key of GROUP_SLE_NUMBER_FIELDS) {
    const parsed = optionalFinite(groupSettingValue(item, key));
    if (parsed !== null) limits[key] = parsed;
  }
  for (const key of GROUP_SLE_BOOLEAN_FIELDS) {
    const parsed = optionalBool(groupSettingValue(item, key));
    if (parsed !== null) limits[key] = parsed;
  }
  return Object.keys(limits).length > 0 ? limits : undefined;
}

export function extractGroupSettings(raw: unknown): GroupSettingRow[] {
  const rows = unwrapArray(raw, ['groups', 'settings', 'rows', 'items']);
  const out: GroupSettingRow[] = [];
  for (const item of rows) {
    if (!isPlainRecord(item)) continue;
    // Skip setting-schema definitions returned by live GET /manager-tools/groups/settings/.
    if ('dataType' in item) continue;
    const groupId = readText(item.groupId ?? item.id).trim();
    const groupName = readText(item.groupName ?? item.name).trim();
    if (!groupId && !groupName) continue;
    const limits = extractGroupSleLimits(item);
    out.push({
      groupId,
      groupName,
      kind: readText(item.kind).trim(),
      isTemplate: optionalBool(item.isTemplate) ?? false,
      isSle: optionalBool(item.isSLE ?? item.isSle) ?? false,
      ...(limits ? { limits } : {}),
    });
  }
  return out;
}

export function extractGroupSettingSchemas(raw: unknown): GroupSettingSchemaRow[] {
  const rows = unwrapArray(raw, ['settings', 'rows', 'items']);
  const out: GroupSettingSchemaRow[] = [];
  for (const item of rows) {
    if (!isPlainRecord(item) || !('dataType' in item)) continue;
    const name = readText(item.name).trim();
    const dataType = readText(item.dataType).trim();
    if (!name || !dataType) continue;
    const meta = isPlainRecord(item.settings) ? item.settings : null;
    out.push({
      name,
      dataType,
      defaultValue: item.defaultValue ?? null,
      comment: typeof item.comment === 'string' ? item.comment : null,
      groupBy: meta ? readText(meta.groupBy).trim() : '',
      order: meta ? optionalFinite(meta.order) : null,
    });
  }
  return out;
}

export function extractReportPeriods(raw: unknown): string[] {
  const rows = unwrapArray(raw, ['periods', 'rows', 'items']);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rows) {
    const label = readText(
      isPlainRecord(item) ? (item.id ?? item.label ?? item.name) : item,
    ).trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
}

/**
 * Normalizes all optional v2.1-deep supplement keys from a Manager Tools audit bundle.
 */
export function normalizeManagerToolsSupplement(bundle: unknown): NormalizedManagerToolsSupplement {
  const rec = isPlainRecord(bundle) ? bundle : {};
  const blockedEndpoints: Record<string, string> = {};
  const supplementKeys = [
    'warehouseLines',
    'botDelay',
    'playerRatings',
    'partnerRatingTranches',
    'groupSettings',
    'partnerConfig',
    'reportPeriods',
  ] as const;
  for (const key of supplementKeys) {
    const err = detectManagerToolsErrorEnvelope(rec[key]);
    if (err) blockedEndpoints[key] = err.message || `error e=${err.code}`;
  }
  const warehouse = extractWarehouseLineSnapshots(rec.warehouseLines);
  const botDelay = extractBotDelayPolicies(rec.botDelay);
  const ratingTranches = extractPartnerRatingTranches(rec.partnerRatingTranches);
  const playerRatings = extractPlayerRatings(rec.playerRatings);
  const groupSettings = extractGroupSettings(rec.groupSettings);
  const groupSettingSchemas = extractGroupSettingSchemas(rec.groupSettings);
  const reportPeriods = extractReportPeriods(rec.reportPeriods);
  // Live GET /manager-tools/partnerConfig/ returns array[1]: [{ id: "118", name, allow: "1" }].
  let partnerConfig: Record<string, unknown> | null = null;
  if (Array.isArray(rec.partnerConfig)) {
    const first: unknown = rec.partnerConfig[0];
    partnerConfig = isPlainRecord(first) ? first : null;
  } else if (
    isPlainRecord(rec.partnerConfig) &&
    !detectManagerToolsErrorEnvelope(rec.partnerConfig)
  ) {
    partnerConfig = isPlainRecord(rec.partnerConfig.r) ? rec.partnerConfig.r : rec.partnerConfig;
  }

  const botDelayByGroup = new Map<string, BotDelayPolicyRow>();
  for (const row of botDelay) {
    if (row.groupId) botDelayByGroup.set(row.groupId.toUpperCase(), row);
    if (row.groupName) botDelayByGroup.set(row.groupName.toUpperCase(), row);
  }

  const playerRatingsByGroup = new Map<string, PlayerRatingRuleRow>();
  for (const row of playerRatings) {
    if (row.groupId) playerRatingsByGroup.set(row.groupId.toUpperCase(), row);
    if (row.groupName) playerRatingsByGroup.set(row.groupName.toUpperCase(), row);
  }

  const groupSettingsById = new Map<string, GroupSettingRow>();
  for (const row of groupSettings) {
    if (row.groupId) groupSettingsById.set(row.groupId.toUpperCase(), row);
    if (row.groupName) groupSettingsById.set(row.groupName.toUpperCase(), row);
  }

  return {
    warehouseSnapshots: warehouse.snapshots,
    botDelay,
    botDelayByGroup,
    ratingTranches,
    playerRatings,
    playerRatingsByGroup,
    groupSettings,
    groupSettingsById,
    groupSettingSchemas,
    reportPeriods,
    partnerConfig,
    blockedEndpoints,
    summary: {
      warehouseEvents: warehouse.eventCount,
      warehouseSnapshots: toFiniteNumber(warehouse.snapshots.length),
      botDelayRows: botDelay.length,
      ratingTranches: ratingTranches.length,
      playerRatings: playerRatings.length,
      groupSettings: groupSettings.length,
      groupSettingSchemas: groupSettingSchemas.length,
      reportPeriods: reportPeriods.length,
      hasPartnerConfig: partnerConfig !== null && Object.keys(partnerConfig).length > 0,
      blockedEndpoints: Object.keys(blockedEndpoints).length,
    },
  };
}
