import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCustomerFlagBreakdown } from '../bot/player-explainer.ts';
import { loadAuditBotStore } from '../bot/store.ts';
import { buildBetlogMetaReport } from './betlog-meta.ts';
import { buildFantasy402Report, getF402FlagCounts } from './fantasy402.ts';
import type { LinkageReport } from './linkage.ts';
import type { LoadedInput } from './load.ts';
import { buildMicrostructureReport } from './microstructure.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import { buildPlayerPatterns } from './patterns.ts';
import { buildPpmReport, parsePpmCsvText, type PpmLeg } from './ppm.ts';
import { scorePlayers } from './scoring.ts';
import type {
  EventRecord,
  NormalizedTicket,
  PlayerScore,
  RawBet,
  ReportingMetadata,
} from './types.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const d of tempDirs.splice(0)) {
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

const metadata: ReportingMetadata = {
  currency: 'USD',
  marketTemplatesById: {
    '5': { description: 'Total', category: 'Main Lines' },
    '6': { description: 'Spread', category: 'Main Lines' },
  },
  eventsMetadata: { sports: { '1': { n: 'Basketball' }, '2': { n: 'Soccer' } } },
};
const events: EventRecord[] = [
  { eventId: 'E1', sport: 'Basketball', league: 'NBA' },
  { eventId: 'E2', sport: 'Soccer', league: 'EPL' },
  { eventId: 'E3', sport: 'Basketball', league: 'NCAAB' },
];
const eventMap = new Map(events.map((e) => [e.eventId, e]));
const context = buildMarketContext(metadata, eventMap);

function rawBet(overrides: Partial<RawBet> = {}): RawBet {
  return {
    id: 'leg-1',
    betGroupId: 'ticket-1',
    sequenceNumber: '1',
    partnerUserID: 'P1',
    userID: '1001',
    profile: 'PLAYER_P1',
    agent: 'AG1',
    sID: '1',
    lID: '10',
    eID: 'E1',
    team1: 'Home',
    team2: 'Away',
    period: 'm',
    bet: '100',
    betDetails: JSON.stringify({ m: 5, k: 1 }),
    fVal: '2',
    fVal_new: '2',
    isWin: '1',
    logTime: '1797138000',
    eventStartTime: '1797138000',
    state: '2',
    calcTime: '1797138100',
    resultTime: '1797138100',
    currency: 'USD',
    ticketNumber: 'T100',
    result: '100',
    reversedCredit: null,
    rrSizeMap: '1',
    betGroupFinalOdds: '2',
    betGroupToWin: '100',
    type: '0',
    betGroupResult: '100',
    marketTypeCategory: 'Main Lines',
    freeBetDetails: null,
    ifBet: null,
    teaserName: null,
    openParlay: null,
    openSpots: null,
    ...overrides,
  };
}

const auditOpts = {
  dataDir: 'unused',
  outDir: 'unused',
  minTicketsForPlayer: 10,
  minTicketsForMarket: 20,
};

function makeTickets(
  playerId: string,
  specs: Array<{ bet: number; odds: number; win: boolean; legs?: number; evStartOffset?: number }>,
): NormalizedTicket[] {
  const out: NormalizedTicket[] = [];
  let legSeq = 0;
  specs.forEach((sp, i) => {
    const legCount = sp.legs ?? 1;
    const decStr = sp.odds.toFixed(4);
    const winAmt = Math.round(sp.bet * (sp.odds - 1) * 100) / 100;
    const grpRes = sp.win ? winAmt : -sp.bet;
    const baseSec = 1797138000 + i * 120;
    const raws: RawBet[] = Array.from({ length: legCount }, (_, j) => {
      legSeq += 1;
      const mId = 5 + (j % 2) === 5 ? '5' : '6';
      return rawBet({
        id: `leg-${legSeq}`,
        betGroupId: `${playerId}-g${i}`,
        ticketNumber: `${playerId}-T${i}`,
        sequenceNumber: String(j + 1),
        partnerUserID: playerId,
        sID: j % 2 === 0 ? '1' : '2',
        lID: j % 2 === 0 ? '10' : '20',
        eID: `E-${i}-${j}`,
        bet: String(sp.bet),
        betDetails: JSON.stringify({ m: mId === '5' ? 5 : 6, k: 1 }),
        betGroupFinalOdds: decStr,
        betGroupToWin: String(winAmt),
        betGroupResult: String(grpRes),
        result: String(sp.win ? winAmt : -sp.bet),
        isWin: sp.win ? '1' : '0',
        logTime: String(baseSec + j),
        eventStartTime: String(baseSec),
        calcTime: String(baseSec + 60),
        type: legCount > 1 ? '2' : '0',
        delay: '5',
      });
    });
    const norm = normalizeTickets(raws, context);
    for (const t of norm) out.push(t);
  });
  return out;
}

