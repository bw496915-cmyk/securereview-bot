import { assignRingClusterIds } from './cluster-id.ts';
import { clamp, round, safeDivide } from './math.ts';
import { isScorableTicket } from './scoring.ts';
import type { NormalizedTicket, PlayerScore, Severity } from './types.ts';

export type IpClassification = 'dedicated' | 'relay_or_nat';

export interface LinkageEdgeRow {
  playerA: string;
  severityA: Severity | 'none' | 'watch';
  agentA: string;
  profitA: number;
  playerB: string;
  severityB: Severity | 'none' | 'watch';
  agentB: string;
  profitB: number;
  combinedProfit: number;
  confidenceScore: number;
  confidenceTier: 'high' | 'medium' | 'low';
  primarySignal: string;
  signals: string;
  dedicatedIps: string;
  relayIps: string;
  sharedGroups: string;
  sameAgent: boolean;
  handleStem: string;
  syncCoBets: number;
  minCoBetDeltaSec: number | null;
}

export interface LinkageClusterRow {
  clusterId: string;
  label: string;
  memberCount: number;
  flaggedCount: number;
  shadowCount: number;
  shadowProfitableCount: number;
  totalTickets: number;
  totalRisk: number;
  flaggedProfit: number;
  shadowProfit: number;
  combinedProfit: number;
  combinedRoi: number;
  agents: string;
  userGroups: string;
  dedicatedIps: string;
  signals: string;
  members: string;
}

export interface ShadowPeerRow {
  playerId: string;
  userId: string;
  agent: string;
  userGroupIds: string;
  tickets: number;
  wins: number;
  risk: number;
  profit: number;
  roi: number;
  winZ: number;
  suspectedBot: boolean;
  role: 'profitable_shadow' | 'suspected_bot' | 'bridge_peer';
  whyUnflagged: string;
  linkedFlaggedPlayers: string;
  maxConfidence: number;
  signals: string;
  sharedDedicatedIps: string;
  syncCoBets: number;
}

export interface LinkageSummary {
  clusters: number;
  edges: number;
  highConfidenceEdges: number;
  dedicatedIpEdges: number;
  relayIpEdges: number;
  syncCoBetEdges: number;
  shadowPeers: number;
  profitableShadowPeers: number;
  shadowCombinedProfit: number;
  suspectedBotAccounts: number;
}

export interface LinkageReport {
  edges: LinkageEdgeRow[];
  clusters: LinkageClusterRow[];
  shadowPeers: ShadowPeerRow[];
  summary: LinkageSummary;
}

// Hard sanity caps only; large shared-IP / busy-market groups are often the strongest ring evidence,
// so keep them well above normal household/office NAT degrees instead of silently skipping them.
const MAX_SHARED_IP_ACCOUNTS = 200;
const MAX_LINE_BETS_PER_MARKET = 150;

const RELAY_OR_CGNAT_PREFIXES = [
  '104.28.', // Cloudflare / iCloud Private Relay
  '146.75.', // Fastly / iCloud Private Relay
  '140.248.', // Akamai / iCloud Private Relay
  '172.224.',
  '172.225.',
  '172.226.',
];

export function isKnownRelayOrCgnatIp(ip: string): boolean {
  const trimmed = ip.trim();
  if (!trimmed) return false;
  for (const prefix of RELAY_OR_CGNAT_PREFIXES) {
    if (trimmed.startsWith(prefix)) return true;
  }
  const parts = trimmed.split('.').map((p) => Number(p));
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a = 0, b = 0] = parts;
    // T-Mobile US CGNAT (172.56.0.0/14 -> 172.56..172.59)
    if (a === 172 && b >= 56 && b <= 59) return true;
    // RFC 6598 Carrier-Grade NAT (100.64.0.0/10 -> 100.64..100.127)
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function classifySharedIp(ip: string, accountDegree: number): IpClassification {
  if (accountDegree > 5 || isKnownRelayOrCgnatIp(ip)) return 'relay_or_nat';
  return 'dedicated';
}

