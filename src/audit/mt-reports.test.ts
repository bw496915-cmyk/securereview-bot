import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestAuditOutputs, createTestLoadedInput } from '../test-support/audit-fixtures.ts';
import { buildBetlogMetaReport } from './betlog-meta.ts';
import { buildCustomerAuditReport } from './customer-audit.ts';
import {
  buildBettorPnlCrossCheck,
  buildEvReportReconciliation,
  normalizeOpenBetRows,
} from './mt-reports.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import { buildPpmReport, type PpmLeg } from './ppm.ts';
import { writeAuditOutputs } from './report.ts';
import { scorePlayers } from './scoring.ts';
import type { RawBet } from './types.ts';

function makeRawBet(overrides: Partial<RawBet> & { id: string; partnerUserID: string }): RawBet {
  const baseSec = Math.floor(Date.UTC(2026, 11, 14, 20, 0, 0) / 1000);
  return {
    betGroupId: `G_${overrides.id}`,
    agent: 'AG1',
    profile: 'AGENT_DEFAULT',
    eID: 'E1',
    sID: '1',
    lID: '1',
    period: 'm',
    bet: '100',
    betGroupToWin: '100',
    betGroupFinalOdds: '2',
    betGroupResult: '100',
    result: '100',
    fVal: '2',
    fVal_new: '2',
    isWin: '1',
    state: '2',
    type: '0',
    delay: '5',
    logTime: String(baseSec),
    eventStartTime: String(baseSec + 600),
    calcTime: String(baseSec + 3600),
    betDetails: JSON.stringify({ m: 6, k: -3.5, sk: '1' }),
    ...overrides,
  };
}

function makePpmLeg(overrides: Partial<PpmLeg> & { id: string; playerId: string }): PpmLeg {
  const baseSec = Math.floor(Date.UTC(2026, 11, 14, 20, 0, 0) / 1000);
  return {
    betGroup: `PG_${overrides.id}`,
    ticket: `PT_${overrides.id}`,
    partner: 'BK2',
    agent: 'AG1',
    profile: 'DEFAULT',
    eventId: `PE_${overrides.id}`,
    sport: 'BASKETBALL',
    league: 'NBA',
    eventDetails: 'Team A vs Team B',
    type: 'straight',
    market: 'SPREAD',
    marketId: '6',
    period: 'Game',
    side: '1',
    figure: '-3.5',
    risk: 100,
    toWin: 100,
    result: 100,
    ev: 0,
    decimalOdds: 2,
    betTime: baseSec,
    gradeTime: baseSec + 3600,
    state: 'win',
    acceptType: 'Accept if increase',
    ...overrides,
  };
}

