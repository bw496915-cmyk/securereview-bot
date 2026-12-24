import { isPlainRecord } from '../core/coerce.ts';
import type { Brand } from './branded.ts';

/**
 * Pure normalizers for the separate `liveEvents-2f8bec425e.min.js` bundle
 * (devtools-reported lifecycle enums and `sId`/`cId`/`lId` metadata lookup).
 *
 * DO NOT SHARE `LiveEventState` WITH BET-ROW `state` (`upstream-row-normalizers.ts`):
 *   - Bet rows:    `2 = settled`, `3 = cashout`
 *   - Live events: `0 = bettable`, `1 = blocked`, `2 = not_bettable`, `3 = finished`
 */

export type LiveEventStateCode = 0 | 1 | 2 | 3;
export type LiveEventStateLabel = 'bettable' | 'blocked' | 'not_bettable' | 'finished' | 'unknown';
export type LiveEventCountryId = Brand<number, 'LiveEventCountryId'>;

export const LIVE_EVENT_STATE_LABELS: Readonly<Record<LiveEventStateCode, LiveEventStateLabel>> = {
  0: 'bettable',
  1: 'blocked',
  2: 'not_bettable',
  3: 'finished',
};

export interface LiveEventStateInfo {
  readonly code: LiveEventStateCode | null;
  readonly label: LiveEventStateLabel;
  readonly cssSuffix: string | null;
  readonly canActivate: boolean;
  readonly canInactivate: boolean;
}

const LIVE_EVENT_CSS_SUFFIX: Readonly<Record<LiveEventStateCode, string>> = {
  0: '-event-bettable',
  1: '-event-blocked',
  2: '-event-not-bettable',
  3: '-event-finished',
};

function parseStrictNonNegInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export function asCountryId(value: unknown): LiveEventCountryId | null {
  const n = parseStrictNonNegInt(value);
  return n === null ? null : (n as LiveEventCountryId);
}

/**
 * Strictly parses `liveEvents` event lifecycle `state` integers (`0`–`3` or `"0"`–`"3"`).
 * Never maps out-of-range values, booleans, floats, or bet-row labels.
 */
export function parseLiveEventState(raw: unknown): LiveEventStateInfo {
  const n = parseStrictNonNegInt(raw);
  if (n === 0 || n === 1 || n === 2 || n === 3) {
    return {
      code: n,
      label: LIVE_EVENT_STATE_LABELS[n],
      cssSuffix: LIVE_EVENT_CSS_SUFFIX[n],
      canActivate: n === 2,
      canInactivate: n === 0,
    };
  }
  return {
    code: null,
    label: 'unknown',
    cssSuffix: null,
    canActivate: false,
    canInactivate: false,
  };
}

export interface LiveEventsMetadataLookup {
  readonly sports?: Readonly<Record<string, string>>;
  readonly countries?: Readonly<Record<string, string>>;
  readonly leagues?: Readonly<Record<string, string>>;
}

export interface NormalizedLiveEventRow {
  readonly id: string;
  readonly sportId: number | null;
  readonly countryId: LiveEventCountryId | null;
  readonly leagueId: number | null;
  readonly sportName: string | null;
  readonly countryName: string | null;
  readonly leagueName: string | null;
  readonly state: LiveEventStateInfo;
  readonly isAdminBlocked: boolean;
  readonly team1: string | null;
  readonly team2: string | null;
  readonly startTimeSec: number | null;
  readonly finishTimeSec: number | null;
  readonly wagerCount: number | null;
  readonly halftime: boolean;
  readonly templateNames: readonly string[];
  readonly awaitingResults: boolean;
}

export interface LiveEventsSummary {
  readonly total: number;
  readonly byState: Readonly<Record<LiveEventStateLabel, number>>;
  readonly adminBlockedCount: number;
  readonly awaitingResultsCount: number;
  readonly halftimeCount: number;
  readonly circledEventCount: number;
  readonly totalWagerCount: number;
}

function parseOptionalEpochSec(value: unknown): number | null {
  let n: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    n = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) n = parsed;
  }
  if (n === null || n <= 0) return null;
  return n >= 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function parseOptionalLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function parseTemplateNames(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return value
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function hasNonEmptyResults(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return false;
}

function lookupName(
  map: Readonly<Record<string, string>> | undefined,
  id: number | null,
): string | null {
  if (!map || id === null) return null;
  const label = map[String(id)];
  return typeof label === 'string' && label.trim() !== '' ? label : null;
}

/**
 * Normalizes a `liveEvents` row across all observed upstream short-ID casings:
 *   - Sport:   `sId` | `sID` | `sportId`
 *   - Country: `cId` | `countryId`
 *   - League:  `lId` | `lID` | `leagueId`
 */
export function normalizeLiveEventRow(
  raw: unknown,
  metadata?: LiveEventsMetadataLookup,
): NormalizedLiveEventRow | null {
  if (!isPlainRecord(raw)) return null;
  const rawId = raw.id ?? raw.eventId;
  if (typeof rawId !== 'string' && typeof rawId !== 'number') return null;
  const id = String(rawId).trim();
  if (!id) return null;

  const sportId = parseStrictNonNegInt(raw.sId ?? raw.sID ?? raw.sportId);
  const countryId = asCountryId(raw.cId ?? raw.countryId);
  const leagueId = parseStrictNonNegInt(raw.lId ?? raw.lID ?? raw.leagueId);
  const state = parseLiveEventState(raw.state);

  return {
    id,
    sportId,
    countryId,
    leagueId,
    sportName: lookupName(metadata?.sports, sportId),
    countryName: lookupName(metadata?.countries, countryId),
    leagueName: lookupName(metadata?.leagues, leagueId),
    state,
    isAdminBlocked: raw.isAdminBlocked === true || raw.isAdminBlocked === 1,
    team1: parseOptionalLabel(raw.team1),
    team2: parseOptionalLabel(raw.team2),
    startTimeSec: parseOptionalEpochSec(raw.startTime),
    finishTimeSec: parseOptionalEpochSec(raw.finishTime),
    wagerCount: parseStrictNonNegInt(raw.wagerCount),
    halftime: raw.halftime === true || raw.halftime === 1 || raw.halftime === '1',
    templateNames: parseTemplateNames(raw.templateNames),
    awaitingResults: state.code === 3 && !hasNonEmptyResults(raw.results),
  };
}

export function summarizeLiveEvents(rows: readonly NormalizedLiveEventRow[]): LiveEventsSummary {
  const byState: Record<LiveEventStateLabel, number> = {
    bettable: 0,
    blocked: 0,
    not_bettable: 0,
    finished: 0,
    unknown: 0,
  };
  let adminBlockedCount = 0;
  let awaitingResultsCount = 0;
  let halftimeCount = 0;
  let circledEventCount = 0;
  let totalWagerCount = 0;

  for (const row of rows) {
    byState[row.state.label] += 1;
    if (row.isAdminBlocked) adminBlockedCount += 1;
    if (row.awaitingResults) awaitingResultsCount += 1;
    if (row.halftime) halftimeCount += 1;
    if (row.templateNames.length > 0) circledEventCount += 1;
    if (row.wagerCount !== null) totalWagerCount += row.wagerCount;
  }

  return {
    total: rows.length,
    byState,
    adminBlockedCount,
    awaitingResultsCount,
    halftimeCount,
    circledEventCount,
    totalWagerCount,
  };
}
