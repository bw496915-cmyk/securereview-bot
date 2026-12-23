import { buildLinkageReport, classifySharedIp } from './linkage.ts';
import { safeDivide } from './math.ts';
import { isScorableTicket } from './scoring.ts';
import type { NormalizedTicket, PlayerScore, Severity } from './types.ts';

export interface PlayerForensicRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: Severity | 'none' | 'watch';
  tickets: number;
  legs: number;
  liveTickets: number;
  liveShare: number;
  straightTickets: number;
  parlayTickets: number;
  parlayShare: number;
  firstTicketAt: string;
  lastTicketAt: string;
  risk: number;
  profit: number;
  roi: number;
  profitExcludingTopWin: number;
  maxWin: number;
  topWinShare: number;
  longestWinStreak: number;
  currentWinStreak: number;
  avgStake: number;
  stakeHhi: number;
  avgOdds: number;
  medianOdds: number;
  ipCount: number;
  userGroupIds: string;
  sameGroupFlaggedPeers: number;
  sameIpFlaggedPeers: number;
  suspectedBot: boolean;
}

export interface OddsBucketRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: Severity | 'none' | 'watch';
  bucket: string;
  tickets: number;
  wins: number;
  risk: number;
  profit: number;
  roi: number;
  expectedWins: number;
  winZ: number;
}

export interface AccountLinkageRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: Severity | 'none' | 'watch';
  ipCount: number;
  sharedIpPeerCount: number;
  sharedIpFlaggedPeerCount: number;
  sharedIpFlaggedPeers: string;
  sameGroupIds: string;
  sameGroupPeerCount: number;
  sameGroupFlaggedPeerCount: number;
  sameGroupFlaggedPeers: string;
  dedicatedIpPeerCount: number;
  dedicatedIpPeers: string;
  relayIpPeerCount: number;
  syncCoBetPeerCount: number;
  syncCoBetPeers: string;
  linkageScore: number;
  suspectedBot: boolean;
  flags: string;
}

const BUCKETS = ['<=1.5', '1.5-2', '2-3', '3-5', '>5'] as const;

function isFlaggedScore(score: PlayerScore): boolean {
  return (
    score.severity === 'high' ||
    score.severity === 'medium' ||
    score.severity === 'low' ||
    score.severity === 'watch'
  );
}

function severityRank(severity: string): number {
  if (severity === 'high') return 0;
  if (severity === 'medium') return 1;
  if (severity === 'low') return 2;
  if (severity === 'watch') return 3;
  return 4;
}

function isoTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  return new Date(seconds * 1000).toISOString();
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
}

function oddsBucket(odds: number): (typeof BUCKETS)[number] {
  if (odds <= 1.5) return '<=1.5';
  if (odds <= 2) return '1.5-2';
  if (odds <= 3) return '2-3';
  if (odds <= 5) return '3-5';
  return '>5';
}

interface PlayerMeta {
  ips: Set<string>;
  groups: Set<string>;
  suspectedBot: boolean;
}

function collectPlayerMeta(tickets: readonly NormalizedTicket[]): Map<string, PlayerMeta> {
  const meta = new Map<string, PlayerMeta>();
  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const entry = meta.get(ticket.playerId) ?? {
      ips: new Set<string>(),
      groups: new Set<string>(),
      suspectedBot: false,
    };
    meta.set(ticket.playerId, entry);
    for (const ip of ticket.ipAddresses) entry.ips.add(ip);
    for (const group of ticket.userGroupIds) entry.groups.add(group);
    if (ticket.isSuspectedBot) entry.suspectedBot = true;
  }
  return meta;
}

function buildPeerMaps(tickets: readonly NormalizedTicket[]): {
  ipPlayers: Map<string, Set<string>>;
  groupPlayers: Map<string, Set<string>>;
} {
  const ipPlayers = new Map<string, Set<string>>();
  const groupPlayers = new Map<string, Set<string>>();
  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    for (const ip of ticket.ipAddresses) {
      const players = ipPlayers.get(ip) ?? new Set<string>();
      ipPlayers.set(ip, players);
      players.add(ticket.playerId);
    }
    for (const group of ticket.userGroupIds) {
      const players = groupPlayers.get(group) ?? new Set<string>();
      groupPlayers.set(group, players);
      players.add(ticket.playerId);
    }
  }
  return { ipPlayers, groupPlayers };
}

