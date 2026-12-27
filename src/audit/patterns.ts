import { median } from '../core/format-math.ts';
import type { AccountLinkageRow } from './forensics.ts';
import { classifySharedIp, type LinkageReport } from './linkage.ts';
import { round, safeDivide } from './math.ts';
import { isScorableTicket } from './scoring.ts';
import type { NormalizedTicket, PlayerScore } from './types.ts';

export type PatternCategory =
  'linkage_ring' | 'sharp_execution' | 'concentration' | 'velocity_sizing' | 'price_variance';

export interface PlayerPatternRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: string;
  archetype: string;
  ringClusterId: string;
  tickets: number;
  activeDays: number;
  ticketsPerActiveDay: number;
  liveShare: number;
  parlayShare: number;
  straightShare: number;
  favoriteShare: number;
  midOddsShare: number;
  longshotShare: number;
  avgOdds: number;
  medianOdds: number;
  topSport: string;
  topSportShare: number;
  topLeague: string;
  topLeagueShare: number;
  topMarketId: string;
  topMarket: string;
  topMarketShare: number;
  longestWinStreak: number;
  maxEventStack: number;
  positiveOddsMoveShare: number;
  maxLimitShare: number;
  toWinSizingShare: number;
  altLineShare: number;
  stakeHhi: number;
  stakeEscalation: number;
  maxTicketsInHour: number;
  singleWinShare: number;
  roi: number;
  profit: number;
  sameGroupFlaggedPeers: number;
  sameIpFlaggedPeers: number;
  dedicatedIpPeers: number;
  syncCoBetPeers: number;
  ipCount: number;
  suspectedBot: boolean;
  patternCount: number;
  patterns: string;
}

export interface PatternCatalogRow {
  pattern: string;
  category: PatternCategory;
  playerCount: number;
  flaggedCount: number;
  shadowRingCount: number;
  profitableCount: number;
  profitableRate: number;
  populationShare: number;
  alertShare: number;
  alertLift: number;
  flaggedProfit: number;
  flaggedAvgRoi: number;
  totalProfit: number;
  avgRoi: number;
  avgProfit: number;
}

export interface PatternArchetypeRow {
  archetype: string;
  description: string;
  playerCount: number;
  flaggedCount: number;
  shadowRingCount: number;
  profitableCount: number;
  alertLift: number;
  flaggedProfit: number;
  totalProfit: number;
  avgRoi: number;
  topPlayers: string;
}

export interface PatternCooccurrenceRow {
  patternA: string;
  patternB: string;
  coPlayerCount: number;
  coFlaggedCount: number;
  coRingCount: number;
  sharpShare: number;
  alertLift: number;
  flaggedOrRingProfit: number;
  examplePlayers: string;
}

const PATTERN_CATEGORIES: Record<string, PatternCategory> = {
  ring_member: 'linkage_ring',
  collar_circumvention: 'linkage_ring',
  dedicated_ip_linked: 'linkage_ring',
  shadow_ring_peer: 'linkage_ring',
  group_linked: 'linkage_ring',
  shared_ip_linked: 'linkage_ring',
  sync_cobettor: 'linkage_ring',
  suspected_bot: 'linkage_ring',
  live_only: 'sharp_execution',
  hot_streak: 'sharp_execution',
  limit_maxer: 'sharp_execution',
  to_win_sizer: 'sharp_execution',
  alt_line_specialist: 'sharp_execution',
  flat_staker: 'sharp_execution',
  positive_line_mover: 'sharp_execution',
  same_event_stacker: 'sharp_execution',
  sport_concentrated: 'concentration',
  league_concentrated: 'concentration',
  market_concentrated: 'concentration',
  stake_concentrated: 'velocity_sizing',
  stake_escalation: 'velocity_sizing',
  high_velocity: 'velocity_sizing',
  burst_bettor: 'velocity_sizing',
  favorite_bettor: 'price_variance',
  longshot_hunter: 'price_variance',
  parlay_heavy: 'price_variance',
  single_win_dependent: 'price_variance',
  win_rate_above_break_even: 'sharp_execution',
  profit_above_break_even: 'sharp_execution',
  high_roi: 'sharp_execution',
  non_profitable: 'price_variance',
  non_profitable_win_rate_anomaly: 'sharp_execution',
  persistent_win_streak: 'sharp_execution',
  persistent_profit_streak: 'sharp_execution',
  low_sample_hot_start: 'sharp_execution',
  statistical_screen: 'sharp_execution',
  statistical_edge: 'sharp_execution',
  persistent_cusum: 'sharp_execution',
  positive_ev_hunter: 'sharp_execution',
  cross_platform_winner: 'sharp_execution',
  gslive_loser_ppm_sharp: 'sharp_execution',
  ppm_profile_switched: 'sharp_execution',
};

