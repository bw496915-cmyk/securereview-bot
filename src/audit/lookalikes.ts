import type { AuditBotStore } from '../bot/store.ts';
import {
  asAgentId,
  asPlayerId,
  asScore0To100,
  asUsd,
  toCanonicalStem,
  type AgentId,
  type CanonicalStem,
  type PlayerId,
  type Score0To100,
  type UsdAmount,
} from './branded.ts';

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)));
  return sorted[idx] ?? 0;
}

export interface DerivedLookalikeThresholds {
  basis: 'anchor_and_population' | 'population_quantiles';
  minTickets: number;
  minProfit: UsdAmount;
  maxTopWinShare: number;
  minZOrCusum: number;
}

/**
 * Derives lookalike screening thresholds dynamically from the live player population
 * (and optional anchor player) instead of static hardcoded cutoffs that go stale.
 */
export function deriveLookalikeThresholds(
  store: AuditBotStore,
  anchorPlayerId?: string,
): DerivedLookalikeThresholds {
  const winners = store.playerScores.filter((p) => num(p.profit) > 0 && num(p.tickets) >= 5);
  const profits = winners.map((p) => num(p.profit)).sort((a, b) => a - b);
  const tickets = winners.map((p) => num(p.tickets)).sort((a, b) => a - b);

  // Population-derived baselines (median winner tickets, ~40th percentile winner profit)
  let minTickets = Math.max(8, Math.min(20, Math.round(quantile(tickets, 0.35) || 10)));
  let minProfit = Math.max(250, Math.min(1500, Math.round(quantile(profits, 0.5) || 400)));
  let maxTopWinShare = 0.45;
  let minZOrCusum = 1.8;
  let basis: DerivedLookalikeThresholds['basis'] = 'population_quantiles';

  const anchorKey = anchorPlayerId ? asPlayerId(anchorPlayerId) : null;
  const anchorScore = anchorKey ? store.gsPlayerById.get(anchorKey) : undefined;
  const anchorForensic = anchorKey ? store.gsForensicById.get(anchorKey) : undefined;
  if (anchorScore) {
    basis = 'anchor_and_population';
    const aTix = num(anchorScore.tickets);
    const aProf = num(anchorScore.profit);
    const aTopShare = anchorForensic ? num(anchorForensic.topWinShare) : 0.25;
    if (aTix > 0) {
      minTickets = Math.max(8, Math.min(minTickets, Math.round(aTix * 0.4)));
    }
    if (aProf > 0) {
      minProfit = Math.max(250, Math.min(minProfit, Math.round(aProf * 0.12)));
    }
    if (aTopShare > 0 && aTopShare < 0.8) {
      maxTopWinShare = Math.min(0.5, Math.max(0.35, Math.round((aTopShare + 0.25) * 100) / 100));
    }
    minZOrCusum = Math.max(1.7, Math.min(2.2, Math.round(num(anchorScore.winZ) * 0.5 * 100) / 100));
  }

  return {
    basis,
    minTickets,
    minProfit: asUsd(minProfit),
    maxTopWinShare,
    minZOrCusum,
  };
}

export interface SharpLookalikeRow {
  playerId: PlayerId;
  canonicalStem: CanonicalStem;
  agent: AgentId;
  severity: string;
  bucket: 'unflagged_hidden_sharp' | 'flagged_sharp_peer';
  lookalikeScore: Score0To100;
  tickets: number;
  wins: number;
  losses: number;
  expectedWins: number;
  profit: UsdAmount;
  profitExcludingTopWin: UsdAmount;
  topWinSharePct: number;
  roiPct: number;
  winZ: number;
  profitZ: number;
  cusum: number;
  avgOdds: number;
  liveSharePct: number;
  maxLimitSharePct: number;
  sharpExecutionScore: Score0To100;
  topSport: string;
  topMarket: string;
  whySharp: string[];
}

export interface SharpLookalikeOptions {
  anchorPlayerId?: string;
  unflaggedOnly?: boolean;
  minTickets?: number;
  minProfit?: number;
  maxTopWinShare?: number;
  minZOrCusum?: number;
  limit?: number;
}