function flaggedPeerCounts(
  playerId: string,
  meta: PlayerMeta | undefined,
  maps: { ipPlayers: Map<string, Set<string>>; groupPlayers: Map<string, Set<string>> },
  flagged: Set<string>,
): { sameGroup: number; sameIp: number } {
  if (!meta) return { sameGroup: 0, sameIp: 0 };
  const sameGroup = new Set<string>();
  const sameIp = new Set<string>();
  for (const group of meta.groups) {
    for (const peer of maps.groupPlayers.get(group) ?? []) {
      if (peer !== playerId && flagged.has(peer)) sameGroup.add(peer);
    }
  }
  for (const ip of meta.ips) {
    for (const peer of maps.ipPlayers.get(ip) ?? []) {
      if (peer !== playerId && flagged.has(peer)) sameIp.add(peer);
    }
  }
  return { sameGroup: sameGroup.size, sameIp: sameIp.size };
}

export function buildPlayerForensics(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
): PlayerForensicRow[] {
  const flagged = new Set(playerScores.filter(isFlaggedScore).map((score) => score.playerId));
  const playerMeta = collectPlayerMeta(tickets);
  const maps = buildPeerMaps(tickets);

  const aggregates = new Map<
    string,
    {
      tickets: number;
      legs: number;
      liveTickets: number;
      straightTickets: number;
      parlayTickets: number;
      first: number | null;
      last: number | null;
      risk: number;
      profit: number;
      maxWin: number;
      odds: number[];
      stakes: number[];
      stakesTotal: number;
      sequence: Array<{ order: number; ticketId: string; won: number }>;
      userId: string;
      agent: string;
    }
  >();

  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const entry = aggregates.get(ticket.playerId) ?? {
      tickets: 0,
      legs: 0,
      liveTickets: 0,
      straightTickets: 0,
      parlayTickets: 0,
      first: null,
      last: null,
      risk: 0,
      profit: 0,
      maxWin: 0,
      odds: [],
      stakes: [],
      stakesTotal: 0,
      sequence: [],
      userId: ticket.userId,
      agent: ticket.agent,
    };
    aggregates.set(ticket.playerId, entry);
    const time = ticket.eventStartTime ?? ticket.calcTime ?? ticket.logTime;
    if (time !== null) {
      entry.first = entry.first === null ? time : Math.min(entry.first, time);
      entry.last = entry.last === null ? time : Math.max(entry.last, time);
    }
    entry.tickets += 1;
    entry.legs += ticket.legCount;
    if (ticket.legs.some((leg) => leg.live)) entry.liveTickets += 1;
    if (ticket.legCount === 1 && ticket.type === '0') entry.straightTickets += 1;
    if (ticket.legCount > 1) entry.parlayTickets += 1;
    entry.risk += ticket.bet;
    entry.profit += ticket.groupResult;
    entry.maxWin = Math.max(entry.maxWin, ticket.groupResult);
    entry.odds.push(ticket.finalOdds);
    entry.stakes.push(ticket.bet);
    entry.stakesTotal += ticket.bet;
    entry.sequence.push({
      order: ticket.eventStartTime ?? ticket.calcTime ?? ticket.logTime ?? 0,
      ticketId: ticket.ticketId,
      won: ticket.settlement === 'win' ? 1 : 0,
    });
    if (!entry.userId) entry.userId = ticket.userId;
    if (!entry.agent) entry.agent = ticket.agent;
  }

  const rows: PlayerForensicRow[] = [];
  for (const score of playerScores) {
    const entry = aggregates.get(score.playerId);
    if (!entry) continue;
    const ordered = [...entry.sequence].sort(
      (a, b) => a.order - b.order || a.ticketId.localeCompare(b.ticketId),
    );
    let longestWinStreak = 0;
    let currentWinStreak = 0;
    for (const item of ordered) {
      if (item.won) {
        currentWinStreak += 1;
        longestWinStreak = Math.max(longestWinStreak, currentWinStreak);
      } else {
        currentWinStreak = 0;
      }
    }
    const stakeHhi =
      entry.stakesTotal > 0
        ? entry.stakes.reduce((sum, stake) => sum + (stake / entry.stakesTotal) ** 2, 0)
        : 0;
    const meta = playerMeta.get(score.playerId);
    const peers = flaggedPeerCounts(score.playerId, meta, maps, flagged);
    const profitExcludingTopWin = entry.profit - Math.max(0, entry.maxWin);
    rows.push({
      playerId: score.playerId,
      userId: score.userId || entry.userId,
      agent: score.agent || entry.agent,
      severity: score.severity,
      tickets: entry.tickets,
      legs: entry.legs,
      liveTickets: entry.liveTickets,
      liveShare: safeDivide(entry.liveTickets, entry.tickets),
      straightTickets: entry.straightTickets,
      parlayTickets: entry.parlayTickets,
      parlayShare: safeDivide(entry.parlayTickets, entry.tickets),
      firstTicketAt: isoTime(entry.first),
      lastTicketAt: isoTime(entry.last),
      risk: entry.risk,
      profit: entry.profit,
      roi: safeDivide(entry.profit, entry.risk),
      profitExcludingTopWin,
      maxWin: entry.maxWin,
      topWinShare: entry.profit > 0 ? safeDivide(entry.maxWin, entry.profit) : 0,
      longestWinStreak,
      currentWinStreak,
      avgStake: safeDivide(entry.risk, entry.tickets),
      stakeHhi,
      avgOdds: safeDivide(
        entry.odds.reduce((sum, value) => sum + value, 0),
        entry.odds.length,
      ),
      medianOdds: median(entry.odds),
      ipCount: meta?.ips.size ?? 0,
      userGroupIds: [...(meta?.groups ?? [])].sort().join(';'),
      sameGroupFlaggedPeers: peers.sameGroup,
      sameIpFlaggedPeers: peers.sameIp,
      suspectedBot: meta?.suspectedBot ?? false,
    });
  }

  rows.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      b.profit - a.profit ||
      a.playerId.localeCompare(b.playerId),
  );
  return rows;
}