export function getPatternCategory(pattern: string): PatternCategory {
  return PATTERN_CATEGORIES[pattern] ?? 'sharp_execution';
}

const ARCHETYPE_DESCRIPTIONS: Record<string, string> = {
  syndicate_ring_member:
    'Linked into a multi-account ring via dedicated residential IP, shared flagged user group, or cross-group bridge.',
  synchronized_cobettor:
    'Places repeated bets on the exact same event, market, period, and line within ≤180s of another account.',
  live_streak_specialist:
    'In-play specialist combining sustained win streaks, disciplined flat sizing, or positive line capture without single-win dependence.',
  correlated_event_stacker:
    'Stacks ≥3 tickets onto the same game/slate alongside market/league concentration or hourly bursts.',
  single_outlier_longshot:
    'Net profit dominated by a single large ticket (≥80% top-win share) or high-variance longshot/parlay hunting.',
  high_velocity_or_bot:
    'Platform suspected-bot flag or automated-style high daily ticket velocity paired with hourly bursts.',
  concentrated_specialist:
    'Focused league + market specialist or disciplined flat-unit bettor outside live-only/ring cohorts.',
  recreational_baseline:
    'General recreational betting profile without syndicate linkage or multi-signal sharp execution markers.',
};

function classifyArchetype(patternSet: Set<string>, ringClusterId: string): string {
  if (
    ringClusterId !== '' ||
    patternSet.has('ring_member') ||
    patternSet.has('dedicated_ip_linked') ||
    patternSet.has('shadow_ring_peer') ||
    patternSet.has('group_linked')
  ) {
    return 'syndicate_ring_member';
  }
  if (patternSet.has('sync_cobettor')) {
    return 'synchronized_cobettor';
  }
  if (
    patternSet.has('suspected_bot') ||
    (patternSet.has('high_velocity') && patternSet.has('burst_bettor'))
  ) {
    return 'high_velocity_or_bot';
  }
  if (
    patternSet.has('live_only') &&
    !patternSet.has('single_win_dependent') &&
    (patternSet.has('hot_streak') ||
      patternSet.has('flat_staker') ||
      patternSet.has('positive_line_mover'))
  ) {
    return 'live_streak_specialist';
  }
  if (
    patternSet.has('same_event_stacker') &&
    !patternSet.has('single_win_dependent') &&
    (patternSet.has('burst_bettor') ||
      patternSet.has('league_concentrated') ||
      patternSet.has('market_concentrated'))
  ) {
    return 'correlated_event_stacker';
  }
  if (patternSet.has('single_win_dependent') || patternSet.has('longshot_hunter')) {
    return 'single_outlier_longshot';
  }
  if (
    (patternSet.has('league_concentrated') && patternSet.has('market_concentrated')) ||
    patternSet.has('flat_staker')
  ) {
    return 'concentrated_specialist';
  }
  return 'recreational_baseline';
}

function maxTicketsInWindow(times: readonly number[], windowSeconds: number): number {
  if (times.length === 0) return 0;
  const sorted = [...times].sort((a, b) => a - b);
  let best = 1;
  let left = 0;
  for (let right = 0; right < sorted.length; right += 1) {
    while ((sorted[right] ?? 0) - (sorted[left] ?? 0) > windowSeconds) left += 1;
    best = Math.max(best, right - left + 1);
  }
  return best;
}

function longestWinningStreak(
  sequence: readonly { order: number; ticketId: string; won: number }[],
): number {
  const sorted = [...sequence].sort(
    (a, b) => a.order - b.order || a.ticketId.localeCompare(b.ticketId),
  );
  let best = 0;
  let current = 0;
  for (const item of sorted) {
    if (item.won) {
      current += 1;
      best = Math.max(best, current);
    } else {
      current = 0;
    }
  }
  return best;
}

function topRiskEntry(map: ReadonlyMap<string, number>): [string, number] | undefined {
  let best: [string, number] | undefined;
  for (const entry of map.entries()) {
    if (best === undefined || entry[1] > best[1]) best = entry;
  }
  return best;
}

export interface PlayerPatternAccumulator {
  addTicket(ticket: NormalizedTicket): void;
  finalize(
    playerScores: readonly PlayerScore[],
    accountLinkage?: readonly AccountLinkageRow[],
    linkageReport?: LinkageReport,
  ): PlayerPatternRow[];
}

