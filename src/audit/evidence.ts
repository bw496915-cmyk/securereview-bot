import { safeDivide } from './math.ts';
import { isScorableTicket } from './scoring.ts';
import type { NormalizedTicket, PlayerScore } from './types.ts';

export interface PlayerEvidenceRow {
  playerId: string;
  userId: string;
  agent: string;
  ticketId: string;
  ticketNumber: string;
  eventStartTimeIso: string;
  calcTimeIso: string;
  bet: number;
  finalOdds: number;
  toWin: number;
  groupResult: number;
  won: number;
  expectedWinProb: number;
  winZContribution: number;
  profitZContribution: number;
  topSport: string;
  topMarket: string;
  ticketEventId: string;
  ticketSport: string;
  ticketLeague: string;
  ticketMarketId: string;
  ticketMarketKind: string;
  ticketMarket: string;
  offeredLimit: number | null;
  isMaxLimit: number;
  isToWinSized: number;
  hasAltLine: number;
  profile: string;
  configuredDelay: number;
  acceptLatencySec: number | null;
  acceptMode: string;
  supplementalState: string;
  feedSource: string;
  hasCorrelatedSgp: number;
  hasMarketSet: number;
  settlement: string;
}

export interface AgentSummaryRow {
  agent: string;
  players: number;
  tickets: number;
  wins: number;
  losses: number;
  risk: number;
  profit: number;
  roi: number;
  expectedWins: number;
  winZ: number;
  profitZ: number;
  flaggedPlayers: number;
  topFlaggedPlayer: string;
}

function isoTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  return new Date(seconds * 1000).toISOString();
}

function isFlagged(score: PlayerScore): boolean {
  return (
    score.severity === 'high' ||
    score.severity === 'medium' ||
    score.severity === 'low' ||
    score.severity === 'watch'
  );
}

export function buildPlayerEvidence(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
): PlayerEvidenceRow[] {
  const flagged = new Map<string, PlayerScore>();
  for (const score of playerScores) {
    if (isFlagged(score)) flagged.set(score.playerId, score);
  }

  const rows: PlayerEvidenceRow[] = [];
  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const player = flagged.get(ticket.playerId);
    if (!player) continue;
    const odds = ticket.finalOdds;
    const p = 1 / odds;
    const won = ticket.settlement === 'win' ? 1 : 0;
    const winVariance = p * (1 - p);
    const profitVariance = ticket.bet * ticket.bet * odds * odds * winVariance;
    const winZContribution = winVariance > 0 ? (won - p) / Math.sqrt(winVariance) : 0;
    const profitZContribution =
      profitVariance > 0 ? ticket.groupResult / Math.sqrt(profitVariance) : 0;
    rows.push({
      playerId: ticket.playerId,
      userId: ticket.userId,
      agent: ticket.agent,
      ticketId: ticket.ticketId,
      ticketNumber: ticket.ticketNumber,
      eventStartTimeIso: isoTime(ticket.eventStartTime),
      calcTimeIso: isoTime(ticket.calcTime),
      bet: ticket.bet,
      finalOdds: odds,
      toWin: ticket.toWin,
      groupResult: ticket.groupResult,
      won,
      expectedWinProb: p,
      winZContribution,
      profitZContribution,
      topSport: player.topSport,
      topMarket: player.topMarket,
      ticketEventId: [...new Set(ticket.legs.map((leg) => leg.eventId).filter(Boolean))].join(';'),
      ticketSport: [...new Set(ticket.legs.map((leg) => leg.sportName))].join(';'),
      ticketLeague: [...new Set(ticket.legs.map((leg) => leg.leagueName))].join(';'),
      ticketMarketId: [...new Set(ticket.legs.map((leg) => leg.marketId || 'UNKNOWN'))].join(';'),
      ticketMarketKind: [...new Set(ticket.legs.map((leg) => leg.marketKind || 'other'))].join(';'),
      ticketMarket: [...new Set(ticket.legs.map((leg) => leg.marketName))].join(';'),
      offeredLimit: ticket.offeredLimit,
      isMaxLimit: ticket.isMaxLimit ? 1 : 0,
      isToWinSized: ticket.isToWinSized ? 1 : 0,
      hasAltLine: ticket.hasAltLine ? 1 : 0,
      profile: ticket.profile,
      configuredDelay: ticket.configuredDelay,
      acceptLatencySec: ticket.maxAcceptLatencySeconds,
      acceptMode: [...new Set(ticket.legs.map((leg) => leg.accept).filter(Boolean))].join(';'),
      supplementalState: ticket.supplementalState,
      feedSource: ticket.feedSources.join(';'),
      hasCorrelatedSgp: ticket.hasCorrelatedSgp ? 1 : 0,
      hasMarketSet: ticket.hasMarketSet ? 1 : 0,
      settlement: ticket.settlement,
    });
  }

  rows.sort(
    (a, b) =>
      a.playerId.localeCompare(b.playerId) ||
      a.eventStartTimeIso.localeCompare(b.eventStartTimeIso) ||
      a.ticketId.localeCompare(b.ticketId),
  );
  return rows;
}