export function buildOddsBucketBreakdown(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
): OddsBucketRow[] {
  const flaggedScores = playerScores.filter(isFlaggedScore);
  const flagged = new Map(flaggedScores.map((score) => [score.playerId, score]));
  const buckets = new Map<
    string,
    {
      playerId: string;
      userId: string;
      agent: string;
      severity: Severity | 'none' | 'watch';
      bucket: string;
      tickets: number;
      wins: number;
      risk: number;
      profit: number;
      expectedWins: number;
      winVariance: number;
    }
  >();

  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const score = flagged.get(ticket.playerId);
    if (!score) continue;
    const bucket = oddsBucket(ticket.finalOdds);
    const key = ticket.playerId + '|' + bucket;
    const entry = buckets.get(key) ?? {
      playerId: ticket.playerId,
      userId: score.userId,
      agent: score.agent,
      severity: score.severity,
      bucket,
      tickets: 0,
      wins: 0,
      risk: 0,
      profit: 0,
      expectedWins: 0,
      winVariance: 0,
    };
    buckets.set(key, entry);
    const p = 1 / ticket.finalOdds;
    const win = ticket.settlement === 'win' ? 1 : 0;
    entry.tickets += 1;
    entry.wins += win;
    entry.risk += ticket.bet;
    entry.profit += ticket.groupResult;
    entry.expectedWins += p;
    entry.winVariance += p * (1 - p);
  }

  const rows: OddsBucketRow[] = [];
  for (const entry of buckets.values()) {
    const winZ =
      entry.winVariance > 0 ? (entry.wins - entry.expectedWins) / Math.sqrt(entry.winVariance) : 0;
    rows.push({
      playerId: entry.playerId,
      userId: entry.userId,
      agent: entry.agent,
      severity: entry.severity,
      bucket: entry.bucket,
      tickets: entry.tickets,
      wins: entry.wins,
      risk: entry.risk,
      profit: entry.profit,
      roi: safeDivide(entry.profit, entry.risk),
      expectedWins: entry.expectedWins,
      winZ,
    });
  }
  rows.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      a.playerId.localeCompare(b.playerId) ||
      BUCKETS.indexOf(a.bucket as (typeof BUCKETS)[number]) -
        BUCKETS.indexOf(b.bucket as (typeof BUCKETS)[number]),
  );
  return rows;
}