function emptyLinkage(clusters: Array<{ id: string; members: string }> = []): LinkageReport {
  return {
    edges: [],
    clusters: clusters.map((c) => ({
      clusterId: c.id,
      label: c.id,
      memberCount: c.members.split(';').length,
      flaggedCount: 0,
      shadowCount: c.members.split(';').length,
      shadowProfitableCount: 0,
      totalTickets: 0,
      totalRisk: 0,
      flaggedProfit: 0,
      shadowProfit: 0,
      combinedProfit: 0,
      combinedRoi: 0,
      agents: '',
      userGroups: '',
      dedicatedIps: '',
      signals: '',
      members: c.members,
    })),
    shadowPeers: [],
    summary: {
      clusters: clusters.length,
      edges: 0,
      highConfidenceEdges: 0,
      dedicatedIpEdges: 0,
      relayIpEdges: 0,
      syncCoBetEdges: 0,
      shadowPeers: 0,
      profitableShadowPeers: 0,
      shadowCombinedProfit: 0,
      suspectedBotAccounts: 0,
    },
  };
}

function emptyLoaded(): LoadedInput {
  return {
    rawBets: [],
    duplicateLegsSkipped: 0,
    droppedBetRows: 0,
    eventMap,
    metadata,
    usersReport: [],
    summaryReport: [],
    priceSnapshots: [],
    betLogs: {},
    eventLogs: {},
    activityLog: [],
    systemPlayers: [],
    openBets: [],
    bettorReport: [],
    usersEvReport: [],
    eventsEvReport: [],
    summaryEvReport: [],
    reportErrors: {},
    rbacBlockedReports: {},
    source: null,
    files: {
      bets: [],
      events: '',
      metadata: '',
      bundles: [],
      users: '',
      summary: '',
      priceSnapshots: '',
      betLogs: '',
      eventLogs: '',
      activityLog: '',
      systemPlayers: '',
    },
    betFileStats: [],
  };
}

function playerScoreOf(tickets: NormalizedTicket[]): PlayerScore {
  const s = scorePlayers(tickets, auditOpts)[0];
  if (!s) throw new Error('Expected a PlayerScore');
  return s;
}

// Minimal PPM CSV builder (columns match ppm.ts parser)
function ppmCsv(
  rows: Array<{
    player: string;
    ticket: string;
    group: string;
    id: string;
    risk: string;
    toWin: string;
    result: string;
    ev: string;
    price: string;
    state: string;
    type?: string;
  }>,
): PpmLeg[] {
  const header =
    '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","Result","EV","Bet price","Period","Market","Market Id","Side","Figure","Grade Time","State","Accept Type"';
  const lines = [header];
  for (const r of rows) {
    lines.push(
      `"Buckeye 2","991100"," ${r.player}  (AG1) ","AG1","${r.ticket}","${r.group}","Football / NFL","Game / Rec","${r.risk}","${r.toWin}","22:10:00 12/14/2026","${r.type ?? 'parlay'}","${r.id}","0","${r.player}","${r.result}","${r.ev}","${r.price}","Game","Rec","88","1","50.5","23:55:00 12/14/2026","${r.state}","Accept if increase"`,
    );
  }
  return parsePpmCsvText(lines.join('\n'));
}

