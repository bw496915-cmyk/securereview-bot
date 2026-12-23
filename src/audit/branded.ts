/**
 * Zero-runtime-overhead nominal (branded) types for sportsbook audit entities,
 * strictly separated value metrics, and dynamically derived audit windows.
 */
declare const BRAND: unique symbol;

export type Brand<T, Name extends string> = T & { readonly [BRAND]: Name };

// Entity identity brands (prevents mixing raw handles with canonical stems, agents, or events)
export type PlayerId = Brand<string, 'PlayerId'>;
export type CanonicalStem = Brand<string, 'CanonicalStem'>;
export type AgentId = Brand<string, 'AgentId'>;
export type EventId = Brand<string, 'EventId'>;
export type MarketId = Brand<string, 'MarketId'>;
export type TicketId = Brand<string, 'TicketId'>;

// Strictly separated value & timing brands (prevents conflating slippage with closing CLV or EV)
export type UsdAmount = Brand<number, 'UsdAmount'>;
export type UnixSec = Brand<number, 'UnixSec'>;
export type Seconds = Brand<number, 'Seconds'>;
export type SlippageBps = Brand<number, 'SlippageBps'>;
export type EvEdgeBps = Brand<number, 'EvEdgeBps'>;
export type ClosingClvBps = Brand<number, 'ClosingClvBps'>;
export type Score0To100 = Brand<number, 'Score0To100'>;

export function asPlayerId(raw: string): PlayerId {
  return raw.trim().toUpperCase() as PlayerId;
}

export function toCanonicalStem(raw: string): CanonicalStem {
  const u = raw.trim().toUpperCase();
  const s = u.replace(/_\d+$/, '');
  return (s || u) as CanonicalStem;
}

export function asAgentId(raw: string): AgentId {
  return raw.trim().toUpperCase() as AgentId;
}

export function asEventId(raw: string): EventId {
  return raw.trim() as EventId;
}

export function asMarketId(raw: string): MarketId {
  return raw.trim() as MarketId;
}

export function asTicketId(raw: string): TicketId {
  return raw.trim() as TicketId;
}

export function asUsd(n: number): UsdAmount {
  return (Number.isFinite(n) ? n : 0) as UsdAmount;
}

export function asUnixSec(n: number): UnixSec {
  return Math.floor(Number.isFinite(n) ? n : 0) as UnixSec;
}

export function asSeconds(n: number): Seconds {
  return (Number.isFinite(n) ? n : 0) as Seconds;
}

export function asSlippageBps(n: number): SlippageBps {
  return (Number.isFinite(n) ? n : 0) as SlippageBps;
}

export function asEvEdgeBps(n: number): EvEdgeBps {
  return (Number.isFinite(n) ? n : 0) as EvEdgeBps;
}

export function asClosingClvBps(n: number): ClosingClvBps {
  return (Number.isFinite(n) ? n : 0) as ClosingClvBps;
}

export function asScore0To100(n: number): Score0To100 {
  if (!Number.isFinite(n)) return 0 as Score0To100;
  return Math.max(0, Math.min(100, Math.round(n))) as Score0To100;
}

export type UserGroupId = Brand<string, 'UserGroupId'>;
export type ExactPValue = Brand<number, 'ExactPValue'>;
export type TopWinShareBps = Brand<number, 'TopWinShareBps'>;

export function asUserGroupId(raw: string | number): UserGroupId {
  return String(raw).trim() as UserGroupId;
}

export function asExactPValue(n: number): ExactPValue {
  if (!Number.isFinite(n)) return 1 as ExactPValue;
  return Math.max(0, Math.min(1, n)) as ExactPValue;
}

export function asTopWinShareBps(n: number): TopWinShareBps {
  if (!Number.isFinite(n)) return 10_000 as TopWinShareBps;
  return Math.max(0, Math.min(10_000, Math.round(n))) as TopWinShareBps;
}

export function shareToTopWinBps(share01: number): TopWinShareBps {
  return asTopWinShareBps(share01 * 10_000);
}

export function isoToUnixSec(iso: string | null | undefined): UnixSec | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000) as UnixSec;
}

/**
 * Derives the Manager Tools query window dynamically from the audit run summary
 * instead of relying on hardcoded Unix timestamps that go stale on new exports.
 */
export function deriveAuditWindowSec(summary: {
  analysisFrom?: string | null;
  analysisTo?: string | null;
  reportReconciliation?: { from?: string; to?: string } | null;
}): { from: UnixSec | null; to: UnixSec | null } {
  const from =
    isoToUnixSec(summary.reportReconciliation?.from) ?? isoToUnixSec(summary.analysisFrom);
  const to = isoToUnixSec(summary.reportReconciliation?.to) ?? isoToUnixSec(summary.analysisTo);
  return { from, to };
}
