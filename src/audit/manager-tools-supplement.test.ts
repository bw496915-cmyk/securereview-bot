import { describe, expect, test } from 'bun:test';

import {
  asLeagueId,
  asSportId,
  detectManagerToolsErrorEnvelope,
  extractBotDelayPolicies,
  extractGroupSettings,
  extractGroupSettingSchemas,
  extractGroupSleLimits,
  extractPartnerRatingTranches,
  extractPlayerRatings,
  extractReportPeriods,
  extractWarehouseLineSnapshots,
  normalizeManagerToolsSupplement,
} from './manager-tools-supplement.ts';
describe('manager-tools v2.1-deep supplement normalizers', () => {
  test('extractWarehouseLineSnapshots converts keyed event lines and filters invalid odds', () => {
    const result = extractWarehouseLineSnapshots({
      '9001': {
        sportId: '2',
        leagueId: 44,
        lines: [
          {
            platformWagerType: 5,
            period: 'Game',
            figure: '-3.5',
            prices: [
              { selection: 'home', odds: 1.91 },
              { selection: 'away', odds: 1.0 },
              { selection: 'alt', odds: 'bad' },
            ],
            capturedAt: 1734900000,
          },
          {
            sportId: 3,
            leagueId: -1,
            marketId: '1',
            period: 'H1',
            odds: 2.15,
            side: 'over',
          },
        ],
      },
      '9002': [],
    });

    expect(result.eventCount).toBe(1);
    expect(result.snapshots).toEqual([
      {
        eventId: '9001',
        sportId: asSportId(2)!,
        leagueId: asLeagueId(44)!,
        marketId: '5',
        period: 'Game',
        selection: 'home',
        line: -3.5,
        odds: 1.91,
        capturedAt: 1734900000,
        source: 'eventsWarehouse:getLines',
      },
      {
        eventId: '9001',
        sportId: asSportId(3)!,
        leagueId: asLeagueId(44)!,
        marketId: '1',
        period: 'H1',
        selection: 'over',
        odds: 2.15,
        source: 'eventsWarehouse:getLines',
      },
    ]);
  });

  test('extractWarehouseLineSnapshots parses real upstream price1/price2/price3 and sID/lID format', () => {
    const result = extractWarehouseLineSnapshots({
      '12345': [
        {
          sID: 1,
          lID: 77,
          platformWagerType: 1,
          period: 'M',
          figure: '0',
          price1: 2.4,
          price2: 3.1,
          price3: 2.85,
        },
        {
          sportId: 2,
          leagueId: 9,
          platformWagerType: 5,
          period: 'Game',
          figure: '-4.5',
          price1: 1.91,
          price2: 1.91,
          price3: 0,
        },
      ],
    });

    expect(result.eventCount).toBe(1);
    expect(result.snapshots).toEqual([
      {
        eventId: '12345',
        sportId: asSportId(1)!,
        leagueId: asLeagueId(77)!,
        marketId: '1',
        period: 'M',
        selection: '1',
        line: 0,
        odds: 2.4,
        source: 'eventsWarehouse:getLines',
      },
      {
        eventId: '12345',
        sportId: asSportId(1)!,
        leagueId: asLeagueId(77)!,
        marketId: '1',
        period: 'M',
        selection: '2',
        line: 0,
        odds: 3.1,
        source: 'eventsWarehouse:getLines',
      },
      {
        eventId: '12345',
        sportId: asSportId(1)!,
        leagueId: asLeagueId(77)!,
        marketId: '1',
        period: 'M',
        selection: '3',
        line: 0,
        odds: 2.85,
        source: 'eventsWarehouse:getLines',
      },
      {
        eventId: '12345',
        sportId: asSportId(2)!,
        leagueId: asLeagueId(9)!,
        marketId: '5',
        period: 'Game',
        selection: '1',
        line: -4.5,
        odds: 1.91,
        source: 'eventsWarehouse:getLines',
      },
      {
        eventId: '12345',
        sportId: asSportId(2)!,
        leagueId: asLeagueId(9)!,
        marketId: '5',
        period: 'Game',
        selection: '2',
        line: -4.5,
        odds: 1.91,
        source: 'eventsWarehouse:getLines',
      },
    ]);
  });

  test('extracts botDelay, partnerRatingTranches, playerRatings, groupSettings, and reportPeriods', () => {
    expect(
      extractBotDelayPolicies({
        data: [{ groupId: 42, groupName: 'SHARP_A', delaySec: 12, enforce: 'true', policy: 'cap' }],
      }),
    ).toEqual([
      { groupId: '42', groupName: 'SHARP_A', delaySec: 12, enforce: true, policy: 'cap' },
    ]);

    expect(
      extractPartnerRatingTranches({
        r: [{ groupName: 'PRO_TRANCHE', minEV: 0.03, minWagerCount: 25, rating: 'A' }],
      }),
    ).toEqual([{ groupName: 'PRO_TRANCHE', minEv: 0.03, minWagerCount: 25, rating: 'A' }]);

    expect(extractPlayerRatings([{ groupId: 7, groupName: 'VIP', rating: 'sharp' }])).toEqual([
      { groupId: '7', groupName: 'VIP', rating: 'sharp' },
    ]);

    expect(
      extractGroupSettings([
        { id: 9, groupName: 'AGENT_TEMPLATE', kind: 'agent', isTemplate: 1, isSLE: 0 },
      ]),
    ).toEqual([
      { groupId: '9', groupName: 'AGENT_TEMPLATE', kind: 'agent', isTemplate: true, isSle: false },
    ]);

    expect(extractReportPeriods(['Game', '1H', 'Game', { label: '2H' }, ''])).toEqual([
      'Game',
      '1H',
      '2H',
    ]);
  });

  test('normalizeManagerToolsSupplement builds lookup maps and handles empty bundles safely', () => {
    const empty = normalizeManagerToolsSupplement(null);
    expect(empty.summary).toEqual({
      warehouseEvents: 0,
      warehouseSnapshots: 0,
      botDelayRows: 0,
      ratingTranches: 0,
      playerRatings: 0,
      groupSettings: 0,
      groupSettingSchemas: 0,
      reportPeriods: 0,
      hasPartnerConfig: false,
      blockedEndpoints: 0,
    });

    const full = normalizeManagerToolsSupplement({
      warehouseLines: { '777': [{ marketId: '6', period: 'Game', figure: 224.5, odds: 1.95 }] },
      botDelay: [{ groupId: 11, groupName: 'BOTS', botDelay: 15, enforce: true }],
      partnerRatingTranches: [{ groupName: 'T1', minEV: 0.02, minWagerCount: 10, rating: 'B' }],
      playerRatings: { playerRatings: [{ groupId: 11, rating: 'high' }] },
      groupSettings: [
        { id: 11, groupName: 'BOTS', kind: 'player', isTemplate: false, isSLE: true },
      ],
      reportPeriods: ['Game', 'Q1'],
      partnerConfig: { r: { partnerId: 118 } },
    });

    expect(full.summary).toEqual({
      warehouseEvents: 1,
      warehouseSnapshots: 1,
      botDelayRows: 1,
      ratingTranches: 1,
      playerRatings: 1,
      groupSettings: 1,
      groupSettingSchemas: 0,
      reportPeriods: 2,
      hasPartnerConfig: true,
      blockedEndpoints: 0,
    });
    expect(full.botDelayByGroup.get('BOTS')?.delaySec).toBe(15);
    expect(full.playerRatingsByGroup.get('11')?.rating).toBe('high');
    expect(full.groupSettingsById.get('11')?.isSle).toBe(true);
    expect(full.partnerConfig).toEqual({ partnerId: 118 });
  });

  test('extractWarehouseLineSnapshots supports camelCase sId/lId fallback and ignores null/<=1 price3', () => {
    const result = extractWarehouseLineSnapshots({
      '55555': {
        sId: '4',
        lId: '88',
        lines: [
          { marketId: '2', period: 'Game', price1: 2.05, price2: 1.85, price3: null },
          { sId: 5, lId: 99, marketId: '3', period: 'H1', price1: 1.9, price2: 1.9, price3: 1 },
          { sId: -1, lId: 'bad', marketId: '4', period: 'H2', price1: 2.2, price2: 1.7 },
        ],
      },
    });

    expect(result.eventCount).toBe(1);
    expect(result.snapshots.map((s) => [s.sportId, s.leagueId, s.selection, s.odds])).toEqual([
      [asSportId(4)!, asLeagueId(88)!, '1', 2.05],
      [asSportId(4)!, asLeagueId(88)!, '2', 1.85],
      [asSportId(5)!, asLeagueId(99)!, '1', 1.9],
      [asSportId(5)!, asLeagueId(99)!, '2', 1.9],
      [asSportId(4)!, asLeagueId(88)!, '1', 2.2],
      [asSportId(4)!, asLeagueId(88)!, '2', 1.7],
    ]);
  });

  test('handles live 2026-12-23 array partnerConfig and groups/settings schema definitions', () => {
    const liveSettings = [
      {
        name: 'maxBet',
        dataType: 'INT',
        defaultValue: 500,
        comment: null,
        settings: { groupBy: 'limits', order: 1 },
      },
    ];
    expect(extractGroupSettings(liveSettings)).toEqual([]);
    expect(extractGroupSettingSchemas(liveSettings)).toEqual([
      {
        name: 'maxBet',
        dataType: 'INT',
        defaultValue: 500,
        comment: null,
        groupBy: 'limits',
        order: 1,
      },
    ]);

    const normalized = normalizeManagerToolsSupplement({
      partnerConfig: [{ id: '118', name: 'SamplePartner', allow: '1' }],
      groupSettings: liveSettings,
      reportPeriods: ['2026-W51', '2026-W52'],
    });
    expect(normalized.partnerConfig).toEqual({ id: '118', name: 'SamplePartner', allow: '1' });
    expect(normalized.summary.hasPartnerConfig).toBe(true);
    expect(normalized.summary.groupSettings).toBe(0);
    expect(normalized.summary.groupSettingSchemas).toBe(1);
    expect(normalized.summary.reportPeriods).toBe(2);
  });

  test('detects live {e:1,r:[],d} RBAC error envelopes without misreporting empty data', () => {
    expect(
      detectManagerToolsErrorEnvelope({
        e: 1,
        r: [],
        d: 'Bot delay is not available for agent accounts',
      }),
    ).toEqual({
      code: 1,
      message: 'Bot delay is not available for agent accounts',
      isForbidden: true,
    });
    expect(detectManagerToolsErrorEnvelope({ e: 1, r: [], d: 'Temporary timeout' })).toEqual({
      code: 1,
      message: 'Temporary timeout',
      isForbidden: false,
    });
    expect(detectManagerToolsErrorEnvelope({ e: 0, r: [] })).toBeNull();

    const normalized = normalizeManagerToolsSupplement({
      partnerConfig: [{ id: '118', name: 'SamplePartner', allow: '1' }],
      botDelay: { e: 1, r: [], d: 'Bot delay is not available for agent accounts' },
      playerRatings: { e: 1, r: [], d: 'Not permitted to view player-ratings' },
      partnerRatingTranches: { e: 1, r: [], d: 'Not permitted to view rating tranches' },
    });
    expect(normalized.summary.hasPartnerConfig).toBe(true);
    expect(normalized.summary.botDelayRows).toBe(0);
    expect(normalized.summary.blockedEndpoints).toBe(3);
    expect(normalized.blockedEndpoints).toEqual({
      botDelay: 'Bot delay is not available for agent accounts',
      playerRatings: 'Not permitted to view player-ratings',
      partnerRatingTranches: 'Not permitted to view rating tranches',
    });
  });
  test('extracts Group SLE parlay, Bet Builder and correlation limits', () => {
    expect(
      extractGroupSleLimits({
        enableParlays: 0,
        blockBetBuilder: '1',
        sgpLiveBetMaxParlay: '50',
        maxSpreadTotalParlayRatio: '1.25',
        liveBetMaxStraight: 100,
        maxBetsAreRisk: 'true',
      }),
    ).toEqual({
      enableParlays: false,
      blockBetBuilder: true,
      sgpLiveBetMaxParlay: 50,
      maxSpreadTotalParlayRatio: 1.25,
      liveBetMaxStraight: 100,
      maxBetsAreRisk: true,
    });

    const [row] = extractGroupSettings([
      {
        id: 12,
        groupName: 'SHARP',
        kind: 'player',
        isSLE: true,
        settings: { enableParlays: 0, maxSpreadTotalParlayRatio: 2 },
      },
    ]);
    expect(row?.limits).toEqual({ enableParlays: false, maxSpreadTotalParlayRatio: 2 });
  });
});