export function createPlayerPatternAccumulator(): PlayerPatternAccumulator {
  // Causal IP & group maps directly from tickets (works in replay without linkageReport too)
  const ipPlayers = new Map<string, Set<string>>();
  const groupPlayers = new Map<string, Set<string>>();

  const aggregates = new Map<
    string,
    {
      tickets: number;
      liveTickets: number;
      straightTickets: number;
      parlayTickets: number;
      favoriteTickets: number;
      midTickets: number;
      longshotTickets: number;
      odds: number[];
      sportRisk: Map<string, number>;
      leagueRisk: Map<string, number>;
      marketRisk: Map<string, number>;
      eventCounts: Map<string, number>;
      maxLimitTickets: number;
      toWinSizedTickets: number;
      altLineTickets: number;
      legsComparedForMove: number;
      legsPositiveMove: number;
      risk: number;
      profit: number;
      maxWin: number;
      stakes: Array<{ order: number; stake: number }>;
      times: number[];
      activeDays: Set<number>;
      sequence: Array<{ order: number; ticketId: string; won: number }>;
      ips: Set<string>;
      groups: Set<string>;
      suspectedBot: boolean;
      userId: string;
      agent: string;
    }
  >();

  const addTicket = (ticket: NormalizedTicket): void => {
    if (!isScorableTicket(ticket)) return;
    const entry = aggregates.get(ticket.playerId) ?? {
      tickets: 0,
      liveTickets: 0,
      straightTickets: 0,
      parlayTickets: 0,
      favoriteTickets: 0,
      midTickets: 0,
      longshotTickets: 0,
      odds: [],
      sportRisk: new Map<string, number>(),
      leagueRisk: new Map<string, number>(),
      marketRisk: new Map<string, number>(),
      eventCounts: new Map<string, number>(),
      maxLimitTickets: 0,
      toWinSizedTickets: 0,
      altLineTickets: 0,
      legsComparedForMove: 0,
      legsPositiveMove: 0,
      risk: 0,
      profit: 0,
      maxWin: 0,
      stakes: [],
      times: [],
      activeDays: new Set<number>(),
      sequence: [],
      ips: new Set<string>(),
      groups: new Set<string>(),
      suspectedBot: false,
      userId: ticket.userId,
      agent: ticket.agent,
    };
    aggregates.set(ticket.playerId, entry);

    const time = ticket.logTime ?? ticket.eventStartTime ?? ticket.calcTime;
    if (time !== null) {
      entry.times.push(time);
      entry.activeDays.add(Math.floor(time / 86400));
    }
    entry.tickets += 1;
    if (ticket.isMaxLimit) entry.maxLimitTickets += 1;
    if (ticket.isToWinSized) entry.toWinSizedTickets += 1;
    if (ticket.hasAltLine) entry.altLineTickets += 1;
    if (ticket.legs.some((leg) => leg.live)) entry.liveTickets += 1;
    if (ticket.legCount === 1 && ticket.type === '0') entry.straightTickets += 1;
    if (ticket.legCount > 1) entry.parlayTickets += 1;
    if (ticket.finalOdds <= 1.5) entry.favoriteTickets += 1;
    else if (ticket.finalOdds <= 3) entry.midTickets += 1;
    else entry.longshotTickets += 1;
    entry.odds.push(ticket.finalOdds);
    entry.risk += ticket.bet;
    entry.profit += ticket.groupResult;
    entry.maxWin = Math.max(entry.maxWin, ticket.groupResult);
    entry.stakes.push({
      order: ticket.eventStartTime ?? ticket.calcTime ?? ticket.logTime ?? 0,
      stake: ticket.bet,
    });
    entry.sequence.push({
      order: ticket.eventStartTime ?? ticket.calcTime ?? ticket.logTime ?? 0,
      ticketId: ticket.ticketId,
      won: ticket.settlement === 'win' ? 1 : 0,
    });
    for (const ip of ticket.ipAddresses) {
      entry.ips.add(ip);
      const set = ipPlayers.get(ip) ?? new Set<string>();
      set.add(ticket.playerId);
      ipPlayers.set(ip, set);
    }
    for (const group of ticket.userGroupIds) {
      entry.groups.add(group);
      const set = groupPlayers.get(group) ?? new Set<string>();
      set.add(ticket.playerId);
      groupPlayers.set(group, set);
    }
    if (ticket.isSuspectedBot) entry.suspectedBot = true;
    if (!entry.userId) entry.userId = ticket.userId;
    if (!entry.agent) entry.agent = ticket.agent;
    const perLegRisk = ticket.legCount > 0 ? ticket.bet / ticket.legCount : 0;
    const seenEventsInTicket = ticket.legs.length > 1 ? new Set<string>() : null;
    for (const leg of ticket.legs) {
      entry.sportRisk.set(leg.sportName, (entry.sportRisk.get(leg.sportName) ?? 0) + perLegRisk);
      entry.leagueRisk.set(
        leg.leagueName,
        (entry.leagueRisk.get(leg.leagueName) ?? 0) + perLegRisk,
      );
      const marketKey = (leg.marketId || 'UNKNOWN') + '|' + leg.marketName;
      entry.marketRisk.set(marketKey, (entry.marketRisk.get(marketKey) ?? 0) + perLegRisk);
      if (leg.eventId) {
        if (seenEventsInTicket === null) {
          entry.eventCounts.set(leg.eventId, (entry.eventCounts.get(leg.eventId) ?? 0) + 1);
        } else if (!seenEventsInTicket.has(leg.eventId)) {
          seenEventsInTicket.add(leg.eventId);
          entry.eventCounts.set(leg.eventId, (entry.eventCounts.get(leg.eventId) ?? 0) + 1);
        }
      }
      if (
        Number.isFinite(leg.openingOdds) &&
        leg.openingOdds > 1 &&
        Number.isFinite(leg.odds) &&
        leg.odds > 1
      ) {
        entry.legsComparedForMove += 1;
        if (leg.odds > leg.openingOdds * 1.005) entry.legsPositiveMove += 1;
      }
    }
  };

  const finalize = (
    playerScores: readonly PlayerScore[],
    accountLinkage: readonly AccountLinkageRow[] = [],
    linkageReport?: LinkageReport,
  ): PlayerPatternRow[] => {
    const linkageByPlayer = new Map(accountLinkage.map((row) => [row.playerId, row]));
    const flaggedSet = new Set(
      playerScores.filter((s) => s.severity !== 'none').map((s) => s.playerId),
    );

    // Map ring cluster memberships & linkage edges if provided
    const ringByPlayer = new Map<string, string>();
    const syncCountByPlayer = new Map<string, Set<string>>();
    const dedicatedPeersFromReport = new Map<string, Set<string>>();
    if (linkageReport) {
      for (const cluster of linkageReport.clusters) {
        for (const member of cluster.members.split(';').filter(Boolean)) {
          if (!ringByPlayer.has(member)) ringByPlayer.set(member, cluster.clusterId);
        }
      }
      for (const edge of linkageReport.edges) {
        if (edge.dedicatedIps !== '') {
          const setA = dedicatedPeersFromReport.get(edge.playerA) ?? new Set<string>();
          setA.add(edge.playerB);
          dedicatedPeersFromReport.set(edge.playerA, setA);
          const setB = dedicatedPeersFromReport.get(edge.playerB) ?? new Set<string>();
          setB.add(edge.playerA);
          dedicatedPeersFromReport.set(edge.playerB, setB);
        }
        if (edge.syncCoBets >= 2) {
          const setA = syncCountByPlayer.get(edge.playerA) ?? new Set<string>();
          setA.add(edge.playerB);
          syncCountByPlayer.set(edge.playerA, setA);
          const setB = syncCountByPlayer.get(edge.playerB) ?? new Set<string>();
          setB.add(edge.playerA);
          syncCountByPlayer.set(edge.playerB, setB);
        }
      }
    }

    const rows: PlayerPatternRow[] = [];
    for (const score of playerScores) {
      const entry = aggregates.get(score.playerId);
      if (!entry || entry.tickets === 0) continue;
      const activeDays = Math.max(1, entry.activeDays.size);
      const ticketsPerActiveDay = entry.tickets / activeDays;
      const liveShare = safeDivide(entry.liveTickets, entry.tickets);
      const parlayShare = safeDivide(entry.parlayTickets, entry.tickets);
      const straightShare = safeDivide(entry.straightTickets, entry.tickets);
      const favoriteShare = safeDivide(entry.favoriteTickets, entry.tickets);
      const midOddsShare = safeDivide(entry.midTickets, entry.tickets);
      const longshotShare = safeDivide(entry.longshotTickets, entry.tickets);
      const topSportEntry = topRiskEntry(entry.sportRisk);
      const topLeagueEntry = topRiskEntry(entry.leagueRisk);
      const topMarketEntry = topRiskEntry(entry.marketRisk);
      const topSportShare = safeDivide(topSportEntry?.[1] ?? 0, entry.risk);
      const topLeagueShare = safeDivide(topLeagueEntry?.[1] ?? 0, entry.risk);
      const topMarketShare = safeDivide(topMarketEntry?.[1] ?? 0, entry.risk);
      const rawMarketKey = topMarketEntry?.[0] ?? '';
      const pipeIdx = rawMarketKey.indexOf('|');
      const parsedMarketId = pipeIdx >= 0 ? rawMarketKey.slice(0, pipeIdx) : score.topMarketId;
      const parsedMarketName =
        pipeIdx >= 0 ? rawMarketKey.slice(pipeIdx + 1) : rawMarketKey || score.topMarket;

      let maxEventStack = 0;
      for (const count of entry.eventCounts.values()) {
        if (count > maxEventStack) maxEventStack = count;
      }
      const positiveOddsMoveShare = safeDivide(entry.legsPositiveMove, entry.legsComparedForMove);
      const maxLimitShare = safeDivide(entry.maxLimitTickets, entry.tickets);
      const toWinSizingShare = safeDivide(entry.toWinSizedTickets, entry.tickets);
      const altLineShare = safeDivide(entry.altLineTickets, entry.tickets);

      const stakeHhi =
        entry.risk > 0
          ? entry.stakes.reduce((sum, item) => sum + (item.stake / entry.risk) ** 2, 0)
          : 0;
      const orderedStakes = [...entry.stakes].sort(
        (a, b) => a.order - b.order || a.stake - b.stake,
      );
      const quartile = Math.max(1, Math.floor(orderedStakes.length / 4));
      const firstAvg =
        orderedStakes.slice(0, quartile).reduce((sum, item) => sum + item.stake, 0) / quartile;
      const lastSlice = orderedStakes.slice(-quartile);
      const lastAvg =
        lastSlice.reduce((sum, item) => sum + item.stake, 0) / Math.max(1, lastSlice.length);
      const stakeEscalation = firstAvg > 0 ? lastAvg / firstAvg : 1;
      const longestWinStreak = longestWinningStreak(entry.sequence);
      const maxTicketsInHour = maxTicketsInWindow(entry.times, 3600);
      const singleWinShare = entry.profit > 0 ? safeDivide(entry.maxWin, entry.profit) : 0;

      // Linkage peer resolution (works across ALL 3,144 players, including shadow peers)
      const linkage = linkageByPlayer.get(score.playerId);
      const causalGroupFlagged = new Set<string>();
      for (const g of entry.groups) {
        for (const peer of groupPlayers.get(g) ?? []) {
          if (peer !== score.playerId && flaggedSet.has(peer)) causalGroupFlagged.add(peer);
        }
      }
      const causalIpFlagged = new Set<string>();
      const causalDedicatedPeers = new Set<string>(
        dedicatedPeersFromReport.get(score.playerId) ?? [],
      );
      for (const ip of entry.ips) {
        const members = ipPlayers.get(ip);
        if (!members || members.size < 2) continue;
        const cls = classifySharedIp(ip, members.size);
        for (const peer of members) {
          if (peer === score.playerId) continue;
          if (flaggedSet.has(peer)) causalIpFlagged.add(peer);
          if (cls === 'dedicated' && (flaggedSet.has(score.playerId) || flaggedSet.has(peer))) {
            causalDedicatedPeers.add(peer);
          }
        }
      }

      const sameGroupFlaggedPeers = linkage?.sameGroupFlaggedPeerCount ?? causalGroupFlagged.size;
      const sameIpFlaggedPeers = linkage?.sharedIpFlaggedPeerCount ?? causalIpFlagged.size;
      const dedicatedIpPeers = linkage?.dedicatedIpPeerCount ?? causalDedicatedPeers.size;
      const syncCoBetPeers =
        linkage?.syncCoBetPeerCount ?? syncCountByPlayer.get(score.playerId)?.size ?? 0;
      const ringClusterId = ringByPlayer.get(score.playerId) ?? '';

      const patterns: string[] = [];
      // Share and HHI patterns require >=5 tickets; without a sample floor, a single parlay
      // or 1-ticket HHI (=1.0) falsely tags accounts as parlay_heavy/stake_concentrated/concentrated.
      const sampleOk = entry.tickets >= 5;
      if (liveShare >= 0.9 && entry.tickets >= 10) patterns.push('live_only');
      if (sampleOk && parlayShare >= 0.5) patterns.push('parlay_heavy');
      if (sampleOk && favoriteShare >= 0.5) patterns.push('favorite_bettor');
      if (sampleOk && longshotShare >= 0.3) patterns.push('longshot_hunter');
      if (sampleOk && topMarketShare >= 0.5) patterns.push('market_concentrated');
      if (sampleOk && topSportShare >= 0.6) patterns.push('sport_concentrated');
      if (topLeagueShare >= 0.6 && entry.tickets >= 5) patterns.push('league_concentrated');
      if (longestWinStreak >= 5) patterns.push('hot_streak');
      if (maxEventStack >= 3) patterns.push('same_event_stacker');
      if (entry.tickets >= 10 && stakeHhi > 0 && stakeHhi <= 1.25 / entry.tickets) {
        patterns.push('flat_staker');
      }
      if (entry.legsComparedForMove >= 8 && positiveOddsMoveShare >= 0.35) {
        patterns.push('positive_line_mover');
      }
      if (entry.tickets >= 5 && maxLimitShare >= 0.5) {
        patterns.push('limit_maxer');
      }
      if (entry.tickets >= 8 && toWinSizingShare >= 0.25) {
        patterns.push('to_win_sizer');
      }
      if (entry.tickets >= 8 && altLineShare >= 0.35) {
        patterns.push('alt_line_specialist');
      }
      // Stake HHI must be elevated relative to the uniform-stake baseline (1/tickets),
      // otherwise uniform staking at N=5 (HHI = 0.2) triggers stake_concentrated.
      if (sampleOk && stakeHhi >= 0.34 && stakeHhi >= 1.6 / entry.tickets) {
        patterns.push('stake_concentrated');
      }
      if (stakeEscalation >= 2 && entry.tickets >= 4) patterns.push('stake_escalation');
      if (sampleOk && singleWinShare >= 0.8 && entry.profit > 0)
        patterns.push('single_win_dependent');
      if (score.severity !== 'none' && sameGroupFlaggedPeers > 0) patterns.push('group_linked');
      if (sameIpFlaggedPeers > 0) patterns.push('shared_ip_linked');
      if (dedicatedIpPeers > 0) patterns.push('dedicated_ip_linked');
      if (ringClusterId !== '') patterns.push('ring_member');
      if (
        (ringClusterId !== '' || dedicatedIpPeers > 0) &&
        entry.tickets >= 4 &&
        maxLimitShare >= 0.5
      ) {
        patterns.push('collar_circumvention');
      }
      if (
        score.severity === 'none' &&
        entry.profit > 0 &&
        (ringClusterId !== '' || dedicatedIpPeers > 0)
      ) {
        patterns.push('shadow_ring_peer');
      }
      if (syncCoBetPeers > 0) patterns.push('sync_cobettor');
      if (ticketsPerActiveDay >= 10) patterns.push('high_velocity');
      if (maxTicketsInHour >= 5) patterns.push('burst_bettor');
      if (entry.suspectedBot) patterns.push('suspected_bot');

      const patternSet = new Set(patterns);
      const archetype = classifyArchetype(patternSet, ringClusterId);

      rows.push({
        playerId: score.playerId,
        userId: score.userId || entry.userId,
        agent: score.agent || entry.agent,
        severity: score.severity,
        archetype,
        ringClusterId,
        tickets: entry.tickets,
        activeDays,
        ticketsPerActiveDay,
        liveShare,
        parlayShare,
        straightShare,
        favoriteShare,
        midOddsShare,
        longshotShare,
        avgOdds: safeDivide(
          entry.odds.reduce((sum, value) => sum + value, 0),
          entry.odds.length,
        ),
        medianOdds: median(entry.odds),
        topSport: topSportEntry?.[0] ?? score.topSport,
        topSportShare,
        topLeague: topLeagueEntry?.[0] ?? score.topLeague,
        topLeagueShare,
        topMarketId: parsedMarketId,
        topMarket: parsedMarketName,
        topMarketShare,
        longestWinStreak,
        maxEventStack,
        positiveOddsMoveShare,
        maxLimitShare,
        toWinSizingShare,
        altLineShare,
        stakeHhi,
        stakeEscalation,
        maxTicketsInHour,
        singleWinShare,
        roi: safeDivide(entry.profit, entry.risk),
        profit: entry.profit,
        sameGroupFlaggedPeers,
        sameIpFlaggedPeers,
        dedicatedIpPeers,
        syncCoBetPeers,
        ipCount: entry.ips.size,
        suspectedBot: entry.suspectedBot,
        patternCount: patterns.length,
        patterns: patterns.join(';'),
      });
    }

    rows.sort(
      (a, b) =>
        b.profit - a.profit || b.tickets - a.tickets || a.playerId.localeCompare(b.playerId),
    );
    return rows;
  };

  return { addTicket, finalize };
}