describe('audit & pattern scope regressions (wrong/mis-scoped rules fixed)', () => {
  test('patterns.ts: share/HHI tags require >=5 tickets and HHI elevated over uniform baseline', () => {
    const oneParlay = makeTickets('ONEPAR', [{ bet: 100, odds: 4, win: true, legs: 2 }]);
    const par6 = makeTickets(
      'PAR6',
      Array.from({ length: 5 }, () => ({ bet: 100, odds: 3, win: true, legs: 2 })),
    );
    const uniform5 = makeTickets(
      'UNIF5',
      Array.from({ length: 5 }, () => ({ bet: 100, odds: 2, win: false })),
    );
    const skew5 = makeTickets(
      'SKEW5',
      [500, 50, 50, 50, 50].map((bet) => ({ bet, odds: 2, win: false })),
    );
    const all = [...oneParlay, ...par6, ...uniform5, ...skew5];
    const rows = buildPlayerPatterns(all, scorePlayers(all, auditOpts));
    const byId = new Map(rows.map((r) => [r.playerId, r]));

    const one = byId.get('ONEPAR')!;
    expect(one.tickets).toBe(1);
    for (const badTag of [
      'parlay_heavy',
      'stake_concentrated',
      'market_concentrated',
      'sport_concentrated',
      'single_win_dependent',
    ]) {
      expect(one.patterns.split(';')).not.toContain(badTag);
    }

    expect(byId.get('PAR6')!.patterns.split(';')).toContain('parlay_heavy');
    expect(byId.get('UNIF5')!.patterns.split(';')).not.toContain('stake_concentrated');
    expect(byId.get('SKEW5')!.patterns.split(';')).toContain('stake_concentrated');
  });

  test('scoring.ts: single_win_dependent flag requires >=5 tickets', () => {
    const oneWin = makeTickets('ONEW', [{ bet: 50, odds: 3, win: true }]);
    const s1 = scorePlayers(oneWin, auditOpts)[0]!;
    expect(s1.flags.split(';')).not.toContain('single_win_dependent');

    const sixMix = makeTickets('SIXM', [
      { bet: 100, odds: 11, win: true },
      ...Array.from({ length: 5 }, () => ({ bet: 10, odds: 2, win: false })),
    ]);
    const s6 = scorePlayers(sixMix, auditOpts)[0]!;
    expect(s6.tickets).toBe(6);
    expect(s6.profit).toBeGreaterThan(0);
    expect(s6.flags.split(';')).toContain('single_win_dependent');
  });

  test('ppm.ts: ev_hunter & positive_ev_hunter require positive net EV (evSum > 0)', () => {
    const legs = ppmCsv([
      // Negative net EV: 8 +$2 EV legs, 4 -$20 EV legs -> evSum = -64 despite 8 positive EV legs
      ...Array.from({ length: 8 }, (_, i) => ({
        player: 'NEG_EV',
        ticket: `NT${i}`,
        group: `NG${i}`,
        id: `NID${i}`,
        risk: '50',
        toWin: '50',
        result: '-50',
        ev: '2',
        price: '100',
        state: 'lose',
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        player: 'NEG_EV',
        ticket: `NTX${i}`,
        group: `NGX${i}`,
        id: `NIDX${i}`,
        risk: '50',
        toWin: '50',
        result: '-50',
        ev: '-20',
        price: '100',
        state: 'lose',
      })),
      // Positive net EV control: 4 legs of +$10 EV
      ...Array.from({ length: 4 }, (_, i) => ({
        player: 'POS_EV',
        ticket: `PT${i}`,
        group: `PG${i}`,
        id: `PID${i}`,
        risk: '100',
        toWin: '100',
        result: i === 0 ? '100' : '-100',
        ev: '10',
        price: '100',
        state: i === 0 ? 'win' : 'lose',
      })),
    ]);
    const report = buildPpmReport(legs, 1, []);
    const all = report.players;
    const neg = all.find((p) => p.playerId === 'NEG_EV')!;
    expect(neg.evSum).toBeLessThan(0);
    expect(neg.positiveEvLegs).toBe(8);
    expect(neg.qualificationChannels.split(';')).not.toContain('ev_hunter');
    expect(neg.flags.split(';')).not.toContain('positive_ev_hunter');
    expect(neg.severity).toBe('none');

    const pos = all.find((p) => p.playerId === 'POS_EV')!;
    expect(pos.evSum).toBeGreaterThan(0);
    expect(pos.qualificationChannels.split(';')).toContain('ev_hunter');
  });

  test('ppm.ts: low_leg_high_z capped at watch and stat_edge maxZ branch rejects topWinShare > 0.75', () => {
    // 7-leg burst with 6 wins @ +300 -> winZ ~3.7 (would previously be 'medium')
    const burstLegs = ppmCsv(
      Array.from({ length: 7 }, (_, i) => ({
        player: 'BURSTZ',
        ticket: `BT${i}`,
        group: `BG${i}`,
        id: `BID${i}`,
        risk: '100',
        toWin: '300',
        result: i < 6 ? '300' : '-100',
        ev: '-2',
        price: '300',
        state: i < 6 ? 'win' : 'lose',
      })),
    );
    // 16 legs with profitZ ~3.4 but topWinShare ~0.82 -> single big hit dominating
    const skewRows = [
      {
        player: 'BIGONE',
        ticket: 'S0',
        group: 'SG0',
        id: 'SID0',
        risk: '100',
        toWin: '900',
        result: '900',
        ev: '-10',
        price: '900',
        state: 'win',
      },
      ...Array.from({ length: 5 }, (_, i) => ({
        player: 'BIGONE',
        ticket: `S${i + 1}`,
        group: `SG${i + 1}`,
        id: `SID${i + 1}`,
        risk: '50',
        toWin: '50',
        result: '50',
        ev: '-2',
        price: '100',
        state: 'win',
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        player: 'BIGONE',
        ticket: `SL${i}`,
        group: `SGL${i}`,
        id: `SIDL${i}`,
        risk: '5',
        toWin: '5',
        result: '-5',
        ev: '-0.2',
        price: '100',
        state: 'lose',
      })),
    ];
    const r = buildPpmReport([...burstLegs, ...ppmCsv(skewRows)], 1, []);
    const b = r.players.find((p) => p.playerId === 'BURSTZ')!;
    expect(b.qualificationChannels.split(';')).toContain('low_leg_high_z');
    expect(b.severity).toBe('watch');
    expect(b.qualificationChannels.split(';')).not.toContain('stat_edge');

    const big = r.players.find((p) => p.playerId === 'BIGONE')!;
    expect(big.topWinShare).toBeGreaterThan(0.75);
    expect(big.profitZ).toBeGreaterThan(3);
    expect(big.qualificationChannels.split(';')).not.toContain('stat_edge');
  });

  test('ppm.ts: gslive_flagged_overlap ignores gsLive watch (no circular watch escalation)', () => {
    const legs = ppmCsv([
      ...[0, 1].map((i) => ({
        player: 'WATCHOV',
        ticket: `WT${i}`,
        group: `WG${i}`,
        id: `WID${i}`,
        risk: '50',
        toWin: '50',
        result: '-50',
        ev: '-2',
        price: '100',
        state: 'lose',
      })),
      ...[0, 1].map((i) => ({
        player: 'LOWOV',
        ticket: `LT${i}`,
        group: `LG${i}`,
        id: `LID${i}`,
        risk: '50',
        toWin: '50',
        result: '-50',
        ev: '-2',
        price: '100',
        state: 'lose',
      })),
    ]);
    const gsBase = playerScoreOf(
      makeTickets(
        'WATCHOV',
        Array.from({ length: 12 }, () => ({ bet: 100, odds: 2, win: false })),
      ),
    );
    const gsPeers: PlayerScore[] = [
      { ...gsBase, playerId: 'WATCHOV', severity: 'watch', profit: 0 },
      { ...gsBase, playerId: 'LOWOV', severity: 'low', profit: 200 },
    ];
    const report = buildPpmReport(legs, 1, gsPeers);
    const wo = report.players.find((p) => p.playerId === 'WATCHOV')!;
    expect(wo.qualificationChannels.split(';')).not.toContain('gslive_flagged_overlap');
    expect(wo.severity).toBe('none');

    const lo = report.players.find((p) => p.playerId === 'LOWOV')!;
    expect(lo.qualificationChannels.split(';')).toContain('gslive_flagged_overlap');
  });

  test('microstructure.ts & betlog-meta.ts: collar/throttle labels require real sizing/sharp scope', () => {
    // Ring member NONMAX: 10 tickets at $20 bet, limit $1000 (maxLimitShare = 0), small positive profit
    const nonMax = makeTickets(
      'NONMAX',
      Array.from({ length: 10 }, () => ({ bet: 20, odds: 2, win: false })),
    ).map((t, i) => ({
      ...t,
      offeredLimit: 1000,
      isMaxLimit: false,
      groupResult: i === 0 ? 100 : t.groupResult,
    }));
    // Give NONMAX positive overall profit for collar_evasion_ring trigger test:
    const nonMaxTickets = nonMax.map((t, i) => ({ ...t, groupResult: i < 2 ? 30 : t.groupResult }));
    const scores = [
      {
        ...playerScoreOf(nonMaxTickets),
        playerId: 'NONMAX',
        profit: 120,
        severity: 'none' as const,
      },
    ];
    const link = emptyLinkage([{ id: 'RING-1', members: 'NONMAX;THROTTLED' }]);
    const micro = buildMicrostructureReport(nonMaxTickets, scores, link);
    const nm = micro.players.find((p) => p.playerId === 'NONMAX')!;
    expect(nm.maxLimitShare).toBe(0);
    expect(nm.collarStatus).not.toBe('collar_evasion_ring');

    // THROTTLED: severity 'watch' -> should NOT get unthrottled_sharp
    // WATCHP: severity 'none' ring member -> should NOT get unthrottled_sharp
    const liveTicks = (pid: string): NormalizedTicket[] =>
      makeTickets(
        pid,
        Array.from({ length: 8 }, (_, i) => ({ bet: 100, odds: 2, win: i < 5 })),
      ).map((t) => ({
        ...t,
        legs: t.legs.map((l) => ({ ...l, live: true, delay: 5 })),
      }));
    const wTicks = liveTicks('WATCHP');
    const nTicks = liveTicks('NONEP');
    const sW = {
      ...playerScoreOf(wTicks),
      playerId: 'WATCHP',
      severity: 'watch' as const,
      profit: 300,
    };
    const sN = {
      ...playerScoreOf(nTicks),
      playerId: 'NONEP',
      severity: 'none' as const,
      profit: 300,
    };
    const link2 = emptyLinkage([{ id: 'RING-2', members: 'NONEP;OTHERP' }]);
    const betlog = buildBetlogMetaReport([...wTicks, ...nTicks], [sW, sN], emptyLoaded(), link2);
    const wMeta = betlog.players.find((p) => p.playerId === 'WATCHP')!;
    const nMeta = betlog.players.find((p) => p.playerId === 'NONEP')!;
    expect(wMeta.throttleStatus).not.toBe('unthrottled_sharp');
    expect(nMeta.throttleStatus).not.toBe('unthrottled_sharp');

    // Positive control: low/medium/high severity on live legs with 5s hold DOES get unthrottled_sharp
    const lTicks = liveTicks('LOWP');
    const sL = {
      ...playerScoreOf(lTicks),
      playerId: 'LOWP',
      severity: 'low' as const,
      profit: 300,
    };
    const bLow = buildBetlogMetaReport(lTicks, [sL], emptyLoaded());
    expect(bLow.players.find((p) => p.playerId === 'LOWP')!.throttleStatus).toBe(
      'unthrottled_sharp',
    );
  });

  test('fantasy402.ts: customer-targeted vs context flags, volumeDiffers & watch peer never inflate crossDomainSeverity', () => {
    const report = buildFantasy402Report(
      {
        version: 1,
        fetchedAt: '2026-12-22T20:00:00Z',
        sourceUrl: 'https://bridge.test',
        liveWagers: {
          wagers: [
            {
              wagerNumber: 'W1',
              customerId: 'VELONLY',
              amountWagered: 10000,
              volumeAmount: 9000,
              writer: 'internet',
            },
            {
              wagerNumber: 'W2',
              customerId: 'PEERWATCH',
              amountWagered: 10000,
              writer: 'internet',
            },
            {
              wagerNumber: 'W3',
              customerId: 'CLONE_WATCH',
              amountWagered: 10000,
              writer: 'internet',
            },
            {
              wagerNumber: 'W4',
              customerId: 'CLONE_LOW',
              amountWagered: 10000,
              writer: 'internet',
            },
            {
              wagerNumber: 'W5',
              customerId: 'CLEAN_OVERLAP',
              amountWagered: 10000,
              writer: 'internet',
            },
          ],
          flags: [
            { rule: 'velocity_market', severity: 'notice', wagerNumbers: ['W1'] },
            { rule: 'clone_bet', severity: 'notice', wagerNumbers: ['W3', 'W4'] },
          ],
        },
        liveBets: {},
        kpis: {},
      },
      {
        gslivePlayers: new Map([
          ['PEERWATCH', { severity: 'watch' }],
          ['CLONE_LOW', { severity: 'low' }],
          ['CLEAN_OVERLAP', { severity: 'low' }],
        ]),
        gsbuilderPlayers: new Map([['CLONE_WATCH', { severity: 'watch' }]]),
        gsliveAgents: new Set(),
        gsbuilderAgents: new Set(),
      },
    );
    const byId = new Map(report.players.map((p) => [p.playerId, p]));

    const vel = byId.get('VELONLY')!;
    expect(vel.customerFlagsCount).toBe(0);
    expect(vel.contextFlagsCount).toBe(1);
    expect(vel.crossDomainSeverity).toBe('none');

    expect(byId.get('PEERWATCH')!.crossDomainSeverity).toBe('none');
    expect(byId.get('CLONE_WATCH')!.crossDomainSeverity).toBe('medium');
    expect(byId.get('CLONE_LOW')!.crossDomainSeverity).toBe('high');
    expect(byId.get('CLEAN_OVERLAP')!.crossDomainSeverity).toBe('watch'); // peer low context only

    expect(report.summary.flaggedCustomers).toBe(2);
    expect(report.summary.contextOnlyFlagCustomers).toBe(1);
    expect(report.summary.crossDomainFlaggedPlayers).toBe(1);

    const cleanConn = report.connections.find((c) => c.entityId === 'CLEAN_OVERLAP');
    expect(cleanConn?.kind).toBe('player_overlap');

    // Legacy row fallback (no customerFlagsCount column) derives from flagRules
    expect(getF402FlagCounts({ flagsCount: 2, flagRules: 'velocity_market;clone_bet' })).toEqual({
      customer: 1,
      context: 1,
    });
  });

  test('player-explainer: watch-only severity and context-only F402 flags do not set isFlagged / red alert banner', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'explainer-scope-'));
    tempDirs.push(outDir);
    const store = await loadAuditBotStore(outDir);

    store.gsPlayerById.set('WATCHPLAYER', {
      playerId: 'WATCHPLAYER',
      agent: 'AG',
      severity: 'watch',
      tickets: '6',
      wins: '5',
      losses: '1',
      expectedWins: '3',
      winZ: '3.6',
      profitZ: '3.7',
      winQ: '1',
      profitQ: '1',
      cusumWinRatio: '2',
      cusumProfitRatio: '2',
      profit: '300',
      roi: '0.5',
      avgOdds: '2',
      maxWin: '100',
      flags: 'low_sample_hot_start',
    });
    const w = buildCustomerFlagBreakdown(store, 'WATCHPLAYER');
    expect(w.gsFlagged).toBe(false);
    expect(w.isFlagged).toBe(false);
    expect(w.headline).toContain('Unflagged');
    expect(w.headline).toContain('gsLive WATCH');
    expect(w.reasons.map((r) => r.detail).join(' ')).toContain('watch is not a flag');

    store.fantasy402PlayerById.set('VELOTHER', {
      playerId: 'VELOTHER',
      agent: 'AG',
      flagsCount: '1',
      customerFlagsCount: '0',
      contextFlagsCount: '1',
      flagRules: 'velocity_market',
      wagers: '3',
      openRisk: '100',
      toWin: '90',
      crossWriterWagers: '0',
      alertWriterWagers: '0',
    });
    const v = buildCustomerFlagBreakdown(store, 'VELOTHER');
    expect(v.f402Flagged).toBe(false);
    expect(v.isFlagged).toBe(false);
    expect(v.reasons.map((r) => r.label).join(' ')).toContain('market-flow context only');
  });
});
