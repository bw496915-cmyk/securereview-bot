import { isPlainRecord } from '../core/coerce.ts';

/**
 * Pure normalizers and official upstream constants for `/manager-tools/reports/systemPlayers/`
 * derived directly from `plive.sportswidgets.pro` (`index-CYul3X2D.js`, `bundle-confirmed`).
 *
 * DO NOT SHARE `UpstreamBetState` (`P0`) WITH `liveEvents` `LiveEventStateCode` (`live-events.ts`):
 *   - Bet rows (`P0`):   `-1 = rejected`, `0 = processing`, `1 = pending`, `2 = settled`, `3 = cashout`
 *   - Live events:        `0 = bettable`, `1 = blocked`, `2 = not_bettable`, `3 = finished`
 */

export type UpstreamBetStateCode = -1 | 0 | 1 | 2 | 3;
export type UpstreamBetStateLabel =
  'rejected' | 'processing' | 'pending' | 'settled' | 'cashout' | 'unknown';

export const UPSTREAM_BET_STATE_CODES = {
  rejected: -1,
  processing: 0,
  pending: 1,
  settled: 2,
  /** Upstream `JsModules` names code `3` `BET_STATE_ECO` (Early Cash Out), rendered as `'cashout'` by `getBetValues`. */
  cashout: 3,
} as const satisfies Record<string, UpstreamBetStateCode>;

const BET_STATE_BY_CODE: Readonly<Record<UpstreamBetStateCode, UpstreamBetStateLabel>> = {
  [-1]: 'rejected',
  0: 'processing',
  1: 'pending',
  2: 'settled',
  3: 'cashout',
};

export function parseUpstreamBetState(raw: unknown): {
  readonly code: UpstreamBetStateCode | null;
  readonly label: UpstreamBetStateLabel;
} {
  let n: number | null = null;
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    n = raw;
  } else if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isSafeInteger(parsed)) n = parsed;
  }
  if (n === -1 || n === 0 || n === 1 || n === 2 || n === 3) {
    return { code: n, label: BET_STATE_BY_CODE[n] };
  }
  return { code: null, label: 'unknown' };
}

export type SystemPlayerReasonCode =
  | 'RING_STRONG'
  | 'RING'
  | 'RING_MULTI'
  | 'SHARED_IP'
  | 'SHARED_DEVICE'
  | 'BURST'
  | 'PRE_SCORE_STRONG'
  | 'PRE_SCORE'
  | 'PRE_SCORE_ATTEMPTS'
  | 'POST_SCORE'
  | 'POST_SCORE_STRONG'
  | 'PRE_MOVE'
  | 'PRE_MOVE_STRONG'
  | 'TIMING_MULTI';

export interface SystemPlayerReasonMeta {
  readonly code: SystemPlayerReasonCode;
  readonly name: string;
  readonly points: number;
  readonly active: boolean;
  readonly audience: 'all' | 'staff';
  readonly notes?: string;
}

/**
 * Official 14-code upstream `xu` matrix from `index-CYul3X2D.js`.
 * Note: `RING` is not added to `RING_STRONG`; `SHARED_IP`/`SHARED_DEVICE` count only with
 * `RING`/`RING_STRONG`; `PRE_SCORE_ATTEMPTS` is never a sole reason; `TIMING_MULTI` is marked
 * "not active yet"; `POST_SCORE*` and `PRE_MOVE*` currently add `0` points.
 */
export const SYSTEM_PLAYER_REASONS: Readonly<
  Record<SystemPlayerReasonCode, SystemPlayerReasonMeta>