describe('mt-reports normalization and PR 2 wiring', () => {
  test('normalizeOpenBetRows handles field aliases, filters empty rows, and computes risk-weighted evPct', () => {
    const report = normalizeOpenBetRows([
      {
        partnerUserId: 'P1',
        groupName: 'NFL',
        agent: 'AG1',
        risk: 200,
        toWin: 180,
        wagerCount: 2,
        evPct: 4.0,
        lifetimeEvPct: 2.0,
      },
      {
        partnerUserID: 'p1',
        group: 'NBA',
        bet: 600,
        openToWin: 550,
        wagers: 3,
        ev: 8.0,
        lifetimeEv: 6.0,
      },
      { playerId: 'P2', openRisk: 0, potentialWin: 1200, count: 1, evPct: 1.5 },
      { risk: 0, toWin: 0, wagerCount: 0 },
    ]);

    expect(report.totals.rowCount).toBe(3);
    expect(report.totals.playerCount).toBe(2);
    expect(report.totals.totalOpenRiskUsd).toBe(800);
    expect(report.totals.totalOpenToWinUsd).toBe(1930);
    expect(report.totals.totalWagerCount).toBe(6);

    const p1 = report.byPlayer.get('P1');
    expect(p1).toBeDefined();
    expect(p1?.openRiskUsd).toBe(800);
    expect(p1?.openToWinUsd).toBe(730);
    expect(p1?.wagerCount).toBe(5);
    expect(p1?.rowCount).toBe(2);
    // (4*200 + 8*600) / 800 = 7.0
    expect(p1?.evPct).toBe(7);
    // (2*200 + 6*600) / 800 = 5.0
    expect(p1?.lifetimeEvPct).toBe(5);
  });

  test('buildEvReportReconciliation normalizes evPct fallback, FX rates, all statuses, and empty usersEv behavior', () => {
    const ppmLegs: PpmLeg[] = [
      makePpmLeg({ id: '1', playerId: 'DELTA_P', ev: 10 }),
      makePpmLeg({ id: '2', playerId: 'LOCAL_ONLY_P', ev: 25 }),
    ];
    const ppmReport = buildPpmReport(ppmLegs, 1, []);
    const rawBets: RawBet[] = [
      makeRawBet({ id: 'R1', partnerUserID: 'MATCH_P', ev: 20, exchangeRate: 2 }), // 10 USD
      makeRawBet({ id: 'R2', partnerUserID: 'DELTA_P', ev: 5, exchangeRate: 1 }), // 5 USD + 10 PPM = 15 USD
      makeRawBet({ id: 'R3', partnerUserID: 'LOCAL_ONLY_P', ev: 5, exchangeRate: 1 }), // 5 USD + 25 PPM = 30 USD
    ];

    const recon = buildEvReportReconciliation({
      usersEv: [
        { partnerUserId: 'MATCH_P', agent: 'AG1', risk: 500, profit: 100, evPct: 2.0 }, // evUsd = 10 -> matched
        { partnerUserId: 'DELTA_P', agent: 'AG1', risk: 500, profit: 50, ev: 50 }, // delta = +35
        { partnerUserId: 'PLAT_ONLY_P', agent: 'AG2', risk: 300, profit: -20, evAmount: 12 },
      ],
      eventsEv: [
        {
          eID: 'E10',
          sportName: 'NFL',
          leagueName: 'NFL',
          risk: 1000,
          profit: 120,
          evPct: 3.5,
          wagers: 4,
        },
      ],
      summaryEv: [
        {
          groupName: 'ALL',
          sport: 'NBA',
          wagerType: 'Straight',
          risk: 2000,
          profit: 200,
          evSum: 45,
          wagerCount: 10,
        },
      ],
      rawBets,
      ppmPlayers: ppmReport.players,
    });

    expect(recon.events).toHaveLength(1);
    expect(recon.events[0]?.evUsd).toBe(35);
    expect(recon.summary).toHaveLength(1);
    expect(recon.summary[0]?.evUsd).toBe(45);

    expect(recon.byPlayer.get('MATCH_P')?.status).toBe('matched');
    expect(recon.byPlayer.get('MATCH_P')?.localGsLiveEvUsd).toBe(10);
    expect(recon.byPlayer.get('DELTA_P')?.status).toBe('delta');
    expect(recon.byPlayer.get('DELTA_P')?.evDeltaUsd).toBe(35);
    expect(recon.byPlayer.get('PLAT_ONLY_P')?.status).toBe('platform_only');
    expect(recon.byPlayer.get('LOCAL_ONLY_P')?.status).toBe('local_only');
    expect(recon.byPlayer.get('LOCAL_ONLY_P')?.localCombinedEvUsd).toBe(30);

    // Sorted by absEvDeltaUsd desc
    expect(recon.playerDeltas[0]?.playerId).toBe('DELTA_P');
    expect(recon.playerDeltas[1]?.playerId).toBe('LOCAL_ONLY_P');

    // Empty usersEv suppresses local_only noise
    const emptyRecon = buildEvReportReconciliation({
      usersEv: [],
      eventsEv: [],
      summaryEv: [],
      rawBets,
      ppmPlayers: ppmReport.players,
    });
    expect(emptyRecon.playerDeltas).toHaveLength(0);
    expect(emptyRecon.totals.localOnlyPlayers).toBe(0);
  });

  test('buildBettorPnlCrossCheck compares house perspective profit (-local.profit)', () => {
    const localMap = new Map([
      ['MATCH_H', { playerId: 'MATCH_H', agent: 'AG1', risk: 500, profit: 150 }], // player won 150 -> house -150
      ['MISMATCH_H', { playerId: 'MISMATCH_H', agent: 'AG1', risk: 500, profit: -100 }], // house +100
    ]);
    const check = buildBettorPnlCrossCheck(
      [
        { partnerUserId: 'MATCH_H', profit: -150.02, risk: 500, wagerCount: 5 },
        { partnerUserId: 'MISMATCH_H', profit: 80, risk: 500, wagerCount: 4 },
        { partnerUserId: 'PLAT_ONLY_H', profit: 40, risk: 100, wagerCount: 1 },
      ],
      localMap,
    );

    expect(check.byPlayer.get('MATCH_H')?.status).toBe('matched');
    expect(check.byPlayer.get('MATCH_H')?.localHouseProfitUsd).toBe(-150);
    expect(check.byPlayer.get('MISMATCH_H')?.status).toBe('mismatch');
    expect(check.byPlayer.get('MISMATCH_H')?.profitDeltaUsd).toBe(-20);
    expect(check.byPlayer.get('PLAT_ONLY_H')?.status).toBe('platform_only');
    expect(check.byPlayer.get('PLAT_ONLY_H')?.profitDeltaUsd).toBeNull();
    expect(check.totals.mismatchPlayers).toBe(1);
  });

  test('buildBetlogMetaReport emits UNTHROTTLED_OPEN_LIABILITY for flagged unthrottled and PPM-only players, suppresses throttled/unflagged', () => {
    // Generate enough wins for SHARP_OPEN and SHARP_THROTTLED to trigger statistical severity
    const makeWinningSeries = (playerId: string, delay: string): RawBet[] => {
      const out: RawBet[] = [];
      const baseSec = Math.floor(Date.UTC(2026, 11, 14, 18, 0, 0) / 1000);
      for (let i = 0; i < 25; i += 1) {
        out.push(
          makeRawBet({
            id: `${playerId}_${i}`,
            partnerUserID: playerId,
            eID: `EV_${playerId}_${i}`,
            delay,
            logTime: String(baseSec + i * 300),
            eventStartTime: String(baseSec + i * 300 + 600),
            calcTime: String(baseSec + i * 300 + 3600),
            betGroupResult: '100',
            result: '100',
            isWin: '1',
            ev: 1,
          }),
        );
      }
      return out;
    };

    const rawBets: RawBet[] = [
      ...makeWinningSeries('SHARP_OPEN', '5'),
      ...makeWinningSeries('SHARP_THROTTLED', '12'),
      makeRawBet({ id: 'CLEAN_1', partnerUserID: 'CLEAN_OPEN', delay: '5', ev: 0 }),
    ];

    const ppmLegs: PpmLeg[] = [];
    const baseSec = Math.floor(Date.UTC(2026, 11, 14, 18, 0, 0) / 1000);
    for (let i = 0; i < 25; i += 1) {
      ppmLegs.push(
        makePpmLeg({
          id: `PPM_O_${i}`,
          playerId: 'PPM_ONLY_SHARP',
          eventId: `PE_O_${i}`,
          betTime: baseSec + i * 300,
          result: 100,
          ev: 5,
        }),
      );
    }
    const ppmReport = buildPpmReport(ppmLegs, 1, []);
    const ppmOnlyRow = ppmReport.players.find((p) => p.playerId === 'PPM_ONLY_SHARP');
    expect(['low', 'medium', 'high']).toContain(ppmOnlyRow?.severity ?? '');

    const tickets = normalizeTickets(rawBets, buildMarketContext({}, new Map()));
    const scores = scorePlayers(tickets, {
      dataDir: '',
      outDir: '',
      minTicketsForPlayer: 10,
      minTicketsForMarket: 10,
    });
    const loaded = createTestLoadedInput({
      rawBets,
      openBets: [
        { partnerUserId: 'SHARP_OPEN', risk: 750, toWin: 700, wagerCount: 3 },
        { partnerUserId: 'SHARP_THROTTLED', risk: 900, toWin: 850, wagerCount: 4 },
        { partnerUserId: 'CLEAN_OPEN', risk: 1500, toWin: 1400, wagerCount: 5 },
        { partnerUserId: 'PPM_ONLY_SHARP', risk: 200, toWin: 1100, wagerCount: 2 },
      ],
      usersEvReport: [{ partnerUserId: 'SHARP_OPEN', risk: 2500, profit: 2500, ev: 40 }],
      bettorReport: [{ partnerUserId: 'SHARP_OPEN', profit: -2450, risk: 2500, wagerCount: 25 }],
    });

    const report = buildBetlogMetaReport(tickets, scores, loaded, undefined, ppmReport);
    const openEvents = report.deepEvents.filter(
      (e) => e.eventKind === 'UNTHROTTLED_OPEN_LIABILITY',
    );
    const eventPlayers = openEvents.map((e) => e.playerId);

    expect(eventPlayers).toContain('SHARP_OPEN');
    expect(eventPlayers).toContain('PPM_ONLY_SHARP');
    expect(eventPlayers).not.toContain('SHARP_THROTTLED');
    expect(eventPlayers).not.toContain('CLEAN_OPEN');

    const sharpRow = report.players.find((p) => p.playerId === 'SHARP_OPEN');
    expect(sharpRow?.openRiskUsd).toBe(750);
    expect(sharpRow?.openToWinUsd).toBe(700);
    expect(sharpRow?.openWagerCount).toBe(3);
    expect(sharpRow?.platformEvUsd).toBe(40);
    expect(sharpRow?.evDeltaUsd).toBe(15); // 40 platform - 25 local
    expect(sharpRow?.bettorProfitDeltaUsd).toBe(50); // -2450 platform house - (-2500 local house)
    expect(report.summary.openBetRiskUsd).toBe(3350);
    expect(report.summary.bettorReportRowsLoaded).toBe(1);
    expect(report.summary.evDeltaPlayers).toBe(1);
    expect(report.summary.bettorMismatchPlayers).toBe(1);
  });

  test('customer-audit adds orthogonal unthrottled_open_liability (+14), respects coverageGate, and keeps bettorProfitDeltaUsd unscored', () => {
    const baseInput = {
      customerPatterns: null,
      wagersByState: null,
      fantasy402Report: { summary: { asOf: '2026-12-24T00:00:00Z' }, players: [], flags: [] },
      gsLivePlayers: new Map([
        [
          'S1_1',
          {
            playerId: 'S1_1',
            agent: 'AG1',
            severity: 'high',
            tickets: 25,
            profit: 2500,
            winZ: 4.0,
          },
        ],
      ]),
      gsBetlog: new Map([
        ['S1_1', { playerId: 'S1_1', throttleStatus: 'unthrottled_sharp', maxDelaySec: 5 }],
      ]),
      gsPatterns: new Map(),
      gsBuilderPlayers: new Map(),
    };

    const withoutOpen = buildCustomerAuditReport(baseInput);
    const withOpenAndMismatch = buildCustomerAuditReport({
      ...baseInput,
      gsOpenBets: new Map([
        ['S1_1', { openRiskUsd: 300, openToWinUsd: 300 }],
        ['S1_2', { openRiskUsd: 250, openToWinUsd: 250 }],
      ]),
      gsBettorCrossCheck: new Map([['S1_1', { profitDeltaUsd: 999.5, status: 'mismatch' }]]),
    });
    const withMismatchOnly = buildCustomerAuditReport({
      ...baseInput,
      gsBettorCrossCheck: new Map([['S1_1', { profitDeltaUsd: 999.5, status: 'mismatch' }]]),
    });
    const gatedOff = buildCustomerAuditReport({
      ...baseInput,
      gsOpenBets: new Map([['S1_1', { openRiskUsd: 1000, openToWinUsd: 1000 }]]),
      coverageGate: { gsLive: false },
    });

    const rBase = withoutOpen.rows[0]!;
    const rOpen = withOpenAndMismatch.rows[0]!;
    const rMismatch = withMismatchOnly.rows[0]!;
    const rGated = gatedOff.rows[0]!;

    // cross_domain_unthrottled remains intact; unthrottled_open_liability is orthogonal (+14)
    expect(rBase.rules.split(';')).toContain('cross_domain_unthrottled');
    expect(rBase.rules.split(';')).not.toContain('unthrottled_open_liability');
    expect(rOpen.rules.split(';')).toContain('cross_domain_unthrottled');
    expect(rOpen.rules.split(';')).toContain('unthrottled_open_liability');
    expect(rOpen.gsOpenRiskUsd).toBe(550);
    expect(rOpen.auditScore).toBe(rBase.auditScore + 14);
    expect(withOpenAndMismatch.summary.unthrottledOpenLiabilityCount).toBe(1);

    // bettorProfitDeltaUsd is strictly unscored
    expect(rMismatch.bettorProfitDeltaUsd).toBe(999.5);
    expect(rMismatch.auditScore).toBe(rBase.auditScore);
    expect(rMismatch.tier).toBe(rBase.tier);

    // Fails closed when coverageGate.gsLive === false
    expect(rGated.rules.split(';')).not.toContain('unthrottled_open_liability');
  });

  test('writeAuditOutputs emits ev_report_reconciliation.csv, bettor_pnl_crosscheck.csv, and extended player_betlog_meta.csv', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'mt-reports-out-'));
    try {
      const rawBets = [
        makeRawBet({ id: 'W1', partnerUserID: 'CSV_P', ev: 15, betGroupResult: '100' }),
      ];
      const tickets = normalizeTickets(rawBets, buildMarketContext({}, new Map()));
      const scores = scorePlayers(tickets, {
        dataDir: '',
        outDir: '',
        minTicketsForPlayer: 10,
        minTicketsForMarket: 10,
      });
      const loaded = createTestLoadedInput({
        rawBets,
        openBets: [{ partnerUserId: 'CSV_P', risk: 600, toWin: 550, wagerCount: 2 }],
        usersEvReport: [{ partnerUserId: 'CSV_P', risk: 100, profit: 100, ev: 20 }],
        bettorReport: [{ partnerUserId: 'CSV_P', profit: -100, risk: 100, wagerCount: 1 }],
      });
      const betlogMetaReport = buildBetlogMetaReport(tickets, scores, loaded);

      await writeAuditOutputs(
        createTestAuditOutputs({
          summary: { outDir },
          betlogMetaReport,
        }),
      );

      const evCsv = await readFile(join(outDir, 'ev_report_reconciliation.csv'), 'utf8');
      const bettorCsv = await readFile(join(outDir, 'bettor_pnl_crosscheck.csv'), 'utf8');
      const metaCsv = await readFile(join(outDir, 'player_betlog_meta.csv'), 'utf8');
      const deepCsv = await readFile(join(outDir, 'betlog_deep_events.csv'), 'utf8');

      expect(evCsv).toContain('platformEvUsd,localGsLiveEvUsd,localPpmEvUsd');
      expect(evCsv).toContain('CSV_P');
      expect(bettorCsv).toContain('platformHouseProfitUsd,localHouseProfitUsd,profitDeltaUsd');
      expect(bettorCsv).toContain('CSV_P');
      expect(metaCsv).toContain(
        'openRiskUsd,openToWinUsd,openWagerCount,platformEvUsd,evDeltaUsd,bettorProfitDeltaUsd',
      );
      expect(deepCsv).toContain('eventKind');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
