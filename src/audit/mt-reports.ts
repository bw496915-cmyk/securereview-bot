import { coerceText, isPlainRecord, toFiniteNumber } from '../core/coerce.ts';
import { round } from './math.ts';
import type { PpmPlayerScoreRow } from './ppm.ts';
import type { PlayerScore, RawBet, SummaryReportRow, UserReportRow } from './types.ts';

export interface NormalizedOpenBetRow {
  playerId: string;
  groupName: string;
  agent: string;
  openRiskUsd: number;
  openToWinUsd: number;
  wagerCount: number;
  evPct: number;
  lifetimeEvPct: number;
}

export interface OpenBetsPlayerExposure {
  playerId: string;
  agent: string;
  openRiskUsd: number;
  openToWinUsd: number;
  wagerCount: number;
  evPct: number;
  lifetimeEvPct: number;
  rowCount: number;
}

export interface OpenBetsExposureReport {
  rows: NormalizedOpenBetRow[];
  byPlayer: Map<string, OpenBetsPlayerExposure>;
  totals: {
    rowCount: number;
    playerCount: number;
    totalOpenRiskUsd: number;
    totalOpenToWinUsd: number;
    totalWagerCount: number;
  };
}

export interface NormalizedEvUserRow {
  playerId: string;
  agent: string;
  riskUsd: number;
  profitUsd: number;
  evUsd: number;
  evPct: number;
  wagerCount: number;
}

export interface NormalizedEvEventRow {
  eventId: string;
  sport: string;
  league: string;
  riskUsd: number;
  profitUsd: number;
  evUsd: number;
  evPct: number;
  wagerCount: number;
}

export interface NormalizedEvSummaryRow {
  groupName: string;
  sport: string;
  wagerType: string;
  marketTypeCategory: string;
  periodType: string;
  riskUsd: number;
  profitUsd: number;
  evUsd: number;
  evPct: number;
  wagerCount: number;
}

export type EvReconciliationStatus = 'matched' | 'delta' | 'platform_only' | 'local_only';

export interface EvPlayerDeltaRow {
  playerId: string;
  agent: string;
  platformEvUsd: number;
  localGsLiveEvUsd: number;
  localPpmEvUsd: number;
  localCombinedEvUsd: number;
  evDeltaUsd: number;
  absEvDeltaUsd: number;
  toleranceUsd: number;
  status: EvReconciliationStatus;
  platformRiskUsd: number;
  platformProfitUsd: number;
  platformWagerCount: number;
}

export interface EvReconciliationInput {
  usersEv: readonly UserReportRow[];
  eventsEv: readonly Record<string, unknown>[];
  summaryEv: readonly SummaryReportRow[];
  rawBets: readonly RawBet[];
  ppmPlayers: readonly PpmPlayerScoreRow[];
  gsLivePlayers?: readonly PlayerScore[];
}

export interface EvReconciliationReport {
  users: NormalizedEvUserRow[];
  events: NormalizedEvEventRow[];
  summary: NormalizedEvSummaryRow[];
  playerDeltas: EvPlayerDeltaRow[];
  byPlayer: Map<string, EvPlayerDeltaRow>;
  totals: {
    usersEvRows: number;
    eventsEvRows: number;
    summaryEvRows: number;
    platformEvTotalUsd: number;
    localGsLiveEvTotalUsd: number;
    localPpmEvTotalUsd: number;
    matchedPlayers: number;
    deltaPlayers: number;
    platformOnlyPlayers: number;
    localOnlyPlayers: number;
  };
}

export type BettorPnlCrossCheckStatus = 'matched' | 'mismatch' | 'platform_only';

export interface BettorPnlCrossCheckRow {
  playerId: string;
  agent: string;
  platformHouseProfitUsd: number;
  localHouseProfitUsd: number | null;
  profitDeltaUsd: number | null;
  toleranceUsd: number;
  status: BettorPnlCrossCheckStatus;
  platformRiskUsd: number;
  localRiskUsd: number | null;
  platformWagerCount: number;
}

