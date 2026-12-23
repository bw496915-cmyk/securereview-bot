import { createHash } from 'node:crypto';

export interface RingClusterIdInput {
  agents: string | readonly string[];
  userGroups: string | readonly string[];
  dedicatedIps: string | readonly string[];
  members: string | readonly string[];
}

export interface PpmChainIdInput {
  agents: string | readonly string[];
  dedicatedIps: string | readonly string[];
  sharedGroups: string | readonly string[];
  members: string | readonly string[];
}

export const RING_CLUSTER_ID_RE = /^RING-(?:[A-Z0-9][A-Z0-9_]{0,14}-[A-F0-9]{4}|\d+)$/i;
export const PPM_CHAIN_ID_RE = /^PPM-CHAIN-(?:[A-Z0-9][A-Z0-9_]{0,14}-[A-F0-9]{4}|\d+)$/i;
export const PPM_AGENT_CLUSTER_ID_RE = /^PPM-(?:AGENT-[A-Z0-9][A-Z0-9_]{0,19}|CLUSTER-\d+)$/i;

export const RING_CLUSTER_ID_FIND_RE = /\bRING-(?:[A-Z0-9][A-Z0-9_]{0,14}-[A-F0-9]{4}|\d+)\b/i;
export const PPM_CHAIN_ID_FIND_RE = /\bPPM-CHAIN-(?:[A-Z0-9][A-Z0-9_]{0,14}-[A-F0-9]{4}|\d+)\b/i;

function normalizeList(input: string | readonly string[]): string[] {
  const raw = typeof input === 'string' ? input.split(/[;,]/) : input;
  const unique = new Set<string>();
  for (const item of raw) {
    const trimmed = item.trim();
    if (trimmed) unique.add(trimmed);
  }
  return [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function sanitizeIdToken(raw: string, maxLen = 10): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  const sliced = cleaned.slice(0, maxLen).replace(/_+$/g, '');
  return sliced || 'CLUSTER';
}

function ipAnchorSlug(ip: string): string {
  const parts = ip.trim().split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    return sanitizeIdToken(`IP${parts[2]}_${parts[3]}`, 10);
  }
  return sanitizeIdToken(`IP${ip}`, 10);
}

function shortStableHash(canonicalFingerprint: string): string {
  return createHash('sha256')
    .update(canonicalFingerprint)
    .digest('hex')
    .slice(0, 4)
    .toUpperCase();
}

/**
 * Deterministic, content-derived gsLive linkage ring ID (`RING-<ANCHOR>-<HEX4>`).
 * Invariant to profit sorting, rank order, and input member ordering.
 */
export function buildRingClusterId(input: RingClusterIdInput, disambiguator?: string): string {
  const agents = normalizeList(input.agents).map((a) => a.toUpperCase());
  const userGroups = normalizeList(input.userGroups);
  const dedicatedIps = normalizeList(input.dedicatedIps);
  const members = normalizeList(input.members).map((m) => m.toUpperCase());

  let anchor = 'UNK';
  if (agents.length === 1) {
    anchor = sanitizeIdToken(agents[0] ?? '', 10);
  } else if (userGroups.length > 0) {
    anchor = `GRP${sanitizeIdToken(userGroups[0] ?? '', 7)}`;
  } else if (dedicatedIps.length > 0) {
    anchor = ipAnchorSlug(dedicatedIps[0] ?? '');
  } else if (members.length > 0) {
    anchor = sanitizeIdToken(members[0] ?? '', 10);
  }

  let fingerprint: string;
  if (dedicatedIps.length > 0) {
    fingerprint = `ring|ip:${dedicatedIps.join(',')}`;
  } else if (userGroups.length > 0) {
    fingerprint = `ring|grp:${userGroups.join(',')}|ag:${agents.join(',')}`;
  } else {
    fingerprint = `ring|mem:${members.join(',')}`;
  }
  if (disambiguator) {
    fingerprint += `|d:${disambiguator}`;
  }

  return `RING-${anchor}-${shortStableHash(fingerprint)}`;
}

/**
 * Assigns unique, deterministic ring IDs across a batch of clusters without
 * depending on the input array's sort order.
 */