export function explainWhySharp(
  store: AuditBotStore,
  rawPlayerId: string,
): { found: boolean; playerId: string; summary: string; reasons: string[] } {
  const key = rawPlayerId.trim().toUpperCase();
  const p = store.gsPlayerById.get(key);
  if (!p) {
    return {
      found: false,
      playerId: key,
      summary: `No gsLive score row found for ${key}.`,
      reasons: [],
    };
  }
  const f = store.gsForensicById.get(key);
  const m = store.gsMicroById?.get(key);
  const b = store.gsBetlogById?.get(key);
  const st = store.gsStatById?.get(key);
  const l = store.gsLinkageById?.get(key);

  const tix = num(p.tickets);
  const wins = num(p.wins);
  const losses = num(p.losses);
  const expWins = num(p.expectedWins);
  const profit = Math.round(num(p.profit));
  const roiPct = (num(p.roi) * 100).toFixed(1);
  const avgOdds = num(p.avgOdds);
  const winZ = num(p.winZ);
  const profitZ = num(p.profitZ);
  const cusum = num(p.cusumWinRatio);
  const exTop = f ? Math.round(num(f.profitExcludingTopWin)) : profit;
  const topSharePct = f ? (num(f.topWinShare) * 100).toFixed(1) : '0.0';
  const livePct = f ? Math.round(num(f.liveShare) * 100) : 0;
  const maxLimPct = m ? Math.round(num(m.maxLimitShare) * 100) : 0;
  const sharpScore = m ? Math.round(num(m.sharpExecutionScore)) : 0;

  const reasons: string[] = [];
  reasons.push(
    `Beat offered prices (${avgOdds.toFixed(2)} avg odds): went ${wins}W-${losses}L (${tix}t) vs ${expWins.toFixed(1)} expected break-even wins (Win Z ${winZ.toFixed(2)}, Profit Z ${profitZ.toFixed(2)}).`,
  );
  if (st && num(st.exactWinP) > 0 && num(st.exactWinP) < 0.05) {
    const pStr =
      num(st.exactWinP) < 0.001 ? num(st.exactWinP).toExponential(2) : num(st.exactWinP).toFixed(4);
    reasons.push(
      `Statistically unlikely by chance: exact tail p=${pStr}` +
        (num(st.bootstrapIterations) > 0
          ? `, 95% ROI CI [${(num(st.roiCiLow) * 100).toFixed(1)}%, ${(num(st.roiCiHigh) * 100).toFixed(1)}%].`
          : '.'),
    );
  }
  if (exTop > 0) {
    reasons.push(
      `Not a one-hit wonder: +$${profit.toLocaleString('en-US')} (+${roiPct}% ROI) and still +$${exTop.toLocaleString('en-US')} excluding largest win (top win only ${topSharePct}%, CUSUM ${cusum.toFixed(2)}).`,
    );
  }
  if (sharpScore > 0 || maxLimPct >= 50 || livePct >= 80) {
    reasons.push(
      `Sharp execution (${sharpScore}/100): ${livePct}% live, ${maxLimPct}% max-limit collar hits` +
        (b?.primaryProfile
          ? `, profile ${b.primaryProfile} (${b.minDelaySec}-${b.maxDelaySec}s delay).`
          : '.'),
    );
  }
  if (l && num(l.sameGroupFlaggedPeerCount) > 0) {
    reasons.push(
      `Ring/group context: shares user group ${l.sameGroupIds} with ${l.sameGroupFlaggedPeerCount} flagged peer(s) (${l.sameGroupFlaggedPeers}).`,
    );
  }

  return {
    found: true,
    playerId: p.playerId || key,
    summary: `${p.playerId || key} (${p.agent || '—'}, ${p.severity || 'none'}): ${wins}W-${losses}L (exp ${expWins.toFixed(1)}), +$${profit.toLocaleString('en-US')} (+${roiPct}% ROI), ex-top +$${exTop.toLocaleString('en-US')}, sharp ${sharpScore}/100`,
    reasons,
  };
}