export interface BettorPnlCrossCheckReport {
  rows: BettorPnlCrossCheckRow[];
  byPlayer: Map<string, BettorPnlCrossCheckRow>;
  totals: {
    rowCount: number;
    matchedPlayers: number;
    mismatchPlayers: number;
    platformOnlyPlayers: number;
    platformHouseProfitTotalUsd: number;
    localHouseProfitTotalUsd: number;
  };
}

function explicitFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function resolveEvUsd(
  row: Record<string, unknown>,
  riskUsd: number,
): {
  evUsd: number;
  evPct: number;
} {
  const evPct = explicitFiniteNumber(row.evPct ?? row.expectedValuePct) ?? 0;
  const explicitEv =
    explicitFiniteNumber(row.ev) ??
    explicitFiniteNumber(row.evSum) ??
    explicitFiniteNumber(row.expectedValue) ??
    explicitFiniteNumber(row.evAmount);
  if (explicitEv !== null) {
    return { evUsd: round(explicitEv, 2), evPct: round(evPct, 4) };
  }
  if (evPct !== 0 && riskUsd !== 0) {
    return { evUsd: round((evPct / 100) * riskUsd, 2), evPct: round(evPct, 4) };
  }
  return { evUsd: 0, evPct: round(evPct, 4) };
}

function pickPlayerId(row: Record<string, unknown>): string {
  return coerceText(
    row.partnerUserId ?? row.partnerUserID ?? row.playerId ?? row.playerName ?? row.userName ?? '',
  ).trim();
}

function pickAgent(row: Record<string, unknown>): string {
  return coerceText(row.agent ?? row.agentName ?? row.masterAgent ?? '').trim();
}

export function normalizeOpenBetRows(
  rawRows: readonly Record<string, unknown>[],
): OpenBetsExposureReport {
  const rows: NormalizedOpenBetRow[] = [];
  const accMap = new Map<
    string,
    {
      playerId: string;
      agent: string;
      openRiskUsd: number;
      openToWinUsd: number;
      wagerCount: number;
      evPctWeightedSum: number;
      lifetimeEvPctWeightedSum: number;
      evWeightSum: number;
      lastEvPct: number;
      lastLifetimeEvPct: number;
      rowCount: number;
    }
  >();

  let totalOpenRiskUsd = 0;
  let totalOpenToWinUsd = 0;
  let totalWagerCount = 0;

  for (const row of rawRows) {
    if (!isPlainRecord(row)) continue;
    const playerId = pickPlayerId(row);
    const groupName = coerceText(row.groupName ?? row.group ?? row.sport ?? '').trim();
    const agent = pickAgent(row);
    const openRiskUsd = round(toFiniteNumber(row.risk ?? row.bet ?? row.openRisk ?? row.stake), 2);
    const openToWinUsd = round(toFiniteNumber(row.toWin ?? row.openToWin ?? row.potentialWin), 2);
    const wagerCount = Math.round(toFiniteNumber(row.wagerCount ?? row.wagers ?? row.count));
    const evPct = round(toFiniteNumber(row.evPct ?? row.ev), 4);
    const lifetimeEvPct = round(toFiniteNumber(row.lifetimeEvPct ?? row.lifetimeEv), 4);

    if (openRiskUsd === 0 && openToWinUsd === 0 && wagerCount === 0 && !playerId && !groupName) {
      continue;
    }

    rows.push({
      playerId,
      groupName,
      agent,
      openRiskUsd,
      openToWinUsd,
      wagerCount,
      evPct,
      lifetimeEvPct,
    });
    totalOpenRiskUsd += openRiskUsd;
    totalOpenToWinUsd += openToWinUsd;
    totalWagerCount += wagerCount;

    if (!playerId) continue;
    const upper = playerId.toUpperCase();
    const cur = accMap.get(upper) ?? {
      playerId,
      agent,
      openRiskUsd: 0,
      openToWinUsd: 0,
      wagerCount: 0,
      evPctWeightedSum: 0,
      lifetimeEvPctWeightedSum: 0,
      evWeightSum: 0,
      lastEvPct: 0,
      lastLifetimeEvPct: 0,
      rowCount: 0,
    };
    if (!cur.agent && agent) cur.agent = agent;
    cur.openRiskUsd += openRiskUsd;
    cur.openToWinUsd += openToWinUsd;
    cur.wagerCount += wagerCount;
    cur.rowCount += 1;
    if (openRiskUsd > 0) {
      cur.evPctWeightedSum += evPct * openRiskUsd;
      cur.lifetimeEvPctWeightedSum += lifetimeEvPct * openRiskUsd;
      cur.evWeightSum += openRiskUsd;
    }
    if (evPct !== 0) cur.lastEvPct = evPct;
    if (lifetimeEvPct !== 0) cur.lastLifetimeEvPct = lifetimeEvPct;
    accMap.set(upper, cur);
  }

  const byPlayer = new Map<string, OpenBetsPlayerExposure>();
  for (const [upper, acc] of accMap) {
    byPlayer.set(upper, {
      playerId: acc.playerId,
      agent: acc.agent,
      openRiskUsd: round(acc.openRiskUsd, 2),
      openToWinUsd: round(acc.openToWinUsd, 2),
      wagerCount: acc.wagerCount,
      evPct:
        acc.evWeightSum > 0
          ? round(acc.evPctWeightedSum / acc.evWeightSum, 4)
          : round(acc.lastEvPct, 4),
      lifetimeEvPct:
        acc.evWeightSum > 0
          ? round(acc.lifetimeEvPctWeightedSum / acc.evWeightSum, 4)
          : round(acc.lastLifetimeEvPct, 4),
      rowCount: acc.rowCount,
    });
  }

  return {
    rows,
    byPlayer,
    totals: {
      rowCount: rows.length,
      playerCount: byPlayer.size,
      totalOpenRiskUsd: round(totalOpenRiskUsd, 2),
      totalOpenToWinUsd: round(totalOpenToWinUsd, 2),
      totalWagerCount,
    },
  };
}

