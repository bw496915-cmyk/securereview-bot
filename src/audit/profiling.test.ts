import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { routeBotCallback, routeBotMessage } from '../bot/audit-handlers.ts';
import { classifyAuditQuestion } from '../bot/group-qa.ts';
import {
  getOrBuildStoreProfilingDataset,
  hasStoreProfilingLegs,
  loadAuditBotStore,
} from '../bot/store.ts';
import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import { callAuditTool } from './audit-tools.ts';
import { asPlayerId, asScore0To100, deriveAuditWindowSec, toCanonicalStem } from './branded.ts';
import type { ClvRow } from './clv.ts';
import type { PpmLeg } from './ppm.ts';
import { runProfileCli, runSlicesCli } from './profiling-cli.ts';
import {
  baseStemOf,
  canonicalMarketOf,
  canonicalPeriodOf,
  canonicalSportOf,
  classifyPeriodGroup,
  decodeCachedProfileLegsEnvelope,
  encodeCachedProfileLegsEnvelope,
  extractCustomerProfilesHarvest,
  f402BundleToProfileLegs,
  gsLiveTicketsToProfileLegs,
  legsCachePath,
  ppmLegsToProfileLegs,
  readCachedProfileLegs,
  writeCachedProfileLegs,
} from './profiling-data.ts';
import {
  buildCrossDomainPlayerProfile,
  buildProfilingDataset,
  buildProfilingReport,
  loadProfilingDataset,
} from './profiling-engine.ts';
import { writeProfilingOutputs } from './profiling-output.ts';
import {
  aggregateSliceDimensions,
  aggregateSlices,
  customerClvMaps,
  SLICE_DIMENSIONS,
} from './slice-analytics.ts';
import type { NormalizedLeg, NormalizedTicket } from './types.ts';

function makeGsLeg(overrides: Partial<NormalizedLeg> = {}): NormalizedLeg {
  return {
    betId: 'B1',
    eventId: 'E100',
    sportGroup: 'BASKETBALL',
    sportName: 'Basketball',
    leagueName: 'NBA',
    sportId: '2',
    displaySportId: '2',
    leagueId: '10',
    marketId: '101',
    marketKind: 'spread',
    marketName: 'Point Spread',
    marketTypeCategory: 'spread',
    marketBehavior: 'spread',
    marketIsTotal: false,
    marketIsSpread: true,
    marketIsMoneyLine: false,
    marketIsThreeWay: false,
    marketIsPlayerProp: false,
    marketHasFigure: true,
    period: 'Q1',
    periodGroup: 'PERIOD',
    odds: 2.0,
    openingOdds: 1.9,
    line: -2.5,
    isWin: '1',
    result: 200,
    free: false,
    reversed: false,
    reversedCreditAmount: 0,
    reversedCreditTime: null,
    manualLogExists: false,
    state: '2',
    logTime: 1_700_000_000,
    eventStartTime: 1_700_000_100,
    calcTime: 1_700_003_600,
    resultTime: 1_700_003_590,
    team1: 'Lakers',
    team2: 'Celtics',
    eventResult: '30-24',
    selectionKey: 'home',
    descriptor: 'Lakers -2.5',
    wagerLimit: 500,
    isAltLine: false,
    feedSource: 'omega',
    ipAddress: '198.51.100.10',
    userGroupId: 'G1',
    isSuspectedBot: false,
    live: true,
    delay: 5,
    accept: '2',
    acceptTimeIso: '2026-12-20T01:00:07.000Z',
    acceptLatencySeconds: 7.2,
    gradeTime: '2026-12-20T02:00:00.000Z',
    gradeLatencySeconds: 10,
    regradeGapSeconds: null,
    supplementalConfirmationState: 'ACCEPTED',
    supplementalWindowEndMs: null,
    supplementalMarginSeconds: null,
    hasCorrelatedLegGroup: false,
    correlatedLegPairs: 0,
    isMarketSet: false,
    freeBetId: '',
    freeBetName: '',
    timeUntilScore: null,
    finalUncorrelatedOdds: 0,
    adminUser: '',
    ...overrides,
  };
}