export function buildPlayerPatterns(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
  accountLinkage: readonly AccountLinkageRow[] = [],
  linkageReport?: LinkageReport,
): PlayerPatternRow[] {
  const acc = createPlayerPatternAccumulator();
  for (const ticket of tickets) acc.addTicket(ticket);
  return acc.finalize(playerScores, accountLinkage, linkageReport);
}

export function buildPatternCatalog(rows: readonly PlayerPatternRow[]): PatternCatalogRow[] {
  const totalPlayers = Math.max(1, rows.length);
  const totalFlagged = Math.max(1, rows.filter((r) => r.severity !== 'none').length);

  const catalog = new Map<
    string,
    {
      playerCount: number;
      flaggedCount: number;
      shadowRingCount: number;
      profitableCount: number;
      flaggedProfit: number;
      flaggedRoiSum: number;
      flaggedOrRingCount: number;
      totalProfit: number;
      roiSum: number;
    }
  >();

  for (const row of rows) {
    const isFlagged = row.severity !== 'none';
    const isShadowRing = !isFlagged && row.ringClusterId !== '';
    for (const flag of row.patterns.split(';')) {
      if (!flag) continue;
      const entry = catalog.get(flag) ?? {
        playerCount: 0,
        flaggedCount: 0,
        shadowRingCount: 0,
        profitableCount: 0,
        flaggedProfit: 0,
        flaggedRoiSum: 0,
        flaggedOrRingCount: 0,
        totalProfit: 0,
        roiSum: 0,
      };
      catalog.set(flag, entry);
      entry.playerCount += 1;
      if (isFlagged) entry.flaggedCount += 1;
      if (isShadowRing) entry.shadowRingCount += 1;
      if (row.profit > 0) entry.profitableCount += 1;
      if (isFlagged || isShadowRing) {
        entry.flaggedProfit += row.profit;
        entry.flaggedRoiSum += row.roi;
        entry.flaggedOrRingCount += 1;
      }
      entry.totalProfit += row.profit;
      entry.roiSum += row.roi;
    }
  }

  return [...catalog.entries()]
    .map(([pattern, entry]) => {
      const populationShare = safeDivide(entry.playerCount, totalPlayers);
      const alertShare = safeDivide(entry.flaggedCount, totalFlagged);
      const alertLift = populationShare > 0 ? safeDivide(alertShare, populationShare) : 0;
      return {
        pattern,
        category: getPatternCategory(pattern),
        playerCount: entry.playerCount,
        flaggedCount: entry.flaggedCount,
        shadowRingCount: entry.shadowRingCount,
        profitableCount: entry.profitableCount,
        profitableRate: round(safeDivide(entry.profitableCount, entry.playerCount), 6),
        populationShare: round(populationShare, 6),
        alertShare: round(alertShare, 6),
        alertLift: round(alertLift, 4),
        flaggedProfit: round(entry.flaggedProfit, 3),
        flaggedAvgRoi: round(safeDivide(entry.flaggedRoiSum, entry.flaggedOrRingCount), 6),
        totalProfit: round(entry.totalProfit, 3),
        avgRoi: round(safeDivide(entry.roiSum, entry.playerCount), 6),
        avgProfit: round(safeDivide(entry.totalProfit, entry.playerCount), 3),
      };
    })
    .sort(
      (a, b) =>
        b.flaggedCount - a.flaggedCount ||
        b.alertLift - a.alertLift ||
        b.shadowRingCount - a.shadowRingCount ||
        b.playerCount - a.playerCount,
    );
}