> = {
  RING_STRONG: {
    code: 'RING_STRONG',
    name: 'Strongly in step with another account',
    points: 60,
    active: true,
    audience: 'all',
  },
  RING: {
    code: 'RING',
    name: 'In step with another account',
    points: 35,
    active: true,
    audience: 'all',
    notes: 'not added to RING_STRONG',
  },
  RING_MULTI: {
    code: 'RING_MULTI',
    name: 'In step with several accounts',
    points: 15,
    active: true,
    audience: 'all',
  },
  SHARED_IP: {
    code: 'SHARED_IP',
    name: 'Shares an IP with a linked account',
    points: 15,
    active: true,
    audience: 'all',
    notes: 'counts only with RING or RING_STRONG',
  },
  SHARED_DEVICE: {
    code: 'SHARED_DEVICE',
    name: 'Shares a device with a linked account',
    points: 25,
    active: true,
    audience: 'all',
    notes: 'counts only with RING or RING_STRONG',
  },
  BURST: {
    code: 'BURST',
    name: 'Repeated bet bursts',
    points: 30,
    active: true,
    audience: 'all',
    notes: '3+ accepted bets on one selection within 2s on 5+ occasions in 90 days',
  },
  PRE_SCORE_STRONG: {
    code: 'PRE_SCORE_STRONG',
    name: 'Bets just before goals (strong)',
    points: 55,
    active: true,
    audience: 'all',
  },
  PRE_SCORE: {
    code: 'PRE_SCORE',
    name: 'Bets just before goals',
    points: 35,
    active: true,
    audience: 'all',
  },
  PRE_SCORE_ATTEMPTS: {
    code: 'PRE_SCORE_ATTEMPTS',
    name: 'Attempts just before goals',
    points: 20,
    active: true,
    audience: 'all',
    notes: 'never the only reason',
  },
  POST_SCORE: {
    code: 'POST_SCORE',
    name: 'Bets just after goals at the old price',
    points: 0,
    active: false,
    audience: 'all',
    notes: 'adds no points today',
  },
  POST_SCORE_STRONG: {
    code: 'POST_SCORE_STRONG',
    name: 'Bets just after goals at the old price (strong)',
    points: 0,
    active: false,
    audience: 'all',
    notes: 'adds no points today',
  },
  PRE_MOVE: {
    code: 'PRE_MOVE',
    name: 'Bets just before line moves',
    points: 0,
    active: false,
    audience: 'all',
    notes: 'adds no points today',
  },
  PRE_MOVE_STRONG: {
    code: 'PRE_MOVE_STRONG',
    name: 'Bets just before line moves (strong)',
    points: 0,
    active: false,
    audience: 'all',
    notes: 'adds no points today',
  },
  TIMING_MULTI: {
    code: 'TIMING_MULTI',
    name: 'More than one timing pattern',
    points: 10,
    active: false,
    audience: 'all',
    notes: 'not active yet',
  },
};

export const SYSTEM_PLAYER_REASON_CODES = Object.keys(
  SYSTEM_PLAYER_REASONS,
) as readonly SystemPlayerReasonCode[];

export type SystemPlayerTimingLabel =
  'BOT+SYSTEM_PLAYER' | 'BOT' | 'SYSTEM_PLAYER' | 'UNDETERMINED' | 'NONE' | 'SUSPECTED_BOTS';

export const SYSTEM_PLAYER_TIMING_LABELS: Readonly<
  Record<
    SystemPlayerTimingLabel,
    {
      readonly name: string;
      readonly audience: 'staff';
      readonly filterOnly: boolean;
    }
  >
> = {
  'BOT+SYSTEM_PLAYER': {
    name: 'Suspected bot and system player',
    audience: 'staff',
    filterOnly: false,
  },
  BOT: { name: 'Suspected bot', audience: 'staff', filterOnly: false },
  SYSTEM_PLAYER: { name: 'System player', audience: 'staff', filterOnly: false },
  UNDETERMINED: { name: 'Unclear', audience: 'staff', filterOnly: false },
  NONE: { name: 'No timing pattern', audience: 'staff', filterOnly: false },
  SUSPECTED_BOTS: { name: 'Suspected bots (any)', audience: 'staff', filterOnly: true },
};

/**
 * Mirrors upstream `AMe` / `DMe` access gate:
 * `reports/system-players` is exposed only when `!agentName && flavor !== "prematch"`.
 */
export function canAccessSystemPlayers(ctx: {
  readonly agentName?: string | null;
  readonly flavor?: string | null;
}): boolean {
  const hasAgent = typeof ctx.agentName === 'string' && ctx.agentName.trim() !== '';
  const flavor = typeof ctx.flavor === 'string' ? ctx.flavor.trim().toLowerCase() : '';
  return !hasAgent && flavor !== 'prematch';
}

/**
 * Computes the active upstream point total from a list of reason codes following the
 * documented upstream interaction rules:
 *   - `RING` is skipped when `RING_STRONG` is already present.
 *   - `SHARED_IP` and `SHARED_DEVICE` count only when `RING` or `RING_STRONG` is present.
 *   - `TIMING_MULTI` (not active yet) and 0-point info-only codes contribute `0`.
 *   - Unknown codes are preserved in `unknownReasons` without throwing.
 */
export function scoreSystemPlayerReasons(rawReasons: readonly unknown[]): {
  readonly points: number;
  readonly knownReasons: readonly SystemPlayerReasonCode[];
  readonly unknownReasons: readonly string[];
} {
  const knownSet = new Set<SystemPlayerReasonCode>();
  const unknownSet = new Set<string>();
  for (const item of rawReasons) {
    if (typeof item !== 'string') continue;
    const code = item.trim();
    if (!code) continue;
    if (code in SYSTEM_PLAYER_REASONS) {
      knownSet.add(code as SystemPlayerReasonCode);
    } else {
      unknownSet.add(code);
    }
  }

  const hasRing = knownSet.has('RING') || knownSet.has('RING_STRONG');
  let points = 0;
  for (const code of knownSet) {
    const meta = SYSTEM_PLAYER_REASONS[code];
    if (!meta.active) continue;
    if (code === 'RING' && knownSet.has('RING_STRONG')) continue;
    if ((code === 'SHARED_IP' || code === 'SHARED_DEVICE') && !hasRing) continue;
    points += meta.points;
  }

  return {
    points,
    knownReasons: [...knownSet].sort(),
    unknownReasons: [...unknownSet].sort(),
  };
}