export function buildAccountLinkage(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
): AccountLinkageRow[] {
  const flaggedScores = playerScores.filter(isFlaggedScore);
  const flagged = new Set(flaggedScores.map((score) => score.playerId));
  const playerMeta = collectPlayerMeta(tickets);
  const maps = buildPeerMaps(tickets);
  const linkageReport = buildLinkageReport(tickets, playerScores);

  const syncByPlayer = new Map<string, Set<string>>();
  const maxScoreByPlayer = new Map<string, number>();
  for (const edge of linkageReport.edges) {
    maxScoreByPlayer.set(
      edge.playerA,
      Math.max(maxScoreByPlayer.get(edge.playerA) ?? 0, edge.confidenceScore),
    );
    maxScoreByPlayer.set(
      edge.playerB,
      Math.max(maxScoreByPlayer.get(edge.playerB) ?? 0, edge.confidenceScore),
    );
    if (edge.syncCoBets >= 2) {
      const setA = syncByPlayer.get(edge.playerA) ?? new Set<string>();
      setA.add(edge.playerB);
      syncByPlayer.set(edge.playerA, setA);
      const setB = syncByPlayer.get(edge.playerB) ?? new Set<string>();
      setB.add(edge.playerA);
      syncByPlayer.set(edge.playerB, setB);
    }
  }

  const rows: AccountLinkageRow[] = [];
  for (const score of flaggedScores) {
    const meta = playerMeta.get(score.playerId) ?? {
      ips: new Set<string>(),
      groups: new Set<string>(),
      suspectedBot: false,
    };
    const ipPeers = new Set<string>();
    const dedicatedIpPeers = new Set<string>();
    const relayIpPeers = new Set<string>();
    const groupPeers = new Set<string>();
    for (const ip of meta.ips) {
      const members = maps.ipPlayers.get(ip);
      if (!members || members.size < 2) continue;
      const cls = classifySharedIp(ip, members.size);
      for (const peer of members) {
        if (peer === score.playerId) continue;
        ipPeers.add(peer);
        if (cls === 'dedicated') dedicatedIpPeers.add(peer);
        else relayIpPeers.add(peer);
      }
    }
    for (const group of meta.groups) {
      for (const peer of maps.groupPlayers.get(group) ?? []) {
        if (peer !== score.playerId) groupPeers.add(peer);
      }
    }
    // Remove peers already linked via dedicated IP from relay-only count
    for (const p of dedicatedIpPeers) relayIpPeers.delete(p);

    const ipFlaggedPeers = [...ipPeers].filter((peer) => flagged.has(peer)).sort();
    const groupFlaggedPeers = [...groupPeers].filter((peer) => flagged.has(peer)).sort();
    const syncPeers = [...(syncByPlayer.get(score.playerId) ?? [])].sort();
    const flags: string[] = [];
    if (groupFlaggedPeers.length > 0) flags.push('multiple_flagged_same_user_group');
    if (ipFlaggedPeers.length > 0) flags.push('shared_ip_with_flagged_peer');
    if (dedicatedIpPeers.size > 0) flags.push('dedicated_ip_shared');
    else if (relayIpPeers.size > 0) flags.push('relay_or_nat_ip_only');
    if (syncPeers.length > 0) flags.push('synchronized_cobetting');
    if (meta.suspectedBot) flags.push('suspected_bot_account');

    rows.push({
      playerId: score.playerId,
      userId: score.userId,
      agent: score.agent,
      severity: score.severity,
      ipCount: meta.ips.size,
      sharedIpPeerCount: ipPeers.size,
      sharedIpFlaggedPeerCount: ipFlaggedPeers.length,
      sharedIpFlaggedPeers: ipFlaggedPeers.join(';'),
      sameGroupIds: [...meta.groups].sort().join(';'),
      sameGroupPeerCount: groupPeers.size,
      sameGroupFlaggedPeerCount: groupFlaggedPeers.length,
      sameGroupFlaggedPeers: groupFlaggedPeers.join(';'),
      dedicatedIpPeerCount: dedicatedIpPeers.size,
      dedicatedIpPeers: [...dedicatedIpPeers].sort().join(';'),
      relayIpPeerCount: relayIpPeers.size,
      syncCoBetPeerCount: syncPeers.length,
      syncCoBetPeers: syncPeers.join(';'),
      linkageScore: maxScoreByPlayer.get(score.playerId) ?? 0,
      suspectedBot: meta.suspectedBot,
      flags: flags.join(';'),
    });
  }

  rows.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      b.linkageScore - a.linkageScore ||
      b.sameGroupFlaggedPeerCount - a.sameGroupFlaggedPeerCount ||
      b.sharedIpFlaggedPeerCount - a.sharedIpFlaggedPeerCount ||
      a.playerId.localeCompare(b.playerId),
  );
  return rows;
}