export function findSharpLookalikes(
  store: AuditBotStore,
  options: SharpLookalikeOptions = {},
): SharpLookalikeRow[] {
  const anchorKey = options.anchorPlayerId ? asPlayerId(options.anchorPlayerId) : null;
  const derived = deriveLookalikeThresholds(store, anchorKey ?? undefined);
  const unflaggedOnly = options.unflaggedOnly ?? true;
  const minTickets = options.minTickets ?? derived.minTickets;
  const minProfit = options.minProfit ?? derived.minProfit;
  const maxTopWinShare = options.maxTopWinShare ?? derived.maxTopWinShare;
  const minZOrCusum = options.minZOrCusum ?? derived.minZOrCusum;
  const limit = options.limit ?? 20;

  const rows: SharpLookalikeRow[] = [];
  for (const p of store.playerScores) {
    const key = (p.playerId ?? '').trim().toUpperCase();
    if (!key || (anchorKey && key === anchorKey)) continue;
    const sev = (p.severity ?? 'none').toLowerCase();
    if (unflaggedOnly && sev !== 'none') continue;

    const tix = num(p.tickets);
    const profit = num(p.profit);
    if (tix < minTickets || profit < minProfit) continue;

    const f = store.gsForensicById.get(key);
    const m = store.gsMicroById?.get(key);
    const exTop = f ? num(f.profitExcludingTopWin) : 0;
    const topShare = f ? num(f.topWinShare) : 1;
    const liveShare = f ? num(f.liveShare) : 0;
    if (exTop <= 0 || topShare > maxTopWinShare) continue;

    const winZ = num(p.winZ);
    const profitZ = num(p.profitZ);
    const cusum = num(p.cusumWinRatio);
    if (winZ < minZOrCusum && profitZ < minZOrCusum && cusum < Math.max(2.0, minZOrCusum)) {
      continue;
    }

    const avgOdds = num(p.avgOdds);
    const maxLim = m ? num(m.maxLimitShare) : 0;
    const sharpScore = m ? num(m.sharpExecutionScore) : 0;

    // Composite EMM102-style lookalike score (0-100)
    const lookalikeScore = Math.min(
      100,
      Math.round(
        Math.min(35, (winZ + profitZ) * 5.5) +
          Math.min(20, cusum * 5.5) +
          Math.min(15, liveShare * 15) +
          Math.min(15, maxLim * 15) +
          Math.min(15, (1 - topShare) * 15),
      ),
    );

    const whySharp: string[] = [];
    whySharp.push(
      `${num(p.wins)}W-${num(p.losses)}L vs ${num(p.expectedWins).toFixed(1)} exp @ ${avgOdds.toFixed(2)}`,
    );
    whySharp.push(
      `ex-top +$${Math.round(exTop).toLocaleString('en-US')} (top ${(topShare * 100).toFixed(0)}%)`,
    );
    if (maxLim >= 0.5) whySharp.push(`${Math.round(maxLim * 100)}% max-limit`);
    if (cusum >= 2.4) whySharp.push(`CUSUM ${cusum.toFixed(2)}`);

    rows.push({
      playerId: asPlayerId(p.playerId || key),
      canonicalStem: toCanonicalStem(p.playerId || key),
      agent: asAgentId(p.agent || '—'),
      severity: sev,
      bucket: sev === 'none' ? 'unflagged_hidden_sharp' : 'flagged_sharp_peer',
      lookalikeScore: asScore0To100(lookalikeScore),
      tickets: tix,
      wins: num(p.wins),
      losses: num(p.losses),
      expectedWins: Math.round(num(p.expectedWins) * 10) / 10,
      profit: asUsd(Math.round(profit)),
      profitExcludingTopWin: asUsd(Math.round(exTop)),
      topWinSharePct: Math.round(topShare * 1000) / 10,
      roiPct: Math.round(num(p.roi) * 1000) / 10,
      winZ: Math.round(winZ * 100) / 100,
      profitZ: Math.round(profitZ * 100) / 100,
      cusum: Math.round(cusum * 100) / 100,
      avgOdds: Math.round(avgOdds * 100) / 100,
      liveSharePct: Math.round(liveShare * 100),
      maxLimitSharePct: Math.round(maxLim * 100),
      sharpExecutionScore: asScore0To100(sharpScore),
      topSport: p.topSport || '',
      topMarket: p.topMarket || '',
      whySharp,
    });
  }

  return rows
    .sort(
      (a, b) =>
        b.lookalikeScore - a.lookalikeScore ||
        b.winZ + b.profitZ + b.cusum - (a.winZ + a.profitZ + a.cusum) ||
        b.profit - a.profit,
    )
    .slice(0, limit);
}
