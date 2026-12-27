import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildMarketContext, resolveMetadataPeriodName } from './normalize.ts';
import {
  buildPpmReport,
  isGsBuilderBundleFile,
  loadPpmLegs,
  parsePpmBundlePayload,
  parsePpmCsvText,
} from './ppm.ts';
import { fingerprintProfilingSources } from './profiling-data.ts';

const CSV_50_HEADER = [
  'Partner',
  'Event Id',
  'Player',
  'Agent',
  'Ticket',
  'Bet Group',
  'Sport / League',
  'Event Details',
  'Risk',
  'To Win',
  'Bet Time',
  'Type',
  'Id',
  'Player Id',
  'Profile',
  'If bet',
  'Then bet',
  'Premium',
  'Result',
  'EV',
  'Free bet',
  'Sport (SportId)',
  'League (LeagueId)',
  'Bet price',
  'Period',
  'Market',
  'Market Id',
  'Side',
  'Open Spots',
  'Prop figure',
  'Contestant',
  'Figure',
  'Wager Type Category',
  'Bet Time (Day)',
  'Bet Time (Month)',
  'Bet Time (Hour)',
  'Bet Time (Minutes)',
  'Bet Time (Seconds)',
  'Grade Time',
  'State',
  'Accept Type',
  'IP Address',
  'Featured Bet Id',
  'Featured Bet Price',
  'Disclaimer',
  'Teaser Name',
  'Admin User',
  'Uncorrelated Odds',
  'User Group Id',
  'Delay',
]
  .map((h) => `"${h}"`)
  .join(',');