export function buildEvReportReconciliation(input: EvReconciliationInput): EvReconciliationReport {
  const users: NormalizedEvUserRow[] = [];
  const platformByUpper = new Map<
    string,
    {
      playerId: string;
      agent: string;
      riskUsd: number;
      profitUsd: number;
      evUsd: number;
      wagerCount: number;
    }
  >();

  let platformEvTotalUsd = 0;
  for (const row of input.usersEv) {
    if (!isPlainRecord(row)) continue;
    const playerId = pickPlayerId(row);
    const agent = pickAgent(row);
    const riskUsd = round(toFiniteNumber(row.risk ?? row.bet), 2);
    const profitUsd = round(toFiniteNumber(row.profit), 2);
    const wagerCount = Math.round(toFiniteNumber(row.wagerCount ?? row.wagers));
    const { evUsd, evPct } = resolveEvUsd(row, riskUsd);
    if (!playerId && riskUsd === 0 && profitUsd === 0 && evUsd === 0 && wagerCount === 0) continue;
    users.push({ playerId, agent, riskUsd, profitUsd, evUsd, evPct, wagerCount });
    platformEvTotalUsd += evUsd;

    if (!playerId) continue;
    const upper = playerId.toUpperCase();
    const cur = platformByUpper.get(upper) ?? {
      playerId,
      agent,
      riskUsd: 0,
      profitUsd: 0,
      evUsd: 0,
      wagerCount: 0,
    };
    if (!cur.agent && agent) cur.agent = agent;
    cur.riskUsd += riskUsd;
    cur.profitUsd += profitUsd;
    cur.evUsd += evUsd;
    cur.wagerCount += wagerCount;
    platformByUpper.set(upper, cur);
  }

  const events: NormalizedEvEventRow[] = [];
  for (const row of input.eventsEv) {
    if (!isPlainRecord(row)) continue;
    const eventId = coerceText(row.eventId ?? row.eID ?? row.id ?? '').trim();
    const sport = coerceText(row.sport ?? row.sportName ?? '').trim();
    const league = coerceText(row.league ?? row.leagueName ?? '').trim();
    const riskUsd = round(toFiniteNumber(row.risk ?? row.bet), 2);
    const profitUsd = round(toFiniteNumber(row.profit), 2);
    const wagerCount = Math.round(toFiniteNumber(row.wagerCount ?? row.wagers));
    const { evUsd, evPct } = resolveEvUsd(row, riskUsd);
    if (!eventId && riskUsd === 0 && profitUsd === 0 && evUsd === 0) continue;
    events.push({ eventId, sport, league, riskUsd, profitUsd, evUsd, evPct, wagerCount });
  }

  const summary: NormalizedEvSummaryRow[] = [];
  for (const row of input.summaryEv) {
    if (!isPlainRecord(row)) continue;
    const groupName = coerceText(row.groupName ?? row.group ?? '').trim();
    const sport = coerceText(row.sport ?? '').trim();
    const wagerType = coerceText(row.wagerType ?? '').trim();
    const marketTypeCategory = coerceText(row.marketTypeCategory ?? '').trim();
    const periodType = coerceText(row.periodType ?? '').trim();
    const riskUsd = round(toFiniteNumber(row.risk ?? row.bet), 2);
    const profitUsd = round(toFiniteNumber(row.profit), 2);
    const wagerCount = Math.round(toFiniteNumber(row.wagerCount ?? row.wagers));
    const { evUsd, evPct } = resolveEvUsd(row, riskUsd);
    if (!groupName && !sport && !wagerType && riskUsd === 0 && profitUsd === 0 && evUsd === 0) {
      continue;
    }
    summary.push({
      groupName,
      sport,
      wagerType,
      marketTypeCategory,
      periodType,
      riskUsd,
      profitUsd,
      evUsd,
      evPct,
      wagerCount,
    });
  }

  const agentMeta = new Map<string, { playerId: string; agent: string }>();
  for (const p of input.gsLivePlayers ?? []) {
    const upper = p.playerId.trim().toUpperCase();
    if (!upper) continue;
    agentMeta.set(upper, { playerId: p.playerId, agent: p.agent });
  }

  const localGsLiveByUpper = new Map<string, { playerId: string; agent: string; evUsd: number }>();
  let localGsLiveEvTotalUsd = 0;
  for (const bet of input.rawBets) {
    const rawEv = explicitFiniteNumber(bet.ev);
    if (rawEv === null) continue;
    const rawPlayerId = coerceText(bet.partnerUserID ?? bet.userID ?? '').trim();
    if (!rawPlayerId) continue;
    const fx = explicitFiniteNumber(bet.exchangeRate);
    const usdEv = fx !== null && fx > 0 && fx !== 1 ? rawEv / fx : rawEv;
    const upper = rawPlayerId.toUpperCase();
    const cur = localGsLiveByUpper.get(upper) ?? {
      playerId: rawPlayerId,
      agent: coerceText(bet.agent ?? '').trim(),
      evUsd: 0,
    };
    if (!cur.agent && bet.agent) cur.agent = coerceText(bet.agent).trim();
    cur.evUsd += usdEv;
    localGsLiveByUpper.set(upper, cur);
    localGsLiveEvTotalUsd += usdEv;
  }

  const localPpmByUpper = new Map<string, { playerId: string; agent: string; evUsd: number }>();
  let localPpmEvTotalUsd = 0;
  for (const ppm of input.ppmPlayers) {
    const rawPlayerId = ppm.playerId.trim();
    if (!rawPlayerId || !Number.isFinite(ppm.evSum)) continue;
    const upper = rawPlayerId.toUpperCase();
    const cur = localPpmByUpper.get(upper) ?? {
      playerId: rawPlayerId,
      agent: ppm.agent,
      evUsd: 0,
    };
    if (!cur.agent && ppm.agent) cur.agent = ppm.agent;
    cur.evUsd += ppm.evSum;
    localPpmByUpper.set(upper, cur);
    localPpmEvTotalUsd += ppm.evSum;
  }

  const playerKeys = new Set<string>(platformByUpper.keys());
  if (input.usersEv.length > 0) {
    for (const k of localGsLiveByUpper.keys()) playerKeys.add(k);
    for (const k of localPpmByUpper.keys()) playerKeys.add(k);
  }

  const playerDeltas: EvPlayerDeltaRow[] = [];
  let matchedPlayers = 0;
  let deltaPlayers = 0;
  let platformOnlyPlayers = 0;
  let localOnlyPlayers = 0;

  for (const upper of playerKeys) {
    const plat = platformByUpper.get(upper);
    const gsLocal = localGsLiveByUpper.get(upper);
    const ppmLocal = localPpmByUpper.get(upper);
    const meta = agentMeta.get(upper);
    const hasPlatform = plat !== undefined;
    const hasLocal = gsLocal !== undefined || ppmLocal !== undefined;

    const platformEvUsd = round(plat?.evUsd ?? 0, 2);
    const localGsLiveEvUsd = round(gsLocal?.evUsd ?? 0, 2);
    const localPpmEvUsd = round(ppmLocal?.evUsd ?? 0, 2);
    const localCombinedEvUsd = round(localGsLiveEvUsd + localPpmEvUsd, 2);
    const evDeltaUsd = round(platformEvUsd - localCombinedEvUsd, 2);
    const absEvDeltaUsd = round(Math.abs(evDeltaUsd), 2);
    const toleranceUsd = round(
      Math.max(1.0, 0.02 * Math.max(Math.abs(platformEvUsd), Math.abs(localCombinedEvUsd))),
      2,
    );

    let status: EvReconciliationStatus;
    if (hasPlatform && !hasLocal) {
      status = 'platform_only';
      platformOnlyPlayers += 1;
    } else if (!hasPlatform && hasLocal) {
      status = 'local_only';
      localOnlyPlayers += 1;
    } else if (absEvDeltaUsd <= toleranceUsd) {
      status = 'matched';
      matchedPlayers += 1;
    } else {
      status = 'delta';
      deltaPlayers += 1;
    }

    playerDeltas.push({
      playerId:
        plat?.playerId ?? gsLocal?.playerId ?? ppmLocal?.playerId ?? meta?.playerId ?? upper,
      agent: plat?.agent || gsLocal?.agent || ppmLocal?.agent || meta?.agent || '',
      platformEvUsd,
      localGsLiveEvUsd,
      localPpmEvUsd,
      localCombinedEvUsd,
      evDeltaUsd,
      absEvDeltaUsd,
      toleranceUsd,
      status,
      platformRiskUsd: round(plat?.riskUsd ?? 0, 2),
      platformProfitUsd: round(plat?.profitUsd ?? 0, 2),
      platformWagerCount: plat?.wagerCount ?? 0,
    });
  }

  playerDeltas.sort(
    (a, b) => b.absEvDeltaUsd - a.absEvDeltaUsd || a.playerId.localeCompare(b.playerId),
  );

  const byPlayer = new Map<string, EvPlayerDeltaRow>();
  for (const row of playerDeltas) {
    byPlayer.set(row.playerId.toUpperCase(), row);
  }

  return {
    users,
    events,
    summary,
    playerDeltas,
    byPlayer,
    totals: {
      usersEvRows: users.length,
      eventsEvRows: events.length,
      summaryEvRows: summary.length,
      platformEvTotalUsd: round(platformEvTotalUsd, 2),
      localGsLiveEvTotalUsd: round(localGsLiveEvTotalUsd, 2),
      localPpmEvTotalUsd: round(localPpmEvTotalUsd, 2),
      matchedPlayers,
      deltaPlayers,
      platformOnlyPlayers,
      localOnlyPlayers,
    },
  };
}