export function extractHandleStem(playerId: string): string {
  const match = /^([A-Za-z]{3,})\d+[A-Za-z0-9_]*$/.exec(playerId.trim());
  return match?.[1] ? match[1].toUpperCase() : '';
}

function isFlaggedSeverity(severity: string): boolean {
  return severity === 'high' || severity === 'medium' || severity === 'low' || severity === 'watch';
}

function pairKey(a: string, b: string): [string, string, string] {
  return a < b ? [a, b, a + '|' + b] : [b, a, b + '|' + a];
}

interface PlayerNodeInfo {
  playerId: string;
  userId: string;
  agent: string;
  severity: Severity | 'none' | 'watch';
  tickets: number;
  wins: number;
  risk: number;
  profit: number;
  roi: number;
  winZ: number;
  ips: Set<string>;
  groups: Set<string>;
  suspectedBot: boolean;
  stem: string;
}

export function buildLinkageReport(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
  minTicketsForPlayer = 20,
): LinkageReport {
  const scoreMap = new Map(playerScores.map((s) => [s.playerId, s]));
  const nodes = new Map<string, PlayerNodeInfo>();
  const ipPlayers = new Map<string, Set<string>>();
  const groupPlayers = new Map<string, Set<string>>();
  const agentPlayers = new Map<string, Set<string>>();
  const lineBets = new Map<string, Array<{ playerId: string; time: number; ticketId: string }>>();

  for (const score of playerScores) {
    nodes.set(score.playerId, {
      playerId: score.playerId,
      userId: score.userId,
      agent: score.agent,
      severity: score.severity,
      tickets: score.tickets,
      wins: score.wins,
      risk: score.risk,
      profit: score.profit,
      roi: score.roi,
      winZ: score.winZ,
      ips: new Set<string>(),
      groups: new Set<string>(),
      suspectedBot: false,
      stem: extractHandleStem(score.playerId),
    });
  }

  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    let node = nodes.get(ticket.playerId);
    if (!node) {
      const s = scoreMap.get(ticket.playerId);
      node = {
        playerId: ticket.playerId,
        userId: ticket.userId,
        agent: ticket.agent,
        severity: s?.severity ?? 'none',
        tickets: s?.tickets ?? 0,
        wins: s?.wins ?? 0,
        risk: s?.risk ?? 0,
        profit: s?.profit ?? 0,
        roi: s?.roi ?? 0,
        winZ: s?.winZ ?? 0,
        ips: new Set<string>(),
        groups: new Set<string>(),
        suspectedBot: false,
        stem: extractHandleStem(ticket.playerId),
      };
      nodes.set(ticket.playerId, node);
    }
    if (ticket.isSuspectedBot) node.suspectedBot = true;
    if (node.agent) {
      const set = agentPlayers.get(node.agent) ?? new Set<string>();
      set.add(node.playerId);
      agentPlayers.set(node.agent, set);
    }
    for (const ip of ticket.ipAddresses) {
      node.ips.add(ip);
      const set = ipPlayers.get(ip) ?? new Set<string>();
      set.add(node.playerId);
      ipPlayers.set(ip, set);
    }
    for (const group of ticket.userGroupIds) {
      node.groups.add(group);
      const set = groupPlayers.get(group) ?? new Set<string>();
      set.add(node.playerId);
      groupPlayers.set(group, set);
    }

    const betTime = ticket.logTime ?? ticket.eventStartTime ?? null;
    if (betTime !== null) {
      for (const leg of ticket.legs) {
        if (!leg.eventId) continue;
        const lineStr = Number.isFinite(leg.line) ? String(round(leg.line, 2)) : 'na';
        const key = leg.eventId + '|' + leg.marketId + '|' + leg.period + '|' + lineStr;
        const list = lineBets.get(key) ?? [];
        list.push({
          playerId: ticket.playerId,
          time: leg.logTime ?? betTime,
          ticketId: ticket.ticketId,
        });
        lineBets.set(key, list);
      }
    }
  }

  interface PairAccum {
    a: string;
    b: string;
    dedicatedIps: Set<string>;
    relayIps: Set<string>;
    sharedGroups: Set<string>;
    syncEvents: Set<string>;
    minDeltaSec: number | null;
  }

  const pairs = new Map<string, PairAccum>();
  const ensurePair = (p1: string, p2: string): PairAccum => {
    const [a, b, key] = pairKey(p1, p2);
    let entry = pairs.get(key);
    if (!entry) {
      entry = {
        a,
        b,
        dedicatedIps: new Set<string>(),
        relayIps: new Set<string>(),
        sharedGroups: new Set<string>(),
        syncEvents: new Set<string>(),
        minDeltaSec: null,
      };
      pairs.set(key, entry);
    }
    return entry;
  };

  // 1. Shared IPs (dedicated vs relay/CGNAT)
  for (const [ip, memberSet] of ipPlayers) {
    if (memberSet.size < 2 || memberSet.size > MAX_SHARED_IP_ACCOUNTS) continue;
    const cls = classifySharedIp(ip, memberSet.size);
    const members = [...memberSet];
    const hasRelevant =
      cls === 'dedicated'
        ? members.some(
            (m) =>
              isFlaggedSeverity(nodes.get(m)?.severity ?? 'none') ||
              (nodes.get(m)?.suspectedBot ?? false),
          )
        : members.some((m) => isFlaggedSeverity(nodes.get(m)?.severity ?? 'none'));
    if (!hasRelevant) continue;

    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        const m1 = members[i]!;
        const m2 = members[j]!;
        const n1 = nodes.get(m1);
        const n2 = nodes.get(m2);
        if (!n1 || !n2) continue;
        // For relay/NAT IPs, only record pairs involving at least one flagged account
        if (
          cls === 'relay_or_nat' &&
          !isFlaggedSeverity(n1.severity) &&
          !isFlaggedSeverity(n2.severity)
        ) {
          continue;
        }
        const p = ensurePair(m1, m2);
        if (cls === 'dedicated') p.dedicatedIps.add(ip);
        else p.relayIps.add(ip);
      }
    }
  }

  // 2. Shared User Groups among flagged accounts
  for (const [gid, memberSet] of groupPlayers) {
    const flaggedInGroup = [...memberSet].filter((m) =>
      isFlaggedSeverity(nodes.get(m)?.severity ?? 'none'),
    );
    if (flaggedInGroup.length >= 2) {
      for (let i = 0; i < flaggedInGroup.length; i += 1) {
        for (let j = i + 1; j < flaggedInGroup.length; j += 1) {
          ensurePair(flaggedInGroup[i]!, flaggedInGroup[j]!).sharedGroups.add(gid);
        }
      }
    }
  }

  // 3. Same-agent pairs where BOTH accounts are flagged (do not pull unflagged PPH agent-sheet customers without IP or co-bet overlap)
  for (const [, memberSet] of agentPlayers) {
    const flaggedMembers = [...memberSet].filter((m) =>
      isFlaggedSeverity(nodes.get(m)?.severity ?? 'none'),
    );
    if (flaggedMembers.length < 2) continue;
    for (let i = 0; i < flaggedMembers.length; i += 1) {
      for (let j = i + 1; j < flaggedMembers.length; j += 1) {
        ensurePair(flaggedMembers[i]!, flaggedMembers[j]!);
      }
    }
  }

  // 4. Synchronized co-betting (exact eventId|marketId|period|line within <= 180s)
  for (const [lineKey, bets] of lineBets) {
    if (bets.length < 2 || bets.length > MAX_LINE_BETS_PER_MARKET) continue;
    const hasFlagged = bets.some((b) =>
      isFlaggedSeverity(nodes.get(b.playerId)?.severity ?? 'none'),
    );
    if (!hasFlagged) continue;
    const eventMarketKey = lineKey.split('|').slice(0, 2).join('|');
    for (let i = 0; i < bets.length; i += 1) {
      for (let j = i + 1; j < bets.length; j += 1) {
        const b1 = bets[i]!;
        const b2 = bets[j]!;
        if (b1.playerId === b2.playerId) continue;
        const delta = Math.abs(b1.time - b2.time);
        if (delta > 180) continue;
        const n1 = nodes.get(b1.playerId);
        const n2 = nodes.get(b2.playerId);
        if (!n1 || !n2) continue;
        if (!isFlaggedSeverity(n1.severity) && !isFlaggedSeverity(n2.severity)) continue;
        const p = ensurePair(b1.playerId, b2.playerId);
        p.syncEvents.add(eventMarketKey);
        p.minDeltaSec = p.minDeltaSec === null ? delta : Math.min(p.minDeltaSec, delta);
      }
    }
  }

  // Enrich any existing pair with shared group overlap even if only one was flagged
  for (const p of pairs.values()) {
    const na = nodes.get(p.a);
    const nb = nodes.get(p.b);
    if (!na || !nb) continue;
    for (const g of na.groups) {
      if (nb.groups.has(g)) p.sharedGroups.add(g);
    }
  }

  const edges: LinkageEdgeRow[] = [];
  for (const p of pairs.values()) {
    const na = nodes.get(p.a);
    const nb = nodes.get(p.b);
    if (!na || !nb) continue;
    const syncCoBets = p.syncEvents.size;
    const sameAgent = Boolean(na.agent && na.agent === nb.agent);
    const handleStem = na.stem && na.stem === nb.stem ? na.stem : '';
    const bothFlagged = isFlaggedSeverity(na.severity) && isFlaggedSeverity(nb.severity);

    // Filter out noisy single co-bet pairs unless another structural signal exists
    const hasStructural =
      p.dedicatedIps.size > 0 ||
      p.relayIps.size > 0 ||
      (bothFlagged && p.sharedGroups.size > 0) ||
      (sameAgent && (Boolean(handleStem) || bothFlagged));
    if (!hasStructural && syncCoBets < 3) continue;

    let rawScore = 0;
    const signals: string[] = [];
    if (p.dedicatedIps.size > 0) {
      rawScore += 55 + Math.min(10, (p.dedicatedIps.size - 1) * 5);
      signals.push('dedicated_ip');
    }
    if (sameAgent) {
      rawScore += 20;
      signals.push('same_agent');
    }
    if (handleStem && (p.dedicatedIps.size > 0 || !sameAgent || bothFlagged || syncCoBets >= 2)) {
      rawScore += 18;
      signals.push('handle_family:' + handleStem + '*');
    }
    if (p.sharedGroups.size > 0) {
      rawScore += bothFlagged ? 38 : 12;
      signals.push(bothFlagged ? 'flagged_user_group' : 'same_user_group');
    }
    if (syncCoBets >= 2) {
      rawScore += Math.min(45, syncCoBets * 11);
      signals.push('sync_cobet:' + syncCoBets);
    }
    if (p.relayIps.size > 0) {
      rawScore += p.dedicatedIps.size > 0 ? 5 : 14 + Math.min(8, (p.relayIps.size - 1) * 4);
      signals.push('relay_or_nat_ip');
    }
    if (na.profit > 0 && nb.profit > 0 && (p.dedicatedIps.size > 0 || handleStem || bothFlagged)) {
      rawScore += 6;
      signals.push('both_profitable');
    }

    const confidenceScore = Math.round(clamp(rawScore, 1, 100));
    const confidenceTier: 'high' | 'medium' | 'low' =
      confidenceScore >= 60 ? 'high' : confidenceScore >= 35 ? 'medium' : 'low';

    let primarySignal = 'relay_ip_overlap';
    if (p.dedicatedIps.size > 0 && sameAgent && handleStem) primarySignal = 'multi_account_ring';
    else if (p.dedicatedIps.size > 0 && sameAgent) primarySignal = 'same_agent_dedicated_ip';
    else if (p.dedicatedIps.size > 0) primarySignal = 'dedicated_ip_bridge';
    else if (sameAgent && handleStem) primarySignal = 'agent_handle_family';
    else if (bothFlagged && p.sharedGroups.size > 0) primarySignal = 'flagged_user_group';
    else if (syncCoBets >= 3) primarySignal = 'synchronized_cobetting';

    edges.push({
      playerA: na.playerId,
      severityA: na.severity,
      agentA: na.agent,
      profitA: round(na.profit, 2),
      playerB: nb.playerId,
      severityB: nb.severity,
      agentB: nb.agent,
      profitB: round(nb.profit, 2),
      combinedProfit: round(na.profit + nb.profit, 2),
      confidenceScore,
      confidenceTier,
      primarySignal,
      signals: signals.join(';'),
      dedicatedIps: [...p.dedicatedIps].sort().join(';'),
      relayIps: [...p.relayIps].sort().join(';'),
      sharedGroups: [...p.sharedGroups].sort().join(';'),
      sameAgent,
      handleStem,
      syncCoBets,
      minCoBetDeltaSec: p.minDeltaSec,
    });
  }

  edges.sort(
    (a, b) =>
      b.confidenceScore - a.confidenceScore ||
      b.combinedProfit - a.combinedProfit ||
      a.playerA.localeCompare(b.playerA) ||
      a.playerB.localeCompare(b.playerB),
  );

  // Build connected clusters across medium/high structural edges (confidence >= 38 and not pure relay-only)
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x);
    if (!p || p === x) {
      parent.set(x, x);
      return x;
    }
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const clusterEdges = edges.filter(
    (e) => e.confidenceScore >= 38 && e.primarySignal !== 'relay_ip_overlap',
  );
  for (const e of clusterEdges) {
    union(e.playerA, e.playerB);
  }

  const components = new Map<string, Set<string>>();
  for (const e of clusterEdges) {
    const root = find(e.playerA);
    const set = components.get(root) ?? new Set<string>();
    set.add(e.playerA);
    set.add(e.playerB);
    components.set(root, set);
  }

  const rawClusters: Omit<LinkageClusterRow, 'clusterId'>[] = [];
  for (const memberSet of components.values()) {
    if (memberSet.size < 2) continue;
    const memberNodes = [...memberSet]
      .map((id) => nodes.get(id))
      .filter((n): n is PlayerNodeInfo => n !== undefined)
      .sort((a, b) => b.profit - a.profit || a.playerId.localeCompare(b.playerId));
    const flaggedNodes = memberNodes.filter((n) => isFlaggedSeverity(n.severity));
    if (flaggedNodes.length === 0) continue;
    const shadowNodes = memberNodes.filter((n) => !isFlaggedSeverity(n.severity));
    const shadowProfitable = shadowNodes.filter((n) => n.profit > 0);

    const internalEdges = clusterEdges.filter(
      (e) => memberSet.has(e.playerA) && memberSet.has(e.playerB),
    );
    const dedIps = [
      ...new Set(internalEdges.flatMap((e) => e.dedicatedIps.split(';').filter(Boolean))),
    ].sort();
    const groups = [...new Set(memberNodes.flatMap((n) => [...n.groups]))].sort();
    const agents = [...new Set(memberNodes.map((n) => n.agent).filter(Boolean))].sort();
    const signalSet = [
      ...new Set(
        internalEdges.flatMap((e) =>
          e.signals
            .split(';')
            .map((s) => (s.startsWith('sync_cobet:') ? 'sync_cobet' : s))
            .filter(Boolean),
        ),
      ),
    ];

    const totalTickets = memberNodes.reduce((s, n) => s + n.tickets, 0);
    const totalRisk = round(
      memberNodes.reduce((s, n) => s + n.risk, 0),
      2,
    );
    const flaggedProfit = round(
      flaggedNodes.reduce((s, n) => s + n.profit, 0),
      2,
    );
    const shadowProfit = round(
      shadowNodes.reduce((s, n) => s + n.profit, 0),
      2,
    );
    const combinedProfit = round(flaggedProfit + shadowProfit, 2);

    let label = 'Linked Account Cluster';
    if (dedIps.length > 0 && groups.length > 1) {
      label = 'Cross-Group Ring (' + groups.slice(0, 3).join(' ↔ ') + ') + Dedicated IP';
    } else if (dedIps.length > 0 && agents.length === 1) {
      label = 'Same-Agent Dedicated-IP Ring (' + agents[0] + ')';
    } else if (dedIps.length > 0) {
      label = 'Dedicated-IP Linked Cluster (' + dedIps[0] + ')';
    } else if (groups.length > 0) {
      label = 'Flagged User-Group Cluster (Group ' + groups.join(', ') + ')';
    }

    rawClusters.push({
      label,
      memberCount: memberNodes.length,
      flaggedCount: flaggedNodes.length,
      shadowCount: shadowNodes.length,
      shadowProfitableCount: shadowProfitable.length,
      totalTickets,
      totalRisk,
      flaggedProfit,
      shadowProfit,
      combinedProfit,
      combinedRoi: round(safeDivide(combinedProfit, totalRisk), 6),
      agents: agents.join(';'),
      userGroups: groups.join(';'),
      dedicatedIps: dedIps.join(';'),
      signals: signalSet.join(';'),
      members: memberNodes.map((n) => n.playerId).join(';'),
    });
  }

  rawClusters.sort(
    (a, b) =>
      b.combinedProfit - a.combinedProfit ||
      b.flaggedCount - a.flaggedCount ||
      b.memberCount - a.memberCount,
  );

  const assignedIds = assignRingClusterIds(rawClusters);
  const clusters: LinkageClusterRow[] = rawClusters.map((c, idx) => ({
    clusterId: assignedIds[idx]!,
    ...c,
  }));

  // Shadow peers (unflagged accounts with meaningful links to flagged players, plus all suspected bots)
  const shadowAccum = new Map<
    string,
    {
      linkedFlagged: Set<string>;
      signals: Set<string>;
      dedicatedIps: Set<string>;
      maxConfidence: number;
      maxSyncCoBets: number;
    }
  >();

  for (const e of edges) {
    const aFlagged = isFlaggedSeverity(e.severityA);
    const bFlagged = isFlaggedSeverity(e.severityB);
    if (aFlagged === bFlagged) {
      // Check if an unflagged node was connected transitively via dedicated IP (e.g. BREN1005 <-> BREN1034)
      continue;
    }
    const shadowId = aFlagged ? e.playerB : e.playerA;
    const flaggedId = aFlagged ? e.playerA : e.playerB;
    // Require at least medium confidence, dedicated IP, handle family, or >= 3 sync co-bets (exclude weak relay-only)
    if (e.primarySignal === 'relay_ip_overlap' && e.confidenceScore < 30) continue;
    const acc = shadowAccum.get(shadowId) ?? {
      linkedFlagged: new Set<string>(),
      signals: new Set<string>(),
      dedicatedIps: new Set<string>(),
      maxConfidence: 0,
      maxSyncCoBets: 0,
    };
    shadowAccum.set(shadowId, acc);
    acc.linkedFlagged.add(flaggedId);
    for (const sig of e.signals.split(';').filter(Boolean)) acc.signals.add(sig);
    for (const ip of e.dedicatedIps.split(';').filter(Boolean)) acc.dedicatedIps.add(ip);
    acc.maxConfidence = Math.max(acc.maxConfidence, e.confidenceScore);
    acc.maxSyncCoBets = Math.max(acc.maxSyncCoBets, e.syncCoBets);
  }

  for (const node of nodes.values()) {
    if (node.suspectedBot && !isFlaggedSeverity(node.severity) && !shadowAccum.has(node.playerId)) {
      shadowAccum.set(node.playerId, {
        linkedFlagged: new Set<string>(),
        signals: new Set<string>(['platform_suspected_bot']),
        dedicatedIps: new Set<string>(),
        maxConfidence: 50,
        maxSyncCoBets: 0,
      });
    }
  }

  const shadowPeers: ShadowPeerRow[] = [];
  for (const [playerId, acc] of shadowAccum) {
    const node = nodes.get(playerId);
    if (!node) continue;
    let whyUnflagged = 'z_below_alert_threshold';
    if (node.suspectedBot && acc.linkedFlagged.size === 0) {
      whyUnflagged =
        node.profit <= 0
          ? 'platform_bot_net_loser'
          : 'platform_bot_low_sample (' + node.tickets + ' < ' + minTicketsForPlayer + ')';
    } else if (node.profit <= 0) {
      whyUnflagged = 'net_negative_pnl';
    } else if (node.tickets < minTicketsForPlayer) {
      whyUnflagged = 'below_min_tickets (' + node.tickets + ' < ' + minTicketsForPlayer + ')';
    }

    const role: ShadowPeerRow['role'] = node.suspectedBot
      ? 'suspected_bot'
      : node.profit > 0
        ? 'profitable_shadow'
        : 'bridge_peer';

    shadowPeers.push({
      playerId: node.playerId,
      userId: node.userId,
      agent: node.agent,
      userGroupIds: [...node.groups].sort().join(';'),
      tickets: node.tickets,
      wins: node.wins,
      risk: round(node.risk, 2),
      profit: round(node.profit, 2),
      roi: round(node.roi, 6),
      winZ: round(node.winZ, 4),
      suspectedBot: node.suspectedBot,
      role,
      whyUnflagged,
      linkedFlaggedPlayers: [...acc.linkedFlagged].sort().join(';'),
      maxConfidence: acc.maxConfidence,
      signals: [...acc.signals].join(';'),
      sharedDedicatedIps: [...acc.dedicatedIps].sort().join(';'),
      syncCoBets: acc.maxSyncCoBets,
    });
  }

  shadowPeers.sort((a, b) => {
    const roleOrder = { profitable_shadow: 0, suspected_bot: 1, bridge_peer: 2 };
    return (
      roleOrder[a.role] - roleOrder[b.role] ||
      b.maxConfidence - a.maxConfidence ||
      b.profit - a.profit ||
      a.playerId.localeCompare(b.playerId)
    );
  });

  const profitableShadows = shadowPeers.filter((s) => s.profit > 0);
  const suspectedBotsCount = [...nodes.values()].filter((n) => n.suspectedBot).length;

  return {
    edges,
    clusters,
    shadowPeers,
    summary: {
      clusters: clusters.length,
      edges: edges.length,
      highConfidenceEdges: edges.filter((e) => e.confidenceTier === 'high').length,
      dedicatedIpEdges: edges.filter((e) => e.dedicatedIps !== '').length,
      relayIpEdges: edges.filter((e) => e.relayIps !== '' && e.dedicatedIps === '').length,
      syncCoBetEdges: edges.filter((e) => e.syncCoBets >= 2).length,
      shadowPeers: shadowPeers.length,
      profitableShadowPeers: profitableShadows.length,
      shadowCombinedProfit: round(
        profitableShadows.reduce((s, r) => s + r.profit, 0),
        2,
      ),
      suspectedBotAccounts: suspectedBotsCount,
    },
  };
}
