import { isPlainRecord } from '../core/coerce.ts';

/**
 * Pure normalizers mirroring upstream `plive.sportswidgets.pro` (`index-CYul3X2D.js`)
 * `Wdn()` (`supplementalConfirmation`) and `San()` / `wan()` (`freeBets/users/index.php`).
 */

export interface SupplementalConfirmationState {
  readonly state: string | null;
  readonly known: boolean;
}

/**
 * Mirrors upstream `Wdn()`:
 *   try { const t = typeof e == 'string' ? JSON.parse(e) : e; return t?.state; } catch { return; }
 *
 * Never throws on malformed JSON and treats non-object JSON (e.g. `"42"`, arrays, primitives)
 * as unknown (`{ state: null, known: false }`) so callers never drop the bet row.
 */
export function parseSupplementalConfirmation(raw: unknown): SupplementalConfirmationState {
  if (raw === null || raw === undefined || raw === '') {
    return { state: null, known: false };
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { state: null, known: false };
    }
  }
  if (!isPlainRecord(parsed)) {
    return { state: null, known: false };
  }
  const state = parsed.state;
  if (typeof state !== 'string' || state.trim() === '') {
    return { state: null, known: false };
  }
  return { state, known: true };
}

/**
 * Mirrors upstream `Udn()` status mapping for a bet row without dropping the row
 * when `supplementalConfirmation` is malformed, non-object, or carries an unfamiliar state.
 */
function readInt(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : Number.NaN;
  if (typeof value === 'string') return Number.parseInt(value, 10);
  return Number.NaN;
}

export function resolveBetRowStatusLabel(row: {
  readonly state?: unknown;
  readonly isWin?: unknown;
  readonly betStatus?: unknown;
  readonly supplementalConfirmation?: unknown;
}): string {
  const stateNum = readInt(row.state);
  const isWinNum = readInt(row.isWin);
  const supplemental = parseSupplementalConfirmation(row.supplementalConfirmation);
  if (stateNum === 2) {
    if (isWinNum === -2) {
      if (supplemental.state === 'REJECTED') return 'cancel after confirmation';
      if (supplemental.state !== null) return `cancel (${supplemental.state})`;
      return 'cancel';
    }
    if (isWinNum === -1) return 'push';
  }
  if (stateNum === 3) return 'cashout';
  if (typeof row.betStatus === 'string') return row.betStatus;
  if (typeof row.betStatus === 'number') return String(row.betStatus);
  return '';
}

export type FreeBetStatus = 'notUsed' | 'used' | 'expired';

export interface NormalizedFreeBetRow {
  readonly userFreeBetId: string;
  readonly userId: string;
  readonly freeBetName: string;
  readonly freeBetDisplayName: string | null;
  readonly value: number | null;
  readonly rawUsed: unknown;
  readonly maxPremiumRate: number | null;
  readonly receivedDate: string | null;
  readonly expirationDate: string | null;
  readonly status: FreeBetStatus;
}

export interface PartitionedFreeBets {
  readonly active: readonly NormalizedFreeBetRow[];
  readonly closed: readonly NormalizedFreeBetRow[];
}

/**
 * Mirrors upstream `wan({ used }, isActive)`:
 *   isActive ? "notUsed" : Number(used) === 1 || used === true ? "used" : "expired"
 *
 * Intentionally does NOT recognize string `"true"` (matches upstream `Number("true") === NaN`
 * falling through to `"expired"`). On `active` rows, set membership wins even if `used === 1`.
 */
export function resolveFreeBetStatus(rawUsed: unknown, isActive: boolean): FreeBetStatus {
  if (isActive) return 'notUsed';
  if (Number(rawUsed) === 1 || rawUsed === true) return 'used';
  return 'expired';
}

function toFreeBetRow(raw: unknown, isActive: boolean): NormalizedFreeBetRow | null {
  if (!isPlainRecord(raw)) return null;
  const idVal = raw.userFreeBetId;
  if (typeof idVal !== 'string' && typeof idVal !== 'number') return null;
  const userIdVal = raw.userId;
  const valueNum = raw.value === null || raw.value === undefined ? null : Number(raw.value);
  const boostNum =
    raw.maxPremiumRate === null || raw.maxPremiumRate === undefined
      ? null
      : Number(raw.maxPremiumRate);
  return {
    userFreeBetId: String(idVal),
    userId: typeof userIdVal === 'string' || typeof userIdVal === 'number' ? String(userIdVal) : '',
    freeBetName: typeof raw.freeBetName === 'string' ? raw.freeBetName : '',
    freeBetDisplayName: typeof raw.freeBetDisplayName === 'string' ? raw.freeBetDisplayName : null,
    value: valueNum !== null && Number.isFinite(valueNum) ? valueNum : null,
    rawUsed: raw.used,
    maxPremiumRate:
      boostNum !== null && Number.isFinite(boostNum) && boostNum > 0 ? boostNum : null,
    receivedDate: typeof raw.receivedDate === 'string' ? raw.receivedDate : null,
    expirationDate: typeof raw.expirationDate === 'string' ? raw.expirationDate : null,
    status: resolveFreeBetStatus(raw.used, isActive),
  };
}

/**
 * Mirrors upstream `San(allRows, activeRows)`:
 * partitions strictly by `userFreeBetId` membership in the `?used=0&expired=0` response.
 */
export function partitionFreeBets(
  allPayload: unknown,
  activePayload: unknown,
): PartitionedFreeBets {
  const allList = Array.isArray(allPayload) ? allPayload : [];
  const activeList = Array.isArray(activePayload) ? activePayload : [];

  const activeIds = new Set<string>();
  const active: NormalizedFreeBetRow[] = [];
  for (const item of activeList) {
    const row = toFreeBetRow(item, true);
    if (!row) continue;
    activeIds.add(row.userFreeBetId);
    active.push(row);
  }

  const closed: NormalizedFreeBetRow[] = [];
  for (const item of allList) {
    if (!isPlainRecord(item)) continue;
    const idVal = item.userFreeBetId;
    if (typeof idVal !== 'string' && typeof idVal !== 'number') continue;
    if (activeIds.has(String(idVal))) continue;
    const row = toFreeBetRow(item, false);
    if (row) closed.push(row);
  }

  return { active, closed };
}

/**
 * Encodes the upstream `DELETE /manager-tools/freeBets/users/index.php` quirk:
 * upstream sends singular `?partner=<id>` (NOT `partnerId`) with body `{ userFreeBets: [id] }`.
 */
export function buildFreeBetDeleteRequest(
  partnerId: string | number,
  userFreeBetId: string | number,
): {
  readonly path: '/manager-tools/freeBets/users/index.php';
  readonly method: 'DELETE';
  readonly params: { readonly partner: string | number };
  readonly data: { readonly userFreeBets: readonly [number] };
} {
  return {
    path: '/manager-tools/freeBets/users/index.php',
    method: 'DELETE',
    params: { partner: partnerId },
    data: { userFreeBets: [Number(userFreeBetId)] },
  };
}