function makeGsTicket(overrides: Partial<NormalizedTicket> = {}): NormalizedTicket {
  const legs = overrides.legs ?? [makeGsLeg()];
  return {
    ticketId: 'T1',
    playerId: 'SHARP77_0',
    userId: 'U1',
    agent: 'AGT99',
    profile: 'PLAYER_SHARP77',
    profiles: ['PLAYER_SHARP77'],
    currency: 'USD',
    ticketNumber: '1001',
    legs,
    legCount: legs.length,
    bet: 200,
    toWin: 200,
    finalOdds: 2.0,
    groupResult: 200,
    oddsProduct: 2.0,
    expectedToWin: 200,
    payoutDelta: 0,
    payoutRelDelta: 0,
    oddsProductRelDelta: 0,
    state: '2',
    type: legs.length > 1 ? '1' : '0',
    isFree: false,
    hasReversal: false,
    rrSizeMap: '',
    hasIfBet: false,
    hasTeaser: false,
    hasOpenParlay: false,
    logTime: 1_700_000_000,
    eventStartTime: 1_700_000_100,
    calcTime: 1_700_003_600,
    ipAddresses: ['198.51.100.10'],
    userGroupIds: ['G1'],
    isSuspectedBot: false,
    offeredLimit: 500,
    isMaxLimit: false,
    isToWinSized: false,
    hasAltLine: false,
    configuredDelay: 5,
    maxAcceptLatencySeconds: 7.2,
    hasSupplementalTrigger: false,
    supplementalState: 'ACCEPTED',
    feedSources: ['omega'],
    hasCorrelatedSgp: false,
    hasMarketSet: false,
    premiumAwarded: 0,
    freeBetCampaign: '',
    fieldInconsistencies: [],
    settlement: 'win',
    ...overrides,
  };
}

function makePpmLeg(overrides: Partial<PpmLeg> = {}): PpmLeg {
  return {
    id: 'PPM1',
    betGroup: 'PG1',
    ticket: 'PT1',
    partner: '118',
    playerId: 'SHARP77_1',
    agent: 'AGT99',
    profile: 'DEFAULT_PPM',
    eventId: 'E200',
    sport: 'Basketball',
    league: 'NBA',
    eventDetails: 'Knicks vs Heat',
    type: 'Straight',
    market: '1st Quarter Total Points',
    marketId: '202',
    period: '1st Quarter',
    side: 'Over',
    figure: '55.5',
    risk: 100,
    toWin: 110,
    result: 110,
    ev: 8.5,
    decimalOdds: 2.1,
    uncorrelatedOdds: 1.95,
    betTime: 1_700_000_000,
    gradeTime: 1_700_007_200,
    state: 'win',
    acceptType: 'Accept if increase',
    delay: 2,
    ...overrides,
  };
}