export function buildBettorPnlCrossCheck(
  bettorRows: readonly Record<string, unknown>[],
  byPlayerLocalPnl: ReadonlyMap<
    string,
    { playerId: string; agent: string; risk: number; profit: number }
  >,
): BettorPnlCrossCheckReport {
  const localByUpper = new Map<
    string,
    { playerId: string; agent: string; risk: number; profit: number }
  >();
  for (const [key, val] of byPlayerLocalPnl) {
    const upper = (val.playerId || key).trim().toUpperCase();
    if (!upper) continue;
    const cur = localByUpper.get(upper) ?? {
      playerId: val.playerId || key,
      agent: val.agent,
      risk: 0,
      profit: 0,
    };
    if (!cur.agent && val.agent) cur.agent = val.agent;
    cur.risk += val.risk;
    cur.profit += val.profit;
    localByUpper.set(upper, cur);
  }

  const platByUpper = new Map<
    string,
    {
      playerId: string;
      agent: string;
      platformHouseProfitUsd: number;
      platformRiskUsd: number;
      platformWagerCount: number;
    }
  >();
  for (const row of bettorRows) {
    if (!isPlainRecord(row)) continue;
    const playerId = pickPlayerId(row);
    if (!playerId) continue;
    const agent = pickAgent(row);
    const platformHouseProfitUsd = toFiniteNumber(
      row.profit ?? row.net ?? row.houseProfit ?? row.result,
    );
    const platformRiskUsd = toFiniteNumber(row.risk ?? row.bet ?? row.handle);
    const platformWagerCount = Math.round(
      toFiniteNumber(row.wagerCount ?? row.wagers ?? row.count),
    );
    const upper = playerId.toUpperCase();
    const cur = platByUpper.get(upper) ?? {
      playerId,
      agent,
      platformHouseProfitUsd: 0,
      platformRiskUsd: 0,
      platformWagerCount: 0,
    };
    if (!cur.agent && agent) cur.agent = agent;
    cur.platformHouseProfitUsd += platformHouseProfitUsd;
    cur.platformRiskUsd += platformRiskUsd;
    cur.platformWagerCount += platformWagerCount;
    platByUpper.set(upper, cur);
  }

  const rows: BettorPnlCrossCheckRow[] = [];
  let matchedPlayers = 0;
  let mismatchPlayers = 0;
  let platformOnlyPlayers = 0;
  let platformHouseProfitTotalUsd = 0;
  let localHouseProfitTotalUsd = 0;

  for (const [upper, plat] of platByUpper) {
    const local = localByUpper.get(upper);
    const platformHouseProfitUsd = round(plat.platformHouseProfitUsd, 2);
    platformHouseProfitTotalUsd += platformHouseProfitUsd;

    const toleranceUsd = round(Math.max(0.05, Math.abs(platformHouseProfitUsd) * 0.0001), 2);
    if (!local) {
      platformOnlyPlayers += 1;
      rows.push({
        playerId: plat.playerId,
        agent: plat.agent,
        platformHouseProfitUsd,
        localHouseProfitUsd: null,
        profitDeltaUsd: null,
        toleranceUsd,
        status: 'platform_only',
        platformRiskUsd: round(plat.platformRiskUsd, 2),
        localRiskUsd: null,
        platformWagerCount: plat.platformWagerCount,
      });
      continue;
    }

    // Manager Tools profit is house perspective (reconcile.ts:94: profit = -groupResult).
    const localHouseProfitUsd = round(-local.profit, 2);
    localHouseProfitTotalUsd += localHouseProfitUsd;
    const profitDeltaUsd = round(platformHouseProfitUsd - localHouseProfitUsd, 2);
    const status: BettorPnlCrossCheckStatus =
      Math.abs(profitDeltaUsd) <= toleranceUsd ? 'matched' : 'mismatch';
    if (status === 'matched') matchedPlayers += 1;
    else mismatchPlayers += 1;

    rows.push({
      playerId: plat.playerId,
      agent: plat.agent || local.agent,
      platformHouseProfitUsd,
      localHouseProfitUsd,
      profitDeltaUsd,
      toleranceUsd,
      status,
      platformRiskUsd: round(plat.platformRiskUsd, 2),
      localRiskUsd: round(local.risk, 2),
      platformWagerCount: plat.platformWagerCount,
    });
  }

  rows.sort(
    (a, b) =>
      Math.abs(b.profitDeltaUsd ?? -1) - Math.abs(a.profitDeltaUsd ?? -1) ||
      a.playerId.localeCompare(b.playerId),
  );

  const byPlayer = new Map<string, BettorPnlCrossCheckRow>();
  for (const row of rows) {
    byPlayer.set(row.playerId.toUpperCase(), row);
  }

  return {
    rows,
    byPlayer,
    totals: {
      rowCount: rows.length,
      matchedPlayers,
      mismatchPlayers,
      platformOnlyPlayers,
      platformHouseProfitTotalUsd: round(platformHouseProfitTotalUsd, 2),
      localHouseProfitTotalUsd: round(localHouseProfitTotalUsd, 2),
    },
  };
}