function csvRow(fields: readonly string[]): string {
  return fields.map((f) => `"${f.replaceAll('"', '""')}"`).join(',');
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'ppm-json-loader-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('gsBuilder JSON bundle loader', () => {
  test('matches canonical and legacy gsBuilder bundle filenames only', () => {
    expect(isGsBuilderBundleFile('gsbuilder-audit-bundle-2026-12-24.json')).toBe(true);
    expect(isGsBuilderBundleFile('ppm-audit-bundle-2026-12-24.json')).toBe(true);
    expect(isGsBuilderBundleFile('gsbuilder-player-deep-SHARP1-2026-12-24.json')).toBe(false);
    expect(isGsBuilderBundleFile('gslive-audit-bundle-2026-12-24.json')).toBe(false);
    expect(isGsBuilderBundleFile('bet-report-2026-12-24.csv')).toBe(false);
    expect(isGsBuilderBundleFile('gsbuilder-audit-bundle-2026-12-24.csv')).toBe(false);
  });

  test('produces identical PpmLeg rows and PpmReport outputs across 50-col CSV and JSON bundle', () => {
    const betTimeSec = Math.floor(Date.UTC(2026, 11, 14, 20, 0, 0) / 1000);
    const gradeTimeSec = Math.floor(Date.UTC(2026, 11, 14, 23, 0, 0) / 1000);

    const csvText = [
      CSV_50_HEADER,
      // 1) Win straight, American +150 (2.5), freeBet, premium, delay, IP
      csvRow([
        'BK2',
        '210859261',
        'PLAYER_A (AG1)',
        'AG1',
        '10001',
        '20001',
        'Basketball / NBA',
        'Heat vs Bulls - Spread',
        '100',
        '150',
        '20:00:00 12/14/2026',
        'straight',
        'L1',
        '101',
        'PLAYER_A',
        '',
        '',
        '5',
        '150',
        '4.25',
        'WELCOME25',
        'Basketball',
        'NBA',
        '+150',
        'Game',
        'Spread',
        '6',
        '1',
        '0',
        '2.5',
        '',
        '-3.5',
        'Main Lines',
        '14',
        '12',
        '20',
        '00',
        '00',
        '23:00:00 12/14/2026',
        'win',
        'Accept if increase',
        '198.51.100.10',
        '',
        '',
        '',
        '',
        'TRADER1',
        '-200',
        '42',
        '8',
      ]),
      // 2) Lose parlay, decimal 1.5 (-200)
      csvRow([
        'BK2',
        '210859261',
        'PLAYER_A (AG1)',
        'AG1',
        '10002',
        '20002',
        'Basketball / NBA',
        'Heat vs Bulls - Total',
        '200',
        '100',
        '20:05:00 12/14/2026',
        'parlay',
        'L2',
        '101',
        'PLAYER_A',
        '',
        '',
        '0',
        '-200',
        '-3.5',
        '',
        'Basketball',
        'NBA',
        '-200',
        'Game',
        'Total',
        '5',
        '2',
        '',
        '',
        '',
        '220.5',
        'Game Props',
        '14',
        '12',
        '20',
        '05',
        '00',
        '23:00:00 12/14/2026',
        'lose',
        'Accept any',
        '198.51.100.10',
        '',
        '',
        '',
        '',
        '',
        '',
        '42',
        '5',
      ]),
      // 3) Cancel with positive EV
      csvRow([
        'BK2',
        '210859262',
        'PLAYER_B (AG2)',
        'AG2',
        '10003',
        '20003',
        'Football / NFL',
        '49ers vs Bills - Rec Yds',
        '100',
        '100',
        '20:10:00 12/14/2026',
        'straight',
        'L3',
        '102',
        'AGENT_DEFAULT',
        '',
        '',
        '0',
        '0',
        '12',
        '',
        'Football',
        'NFL',
        '+100',
        'Game',
        'Total Player Receiving Yds',
        '88',
        '1',
        '',
        '',
        'Deebo',
        '50.5',
        'Player Props',
        '14',
        '12',
        '20',
        '10',
        '00',
        '23:00:00 12/14/2026',
        'cancel',
        'Never',
        '198.51.100.20',
        '',
        '',
        '',
        '',
        '',
        '',
        '77',
        '5',
      ]),
      // 4) Reject with high stake
      csvRow([
        'BK2',
        '210859262',
        'PLAYER_B (AG2)',
        'AG2',
        '10004',
        '20004',
        'Football / NFL',
        '49ers vs Bills - Rec Yds',
        '300',
        '300',
        '20:11:00 12/14/2026',
        'straight',
        'L4',
        '102',
        'AGENT_DEFAULT',
        '',
        '',
        '0',
        '0',
        '2',
        '',
        'Football',
        'NFL',
        '+100',
        'Game',
        'Total Player Receiving Yds',
        '88',
        '1',
        '',
        '',
        'Deebo',
        '50.5',
        'Player Props',
        '14',
        '12',
        '20',
        '11',
        '00',
        '23:00:00 12/14/2026',
        'reject',
        'Accept if increase',
        '198.51.100.20',
        '',
        '',
        '',
        '',
        '',
        '',
        '77',
        '5',
      ]),
      // 5) Cashout out of range
      csvRow([
        'BK2',
        '210859263',
        'PLAYER_A (AG1)',
        'AG1',
        '10005',
        '20005',
        'Basketball / NBA',
        'Celtics vs Knicks - Spread',
        '100',
        '90',
        '20:15:00 12/14/2026',
        'straight',
        'L5',
        '101',
        'PLAYER_A',
        '',
        '',
        '0',
        '120',
        '0',
        '',
        'Basketball',
        'NBA',
        '-111.1111',
        'Game',
        'Spread',
        '6',
        '1',
        '',
        '',
        '',
        '-4.5',
        'Main Lines',
        '14',
        '12',
        '20',
        '15',
        '00',
        '23:00:00 12/14/2026',
        'cashout',
        'Accept if increase',
        '198.51.100.10',
        '',
        '',
        '',
        '',
        '',
        '',
        '42',
        '5',
      ]),
    ].join('\n');

    const bundlePayload = {
      domain: 'gsbuilder',
      flavor: 'prematch',
      metadata: {
        marketTemplatesById: {
          '5': { id: 5, description: 'Total', isTotal: true },
          '6': { id: 6, description: 'Spread', isSpread: true },
          '88': { id: 88, description: 'Total Player Receiving Yds', isPlayerProp: true },
        },
        sportPeriods: {
          periodNames: { m: 'Game' },
        },
      },
      events: [
        { eventId: '210859261', sport: 'Basketball', league: 'NBA', team1: 'Heat', team2: 'Bulls' },
        { eventId: '210859262', sport: 'Football', league: 'NFL', team1: '49ers', team2: 'Bills' },
        {
          eventId: '210859263',
          sport: 'Basketball',
          league: 'NBA',
          team1: 'Celtics',
          team2: 'Knicks',
        },
      ],
      warehouseLines: { '210859261': [{ price1: 1.91, price2: 1.91 }] },
      fixedOddsParlays: [{ fixedParlayId: 1, name: 'Ignored', enabled: true, legs: [] }],
      bets: [
        {
          id: 'L1',
          betGroupId: '20001',
          ticketNumber: '10001',
          partnerName: 'BK2',
          partnerUserID: 'PLAYER_A',
          agent: 'AG1',
          profile: 'PLAYER_A',
          eID: '210859261',
          period: 'm',
          type: '0',
          bet: '100',
          betGroupToWin: '150',
          betGroupResult: '150',
          result: '150',
          fVal_new: '2.5',
          finalUncorrelatedOdds: '1.5',
          ev: '8.5',
          exchangeRate: '2',
          isWin: '1',
          state: '2',
          logTime: String(betTimeSec),
          calcTime: String(gradeTimeSec),
          accept: '1',
          ipAddress: '198.51.100.10',
          userGroupId: '42',
          delay: '8',
          betGroupPremiumAwarded: '5',
          freeBetDetails: JSON.stringify({ freeBetName: 'WELCOME25' }),
          marketTypeCategory: 'Main Lines',
          adminUser: 'TRADER1',
          openSpots: '0',
          betDetails: JSON.stringify({ m: 6, k: -3.5, sk: '1', d: 'Spread', pf: '2.5' }),
        },
        {
          id: 'L2',
          betGroupId: '20002',
          ticketNumber: '10002',
          partnerName: 'BK2',
          partnerUserID: 'PLAYER_A',
          agent: 'AG1',
          profile: 'PLAYER_A',
          eID: '210859261',
          period: 'm',
          type: 1,
          bet: '200',
          betGroupToWin: '100',
          result: '-200',
          fVal_new: '1.5',
          ev: '-3.5',
          isWin: '0',
          state: 2,
          logTime: betTimeSec + 300,
          calcTime: gradeTimeSec,
          accept: '2',
          ipAddress: '198.51.100.10',
          userGroupId: '42',
          delay: 5,
          betGroupPremiumAwarded: 0,
          marketTypeCategory: 'Game Props',
          betDetails: JSON.stringify({ m: 5, k: 220.5, sk: '2', d: 'Total' }),
        },
        {
          id: 'L3',
          betGroupId: '20003',
          ticketNumber: '10003',
          partnerName: 'BK2',
          partnerUserID: 'PLAYER_B',
          agent: 'AG2',
          profile: 'AGENT_DEFAULT',
          eID: '210859262',
          period: 'm',
          type: 'straight',
          bet: '100',
          betGroupToWin: '100',
          result: '0',
          fVal_new: '2',
          ev: '12',
          isWin: '-2',
          state: '2',
          logTime: betTimeSec + 600,
          calcTime: gradeTimeSec,
          accept: '0',
          ipAddress: '198.51.100.20',
          userGroupId: '77',
          delay: '5',
          betGroupPremiumAwarded: '0',
          marketTypeCategory: 'Player Props',
          betDetails: JSON.stringify({ m: 88, k: 50.5, sk: '1', d: 'Rec Yds', c: 'Deebo' }),
        },
        {
          id: 'L4',
          betGroupId: '20004',
          ticketNumber: '10004',
          partnerName: 'BK2',
          partnerUserID: 'PLAYER_B',
          agent: 'AG2',
          profile: 'AGENT_DEFAULT',
          eID: '210859262',
          period: 'm',
          type: 'straight',
          bet: '300',
          betGroupToWin: '300',
          result: '0',
          fVal_new: '2',
          ev: '2',
          state: '-1',
          logTime: betTimeSec + 660,
          calcTime: gradeTimeSec,
          accept: '1',
          ipAddress: '198.51.100.20',
          userGroupId: '77',
          delay: '5',
          betGroupPremiumAwarded: '0',
          marketTypeCategory: 'Player Props',
          betDetails: JSON.stringify({ m: 88, k: 50.5, sk: '1', d: 'Rec Yds', c: 'Deebo' }),
        },
        {
          id: 'L5',
          betGroupId: '20005',
          ticketNumber: '10005',
          partnerName: 'BK2',
          partnerUserID: 'PLAYER_A',
          agent: 'AG1',
          profile: 'PLAYER_A',
          eID: '210859263',
          period: 'm',
          type: 'straight',
          bet: '100',
          betGroupToWin: '90',
          result: '120',
          fVal_new: '1.9',
          ev: '0',
          state: '3',
          logTime: betTimeSec + 900,
          calcTime: gradeTimeSec,
          accept: '1',
          ipAddress: '198.51.100.10',
          userGroupId: '42',
          delay: '5',
          betGroupPremiumAwarded: '0',
          marketTypeCategory: 'Main Lines',
          betDetails: JSON.stringify({ m: 6, k: -4.5, sk: '1', d: 'Spread' }),
        },
      ],
    };

    const csvLegs = parsePpmCsvText(csvText);
    const jsonParsed = parsePpmBundlePayload(bundlePayload);
    expect(jsonParsed.legs).toHaveLength(csvLegs.length);
    expect(jsonParsed.metadata).not.toBeNull();
    // Non-goal check: warehouseLines and fixedOddsParlays are ignored cleanly; events populate officialReport.
    expect(jsonParsed.officialReport?.eventsCount).toBe(3);
    expect(jsonParsed.officialReport?.playersCount).toBe(0);
    expect(jsonParsed.officialReport?.summarySportsCount).toBe(0);
    expect(jsonParsed.officialReport?.openBetRisk).toBe(0);

    for (let i = 0; i < csvLegs.length; i += 1) {
      const c = csvLegs[i]!;
      const j = jsonParsed.legs[i]!;
      expect({
        ...j,
        decimalOdds: Number(j.decimalOdds.toFixed(4)),
      }).toEqual({
        ...c,
        decimalOdds: Number(c.decimalOdds.toFixed(4)),
      });
    }

    const templates = jsonParsed.metadata?.marketTemplatesById ?? {};
    const csvReport = buildPpmReport(csvLegs, 1, [], templates, null, [], 'csv');
    const jsonReport = buildPpmReport(jsonParsed.legs, 1, [], templates, null, [], 'json');

    expect(jsonReport.players).toEqual(csvReport.players);
    expect(jsonReport.issues.map((i) => i.code)).toEqual(csvReport.issues.map((i) => i.code));
    expect(jsonReport.issues.map((i) => i.code)).toContain('PPM_CANCELED_POSITIVE_EV');
    expect(jsonReport.issues.map((i) => i.code)).toContain('PPM_REJECTED_HIGH_EV_OR_STAKE');
    expect(jsonReport.issues.map((i) => i.code)).toContain('PPM_CASHOUT_OUT_OF_RANGE');
    expect(jsonReport.issues.map((i) => i.code)).toContain('PPM_CORRELATED_ODDS_DIVERGENCE');
    expect({
      ...jsonReport.summary,
      sourceMode: 'x',
    }).toEqual({
      ...csvReport.summary,
      sourceMode: 'x',
    });
    expect(jsonReport.summary.sourceMode).toBe('json');
    expect(csvReport.summary.sourceMode).toBe('csv');
  });

  test('prefers JSON bundle over CSV fallback, logs path used, and supports reversedCredit', async () => {
    await withTempDir(async (dir) => {
      const csvPath = join(dir, 'bet-report-2026-12-24.csv');
      const jsonPath = join(dir, 'gsbuilder-audit-bundle-2026-12-24.json');

      await Bun.write(
        csvPath,
        [
          CSV_50_HEADER,
          csvRow([
            'BK2',
            '1',
            'FROM_CSV',
            'AG1',
            '1',
            '1',
            'Basketball / NBA',
            'A vs B',
            '50',
            '50',
            '20:00:00 12/14/2026',
            'straight',
            'CSV1',
            '1',
            'P',
            '',
            '',
            '0',
            '50',
            '0',
            '',
            'Basketball',
            'NBA',
            '+100',
            'Game',
            'Spread',
            '6',
            '1',
            '',
            '',
            '',
            '-1.5',
            'Main Lines',
            '14',
            '12',
            '20',
            '00',
            '00',
            '22:00:00 12/14/2026',
            'win',
            'Accept if increase',
            '1.2.3.4',
            '',
            '',
            '',
            '',
            '',
            '',
            '1',
            '5',
          ]),
        ].join('\n'),
      );

      await Bun.write(
        jsonPath,
        JSON.stringify({
          domain: 'gsbuilder',
          bets: [
            {
              id: 'JSON1',
              betGroupId: 'G1',
              partnerUserID: 'FROM_JSON',
              agent: 'AG1',
              eID: '10',
              bet: '100',
              betGroupToWin: '100',
              result: '100',
              fVal_new: '2',
              state: '2',
              isWin: '1',
              reversedCredit: '100',
              logTime: 1797278400,
              calcTime: 1797282000,
              betDetails: JSON.stringify({ m: 6, k: -2.5, sk: '1' }),
            },
          ],
          users: [
            { partnerUserId: 'FROM_JSON', houseProfit: -100, bet: 100, toWin: 100, wagerCount: 1 },
          ],
          events: [{ eventId: '10', sport: 'Basketball', league: 'NBA' }],
          summary: [{ sport: 'Basketball' }],
          openBets: [
            { group: 'Basketball / NBA', bet: 250, toWin: 200, wagerCount: 2, evPct: 1.5 },
          ],
        }),
      );

      const logs: string[] = [];
      const loaded = await loadPpmLegs(dir, { logger: (m) => logs.push(m) });
      expect(loaded.sourceMode).toBe('json');
      expect(loaded.sourceFiles).toEqual(['gsbuilder-audit-bundle-2026-12-24.json']);
      expect(loaded.legs.map((l) => l.playerId)).toEqual(['FROM_JSON']);
      expect(loaded.legs[0]?.isReversedCredit).toBe(true);
      expect(loaded.officialReport?.playersCount).toBe(1);
      expect(loaded.officialReport?.eventsCount).toBe(1);
      expect(loaded.officialReport?.summarySportsCount).toBe(1);
      expect(loaded.officialReport?.openBetRisk).toBe(250);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('gsbuilder-audit-bundle-2026-12-24.json');
    });
  });

  test('falls back to CSV when no JSON bundle exists and logs CSV path', async () => {
    await withTempDir(async (dir) => {
      const csvPath = join(dir, 'bet-report-2026-12-24.csv');
      await Bun.write(
        csvPath,
        [
          CSV_50_HEADER,
          csvRow([
            'BK2',
            '1',
            'ONLY_CSV',
            'AG1',
            '1',
            '1',
            'Basketball / NBA',
            'A vs B',
            '50',
            '50',
            '20:00:00 12/14/2026',
            'straight',
            'CSV1',
            '1',
            'P',
            '',
            '',
            '0',
            '50',
            '0',
            '',
            'Basketball',
            'NBA',
            '+100',
            'Game',
            'Spread',
            '6',
            '1',
            '',
            '',
            '',
            '-1.5',
            'Main Lines',
            '14',
            '12',
            '20',
            '00',
            '00',
            '22:00:00 12/14/2026',
            'win',
            'Accept if increase',
            '1.2.3.4',
            '',
            '',
            '',
            '',
            '',
            '',
            '1',
            '5',
          ]),
        ].join('\n'),
      );

      const logs: string[] = [];
      const loaded = await loadPpmLegs(dir, { logger: (m) => logs.push(m) });
      expect(loaded.sourceMode).toBe('csv');
      expect(loaded.sourceFiles).toEqual(['bet-report-2026-12-24.csv']);
      expect(loaded.legs.map((l) => l.playerId)).toEqual(['ONLY_CSV']);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('bet-report-2026-12-24.csv');
    });
  });

  test('supports legacy ppm-audit-bundle-*.json, multi-bundle dedupe, and official CSV fallback', async () => {
    await withTempDir(async (dir) => {
      await Bun.write(
        join(dir, 'ppm-audit-bundle-2026-12-23.json'),
        JSON.stringify({
          bets: [
            {
              id: 'B1',
              betGroupId: 'G1',
              partnerUserID: 'P1',
              bet: '100',
              betGroupToWin: '100',
              result: '0',
              fVal_new: '2',
              state: '1',
              logTime: 1797200000,
              betDetails: JSON.stringify({ m: 6, k: -1.5, sk: '1' }),
            },
          ],
        }),
      );
      await Bun.write(
        join(dir, 'gsbuilder-audit-bundle-2026-12-24.json'),
        JSON.stringify({
          bets: [
            {
              id: 'B1',
              betGroupId: 'G1',
              partnerUserID: 'P1',
              bet: '100',
              betGroupToWin: '100',
              result: '100',
              fVal_new: '2',
              state: '2',
              isWin: '1',
              logTime: 1797200000,
              calcTime: 1797210000,
              betDetails: JSON.stringify({ m: 6, k: -1.5, sk: '1' }),
            },
            {
              id: 'B2',
              betGroupId: 'G2',
              partnerUserID: 'P2',
              bet: '50',
              betGroupToWin: '50',
              result: '-50',
              fVal_new: '2',
              state: '2',
              isWin: '0',
              logTime: 1797200100,
              calcTime: 1797210100,
              betDetails: JSON.stringify({ m: 5, k: 210.5, sk: '1' }),
            },
          ],
        }),
      );
      await Bun.write(
        join(dir, 'ppm-players-2026-12-24.csv'),
        ['Player,Profit,Bet,Hold,Wagers,ToWin', 'P1,-100,100,-1,1,100'].join('\n'),
      );

      const loaded = await loadPpmLegs(dir, { logger: () => undefined });
      expect(loaded.sourceMode).toBe('json');
      expect(loaded.files).toBe(2);
      expect(loaded.legs).toHaveLength(2);
      const b1 = loaded.legs.find((l) => l.id === 'B1');
      expect(b1?.state).toBe('win');
      expect(b1?.result).toBe(100);
      expect(loaded.officialReport?.playersCount).toBe(1);
    });
  });

  test('invalidates profiling fingerprint when a gsBuilder JSON bundle is added or modified', async () => {
    await withTempDir(async (root) => {
      const dataDir = join(root, 'data');
      const ppmDir = join(root, 'ppm');
      const f402Dir = join(root, 'f402');
      await Bun.write(join(dataDir, 'bets-1.json'), '[]');
      await Bun.write(join(f402Dir, 'live-bundle.json'), '{}');

      const fpEmpty = await fingerprintProfilingSources(
        { dataDir, ppmDir, fantasy402Dir: f402Dir },
        null,
        null,
      );
      const bundleFile = join(ppmDir, 'gsbuilder-audit-bundle-2026-12-24.json');
      await Bun.write(bundleFile, JSON.stringify({ bets: [] }));
      const fpAdded = await fingerprintProfilingSources(
        { dataDir, ppmDir, fantasy402Dir: f402Dir },
        null,
        null,
      );
      expect(fpAdded).not.toBe(fpEmpty);

      await Bun.write(bundleFile, JSON.stringify({ bets: [{ id: '1' }] }));
      const fpUpdated = await fingerprintProfilingSources(
        { dataDir, ppmDir, fantasy402Dir: f402Dir },
        null,
        null,
      );
      expect(fpUpdated).not.toBe(fpAdded);
    });
  });

  test('orders compact mt-collector bundle stamps chronologically ahead of older hyphenated ISO bundles', async () => {
    await withTempDir(async (dir) => {
      const olderPath = join(dir, 'ppm-audit-bundle-2026-12-23.json');
      const newerPath = join(dir, 'gsbuilder-audit-bundle-20261224-010203.json');
      await Bun.write(
        olderPath,
        JSON.stringify({
          domain: 'gsbuilder',
          flavor: 'prematch',
          bets: [
            {
              id: 'B1',
              betGroupId: 'G1',
              partnerUserID: 'P1',
              bet: '100',
              betGroupToWin: '100',
              result: '0',
              fVal_new: '2',
              state: '1',
              logTime: 1797200000,
              betDetails: JSON.stringify({ m: 6, k: -1.5, sk: '1' }),
            },
          ],
        }),
      );
      await Bun.write(
        newerPath,
        JSON.stringify({
          domain: 'gsbuilder',
          flavor: 'prematch',
          bets: [
            {
              id: 'B1',
              betGroupId: 'G1',
              partnerUserID: 'P1',
              bet: '100',
              betGroupToWin: '100',
              result: '100',
              fVal_new: '2',
              state: '2',
              isWin: '1',
              logTime: 1797200000,
              calcTime: 1797210000,
              betDetails: JSON.stringify({ m: 6, k: -1.5, sk: '1' }),
            },
          ],
        }),
      );
      // Force older file to have a newer mtime so ordering must come from the filename timestamp.
      const { utimes } = await import('node:fs/promises');
      await utimes(olderPath, 1_800_000_200, 1_800_000_200);
      await utimes(newerPath, 1_800_000_100, 1_800_000_100);

      const loaded = await loadPpmLegs(dir, { logger: () => undefined });
      expect(loaded.sourceFiles).toEqual([
        'ppm-audit-bundle-2026-12-23.json',
        'gsbuilder-audit-bundle-20261224-010203.json',
      ]);
      expect(loaded.legs[0]?.state).toBe('win');
      expect(loaded.legs[0]?.result).toBe(100);
    });
  });

  test('fails closed on misplaced gsLive or live-flavor bundles in gsBuilder intake', async () => {
    expect(() =>
      parsePpmBundlePayload({ domain: 'gslive', bets: [] }, undefined, 'wrong.json'),
    ).toThrow(/AUDIT_GSLIVE_DIR/);
    expect(() =>
      parsePpmBundlePayload({ flavor: 'live', bets: [] }, undefined, 'wrong-flavor.json'),
    ).toThrow(/AUDIT_GSLIVE_DIR/);
    expect(() =>
      parsePpmBundlePayload({ source: { domain: 'fantasy402' }, bets: [] }, undefined, 'f402.json'),
    ).toThrow(/AUDIT_FANTASY402_DIR/);

    await withTempDir(async (dir) => {
      await Bun.write(
        join(dir, 'gsbuilder-audit-bundle-2026-12-25.json'),
        JSON.stringify({ domain: 'gslive', flavor: 'live', bets: [] }),
      );
      await expect(loadPpmLegs(dir, { logger: () => undefined })).rejects.toThrow(
        /AUDIT_GSLIVE_DIR/,
      );
    });
  });

  test('propagates betLogs, eventLogs, reportErrors, droppedBetRows, source, and agentSupplement into bundleTelemetry', async () => {
    await withTempDir(async (dir) => {
      await Bun.write(
        join(dir, 'gsbuilder-audit-bundle-20261225-120000.json'),
        JSON.stringify({
          domain: 'gsbuilder',
          flavor: 'prematch',
          source: {
            collectorVersion: 'mt-collector-v1',
            domain: 'gsbuilder',
            flavor: 'prematch',
            origin: 'https://ppm.sportswidgets.pro',
            partnerId: 118,
            collectedAt: '2026-12-25T12:00:00.000Z',
            agentOnlyRbac: true,
          },
          partnerConfig: [{ id: '118', name: 'BK2', allow: '1' }],
          reportPeriods: ['Today'],
          vigsReport: { G1: { spread: 0.04, total: '*' } },
          betLogs: { B1: [{ action: 'accept' }], B2: [{ action: 'grade' }] },
          eventLogs: { B1: [{ odds: 1.95 }] },
          reportErrors: { vigsReport: 'HTTP 503' },
          bets: [
            {
              id: 'B1',
              betGroupId: 'G1',
              partnerUserID: 'P1',
              bet: '100',
              betGroupToWin: '100',
              result: '100',
              fVal_new: '2',
              state: '2',
              isWin: '1',
              logTime: 1797200000,
              betDetails: JSON.stringify({ m: 6, k: -1.5, sk: '1' }),
            },
            { betGroupId: 'MISSING_ID' },
            'not-an-object',
          ],
        }),
      );

      const loaded = await loadPpmLegs(dir, { logger: () => undefined });
      expect(loaded.bundleTelemetry).not.toBeNull();
      expect(loaded.bundleTelemetry?.bundlesLoaded).toBe(1);
      expect(loaded.bundleTelemetry?.betLogTicketsLoaded).toBe(2);
      expect(loaded.bundleTelemetry?.eventLogTicketsLoaded).toBe(1);
      expect(loaded.bundleTelemetry?.droppedBetRows).toBe(2);
      expect(loaded.bundleTelemetry?.reportErrors).toEqual({ vigsReport: 'HTTP 503' });
      expect(loaded.bundleTelemetry?.source?.collectorVersion).toBe('mt-collector-v1');
      expect(loaded.bundleTelemetry?.source?.agentOnlyRbac).toBe(true);
      expect(loaded.bundleTelemetry?.agentSupplement?.reportPeriods).toEqual(['Today']);
      expect(loaded.bundleTelemetry?.agentSupplement?.vigs.blockedCells).toBe(1);

      const report = buildPpmReport(
        loaded.legs,
        loaded.files,
        [],
        {},
        loaded.officialReport,
        [],
        loaded.sourceMode,
        loaded.bundleTelemetry,
      );
      expect(report.summary.bundlesLoaded).toBe(1);
      expect(report.summary.betLogTicketsLoaded).toBe(2);
      expect(report.summary.eventLogTicketsLoaded).toBe(1);
      expect(report.summary.droppedBetRows).toBe(2);
      expect(report.summary.reportErrors).toEqual({ vigsReport: 'HTTP 503' });
      expect(report.summary.collectorVersion).toBe('mt-collector-v1');
      expect(report.bundleTelemetry).toBe(loaded.bundleTelemetry);
    });
  });

  test('resolveMetadataPeriodName enforces 6-level precedence and buildMarketContext resolves sports.mn overrides', () => {
    const metadata = {
      leaguePeriods: { periods: { '900': { s11: 'League 7 Innings' } } },
      sportOverridePeriods: { periods: { '1': { s11: '1st 7 Innings' } } },
      eventsMetadata: {
        sports: {
          '1': { n: 'Baseball', pn: { s11: 'SportMeta 7 Innings', s1: 'SportMeta 1st' } },
          '5': {
            n: 'Soccer',
            pn: { s1: 'Extra Time' },
            mn: { '2953': 'European Handicap' },
          },
        },
        syntheticSports: {
          '220': {
            n: 'Top Soccer',
            pn: { s1: 'Synthetic Extra Time' },
            mn: { '217': 'Player To Score A Goal (Anytime - Own goals do not count)' },
          },
        },
      },
      sportPeriods: {
        periods: { '1': { s1: '1st Inning', s2: '2nd Inning' } },
        abbreviations: { '1': { s2: '2I', s3: '3I' } },
      },
      marketTemplatesById: {
        '217': { description: 'PLAYER TO SCORE ANYTIME' },
        '2953': { description: 'HANDICAP' },
      },
    };

    // 1. leaguePeriods beats sportOverridePeriods
    expect(resolveMetadataPeriodName(metadata, 's11', '1', '900')).toBe('League 7 Innings');
    // 2. sportOverridePeriods beats sports.pn
    expect(resolveMetadataPeriodName(metadata, 's11', '1', '999')).toBe('1st 7 Innings');
    // 3. syntheticSports.pn beats sports.pn
    expect(resolveMetadataPeriodName(metadata, 's1', '5', '', '220')).toBe('Synthetic Extra Time');
    // 4. sports.pn beats sportPeriods.periods
    expect(resolveMetadataPeriodName(metadata, 's1', '1')).toBe('SportMeta 1st');
    // 5. sportPeriods.periods beats sportPeriods.abbreviations
    expect(resolveMetadataPeriodName(metadata, 's2', '1')).toBe('2nd Inning');
    // 6. sportPeriods.abbreviations fallback
    expect(resolveMetadataPeriodName(metadata, 's3', '1')).toBe('3I');

    const ctx = buildMarketContext(metadata, new Map());
    expect(
      ctx.marketName(
        { id: '1', sID: '5', displaySportId: '220' } as unknown as Parameters<
          typeof ctx.marketName
        >[0],
        { m: '217', k: Number.NaN, raw: {} },
      ),
    ).toBe('PLAYER TO SCORE A GOAL (ANYTIME - OWN GOALS DO NOT COUNT)');
    expect(
      ctx.marketName({ id: '2', sID: '5' } as unknown as Parameters<typeof ctx.marketName>[0], {
        m: '2953',
        k: Number.NaN,
        raw: {},
      }),
    ).toBe('EUROPEAN HANDICAP');
  });
});
