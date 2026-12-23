import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildFantasy402Report,
  emptyFantasy402PeerContext,
  type Fantasy402Report,
} from '../audit/fantasy402.ts';
import { buildMarketContext, normalizeTickets } from '../audit/normalize.ts';
import { buildPpmReport, parsePpmCsvText, type PpmPlayerScoreRow } from '../audit/ppm.ts';
import type { EventRecord, NormalizedTicket, RawBet, ReportingMetadata } from '../audit/types.ts';
import {
  buildWinnerBreakdowns,
  type WinnerBreakdownReport,
  writeWinnerBreakdownOutputs,
} from '../audit/winner-breakdowns.ts';
import { BOT_COMMANDS, routeBotCallback, routeBotMessage } from './audit-handlers.ts';
import { applyFantasy402Report, type AuditBotStore, loadAuditBotStore } from './store.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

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
    '3': { description: '2-Way', category: 'Main Lines' },
  },
  eventsMetadata: { sports: { '1': { n: 'Football' }, '2': { n: 'Basketball' } } },
};
const events: EventRecord[] = [
  { eventId: 'E1', sport: 'Football', league: 'NFL' },
  { eventId: 'E2', sport: 'Basketball', league: 'NBA' },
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

function makeTicket(
  id: string,
  playerId: string,
  legsSpec: Array<{ league: string; marketId: string; marketName: string; live?: boolean }>,
  opts: { bet?: number; win?: boolean; free?: boolean; push?: boolean } = {},
): NormalizedTicket {
  const bet = opts.bet ?? 100;
  const win = opts.win ?? true;
  const push = opts.push ?? false;
  const free = opts.free ?? false;
  const grpRes = push ? 0 : win ? bet : -bet;
  const raws = legsSpec.map((ls, j) => {
    const t = rawBet({
      id: `${id}-L${j}`,
      betGroupId: id,
      ticketNumber: id,
      sequenceNumber: String(j + 1),
      partnerUserID: playerId,
      eID: ls.league === 'NFL' ? 'E1' : 'E2',
      sID: ls.league === 'NFL' ? '1' : '2',
      lID: ls.league === 'NFL' ? '10' : '20',
      bet: String(bet),
      betGroupFinalOdds: '2',
      betGroupToWin: push ? '0' : String(win ? bet : 0),
      betGroupResult: String(grpRes),
      result: String(push ? 0 : win ? bet : -bet),
      isWin: push ? '0' : win ? '1' : '0',
      freeBetDetails: free ? '{"amount":100}' : null,
      type: legsSpec.length > 1 ? '2' : '0',
      betDetails: JSON.stringify({ m: Number(ls.marketId), k: 1 }),
    });
    return t;
  });
  const norm = normalizeTickets(raws, context);
  const t = norm[0]!;
  return {
    ...t,
    settlement: push ? 'push' : win ? 'win' : 'loss',
    groupResult: grpRes,
    bet,
    isFree: free,
    legs: t.legs.map((l, j) => ({
      ...l,
      leagueName: legsSpec[j]?.league ?? 'NFL',
      sportName: lsSport(legsSpec[j]?.league ?? 'NFL'),
      marketId: legsSpec[j]?.marketId ?? '5',
      marketName: legsSpec[j]?.marketName ?? 'TOTAL',
      live: legsSpec[j]?.live ?? false,
      free,
    })),
  };
}

function lsSport(league: string): string {
  return league === 'NBA' || league.includes('BASKET') ? 'BASKETBALL' : 'FOOTBALL';
}

function ppmCsvText(
  rows: Array<{
    player: string;
    group: string;
    id: string;
    risk: string;
    result: string;
    state: string;
    ev: string;
    league?: string;
  }>,
): string {
  const header =
    '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","Result","EV","Bet price","Period","Market","Market Id","Side","Figure","Grade Time","State","Accept Type"';
  const lines = [header];
  rows.forEach((r, i) => {
    const league = r.league ?? 'NFL';
    const sport = league === 'NBA' ? 'BASKETBALL' : 'FOOTBALL';
    const marketId = i % 2 === 0 ? '3' : '2630';
    lines.push(
      `"Buckeye 2","9911${i}"," ${r.player}  (AG1) ","AG1","T${r.id}","${r.group}","${sport} / ${league}","Game / Rec","${r.risk}","${r.risk}","22:10:00 12/14/2026","straight","${r.id}","0","${r.player}","${r.result}","${r.ev}","100","Game","${marketId === '3' ? 'SPREAD' : 'TOTAL PLAYER TOUCHDOWNS'}","${marketId}","1","0.5","23:55:00 12/14/2026","${r.state}","Accept if increase"`,
    );
  });
  return lines.join('\n');
}

function buildF402(
  wagers: Array<{ id: string; player: string; writer: string; amtCents: number; wt?: string }>,
): { report: Fantasy402Report; bundle: Parameters<typeof buildFantasy402Report>[0] } {
  const bundle: Parameters<typeof buildFantasy402Report>[0] = {
    version: 1,
    fetchedAt: '2026-12-22T20:00:00Z',
    sourceUrl: 'https://bridge.test',
    liveWagers: {
      wagers: wagers.map((w) => ({
        wagerNumber: w.id,
        customerId: w.player,
        writer: w.writer,
        amountWagered: w.amtCents,
        toWinAmount: Math.round(w.amtCents * 0.9),
        wagerType: w.wt ?? 'S',
        legs: [{ sport: 'Football', raw: 'Pick' }],
      })),
      flags: [],
    },
    liveBets: {
      summary: {
        asOf: '2026-12-22T20:00:00Z',
        bySubSport: {
          NFL: { games: 10, wagered: 100000, toWin: 90000 },
          College: { games: 5, wagered: 50000, toWin: 45000 },
        },
      },
    },
    kpis: {},
  };
  return { report: buildFantasy402Report(bundle, emptyFantasy402PeerContext()), bundle };
}

function buildFixtureReport(): WinnerBreakdownReport {
  const gsTickets: NormalizedTicket[] = [
    makeTicket('G1', 'GS_WIN1', [{ league: 'NFL', marketId: '3', marketName: 'SPREAD' }], {
      bet: 100,
      win: true,
    }),
    makeTicket('G2', 'GS_WIN2', [{ league: 'NFL', marketId: '3', marketName: 'SPREAD' }], {
      bet: 200,
      win: true,
    }),
    makeTicket('G3', 'GS_LOSS', [{ league: 'NFL', marketId: '3', marketName: 'SPREAD' }], {
      bet: 300,
      win: false,
    }),
    // Multi-leg parlay across NFL + NBA (leg-allocated market/subSport slices must not double-count $500 stake)
    makeTicket(
      'G4',
      'GS_PARLAY',
      [
        { league: 'NFL', marketId: '3', marketName: 'SPREAD' },
        { league: 'NBA', marketId: '2630', marketName: 'POINTS' },
      ],
      { bet: 500, win: false },
    ),
    // Live (in-play) ticket
    makeTicket(
      'G5',
      'GS_LIVE',
      [{ league: 'NBA', marketId: '5', marketName: 'TOTAL', live: true }],
      { bet: 80, win: true },
    ),
    // Push & free must be excluded from isScorableTicket settled winners
    makeTicket('G6', 'GS_PUSH', [{ league: 'NFL', marketId: '3', marketName: 'SPREAD' }], {
      bet: 100,
      push: true,
    }),
    makeTicket('G7', 'GS_FREE', [{ league: 'NFL', marketId: '3', marketName: 'SPREAD' }], {
      bet: 100,
      win: true,
      free: true,
    }),
  ];
  const ppmLegs = parsePpmCsvText(
    ppmCsvText([
      {
        player: 'PPM_SHARP',
        group: 'B1',
        id: 'PL1',
        risk: '100',
        result: '100',
        state: 'win',
        ev: '8',
      },
      {
        player: 'PPM_SHARP',
        group: 'B2',
        id: 'PL2',
        risk: '100',
        result: '-100',
        state: 'lose',
        ev: '6',
      },
      {
        player: 'PPM_EV',
        group: 'B3',
        id: 'PL3',
        risk: '50',
        result: '50',
        state: 'win',
        ev: '10',
        league: 'NBA',
      },
      {
        player: 'PPM_LOSER',
        group: 'B4',
        id: 'PL4',
        risk: '80',
        result: '-80',
        state: 'lose',
        ev: '-5',
      },
      {
        player: 'PPM_OTHER',
        group: 'B5',
        id: 'PL5',
        risk: '40',
        result: '0',
        state: 'push',
        ev: '0',
      },
      {
        player: 'PPM_OTHER',
        group: 'B6',
        id: 'PL6',
        risk: '40',
        result: '0',
        state: 'cancel',
        ev: '0',
      },
    ]),
  );
  const basePpm = buildPpmReport(ppmLegs, 1, []);
  const findRow = (id: string): PpmPlayerScoreRow => {
    const r = basePpm.players.find((p) => p.playerId === id);
    if (!r) throw new Error('Missing PPM player ' + id);
    return r;
  };
  const ppmPlayers: PpmPlayerScoreRow[] = [
    {
      ...findRow('PPM_SHARP'),
      severity: 'high',
      qualificationChannels: 'ev_hunter;stat_edge', // both -> exclusive primary must be stat_edge
    },
    {
      ...findRow('PPM_EV'),
      severity: 'watch',
      qualificationChannels: 'ev_hunter',
    },
  ];
  const f402Built = buildF402([
    { id: 'F1', player: 'FAL', writer: 'alert', amtCents: 100000, wt: 'S' },
    { id: 'F2', player: 'FINET', writer: 'internet', amtCents: 50000, wt: 'M' },
    { id: 'F3', player: 'FGS', writer: 'gslive', amtCents: 30000, wt: 'P' },
  ]);

  return buildWinnerBreakdowns({
    gsLiveTickets: gsTickets,
    ppmLegs,
    ppmPlayers,
    marketTemplates: metadata.marketTemplatesById,
    fantasy402Report: f402Built.report,
    fantasy402Bundle: f402Built.bundle,
    wagersByState: {
      capturedAt: '2026-12-22T20:00:00Z',
      states: [
        {
          state: 'win',
          wagers: 10,
          legs: 12,
          legRisk: 1200,
          legResult: 500,
          gradeLagMinutes: { p50: 5 },
        },
        { state: 'lose', wagers: 8, legs: 9, legRisk: 900, legResult: -800 },
      ],
    },
    windowText: 'fixture window',
  });
}

async function makeStoreWithReport(): Promise<{
  store: AuditBotStore;
  outDir: string;
  report: WinnerBreakdownReport;
}> {
  const outDir = await mkdtemp(join(tmpdir(), 'win-brk-out-'));
  tempDirs.push(outDir);
  const report = buildFixtureReport();
  await writeWinnerBreakdownOutputs(outDir, report);
  const store = await loadAuditBotStore(outDir);
  return { store, outDir, report };
}

describe('winner & P&L breakdowns engine, store, bot and Mini App', () => {
  test('settled scope & basis invariants: pushes/free excluded, parlays never double-counted, F402 never mixed as settled', () => {
    const report = buildFixtureReport();
    const s = report.summary;
    const gsCard = s.domainCards.find((c) => c.domain === 'gslive')!;
    // 7 gsLive fixtures - 1 push - 1 free = 5 settled tickets
    expect(gsCard.settledCount).toBe(5);
    expect(gsCard.wins).toBe(3); // G1, G2, G5 wins (G3, G4 losses)
    expect(gsCard.losses).toBe(2);

    // Ticket-level channel slices sum to exact ticket count & risk
    const gsCh = report.rows.filter((r) => r.dimension === 'channel' && r.domain === 'gslive');
    expect(gsCh.every((r) => r.unitBasis === 'ticket')).toBe(true);
    expect(gsCh.reduce((sum, r) => sum + r.count, 0)).toBe(5);
    expect(gsCh.reduce((sum, r) => sum + Number(r.riskUsd), 0)).toBeCloseTo(
      gsCard.settledRiskUsd,
      0,
    );

    // Leg-allocated marketId slices sum to exact ticket risk ($100+$200+$300+$500+$80 = $1180), NOT per-leg multiplied
    const gsMkt = report.rows.filter((r) => r.dimension === 'marketId' && r.domain === 'gslive');
    expect(gsMkt.length).toBeGreaterThan(0);
    expect(gsMkt.every((r) => r.unitBasis === 'leg_allocated' && r.domain === 'gslive')).toBe(true);
    expect(gsMkt.reduce((sum, r) => sum + Number(r.riskUsd), 0)).toBeCloseTo(1180, 0);

    // PPM excludes push (1) and cancel (1) -> 4 settled legs
    const ppmCard = s.domainCards.find((c) => c.domain === 'gsbuilder')!;
    expect(ppmCard.settledCount).toBe(4);
    expect(ppmCard.settledBasis).toBe('leg');
    expect(ppmCard.evSumUsd).toBe(19); // 8 + 6 + 10 - 5

    // Exclusive primary channel buckets must sum to domain total (no double-count across overlapping channels)
    const ppmCh = report.rows.filter((r) => r.dimension === 'channel' && r.domain === 'gsbuilder');
    expect(ppmCh.reduce((sum, r) => sum + r.count, 0)).toBe(4);
    expect(ppmCh.find((r) => r.channel === 'ev_hunter')?.count ?? 0).toBe(1); // only PPM_EV leg (PPM_SHARP primary is stat_edge)
    expect(ppmCh.find((r) => r.channel === 'stat_edge')?.count).toBe(2); // PPM_SHARP's 2 legs

    // F402 rows NEVER carry settled win rate or net
    const fRows = report.rows.filter((r) => r.domain === 'fantasy402');
    expect(fRows.length).toBeGreaterThan(0);
    for (const r of fRows) {
      expect(r.metricScope).toBe('open_liability');
      expect(r.winRate).toBe('');
      expect(r.playerNetUsd).toBe('');
      expect(r.bookHoldPct).toBe('');
    }

    // marketId '3' is kept separate per domain (namespace isolation)
    const m3 = report.rows.filter((r) => r.dimension === 'marketId' && r.marketId === '3');
    const domainsInM3 = new Set(m3.map((r) => r.domain));
    expect(domainsInM3.has('gslive')).toBe(true);
    expect(domainsInM3.has('gsbuilder')).toBe(true);
    expect(m3.every((r) => r.dimension === 'marketId')).toBe(true);

    // F402 pending bySubSport converts cents to dollars
    const pend = s.f402PendingBySubSport;
    expect(pend).not.toBeNull();
    expect(pend!.rows.find((r) => r.subSport === 'NFL')?.wageredUsd).toBe(1000);
    expect(s.r2StateRollup?.states.length).toBe(2);
  });

  test('store loads CSV/JSON and refreshes F402 open slices live on applyFantasy402Report', async () => {
    const { store } = await makeStoreWithReport();
    expect(store.winnerBreakdownSummary).not.toBeNull();
    expect(store.winnerBreakdownRows.length).toBeGreaterThan(10);

    const nonFBefore = store.winnerBreakdownRows.filter((r) => r.domain !== 'fantasy402').length;
    const newF = buildF402([
      { id: 'NEW1', player: 'LIVEP1', writer: 'internet', amtCents: 200000 },
      { id: 'NEW2', player: 'LIVEP2', writer: 'internet', amtCents: 100000 },
    ]);
    applyFantasy402Report(store, newF.report);

    const fRowsAfter = store.winnerBreakdownRows.filter((r) => r.domain === 'fantasy402');
    expect(store.winnerBreakdownRows.filter((r) => r.domain !== 'fantasy402').length).toBe(
      nonFBefore,
    );
    const fDomRow = fRowsAfter.find((r) => r.dimension === 'domain');
    expect(Number(fDomRow?.openRiskUsd)).toBeCloseTo(3000, 1); // ($2000 + $1000)
    const chRows = fRowsAfter.filter((r) => r.dimension === 'channel');
    expect(chRows).toHaveLength(1); // only internet channel now (old alert/gslive rows replaced!)
    expect(chRows[0]?.channel).toBe('internet');
  });

  test('/winners bot commands, callbacks, exports and Mini App /api/winners behave & stay API-key protected', async () => {
    const { store, outDir } = await makeStoreWithReport();
    expect(BOT_COMMANDS.some((c) => c.command === 'winners')).toBe(true);

    const ctx = { miniAppUrl: 'https://mini.example.test', miniAppApiKey: 'k999' };
    const overview = routeBotMessage('/winners', store, ctx);
    expect(overview.parseMode).toBe('HTML');
    expect(overview.text).toContain('Fantasy402');
    expect(overview.text).toContain('OPEN');
    expect(
      overview.replyMarkup?.inline_keyboard
        .flat()
        .some((b) => b.callback_data === 'cmd:winners channel'),
    ).toBe(true);

    for (const sub of [
      'domain',
      'channel',
      'type',
      'sub',
      'market',
      'sub-type',
      'channel-sub',
      'sub-market',
      'net',
      'winrate',
      'pending',
      'states',
      'NFL',
      'gslive channel',
    ]) {
      const res = routeBotMessage('/winners ' + sub, store, ctx);
      expect(res.text.length).toBeGreaterThan(20);
    }

    const ch = routeBotMessage('/winners channel gslive', store);
    expect(ch.text).toContain('gsLive');
    const mkt = routeBotMessage('/winners market 3', store);
    expect(mkt.text).toContain('mkt=');

    const cb = routeBotCallback('cmd:winners sub', store);
    expect(cb.text).toContain('Sub-Sport');

    const expCsv = routeBotMessage('/export winner-breakdowns', store);
    expect(expCsv.documents?.[0]?.path).toBe(join(outDir, 'winner_breakdowns.csv'));
    expect(existsSync(join(outDir, 'winner_breakdowns.csv'))).toBe(true);
    const expHtml = routeBotCallback('export:winner-breakdowns-html', store);
    expect(expHtml.documents?.[0]?.path).toBe(join(outDir, 'winner_breakdowns', 'index.html'));
    const htmlContent = await Bun.file(join(outDir, 'winner_breakdowns', 'index.html')).text();
    expect(htmlContent).toContain('Slice Explorer');
    expect(htmlContent).toContain('Basis &amp; Scope Rules');

    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id: string) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      apiKey: 'win-key',
    });
    const unauth = await handler(new Request('http://local/api/winners'));
    expect(unauth.status).toBe(401);

    const subRes = await handler(
      new Request('http://local/api/winners?dimension=subSport&domain=gslive', {
        headers: { 'x-api-key': 'win-key' },
      }),
    );
    expect(subRes.status).toBe(200);
    const subJson = (await subRes.json()) as {
      rows: Array<{ dimension: string; domain: string }>;
      summary: unknown;
    };
    expect(subJson.summary).toBeTruthy();
    expect(subJson.rows.length).toBeGreaterThan(0);
    expect(subJson.rows.every((r) => r.dimension === 'subSport' && r.domain === 'gslive')).toBe(
      true,
    );

    // Win-rate sort enforces n>=20 on settled slices
    const wr = (await (
      await handler(
        new Request('http://local/api/winners?dimension=subSport&sort=winrate', {
          headers: { 'x-api-key': 'win-key' },
        }),
      )
    ).json()) as { rows: Array<{ count: number | string; metricScope: string }> };
    for (const r of wr.rows) {
      if (r.metricScope === 'settled') expect(Number(r.count)).toBeGreaterThanOrEqual(20);
    }

    const html = await (await handler(new Request('http://local/'))).text();
    expect(html).toContain('id="win-list"');
    expect(html).toContain('function loadWinners');
  });
});