describe('canonical profiling data, 19-dim slices, and cross-domain integration', () => {
  test('normalizes handle stems, sports, periods, markets, parlay pro-rata stakes, and F402 open-only legs', () => {
    expect(baseStemOf('winn58_0')).toBe('WINN58');
    expect(asPlayerId(' winn58_0 ')).toBe(asPlayerId('WINN58_0'));
    expect(toCanonicalStem('winn58_0')).toBe(toCanonicalStem('WINN58'));
    expect(asScore0To100(140)).toBe(asScore0To100(100));
    expect(asScore0To100(-5)).toBe(asScore0To100(0));
    const win = deriveAuditWindowSec({
      analysisFrom: '2026-12-06T02:00:00.000Z',
      analysisTo: '2026-12-22T01:15:00.000Z',
    });
    expect(win.from).toBe(
      Math.floor(Date.parse('2026-12-06T02:00:00.000Z') / 1000) as typeof win.from,
    );
    expect(win.to).toBe(Math.floor(Date.parse('2026-12-22T01:15:00.000Z') / 1000) as typeof win.to);
    expect(baseStemOf('EMM102_12')).toBe('EMM102');
    // Numeric `_<digits>` suffixes only by design; alphabetic suffixes remain distinct handles
    // (verified across 4,073 gsLive/gsBuilder and 4,767 cross-domain production handles: 0 alpha suffixes).
    expect(baseStemOf('NO_DIGITS_HERE')).toBe('NO_DIGITS_HERE');

    expect(canonicalSportOf('Top Soccer')).toBe('SOCCER');
    expect(canonicalSportOf('Ice Hockey')).toBe('HOCKEY');

    expect(canonicalPeriodOf('M')).toBe('FULL_GAME');
    expect(canonicalPeriodOf('Match (Regular Time)')).toBe('FULL_GAME');
    expect(canonicalPeriodOf('H1')).toBe('1H');
    expect(canonicalPeriodOf('1st Quarter')).toBe('Q1');
    expect(canonicalPeriodOf('S3')).toBe('PERIOD_3');

    expect(canonicalMarketOf('spread')).toBe('SPREAD');
    expect(canonicalMarketOf('total')).toBe('TOTAL');
    expect(canonicalMarketOf('player_prop')).toBe('PLAYER_PROP');

    // 3-leg parlay pro-rata reconciliation
    const parlay = makeGsTicket({
      ticketId: 'T_PARLAY',
      bet: 300,
      groupResult: -300,
      settlement: 'loss',
      legs: [
        makeGsLeg({ betId: 'P1', isWin: '1', period: 'Q1' }),
        makeGsLeg({ betId: 'P2', isWin: '0', period: '1st Half' }),
        makeGsLeg({ betId: 'P3', isWin: '1', period: 'M', periodGroup: 'GAME' }),
      ],
    });
    const gsLegs = gsLiveTicketsToProfileLegs([parlay]);
    expect(gsLegs).toHaveLength(3);
    const totalRisk = gsLegs.reduce((s, l) => s + l.riskUsd, 0);
    const totalNet = gsLegs.reduce((s, l) => s + l.netUsd, 0);
    expect(totalRisk).toBe(300);
    expect(totalNet).toBe(-300);
    expect(gsLegs.map((l) => l.canonicalPeriod)).toEqual(['Q1', '1H', 'FULL_GAME']);

    // Fantasy402 open-only non-fabrication
    const f402Legs = f402BundleToProfileLegs({
      liveWagers: {
        wagers: [
          {
            wagerNumber: 'W900',
            customerId: 'SHARP77',
            agentId: 'AGT99',
            writer: 'GSLIVE',
            wagerType: 'SP',
            amountWagered: 50_000, // $500.00 in cents across 2 legs
            insertedAt: '2026-12-22 18:00:00',
            legs: [
              {
                gameNumber: 'G1',
                sport: 'Basketball',
                period: '1st Quarter',
                pick: 'Lakers -2.5 -110',
              },
              {
                gameNumber: 'G2',
                sport: 'Top Soccer',
                period: '1st Half',
                pick: 'Arsenal -0.5 +120',
              },
            ],
          },
        ],
      },
    });
    expect(f402Legs).toHaveLength(2);
    expect(f402Legs[0]?.outcome).toBe('pending');
    expect(f402Legs[0]?.netUsd).toBe(0);
    expect(f402Legs[0]?.riskBasis).toBe('open_alloc');
    expect(f402Legs[0]?.riskUsd).toBe(250);
    expect(f402Legs[1]?.sport).toBe('SOCCER');
    expect(f402Legs[1]?.canonicalPeriod).toBe('1H');

    // Harvest profile 0-placeholder handling
    const harvest = extractCustomerProfilesHarvest({
      generatedAt: '2026-12-22T20:00:00Z',
      profiles: [
        { customerId: 'SHARP77_0', clvBps: 0, delaySeconds: 0, sharpScore: 81 },
        { customerId: 'SHARP77_1', clvBps: 165.4, delaySeconds: 12, sharpScore: 92 },
      ],
    });
    expect(harvest.rows).toHaveLength(2);
    expect(harvest.rows[0]?.measuredClvBps).toBeNull();
    expect(harvest.rows[0]?.measuredDelaySec).toBeNull();
    expect(harvest.rows[1]?.measuredClvBps).toBe(165.4);
    expect(harvest.rows[1]?.measuredDelaySec).toBe(12);
  });

  test('strictly separates gsLive slippage, PPM model EV, closing CLV, and R2 customer CLV across slices & sibling profiles', () => {
    expect(SLICE_DIMENSIONS).toHaveLength(19);

    const gsTickets = [
      makeGsTicket({
        ticketId: 'T1',
        playerId: 'SHARP77_0',
        bet: 200,
        groupResult: 200,
        legs: [
          makeGsLeg({
            betId: 'B1',
            period: 'Q1',
            openingOdds: 1.9,
            odds: 2.0,
            delay: 5,
            acceptLatencySeconds: 2.1, // <delay bypass (-2.9s)
          }),
        ],
      }),
      makeGsTicket({
        ticketId: 'T2',
        playerId: 'SHARP77_0',
        bet: 100,
        groupResult: -100,
        settlement: 'loss',
        legs: [
          makeGsLeg({
            betId: 'B2',
            period: 'Q1',
            isWin: '0',
            openingOdds: 2.0,
            odds: 2.0,
            delay: 5,
            acceptLatencySeconds: 27.5, // >20s stall (+22.5s)
          }),
        ],
      }),
    ];
    const ppmLegs = [
      makePpmLeg({
        id: 'PPM1',
        playerId: 'SHARP77_1',
        period: '1st Quarter',
        risk: 100,
        result: 110,
        ev: 8.5,
      }),
    ];
    const clvRows: ClvRow[] = [
      {
        betId: 'B1',
        ticketId: 'T1',
        playerId: 'SHARP77_0',
        eventId: 'E100',
        marketId: '101',
        period: 'Q1',
        selection: 'home',
        offeredOdds: 2.0,
        closingOdds: 1.85,
        fairProb: 0.52,
        fairProbSource: 'closing_no_vig',
        clv: 0.04, // +400 bps true closing-line CLV on B1 only
        expectedValue: 8,
        snapshotSource: 'test_snapshot',
      },
    ];

    const dataset = buildProfilingDataset({
      gsTickets,
      ppmLegs: ppmLegsToProfileLegs(ppmLegs).length >= 0 ? ppmLegs : [],
      fantasyBundle: {
        version: 1,
        sourceUrl: 'https://test.local/fantasy402',
        fetchedAt: '2026-12-22T20:00:00Z',
        liveWagers: {
          wagers: [
            {
              wagerNumber: 'W901',
              customerId: 'SHARP77',
              agentId: 'AGT99',
              writer: 'GSLIVE',
              wagerType: 'SP',
              amountWagered: 30_000,
              insertedAt: '2026-12-22 18:05:00',
              legs: [
                {
                  gameNumber: 'G9',
                  sport: 'Basketball',
                  period: '1st Quarter',
                  pick: 'Celtics -3 -110',
                },
              ],
            },
          ],
        },
        liveBets: null,
        kpis: null,
      },
      clvRows,
      customerPatternRows: [
        { customerId: 'SHARP77_0', clvBps: 142.5, betCount: 88, sharpAxisScore: 79 },
      ],
    });

    const sliceRes = aggregateSlices(
      dataset.legs,
      dataset.pipelineClvByBetId,
      dataset.customerClv,
      {
        dimension: 'sport_period',
        minCount: 1,
      },
    );
    expect(sliceRes.rows).toHaveLength(1);
    const q1 = sliceRes.rows[0]!;
    expect(q1.sliceKey).toBe('BASKETBALL|Q1');
    expect(q1.legs).toBe(4); // 2 gsLive + 1 PPM + 1 F402 open
    expect(q1.settledLegs).toBe(3);
    expect(q1.openLegs).toBe(1);
    expect(q1.settledRiskUsd).toBe(400);
    expect(q1.openRiskUsd).toBe(300);
    expect(q1.playerNetUsd).toBe(210); // +200 - 100 + 110 (+ 0 for F402 open)
    expect(q1.slippageLegs).toBe(2);
    expect(q1.slippageAvgBps).not.toBeNull();
    expect(q1.evLegs).toBe(1);
    expect(q1.evEdgeBps).toBe(850); // $8.50 / $100 = +850 bps
    expect(q1.clvLegs).toBe(1);
    expect(q1.clvBpsAvg).toBe(400); // true pipeline CLV kept separate from slippage & customer CLV
    expect(q1.customerClvBpsAvg).toBe(142.5);
    expect(q1.delayBypassCount).toBe(1);
    expect(q1.overrun20sCount).toBe(1);

    // Sibling-consolidated vs exact profile
    const merged = buildCrossDomainPlayerProfile(dataset, 'SHARP77_0', { includeSiblings: true });
    expect(merged.found).toBe(true);
    expect(merged.canonicalKey).toBe('SHARP77');
    expect(merged.identityIds).toEqual(['SHARP77', 'SHARP77_0', 'SHARP77_1']);
    expect(merged.profile?.domainCount).toBe(3);
    expect(merged.profile?.legs).toBe(4);
    expect(merged.measuredClv.customerPatternsClvBps).toBe(142.5);

    const exact = buildCrossDomainPlayerProfile(dataset, 'SHARP77_0', { includeSiblings: false });
    expect(exact.found).toBe(true);
    expect(exact.profile?.domainCount).toBe(1);
    expect(exact.profile?.legs).toBe(2);
  });

  test('wires store hydration, MCP tools, Telegram /slices & /profile, group Q&A, and Mini App APIs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'profiling-suite-'));
    try {
      const dataset = buildProfilingDataset({
        gsTickets: [
          makeGsTicket({
            ticketId: 'T10',
            playerId: 'SHARP77_0',
            bet: 250,
            groupResult: 250,
            legs: [makeGsLeg({ betId: 'B10', period: 'Q1', openingOdds: 1.92, odds: 2.02 })],
          }),
        ],
        ppmLegs: [
          makePpmLeg({
            id: 'PPM10',
            playerId: 'SHARP77_1',
            period: '1st Quarter',
            risk: 100,
            result: 110,
            ev: 9.0,
          }),
        ],
        fantasyBundle: {
          version: 1,
          sourceUrl: 'https://test.local/fantasy402',
          fetchedAt: '2026-12-22T20:00:00Z',
          liveWagers: {
            wagers: [
              {
                wagerNumber: 'W910',
                customerId: 'SHARP77',
                agentId: 'AGT99',
                writer: 'GSLIVE',
                wagerType: 'SP',
                amountWagered: 20_000,
                insertedAt: '2026-12-22 18:10:00',
                legs: [
                  {
                    gameNumber: 'G10',
                    sport: 'Basketball',
                    period: '1st Quarter',
                    pick: 'Heat +4 -110',
                  },
                ],
              },
            ],
          },
          liveBets: null,
          kpis: null,
        },
        customerPatternRows: [{ customerId: 'SHARP77_0', clvBps: 155, betCount: 64 }],
      });
      const report = buildProfilingReport(dataset);
      await writeProfilingOutputs(dir, report);
      await writeFile(
        join(dir, 'customer_audit.csv'),
        [
          'customerId,agent,masterAgent,tier,auditScore,rules,reasons,inCustomerPatterns,cpClvBps,cpBetCount,cpSharpAxis,cpStyles,f402OpenRisk,f402AlertWagers,f402BlockedWagers',
          'SHARP77_0,AGT99,M99,high,82,closing_line_sharp,Measured closing-line sharp,true,155,64,80,live_q1,200,1,0',
        ].join('\n') + '\n',
        'utf8',
      );

      const store = await loadAuditBotStore(dir);
      expect(store.profileLegs).toBeUndefined();
      expect(hasStoreProfilingLegs(store)).toBe(true);
      const hydrated = getOrBuildStoreProfilingDataset(store);
      expect(store.profileLegs?.length).toBeGreaterThan(0);
      expect(hydrated).not.toBeNull();
      expect(hydrated?.customerClv.byId.get('SHARP77_0')).toBe(155);

      // MCP tools
      const sliceTool = (await callAuditTool(
        'slice_analytics',
        { dimension: 'sport_period', minCount: 1, sortBy: 'netUsd' },
        { store },
      )) as { source: string; rows: Array<{ sliceKey: string; customerClvBpsAvg: number | null }> };
      expect(sliceTool.source).toBe('live_profile_legs');
      expect(sliceTool.rows[0]?.sliceKey).toBe('BASKETBALL|Q1');
      expect(sliceTool.rows[0]?.customerClvBpsAvg).toBe(155);

      const profileTool = (await callAuditTool(
        'player_profile',
        { playerId: 'SHARP77_0', includeSiblings: true },
        { store },
      )) as { found: boolean; crossDomainProfile: { canonicalKey: string; identityIds: string[] } };
      expect(profileTool.found).toBe(true);
      expect(profileTool.crossDomainProfile.canonicalKey).toBe('SHARP77');
      expect(profileTool.crossDomainProfile.identityIds).toEqual([
        'SHARP77',
        'SHARP77_0',
        'SHARP77_1',
      ]);

      const tgTool = (await callAuditTool(
        'telegram_command',
        { command: '/profile SHARP77_0' },
        { store, routeBot: routeBotMessage },
      )) as { plainText: string };
      expect(tgTool.plainText).toContain('SHARP77');

      // Bot handlers & callbacks
      const botSlices = routeBotMessage('/slices basketball Q1', store);
      expect(botSlices.text).toContain('BASKETBALL');
      const botProf = routeBotMessage('/profile SHARP77_0', store);
      expect(botProf.text).toContain('SHARP77');
      const exactCb = routeBotCallback('profile_exact:SHARP77_0', store);
      expect(exactCb.text).toContain('SHARP77_0');

      // Group Q&A intent routing
      expect(
        classifyAuditQuestion('show basketball Q1 period slices by slippage', store).command,
      ).toBe('slices');
      expect(classifyAuditQuestion('canonical sibling profile for SHARP77', store)).toEqual({
        command: 'profile',
        arg: 'SHARP77',
        domainHint: undefined,
      });

      // Mini App HTTP endpoints & HTML
      const fetchApp = createMiniAppFetchHandler({
        getStore: () => store,
        getWatchlist: () => [],
        addWatch: (id) => Promise.resolve([id]),
        removeWatch: () => Promise.resolve([]),
        runAuditAndReload: () => Promise.resolve(),
        apiKey: '',
        allowUnauthenticated: true,
      });

      const appHtmlRes = await fetchApp(new Request('http://127.0.0.1:8787/'));
      expect(appHtmlRes.status).toBe(200);
      const appHtml = await appHtmlRes.text();
      expect(appHtml).toMatch(/grid-template-columns:\s*repeat\(6,\s*1fr\)/);
      expect(appHtml).toContain('data-src="canonical"');
      expect(appHtml).toContain('id="slice-dim"');

      const apiSlices = await fetchApp(
        new Request('http://127.0.0.1:8787/api/slices?dimension=sport_period&minCount=1'),
      );
      expect(apiSlices.status).toBe(200);
      const slicesJson = (await apiSlices.json()) as {
        totalMatched: number;
        rows: Array<{ sliceKey: string }>;
      };
      expect(slicesJson.totalMatched).toBe(1);
      expect(slicesJson.rows[0]?.sliceKey).toBe('BASKETBALL|Q1');

      const apiProfList = await fetchApp(
        new Request('http://127.0.0.1:8787/api/profiling?mode=multi'),
      );
      expect(apiProfList.status).toBe(200);
      const profListJson = (await apiProfList.json()) as {
        totalMatched: number;
        rows: Array<{ canonicalKey: string }>;
      };
      expect(profListJson.totalMatched).toBe(1);
      expect(profListJson.rows[0]?.canonicalKey).toBe('SHARP77');

      const apiSingleProf = await fetchApp(
        new Request('http://127.0.0.1:8787/api/profile/SHARP77_0?siblings=false'),
      );
      expect(apiSingleProf.status).toBe(200);
      const singleProfJson = (await apiSingleProf.json()) as {
        includeSiblings: boolean;
        crossDomainProfile: { profile: { legs: number } };
      };
      expect(singleProfJson.includeSiblings).toBe(false);
      expect(singleProfJson.crossDomainProfile.profile.legs).toBe(1);

      const apiPlayer = await fetchApp(new Request('http://127.0.0.1:8787/api/player/SHARP77'));
      expect(apiPlayer.status).toBe(200);
      const playerJson = (await apiPlayer.json()) as {
        canonicalProfile: { canonicalKey: string } | null;
        crossDomainProfile: { found: boolean; identityIds: string[] } | null;
      };
      expect(playerJson.canonicalProfile?.canonicalKey).toBe('SHARP77');
      expect(playerJson.crossDomainProfile?.found).toBe(true);
      expect(playerJson.crossDomainProfile?.identityIds).toHaveLength(3);

      // Direct CLI subcommands (`slices` & `profile`) - capture JSON stdout so test output stays quiet.
      const cliStdout: string[] = [];
      const originalLog = console.log;
      console.log = (...args: unknown[]) => {
        cliStdout.push(args.map((arg) => String(arg)).join(' '));
      };
      try {
        expect(
          await runSlicesCli(['sport_period', '--out-dir', dir, '--min-count', '1', '--json']),
        ).toBe(0);
        expect(await runProfileCli(['SHARP77_0', '--out-dir', dir, '--json'])).toBe(0);
        expect(await runProfileCli(['--mode', 'multi', '--out-dir', dir, '--json'])).toBe(0);
      } finally {
        console.log = originalLog;
      }
      const profileJson = cliStdout.find((line) => line.includes('"totalMatched"'));
      expect(profileJson).toBeDefined();
      const parsedProfileList = JSON.parse(profileJson ?? '{}') as {
        rows: Array<{ playerNetUsd: unknown; pipelineClvBpsAvg: unknown }>;
      };
      expect(parsedProfileList.rows.length).toBeGreaterThan(0);
      expect(typeof parsedProfileList.rows[0]?.playerNetUsd).toBe('number');
      expect(parsedProfileList.rows[0]?.pipelineClvBpsAvg).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('customerClvMaps null handling', () => {
  test('treats null/empty clvBps as unmeasured instead of zero', () => {
    const maps = customerClvMaps([
      { customerId: 'A_1', clvBps: null },
      { customerId: 'B_1', clvBps: '' },
      { customerId: 'C_1', clvBps: '150' },
      { customerId: 'D_1', clvBps: 0 },
    ]);
    expect([...maps.byId.keys()].sort()).toEqual(['C_1', 'D_1']);
    expect(maps.byId.get('C_1')).toBe(150);
    expect(maps.byId.get('D_1')).toBe(0);
  });
});

describe('loadProfilingDataset live network guards', () => {
  test('skips harvestFetcher when refreshHarvest is false or AUDIT_TOOLS_LIVE_NETWORK is off', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'profiling-offline-'));
    try {
      let fetchCalls = 0;
      const harvestFetcher = () => {
        fetchCalls += 1;
        return Promise.resolve({ data: { rows: [] } });
      };
      const paths = {
        dataDir: join(dir, 'gslive'),
        ppmDir: join(dir, 'ppm'),
        fantasy402Dir: join(dir, 'f402'),
        outDir: join(dir, 'out'),
      };
      await mkdir(paths.dataDir, { recursive: true });
      await writeFile(
        join(paths.dataDir, 'gslive-audit-bundle-empty.json'),
        JSON.stringify({ bets: [], events: [] }),
      );

      const skippedExplicit = await loadProfilingDataset({
        paths,
        env: {},
        refreshHarvest: false,
        harvestFetcher,
      });
      expect(fetchCalls).toBe(0);
      expect(skippedExplicit.harvestRows).toEqual([]);

      const skippedByEnv = await loadProfilingDataset({
        paths,
        env: { AUDIT_TOOLS_LIVE_NETWORK: 'off' },
        refreshHarvest: true,
        harvestFetcher,
      });
      expect(fetchCalls).toBe(0);
      expect(skippedByEnv.warnings.some((w) => w.includes('AUDIT_TOOLS_LIVE_NETWORK'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('profiling_legs v2 columnar codec round-trips losslessly and decodes legacy v1 envelopes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'profiling-legs-v2-'));
    try {
      const sampleLegs = gsLiveTicketsToProfileLegs([
        makeGsTicket({
          ticketId: 'T-V2-1',
          playerId: 'P1',
          bet: 150,
          groupResult: 135,
          legs: [makeGsLeg({ betId: 'B-V2-1', period: 'Q1', openingOdds: 1.9, odds: 2.0 })],
        }),
      ]);
      const envelope = {
        version: 1 as const,
        fingerprint: 'fp-v2',
        builtAt: '2026-12-27T12:00:00.000Z',
        legs: sampleLegs,
        pipelineClvEntries: [['B-V2-1', 50]] as [string, number][],
        pipelineClvLegs: [],
      };

      const encoded = encodeCachedProfileLegsEnvelope(envelope);
      expect(encoded.version).toBe(2);
      expect(encoded.format).toBe('columnar');
      expect(encoded.count).toBe(sampleLegs.length);
      expect(decodeCachedProfileLegsEnvelope(encoded)).toEqual(envelope);
      expect(decodeCachedProfileLegsEnvelope(envelope)).toEqual(envelope);
      expect(decodeCachedProfileLegsEnvelope({ version: 99 })).toBeNull();

      await writeCachedProfileLegs(dir, envelope);
      const rawDisk = (await Bun.file(legsCachePath(dir)).json()) as {
        version: number;
        format: string;
      };
      expect(rawDisk.version).toBe(2);
      expect(rawDisk.format).toBe('columnar');
      expect(await readCachedProfileLegs(dir, 'fp-v2')).toEqual(sampleLegs);
      expect(await readCachedProfileLegs(dir, 'wrong-fp')).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('aggregateSliceDimensions matches aggregateSlices across dimensions, topPlayers ties, and stem CLV dedup', () => {
    const gsTickets = [
      makeGsTicket({
        ticketId: 'TD1',
        playerId: 'ALPHA_1',
        bet: 100,
        groupResult: 50,
        legs: [
          makeGsLeg({
            betId: 'BD1',
            period: 'Q1',
            openingOdds: 1.9,
            odds: 2.0,
            delay: 5,
            acceptLatencySeconds: 6,
          }),
        ],
      }),
      makeGsTicket({
        ticketId: 'TD2',
        playerId: 'ALPHA_2',
        bet: 100,
        groupResult: 50,
        legs: [
          makeGsLeg({
            betId: 'BD2',
            period: 'Q1',
            openingOdds: 2.0,
            odds: 1.95,
            delay: 5,
            acceptLatencySeconds: 12,
          }),
        ],
      }),
      makeGsTicket({
        ticketId: 'TD3',
        playerId: 'BETA_1',
        bet: 100,
        groupResult: 50,
        legs: [
          makeGsLeg({
            betId: 'BD3',
            period: 'Q2',
            openingOdds: 2.0,
            odds: 2.1,
            delay: 5,
            acceptLatencySeconds: 28,
          }),
        ],
      }),
      makeGsTicket({
        ticketId: 'TD4',
        playerId: 'GAMMA_1',
        bet: 100,
        groupResult: 20,
        legs: [
          makeGsLeg({
            betId: 'BD4',
            period: 'Q1',
            openingOdds: 1.8,
            odds: 1.9,
            delay: 5,
            acceptLatencySeconds: 4,
          }),
        ],
      }),
      makeGsTicket({
        ticketId: 'TD5',
        playerId: 'DELTA_1',
        bet: 100,
        groupResult: 100,
        legs: [
          makeGsLeg({
            betId: 'BD5',
            period: 'Q1',
            openingOdds: 2.0,
            odds: 2.05,
            delay: 5,
            acceptLatencySeconds: 7,
          }),
        ],
      }),
    ];
    const legs = gsLiveTicketsToProfileLegs(gsTickets);
    const pipelineClv = new Map<string, number>([
      ['BD1', 40],
      ['BD2', -20],
      ['BD3', 15],
    ]);
    // Both ALPHA_1 and ALPHA_2 share stem ALPHA -> must dedup once per slice!
    const custClv = customerClvMaps([
      { customerId: 'ALPHA_9', clvBps: 120 },
      { customerId: 'BETA_1', clvBps: -30 },
    ]);
    const dims = ['sport', 'period', 'sport_period', 'player', 'subSport_market_period'] as const;

    const multi = aggregateSliceDimensions(legs, pipelineClv, custClv, dims, {
      sortBy: 'legs',
      sortOrder: 'desc',
      minCount: 1,
      limit: 50,
    });

    for (const dim of dims) {
      const single = aggregateSlices(legs, pipelineClv, custClv, {
        dimension: dim,
        sortBy: 'legs',
        sortOrder: 'desc',
        minCount: 1,
        limit: 50,
      });
      expect(multi.get(dim)).toEqual(single);
    }
  });

  test('normalizes periods/futures/matchups, preserves sportId/leagueId, aligns f402_* casing, and domain-scopes slice marketId', () => {
    expect(canonicalPeriodOf('1st Period')).toBe('PERIOD_1');
    expect(canonicalPeriodOf('2nd Set')).toBe('PERIOD_2');
    expect(canonicalPeriodOf('3rd Inning')).toBe('PERIOD_3');
    expect(canonicalPeriodOf('Regulation Time')).toBe('FULL_GAME');
    expect(canonicalPeriodOf('Extra Time')).toBe('OT');
    expect(canonicalPeriodOf('AFC')).toBe('FUTURES');
    expect(classifyPeriodGroup('Championship')).toBe('FUTURES');
    expect(canonicalPeriodOf('Player A vs Player B')).toBe('UNKNOWN');
    expect(classifyPeriodGroup('Player A vs Player B')).toBe('UNKNOWN');
    expect(canonicalSportOf('FIFA World Cup 2026')).toBe('SOCCER');
    expect(canonicalSportOf('IIHF World Championship')).toBe('HOCKEY');
    expect(canonicalSportOf('Super Bowl LX')).toBe('FOOTBALL');

    const gsLegs = gsLiveTicketsToProfileLegs([
      makeGsTicket({
        ticketId: 'T-ID-1',
        legs: [makeGsLeg({ betId: 'BL-ID-1', sportId: '2', leagueId: '10', marketId: '5' })],
      }),
    ]);
    expect(gsLegs[0]?.sportId).toBe('2');
    expect(gsLegs[0]?.leagueId).toBe('10');

    const ppmMapped = ppmLegsToProfileLegs([
      makePpmLeg({ id: 'PM-ID-1', sportId: '5', leagueId: '2201', marketId: '5', period: 'AFC' }),
    ]);
    expect(ppmMapped[0]?.sportId).toBe('5');
    expect(ppmMapped[0]?.leagueId).toBe('2201');
    expect(ppmMapped[0]?.canonicalPeriod).toBe('FUTURES');
    expect(ppmMapped[0]?.periodGroup).toBe('FUTURES');

    const f402Legs = f402BundleToProfileLegs({
      liveWagers: {
        wagers: [
          {
            wagerNumber: 'WF-1',
            customerId: 'CUST1',
            agentId: 'AG1',
            writer: 'internet',
            wagerType: 'S',
            amountWagered: 5000,
            insertedAt: '2026-12-27 12:00:00',
            legs: [
              { gameNumber: 'G1', sport: 'Basketball', period: '1st Half', pick: 'Home -2 -110' },
            ],
          },
        ],
      },
    });
    expect(f402Legs[0]?.marketKind).toBe('f402_s');
    expect(f402Legs[0]?.canonicalMarket).toBe('f402_s');
    expect(f402Legs[0]?.canonicalPeriod).toBe('1H');
    expect(f402Legs[0]?.periodGroup).toBe('HALF');

    const combinedLegs = [...gsLegs, ...ppmMapped, ...f402Legs];
    const sliced = aggregateSlices(combinedLegs, new Map(), customerClvMaps([]), {
      dimension: 'marketId',
      minCount: 1,
    });
    expect(sliced.rows.map((r) => r.sliceKey).sort()).toEqual([
      'fantasy402:S',
      'gsbuilder:5',
      'gslive:5',
    ]);
    const bareFiltered = aggregateSlices(combinedLegs, new Map(), customerClvMaps([]), {
      dimension: 'marketId',
      marketId: '5',
      minCount: 1,
    });
    expect(bareFiltered.rows.map((r) => r.sliceKey).sort()).toEqual(['gsbuilder:5', 'gslive:5']);
    const scopedFiltered = aggregateSlices(combinedLegs, new Map(), customerClvMaps([]), {
      dimension: 'marketId',
      marketId: 'gslive:5',
      minCount: 1,
    });
    expect(scopedFiltered.rows.map((r) => r.sliceKey)).toEqual(['gslive:5']);
  });
});