export function buildPatternArchetypes(rows: readonly PlayerPatternRow[]): PatternArchetypeRow[] {
  const totalPlayers = Math.max(1, rows.length);
  const totalFlagged = Math.max(1, rows.filter((r) => r.severity !== 'none').length);
  const groups = new Map<
    string,
    {
      playerCount: number;
      flaggedCount: number;
      shadowRingCount: number;
      profitableCount: number;
      flaggedProfit: number;
      totalProfit: number;
      roiSum: number;
      notable: PlayerPatternRow[];
    }
  >();

  for (const row of rows) {
    const key = row.archetype || 'recreational_baseline';
    const entry = groups.get(key) ?? {
      playerCount: 0,
      flaggedCount: 0,
      shadowRingCount: 0,
      profitableCount: 0,
      flaggedProfit: 0,
      totalProfit: 0,
      roiSum: 0,
      notable: [],
    };
    groups.set(key, entry);
    const isFlagged = row.severity !== 'none';
    const isShadowRing = !isFlagged && row.ringClusterId !== '';
    entry.playerCount += 1;
    if (isFlagged) entry.flaggedCount += 1;
    if (isShadowRing) entry.shadowRingCount += 1;
    if (row.profit > 0) entry.profitableCount += 1;
    if (isFlagged || isShadowRing) {
      entry.flaggedProfit += row.profit;
      entry.notable.push(row);
    } else if (entry.notable.length < 4 && row.profit > 0) {
      entry.notable.push(row);
    }
    entry.totalProfit += row.profit;
    entry.roiSum += row.roi;
  }

  return [...groups.entries()]
    .map(([archetype, entry]) => {
      const popShare = safeDivide(entry.playerCount, totalPlayers);
      const alertShare = safeDivide(entry.flaggedCount, totalFlagged);
      const topPlayers = [...entry.notable]
        .sort(
          (a, b) =>
            (a.severity !== 'none' ? 0 : 1) - (b.severity !== 'none' ? 0 : 1) ||
            b.profit - a.profit,
        )
        .slice(0, 5)
        .map((r) => r.playerId)
        .join(';');
      return {
        archetype,
        description: ARCHETYPE_DESCRIPTIONS[archetype] ?? '',
        playerCount: entry.playerCount,
        flaggedCount: entry.flaggedCount,
        shadowRingCount: entry.shadowRingCount,
        profitableCount: entry.profitableCount,
        alertLift: round(popShare > 0 ? safeDivide(alertShare, popShare) : 0, 4),
        flaggedProfit: round(entry.flaggedProfit, 3),
        totalProfit: round(entry.totalProfit, 3),
        avgRoi: round(safeDivide(entry.roiSum, entry.playerCount), 6),
        topPlayers,
      };
    })
    .sort(
      (a, b) =>
        b.flaggedCount - a.flaggedCount ||
        b.shadowRingCount - a.shadowRingCount ||
        b.flaggedProfit - a.flaggedProfit ||
        b.playerCount - a.playerCount,
    );
}

