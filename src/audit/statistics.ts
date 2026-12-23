import { benjaminiHochberg, clamp, safeDivide } from './math.ts';
import { isScorableTicket } from './scoring.ts';
import type { NormalizedTicket, PlayerScore } from './types.ts';

export interface PlayerStatisticalRow {
  playerId: string;
  userId: string;
  agent: string;
  tickets: number;
  wins: number;
  expectedWins: number;
  exactWinP: number;
  exactWinQ: number;
  roiCiLow: number;
  roiCiHigh: number;
  bootstrapIterations: number;
}

export function exactPoissonBinomialUpperTail(
  probabilities: readonly number[],
  observedWins: number,
): number {
  const n = probabilities.length;
  if (n === 0) return 1;
  if (observedWins <= 0) return 1;
  if (observedWins > n) return 0;

  const dist = new Float64Array(n + 1);
  dist[0] = 1;
  let max = 0;
  for (const rawP of probabilities) {
    const p = clamp(rawP, 0, 1);
    for (let k = max + 1; k >= 1; k -= 1) {
      dist[k] = (dist[k] ?? 0) * (1 - p) + (dist[k - 1] ?? 0) * p;
    }
    dist[0] = (dist[0] ?? 0) * (1 - p);
    max += 1;
  }

  let tail = 0;
  for (let k = observedWins; k <= n; k += 1) tail += dist[k] ?? 0;
  return clamp(tail, 0, 1);
}

function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted: ArrayLike<number>, q: number): number {
  if (sorted.length === 0) return 0;
  const position = clamp(q, 0, 1) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return (sorted[lower] ?? 0) * (1 - weight) + (sorted[upper] ?? 0) * weight;
}

export function bootstrapRoiCi(
  profits: readonly number[],
  stakes: readonly number[],
  iterations = 500,
  seed = 1,
): { low: number; high: number; iterations: number } {
  const n = Math.min(profits.length, stakes.length);
  if (n < 5 || iterations <= 0) return { low: 0, high: 0, iterations: 0 };
  const random = mulberry32(seed);
  // TypedArray.sort() without comparator uses Bun 1.5's native fast numeric sort.
  const samples = new Float64Array(iterations);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let profit = 0;
    let stake = 0;
    for (let i = 0; i < n; i += 1) {
      const index = Math.floor(random() * n);
      profit += profits[index] ?? 0;
      stake += stakes[index] ?? 0;
    }
    samples[iteration] = safeDivide(profit, stake);
  }
  samples.sort();
  return {
    low: quantile(samples, 0.025),
    high: quantile(samples, 0.975),
    iterations,
  };
}

export function buildPlayerStatistics(
  tickets: readonly NormalizedTicket[],
  playerScores: readonly PlayerScore[],
  minTickets: number,
): PlayerStatisticalRow[] {
  const byPlayer = new Map<
    string,
    {
      probabilities: number[];
      profits: number[];
      stakes: number[];
      wins: number;
      userId: string;
      agent: string;
    }
  >();

  for (const ticket of tickets) {
    if (!isScorableTicket(ticket)) continue;
    const entry = byPlayer.get(ticket.playerId) ?? {
      probabilities: [],
      profits: [],
      stakes: [],
      wins: 0,
      userId: ticket.userId,
      agent: ticket.agent,
    };
    byPlayer.set(ticket.playerId, entry);
    entry.probabilities.push(1 / ticket.finalOdds);
    entry.profits.push(ticket.groupResult);
    entry.stakes.push(ticket.bet);
    if (ticket.settlement === 'win') entry.wins += 1;
    if (!entry.userId) entry.userId = ticket.userId;
    if (!entry.agent) entry.agent = ticket.agent;
  }

  const rows: PlayerStatisticalRow[] = [];
  for (const score of playerScores) {
    const entry = byPlayer.get(score.playerId);
    if (!entry) continue;
    const expectedWins = entry.probabilities.reduce((sum, value) => sum + value, 0);
    const exactWinP = exactPoissonBinomialUpperTail(entry.probabilities, entry.wins);
    const ci =
      entry.probabilities.length >= 5
        ? bootstrapRoiCi(entry.profits, entry.stakes, 500, hashSeed(score.playerId))
        : { low: 0, high: 0, iterations: 0 };
    rows.push({
      playerId: score.playerId,
      userId: score.userId || entry.userId,
      agent: score.agent || entry.agent,
      tickets: entry.probabilities.length,
      wins: entry.wins,
      expectedWins,
      exactWinP,
      exactWinQ: 1,
      roiCiLow: ci.low,
      roiCiHigh: ci.high,
      bootstrapIterations: ci.iterations,
    });
  }

  const tested = rows.filter((row) => row.tickets >= minTickets);
  const qValues = benjaminiHochberg(tested.map((row) => row.exactWinP));
  for (let i = 0; i < tested.length; i += 1) {
    const row = tested[i];
    if (row) row.exactWinQ = qValues[i] ?? 1;
  }

  rows.sort(
    (a, b) =>
      a.exactWinP - b.exactWinP || b.tickets - a.tickets || a.playerId.localeCompare(b.playerId),
  );
  return rows;
}