export function buildAgentSummary(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
): AgentSummaryRow[] {
  const agents = new Map<
    string,
    {
      agents: string;
      players: Set<string>;
      tickets: number;
      wins: number;
      losses: number;
      risk: number;
      profit: number;
      expectedWins: number;
      winVariance: number;
      profitVariance: number;
    }
  >();

  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const agent = ticket.agent || 'UNASSIGNED';
    const odds = ticket.finalOdds;
    const p = 1 / odds;
    const win = ticket.settlement === 'win' ? 1 : 0;
    const winVariance = p * (1 - p);
    const entry = agents.get(agent) ?? {
      agents: agent,
      players: new Set<string>(),
      tickets: 0,
      wins: 0,
      losses: 0,
      risk: 0,
      profit: 0,
      expectedWins: 0,
      winVariance: 0,
      profitVariance: 0,
    };
    agents.set(agent, entry);
    entry.players.add(ticket.playerId);
    entry.tickets += 1;
    entry.wins += win;
    entry.losses += 1 - win;
    entry.risk += ticket.bet;
    entry.profit += ticket.groupResult;
    entry.expectedWins += p;
    entry.winVariance += winVariance;
    entry.profitVariance += ticket.bet * ticket.bet * odds * odds * winVariance;
  }

  const flaggedByAgent = new Map<string, PlayerScore[]>();
  for (const score of playerScores) {
    if (score.severity !== 'high' && score.severity !== 'medium' && score.severity !== 'low') {
      continue;
    }
    const agent = score.agent || 'UNASSIGNED';
    const list = flaggedByAgent.get(agent);
    if (list) list.push(score);
    else flaggedByAgent.set(agent, [score]);
  }

  const rows: AgentSummaryRow[] = [];
  for (const [agent, entry] of agents) {
    const flagged = flaggedByAgent.get(agent) ?? [];
    const top = [...flagged].sort(
      (a, b) => b.score - a.score || a.playerId.localeCompare(b.playerId),
    )[0];
    const winZ =
      entry.winVariance > 0 ? (entry.wins - entry.expectedWins) / Math.sqrt(entry.winVariance) : 0;
    const profitZ = entry.profitVariance > 0 ? entry.profit / Math.sqrt(entry.profitVariance) : 0;
    rows.push({
      agent,
      players: entry.players.size,
      tickets: entry.tickets,
      wins: entry.wins,
      losses: entry.losses,
      risk: entry.risk,
      profit: entry.profit,
      roi: safeDivide(entry.profit, entry.risk),
      expectedWins: entry.expectedWins,
      winZ,
      profitZ,
      flaggedPlayers: flagged.length,
      topFlaggedPlayer: top?.playerId ?? '',
    });
  }

  rows.sort(
    (a, b) =>
      b.flaggedPlayers - a.flaggedPlayers ||
      b.profitZ - a.profitZ ||
      b.risk - a.risk ||
      a.agent.localeCompare(b.agent),
  );
  return rows;
}