export function buildPatternCooccurrence(
  rows: readonly PlayerPatternRow[],
): PatternCooccurrenceRow[] {
  const totalPlayers = Math.max(1, rows.length);
  const totalFlagged = Math.max(1, rows.filter((r) => r.severity !== 'none').length);
  const pairs = new Map<
    string,
    {
      a: string;
      b: string;
      coPlayerCount: number;
      coFlaggedCount: number;
      coRingCount: number;
      flaggedOrRingProfit: number;
      examples: PlayerPatternRow[];
    }
  >();

  for (const row of rows) {
    const tags = [...new Set(row.patterns.split(';').filter(Boolean))].sort();
    if (tags.length < 2) continue;
    const isFlagged = row.severity !== 'none';
    const isRing = row.ringClusterId !== '';
    for (let i = 0; i < tags.length; i += 1) {
      for (let j = i + 1; j < tags.length; j += 1) {
        const a = tags[i]!;
        const b = tags[j]!;
        const key = a + '|' + b;
        const entry = pairs.get(key) ?? {
          a,
          b,
          coPlayerCount: 0,
          coFlaggedCount: 0,
          coRingCount: 0,
          flaggedOrRingProfit: 0,
          examples: [],
        };
        pairs.set(key, entry);
        entry.coPlayerCount += 1;
        if (isFlagged) entry.coFlaggedCount += 1;
        if (isRing) entry.coRingCount += 1;
        if (isFlagged || isRing) {
          entry.flaggedOrRingProfit += row.profit;
          entry.examples.push(row);
        }
      }
    }
  }

  return [...pairs.values()]
    .filter((p) => p.coFlaggedCount >= 2 || (p.coFlaggedCount >= 1 && p.coRingCount >= 2))
    .map((p) => {
      const popShare = safeDivide(p.coPlayerCount, totalPlayers);
      const alertShare = safeDivide(p.coFlaggedCount, totalFlagged);
      const sharpCount = new Set(p.examples.map((e) => e.playerId)).size;
      const examples = [...p.examples]
        .sort((x, y) => y.profit - x.profit)
        .slice(0, 4)
        .map((e) => e.playerId)
        .join(';');
      return {
        patternA: p.a,
        patternB: p.b,
        coPlayerCount: p.coPlayerCount,
        coFlaggedCount: p.coFlaggedCount,
        coRingCount: p.coRingCount,
        sharpShare: round(safeDivide(sharpCount, p.coPlayerCount), 6),
        alertLift: round(popShare > 0 ? safeDivide(alertShare, popShare) : 0, 4),
        flaggedOrRingProfit: round(p.flaggedOrRingProfit, 3),
        examplePlayers: examples,
      };
    })
    .sort(
      (a, b) =>
        b.coFlaggedCount - a.coFlaggedCount ||
        b.alertLift - a.alertLift ||
        b.flaggedOrRingProfit - a.flaggedOrRingProfit,
    )
    .slice(0, 40);
}