export interface NormalizedSystemPlayerRow {
  readonly userId: string;
  readonly playerName: string;
  readonly partnerId: number | null;
  readonly status: string;
  readonly timingLabel: string | null;
  readonly reasons: readonly SystemPlayerReasonCode[];
  readonly unknownReasons: readonly string[];
  readonly computedPoints: number;
}

export function normalizeSystemPlayerRow(raw: unknown): NormalizedSystemPlayerRow | null {
  if (!isPlainRecord(raw)) return null;
  const rawUserId = raw.userId ?? raw.id;
  if (typeof rawUserId !== 'string' && typeof rawUserId !== 'number') return null;
  const userId = String(rawUserId).trim();
  if (!userId) return null;

  const partnerNum =
    raw.partnerId === null || raw.partnerId === undefined || raw.partnerId === ''
      ? null
      : Number(raw.partnerId);
  const partnerId = partnerNum !== null && Number.isInteger(partnerNum) ? partnerNum : null;
  const scored = scoreSystemPlayerReasons(Array.isArray(raw.reasons) ? raw.reasons : []);

  return {
    userId,
    playerName: typeof raw.playerName === 'string' ? raw.playerName : '',
    partnerId,
    status: typeof raw.status === 'string' ? raw.status : '',
    timingLabel:
      typeof raw.timingLabel === 'string' && raw.timingLabel.trim() !== '' ? raw.timingLabel : null,
    reasons: scored.knownReasons,
    unknownReasons: scored.unknownReasons,
    computedPoints: scored.points,
  };
}

export type SystemPlayerAutomationSignCode =
  'SUB_SECOND' | 'LONG_DAYS' | 'FAST_RETRY' | 'REACTION_CONSISTENT' | 'BURST';

/** Official staff-only `JZ` automation signs from `index-CYul3X2D.js`. */
export const SYSTEM_PLAYER_AUTOMATION_SIGNS: Readonly<
  Record<SystemPlayerAutomationSignCode, { readonly name: string; readonly threshold: string }>
> = {
  SUB_SECOND: {
    name: 'Sub-second bets',
    threshold: '>= 5% of consecutive bets < 1s apart',
  },
  LONG_DAYS: {
    name: 'Long betting days',
    threshold: 'bets in >= 16 distinct UTC hours on >= 5 days',
  },
  FAST_RETRY: {
    name: 'Fast retries',
    threshold: 'resubmits same selection within 2s of rejection in >= 20% of cases (min 20)',
  },
  REACTION_CONSISTENT: {
    name: 'Machine-steady timing',
    threshold: 'pre-goal offset IQR <= 3s over >= 8 hits',
  },
  BURST: {
    name: 'Bet bursts',
    threshold: '>= 3 accepted bets on one selection within 2s on >= 5 occasions in 90 days',
  },
};

export type SystemPlayerTimingSignalCode =
  'PRE_SCORE_ACC' | 'PRE_SCORE_ATT' | 'POST_SCORE' | 'PRE_MOVE';

/** Official staff-only `RV` timing signal codes from `index-CYul3X2D.js`. */
export const SYSTEM_PLAYER_TIMING_SIGNALS: Readonly<Record<SystemPlayerTimingSignalCode, string>> =
  {
    PRE_SCORE_ACC: 'Pre-score (accepted)',
    PRE_SCORE_ATT: 'Pre-score (attempts)',
    POST_SCORE: 'Post-score',
    PRE_MOVE: 'Pre-move',
  };

/** Official `HP` (automation) and `zP` (co-betting ring) telemetry field names. */
export interface SystemPlayerTelemetryMetrics {
  readonly wagers: number | null;
  readonly shareGapUnder1s: number | null;
  readonly longDays: number | null;
  readonly fastRetryShare: number | null;
  readonly medGapSec: number | null;
  readonly events500: number | null;
  readonly weighted500: number | null;
  readonly overlap: number | null;
  readonly lift: number | null;
  readonly bursts: number | null;
}

function optionalMetric(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function extractSystemPlayerMetrics(raw: unknown): SystemPlayerTelemetryMetrics {
  const rec = isPlainRecord(raw) ? raw : {};
  return {
    wagers: optionalMetric(rec.wagers),
    shareGapUnder1s: optionalMetric(rec.shareGapUnder1s),
    longDays: optionalMetric(rec.longDays),
    fastRetryShare: optionalMetric(rec.fastRetryShare),
    medGapSec: optionalMetric(rec.medGapSec),
    events500: optionalMetric(rec.events500),
    weighted500: optionalMetric(rec.weighted500),
    overlap: optionalMetric(rec.overlap),
    lift: optionalMetric(rec.lift),
    bursts: optionalMetric(rec.bursts),
  };
}