export function assignRingClusterIds<T extends RingClusterIdInput>(items: readonly T[]): string[] {
  const baseIds = items.map((item) => buildRingClusterId(item));
  const counts = new Map<string, number>();
  for (const id of baseIds) counts.set(id, (counts.get(id) ?? 0) + 1);

  return items.map((item, idx) => {
    const base = baseIds[idx]!;
    if ((counts.get(base) ?? 0) <= 1) return base;
    const memberSig = normalizeList(item.members)
      .map((m) => m.toUpperCase())
      .join(',');
    return buildRingClusterId(item, `mem:${memberSig}`);
  });
}

/**
 * Deterministic, content-derived PPM firing chain ID (`PPM-CHAIN-<ANCHOR>-<HEX4>`).
 * Invariant to edge-match sorting, firing order, and P&L changes.
 */
export function buildPpmChainId(input: PpmChainIdInput, disambiguator?: string): string {
  const agents = normalizeList(input.agents).map((a) => a.toUpperCase());
  const dedicatedIps = normalizeList(input.dedicatedIps);
  const sharedGroups = normalizeList(input.sharedGroups);
  const members = normalizeList(input.members).map((m) => m.toUpperCase());

  let anchor = 'UNK';
  if (agents.length > 0) {
    anchor = sanitizeIdToken(agents[0] ?? '', 10);
  } else if (sharedGroups.length > 0) {
    anchor = `GRP${sanitizeIdToken(sharedGroups[0] ?? '', 7)}`;
  } else if (dedicatedIps.length > 0) {
    anchor = ipAnchorSlug(dedicatedIps[0] ?? '');
  } else if (members.length > 0) {
    anchor = sanitizeIdToken(members[0] ?? '', 10);
  }

  let fingerprint: string;
  if (dedicatedIps.length > 0) {
    fingerprint = `ppm-chain|ip:${dedicatedIps.join(',')}`;
  } else if (sharedGroups.length > 0 || agents.length > 0) {
    fingerprint = `ppm-chain|ag:${agents.join(',')}|grp:${sharedGroups.join(',')}|mem:${members.join(',')}`;
  } else {
    fingerprint = `ppm-chain|mem:${members.join(',')}`;
  }
  if (disambiguator) {
    fingerprint += `|d:${disambiguator}`;
  }

  return `PPM-CHAIN-${anchor}-${shortStableHash(fingerprint)}`;
}

/**
 * Assigns unique, deterministic PPM chain IDs across a batch of chains without
 * depending on the input array's sort order.
 */
export function assignPpmChainIds<T extends PpmChainIdInput>(items: readonly T[]): string[] {
  const baseIds = items.map((item) => buildPpmChainId(item));
  const counts = new Map<string, number>();
  for (const id of baseIds) counts.set(id, (counts.get(id) ?? 0) + 1);

  return items.map((item, idx) => {
    const base = baseIds[idx]!;
    if ((counts.get(base) ?? 0) <= 1) return base;
    const memberSig = normalizeList(item.members)
      .map((m) => m.toUpperCase())
      .join(',');
    return buildPpmChainId(item, `mem:${memberSig}`);
  });
}

/**
 * Deterministic microstructure PPM same-agent cluster ID (`PPM-AGENT-<SLUG>`).
 */
export function buildPpmAgentClusterId(agent: string): string {
  return `PPM-AGENT-${sanitizeIdToken(agent, 18)}`;
}

export function isRingClusterId(text: string): boolean {
  return RING_CLUSTER_ID_RE.test(text.trim());
}

export function isPpmChainId(text: string): boolean {
  return PPM_CHAIN_ID_RE.test(text.trim());
}

export function isRingOrChainId(text: string): boolean {
  const trimmed = text.trim();
  return (
    RING_CLUSTER_ID_RE.test(trimmed) ||
    PPM_CHAIN_ID_RE.test(trimmed) ||
    PPM_AGENT_CLUSTER_ID_RE.test(trimmed)
  );
}

export function extractRingClusterId(text: string): string | null {
  const match = text.match(RING_CLUSTER_ID_FIND_RE);
  return match ? match[0].toUpperCase() : null;
}

export function extractPpmChainId(text: string): string | null {
  const match = text.match(PPM_CHAIN_ID_FIND_RE);
  return match ? match[0].toUpperCase() : null;
}
