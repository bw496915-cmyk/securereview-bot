import { describe, expect, test } from 'bun:test';

import { buildDictionaryAudit, type DictionaryAuditInput } from './dictionary-audit.ts';

function input(): DictionaryAuditInput {
  return {
    generatedAt: '2026-01-01T00:00:00.000Z',
    marketRegistry: {
      rows: [
        {
          marketId: '3',
          description: '2-WAY',
          category: 'Main Lines',
          behavior: '3',
          flags: 'moneyline',
          ruleKey: 'two_way',
          ruleFamily: 'moneyline',
          supported: true,
          requires: 'score',
          notes: '',
          observedLegs: 100,
          coveredLegs: 90,
          coverageRate: 0.9,
          mismatches: 0,
          pushes: 0,
          skipped: 0,
          skipReasons: {},
        },
        {
          marketId: '88',
          description: 'TOTAL PLAYER RECEIVING YDS',
          category: 'Player Props',
          behavior: '74',
          flags: '',
          ruleKey: 'player_prop_total',
          ruleFamily: 'player_prop',
          supported: false,
          requires: 'external_result_feed',
          notes: '',
          observedLegs: 12,
          coveredLegs: 0,
          coverageRate: 0,
          mismatches: 0,
          pushes: 0,
          skipped: 0,
          skipReasons: {},
        },
        {
          marketId: '96',
          description: '3 STRAIGHT SCORES',
          category: 'Game Props',
          behavior: '',
          flags: '',
          ruleKey: 'game_prop',
          ruleFamily: 'game_prop',
          supported: true,
          requires: 'score',
          notes: '',
          observedLegs: 5,
          coveredLegs: 5,
          coverageRate: 1,
          mismatches: 0,
          pushes: 0,
          skipped: 0,
          skipReasons: {},
        },
      ],
      summary: {
        totalTemplates: 3,
        observedMarkets: 3,
        supportedObservedMarkets: 2,
        unsupportedObservedMarkets: 1,
        observedLegs: 117,
        coveredLegs: 95,
        mismatches: 0,
        coverageRate: 95 / 117,
        byRuleFamily: {},
        observedUnsupportedMarketIds: ['88'],
      },
    },
    ppmReport: {
      markets: [
        {
          sport: 'TOP SOCCER',
          league: 'England Premier League',
          marketId: '3',
          marketKind: 'moneyline',
          market: '2 WAY',
          legs: 50,
        },
        {
          sport: 'FOOTBALL',
          league: 'NFL',
          marketId: '88',
          marketKind: 'player_prop',
          market: 'TOTAL PLAYER RECEIVING YDS',
          legs: 20,
        },
        {
          sport: 'FOOTBALL',
          league: 'NFL',
          marketId: '96',
          marketKind: 'game_prop',
          market: 'EITHER TEAM TO SCORE 3 UNANSWERED TIMES',
          legs: 8,
        },
      ],
      events: [],
    } as unknown as DictionaryAuditInput['ppmReport'],
    playerScores: [
      {
        topSport: 'TOP SOCCER',
        topLeague: 'ENGLAND PREMIER LEAGUE',
        topMarketId: '3',
        topMarket: '2 WAY',
      },
      {
        topSport: 'FOOTBALL',
        topLeague: 'NFL',
        topMarketId: '88',
        topMarket: 'TOTAL PLAYER RECEIVING YDS',
      },
    ] as unknown as DictionaryAuditInput['playerScores'],
    marketScores: [
      { sport: 'NFL' },
      { sport: 'TOP SOCCER' },
    ] as unknown as DictionaryAuditInput['marketScores'],
    winnerBreakdownReport: {
      rows: [
        { domain: 'gslive', channel: 'in_play', marketId: '3' },
        { domain: 'gsbuilder', channel: 'stat_edge', marketId: '88' },
      ],
    } as unknown as DictionaryAuditInput['winnerBreakdownReport'],
    fantasy402Report: {
      wagers: [
        {
          wagerType: 'M',
          sport: 'Basketball/Football',
          writer: 'gslive',
          summary: 'M.Football #225 UTSA +280 - For Game',
        },
        {
          wagerType: 'S',
          sport: 'Football',
          writer: 'internet',
          summary: 'S.Football #225 UTSA +9.5 - For Game',
        },
      ],
    } as unknown as DictionaryAuditInput['fantasy402Report'],
    profilingReport: {
      dataset: {
        legs: [
          {
            domain: 'gslive',
            sport: 'FOOTBALL',
            subSport: 'NFL',
            marketId: '3',
            marketKind: 'moneyline',
            canonicalMarket: 'MONEYLINE',
            period: 'Game',
            canonicalPeriod: 'FULL_GAME',
          },
          {
            domain: 'gsbuilder',
            sport: 'SOCCER',
            subSport: 'ENGLAND PREMIER LEAGUE',
            marketId: '3',
            marketKind: 'moneyline',
            canonicalMarket: 'MONEYLINE',
            period: 'Game',
            canonicalPeriod: 'FULL_GAME',
          },
          {
            domain: 'fantasy402',
            sport: 'BASKETBALL',
            subSport: '',
            marketId: 'M',
            marketKind: 'f402_m',
            canonicalMarket: 'F402_M',
            period: '2nd Half',
            canonicalPeriod: 'H2',
          },
          {
            domain: 'gslive',
            sport: 'BASKETBALL',
            subSport: 'NFL',
            marketId: '1',
            marketKind: 'moneyline',
            canonicalMarket: 'MONEYLINE',
            period: '1st Period',
            canonicalPeriod: '1ST PERIOD',
          },
          {
            domain: 'gsbuilder',
            sport: 'FOOTBALL',
            subSport: 'NFL FUTURES',
            marketId: '100',
            marketKind: 'game_prop',
            canonicalMarket: 'GAME_PROP',
            period: 'AFC',
            canonicalPeriod: 'AFC',
          },
          {
            domain: 'gslive',
            sport: 'FOOTBALL',
            subSport: 'NFL',
            marketId: '101',
            marketKind: 'game_prop',
            canonicalMarket: 'GAME_PROP',
            period: 'Unknown Period',
            canonicalPeriod: 'PERIOD_OTHER',
          },
        ],
      },
    } as unknown as DictionaryAuditInput['profilingReport'],
  };
}

describe('dictionary audit', () => {
  test('classifies global, domain and brand surfaces', () => {
    const audit = buildDictionaryAudit(input());
    expect(audit.generatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(audit.summary.totalRows).toBe(audit.rows.length);
    const keys = audit.rows.map((row) =>
      JSON.stringify([row.kind, row.term, row.canonical, row.domains, row.status]),
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(audit.summary.byScope.global).toBeGreaterThan(0);
    expect(audit.summary.byScope.domain).toBeGreaterThan(0);
    expect(audit.summary.byScope.brand).toBeGreaterThan(0);

    expect(audit.rows.some((row) => row.kind === 'sport' && row.scope === 'global')).toBe(true);
    expect(audit.rows.some((row) => row.kind === 'market' && row.scope === 'global')).toBe(true);
    expect(audit.rows.some((row) => row.kind === 'channel' && row.scope === 'domain')).toBe(true);
    expect(audit.rows.some((row) => row.kind === 'brand' && row.scope === 'brand')).toBe(true);
    expect(audit.rows.some((row) => row.kind === 'domain' && row.term === 'gslive')).toBe(true);
  });

  test('flags noncanonical sport aliases and sport/league mixing in market scores', () => {
    const audit = buildDictionaryAudit(input());
    const topSoccer = audit.rows.find(
      (row) => row.kind === 'sport_alias' && row.term === 'TOP SOCCER',
    );
    expect(topSoccer?.status).toBe('misdefined');
    expect(topSoccer?.canonical).toBe('SOCCER');
    expect(topSoccer?.domains).toContain('gsbuilder');

    const nflInMarketScores = audit.rows.find(
      (row) => row.kind === 'sport_group' && row.term === 'NFL',
    );
    expect(nflInMarketScores?.status).toBe('misdefined');
    expect(nflInMarketScores?.canonical).toBe('FOOTBALL');
    expect(nflInMarketScores?.note).toContain('leg.sportGroup');

    const leagueMismatch = audit.rows.find(
      (row) => row.kind === 'league' && row.term === 'NFL' && row.status === 'conflict',
    );
    expect(leagueMismatch?.canonical).toBe('FOOTBALL');
    expect(leagueMismatch?.variants).toContain('BASKETBALL');
  });

  test('flags market label conflicts, unsupported observed markets and marketId scope issues', () => {
    const audit = buildDictionaryAudit(input());
    const market3 = audit.rows.find((row) => row.kind === 'market' && row.term === '3');
    expect(market3?.status).toBe('canonical');
    expect(market3?.variants).toContain('2 way');
    expect(market3?.variants).toContain('2 WAY');
    expect(market3?.variants).toContain('2-WAY');

    const market88 = audit.rows.find((row) => row.kind === 'market' && row.term === '88');
    expect(market88?.status).toBe('unsupported');

    const market96 = audit.rows.find((row) => row.kind === 'market' && row.term === '96');
    expect(market96?.status).toBe('conflict');
    expect(market96?.variants).toContain('3 STRAIGHT SCORES');
    expect(market96?.variants).toContain('EITHER TEAM TO SCORE 3 UNANSWERED TIMES');

    const scope = audit.rows.find((row) => row.kind === 'market_id_scope');
    expect(scope?.status).toBe('canonical');
    expect(scope?.note).toContain('domain:marketId');
  });

  test('flags F402 composite sports, wagerType scope and pseudo-kind casing', () => {
    const audit = buildDictionaryAudit(input());
    const composite = audit.rows.find(
      (row) => row.kind === 'sport_alias' && row.term === 'Basketball/Football',
    );
    expect(composite?.status).toBe('misdefined');
    expect(composite?.canonical).toBe('BASKETBALL+FOOTBALL');

    const wagerType = audit.rows.find(
      (row) => row.kind === 'wager_type' && row.term === 'F402 wagerType M',
    );
    expect(wagerType?.scope).toBe('domain');
    expect(wagerType?.domains).toEqual(['fantasy402']);
    expect(wagerType?.status).toBe('domain-specific');

    const f402Kind = audit.rows.find((row) => row.kind === 'market_kind' && row.term === 'f402_m');
    expect(f402Kind?.scope).toBe('domain');
    expect(f402Kind?.status).toBe('conflict');
    expect(f402Kind?.note).toContain('Casing mismatch');
  });

  test('classifies channels, periods and missing league mappings', () => {
    const audit = buildDictionaryAudit(input());
    const gsChannel = audit.rows.find(
      (row) => row.kind === 'channel' && row.term === 'gsbuilder:stat_edge',
    );
    expect(gsChannel?.canonical).toBe('Stat Edge');
    expect(gsChannel?.status).toBe('domain-specific');

    const period = audit.rows.find((row) => row.kind === 'period' && row.term === 'FULL_GAME');
    expect(period?.status).toBe('canonical');

    const missingPeriod = audit.rows.find(
      (row) => row.kind === 'period' && row.term === 'PERIOD_OTHER',
    );
    expect(missingPeriod?.status).toBe('missing');

    const hockeyPeriod = audit.rows.find(
      (row) => row.kind === 'period' && row.term === '1ST PERIOD',
    );
    expect(hockeyPeriod?.status).toBe('misdefined');
    expect(hockeyPeriod?.canonical).toBe('PERIOD_1');

    const futuresPeriod = audit.rows.find((row) => row.kind === 'period' && row.term === 'AFC');
    expect(futuresPeriod?.status).toBe('misdefined');
    expect(futuresPeriod?.note).toContain('periodGroup=PERIOD');

    const missingLeague = audit.rows.find(
      (row) =>
        row.kind === 'league' && row.term === 'ENGLAND PREMIER LEAGUE' && row.status === 'missing',
    );
    expect(missingLeague?.note).toContain('no entry in Manager Tools metadata');
  });
  test('uses Manager Tools metadata for league/period resolution and contextual market overrides', () => {
    const base = input();
    const withMetadata = {
      ...base,
      ppmReport: {
        ...base.ppmReport,
        markets: [
          ...((base.ppmReport?.markets ?? []) as unknown[]),
          {
            sport: 'TOP SOCCER',
            league: 'England Premier League',
            marketId: '3',
            marketKind: 'moneyline',
            market: 'Winner',
            legs: 10,
          },
          {
            sport: 'FOOTBALL',
            league: 'NFL',
            marketId: '999',
            marketKind: 'other',
            market: 'PPM ONLY LABEL',
            legs: 1,
          },
        ],
      },
      metadata: {
        eventsMetadata: {
          sports: {
            '3': { n: 'Football' },
            '5': { n: 'Soccer' },
          },
          leagues: {
            '4': { n: 'NFL', s: 3, platformSport: '3' },
            '22': { n: 'England Premier League', s: 5, platformSport: '5' },
          },
        },
        marketTemplatesById: {
          '3': { description: '2-WAY', behavior: 3 },
          '96': { description: '3 STRAIGHT SCORES' },
          '999': { description: 'TEMPLATE LABEL' },
        },
        sportOverrideMarkets: { markets: { '7': { '3': 'Winner' } } },
        leagueMarkets: { markets: { '20159': { '3': 'Match Winner' } } },
        sportPeriods: { periods: { '4': { m: 'Game', s1: '1st Period' } } },
      },
    } as unknown as DictionaryAuditInput;

    const audit = buildDictionaryAudit(withMetadata);

    const league = audit.rows.find(
      (row) => row.kind === 'league' && row.term === 'ENGLAND PREMIER LEAGUE',
    );
    expect(league?.status).toBe('canonical');
    expect(league?.canonical).toBe('SOCCER');
    expect(league?.definedIn).toContain('metadata.eventsMetadata.leagues');

    const market3 = audit.rows.find((row) => row.kind === 'market' && row.term === '3');
    expect(market3?.status).toBe('canonical');
    expect(market3?.variants).toContain('Winner');
    expect(market3?.note).toContain('Context label overrides');

    const market96 = audit.rows.find((row) => row.kind === 'market' && row.term === '96');
    expect(market96?.status).toBe('conflict');
    expect(market96?.note).toContain('price-display fallback label');

    const market999 = audit.rows.find((row) => row.kind === 'market' && row.term === '999');
    expect(market999?.status).toBe('conflict');
    expect(market999?.note).toContain('Unexplained labels');

    const hockeyPeriod = audit.rows.find(
      (row) => row.kind === 'period' && row.term === '1ST PERIOD',
    );
    expect(hockeyPeriod?.status).toBe('misdefined');
    expect(hockeyPeriod?.canonical).toBe('PERIOD_1');
    expect(hockeyPeriod?.note).toContain('Manager Tools metadata defines this period code as s1');
  });

  test('flags ambiguous league names and lost numeric leagueId identity', () => {
    const audit = buildDictionaryAudit({
      metadata: {
        eventsMetadata: {
          sports: {
            '1': { n: 'Soccer' },
            '2': { n: 'Basketball' },
            '5': { n: 'Volleyball' },
          },
          leagues: {
            '10': { n: 'Premier League', s: 1, platformSport: '1' },
            '11': { n: 'Premier League', s: 2, platformSport: '2' },
          },
        },
      },
      profilingReport: {
        dataset: {
          legs: [
            {
              domain: 'gslive',
              sport: 'VOLLEYBALL',
              subSport: 'PREMIER LEAGUE',
              marketId: '1',
              marketKind: 'moneyline',
              canonicalMarket: 'MONEYLINE',
              period: 'Game',
              canonicalPeriod: 'FULL_GAME',
            },
          ],
        },
      },
    } as unknown as DictionaryAuditInput);

    const league = audit.rows.find((row) => row.kind === 'league' && row.term === 'PREMIER LEAGUE');
    expect(league?.status).toBe('conflict');
    expect(league?.note).toContain('ambiguous across 2 Manager Tools league IDs');
    expect(league?.note).toContain('drops leagueId');

    const scope = audit.rows.find((row) => row.kind === 'league_scope');
    expect(scope?.status).toBe('misdefined');
    expect(scope?.canonical).toBe('(sportId, leagueId)');
  });

  test('separates upstream Ua profile_kind rows from metadata.marketIdsByCategory market_category rows', () => {
    const audit = buildDictionaryAudit({
      ...input(),
      metadata: {
        marketIdsByCategory: {
          'Main Lines': [1, 2, 3],
          'Same Game Parlay': [90],
        },
      },
    });

    const profileKinds = audit.rows.filter((row) => row.kind === 'profile_kind');
    expect(profileKinds.map((row) => row.term)).toEqual(['agent', 'custom', 'line-type', 'player']);
    expect(profileKinds.map((row) => row.canonical)).toEqual([
      'Agent',
      'Custom',
      'Line Type',
      'Player',
    ]);

    const marketCategories = audit.rows.filter((row) => row.kind === 'market_category');
    expect(marketCategories.map((row) => row.term)).toEqual(['Main Lines', 'Same Game Parlay']);
    expect(profileKinds.some((row) => row.term === 'Main Lines')).toBe(false);
  });

  test('resolves syntheticSports, countries, leagueIds, statIds, and structured MULTI_SPORT wagers', () => {
    const audit = buildDictionaryAudit({
      metadata: {
        eventsMetadata: {
          sports: { '2': { n: 'Basketball' }, '5': { n: 'Soccer' } },
          syntheticSports: { '220': { n: 'Top Soccer' } },
          countries: { '100': { n: 'England' } },
          leagues: {
            '2201': { n: 'England Premier League', s: 220, platformSport: '220' },
            '10': { n: 'Premier League', s: 5, platformSport: '5' },
            '11': { n: 'Premier League', s: 2, platformSport: '2' },
          },
        },
        leagueDeclarations: [{ countryId: '100', leagueId: '2201' }],
        statIds: { '101': { id: 1, name: 'corners' } },
        marketTemplatesById: { '101': { description: 'TOTAL CORNERS' } },
      },
      marketRegistry: {
        rows: [
          {
            marketId: '101',
            description: 'TOTAL CORNERS',
            category: 'Game Props',
            behavior: '5',
            flags: 'total',
            ruleKey: 'stat_feed_total',
            ruleFamily: 'total',
            supported: false,
            requires: 'stat_feed:corners',
            notes: '',
            statName: 'corners',
            observedLegs: 10,
            coveredLegs: 0,
            coverageRate: 0,
            mismatches: 0,
            pushes: 0,
            skipped: 10,
            skipReasons: { settled_directly: 10 },
          },
        ],
        summary: {
          totalTemplates: 1,
          observedMarkets: 1,
          supportedObservedMarkets: 0,
          unsupportedObservedMarkets: 1,
          observedLegs: 10,
          coveredLegs: 0,
          mismatches: 0,
          coverageRate: 0,
          byRuleFamily: {},
          observedUnsupportedMarketIds: ['101'],
        },
      },
      fantasy402Report: {
        wagers: [
          {
            wagerType: 'P',
            sport: 'MULTI_SPORT',
            sports: ['BASKETBALL', 'FOOTBALL'],
            writer: 'internet',
            summary: 'Parlay',
          },
        ],
      } as unknown as DictionaryAuditInput['fantasy402Report'],
      profilingReport: {
        dataset: {
          legs: [
            {
              domain: 'gslive',
              sport: 'SOCCER',
              sportId: '220',
              subSport: 'ENGLAND PREMIER LEAGUE',
              leagueId: '2201',
              marketId: '101',
              marketKind: 'total',
              canonicalMarket: 'TOTAL',
              period: 'm',
              canonicalPeriod: 'FULL_GAME',
            },
            {
              domain: 'gslive',
              sport: 'SOCCER',
              sportId: '5',
              subSport: 'PREMIER LEAGUE',
              leagueId: '10',
              marketId: '101',
              marketKind: 'total',
              canonicalMarket: 'TOTAL',
              period: 'm',
              canonicalPeriod: 'FULL_GAME',
            },
          ],
        },
      } as unknown as DictionaryAuditInput['profilingReport'],
    });

    const epl = audit.rows.find(
      (row) => row.kind === 'league' && row.term === 'ENGLAND PREMIER LEAGUE',
    );
    expect(epl?.status).toBe('canonical');
    expect(epl?.canonical).toBe('SOCCER');
    expect(epl?.variants).toContain('country:England');

    const pl = audit.rows.find((row) => row.kind === 'league' && row.term === 'PREMIER LEAGUE');
    expect(pl?.status).toBe('canonical');
    expect(pl?.canonical).toBe('SOCCER');

    const leagueScope = audit.rows.find((row) => row.kind === 'league_scope');
    expect(leagueScope?.status).toBe('canonical');

    const market101 = audit.rows.find((row) => row.kind === 'market' && row.term === '101');
    expect(market101?.variants).toContain('stat:corners');
    expect(market101?.note).toContain('Upstream stat feed: corners');

    expect(audit.rows.some((row) => row.kind === 'sport_alias' && row.term === 'MULTI_SPORT')).toBe(
      false,
    );
  });

  test('resolves multi-sport shared league names per sport, same-sport multi-ID leagues, futures sports, and sport.mn/pn overrides', () => {
    const audit = buildDictionaryAudit({
      metadata: {
        eventsMetadata: {
          sports: {
            '2': { n: 'Basketball' },
            '5': {
              n: 'Soccer',
              pn: { s1: 'Extra Time' },
              mn: { '217': 'Player To Score A Goal (Anytime - Own goals do not count)' },
            },
            '33': { n: 'Football Futures' },
          },
          leagues: {
            '218': { n: 'Italy Serie B', s: 5, platformSport: '5' },
            '5141': { n: 'Italy Serie B', s: 2, platformSport: '2' },
            '878': { n: 'College Basketball Extra', s: 2, platformSport: '2' },
            '21905': { n: 'College Basketball Extra', s: 2, platformSport: '2' },
            '9001': { n: 'NFL Futures', s: 33, platformSport: '33' },
          },
        },
        marketTemplatesById: {
          '217': { description: 'PLAYER TO SCORE ANYTIME' },
        },
      },
      profilingReport: {
        dataset: {
          legs: [
            {
              domain: 'gslive',
              sport: 'SOCCER',
              sportId: '5',
              subSport: 'ITALY SERIE B',
              leagueId: '218',
              marketId: '217',
              marketKind: 'player_prop',
              canonicalMarket: 'PLAYER_PROP',
              period: 'm',
              canonicalPeriod: 'FULL_GAME',
            },
            {
              domain: 'gslive',
              sport: 'BASKETBALL',
              sportId: '2',
              subSport: 'ITALY SERIE B',
              leagueId: '5141',
              marketId: '217',
              marketKind: 'player_prop',
              canonicalMarket: 'PLAYER_PROP',
              period: 'm',
              canonicalPeriod: 'FULL_GAME',
            },
            {
              domain: 'gslive',
              sport: 'BASKETBALL',
              sportId: '2',
              subSport: 'COLLEGE BASKETBALL EXTRA',
              leagueId: '878',
              marketId: '217',
              marketKind: 'player_prop',
              canonicalMarket: 'PLAYER_PROP',
              period: 'm',
              canonicalPeriod: 'FULL_GAME',
            },
            {
              domain: 'gsbuilder',
              sport: 'FOOTBALL',
              subSport: 'NFL FUTURES',
              marketId: '217',
              marketKind: 'player_prop',
              canonicalMarket: 'PLAYER_PROP',
              period: 'Championship',
              canonicalPeriod: 'FUTURES',
            },
          ],
        },
      },
    } as unknown as DictionaryAuditInput);

    const serieBRows = audit.rows.filter(
      (row) => row.kind === 'league' && row.term === 'ITALY SERIE B',
    );
    expect(serieBRows).toHaveLength(2);
    expect(serieBRows.every((row) => row.status === 'canonical')).toBe(true);
    expect(serieBRows.map((row) => row.canonical).sort()).toEqual(['BASKETBALL', 'SOCCER']);

    const cbbExtra = audit.rows.find(
      (row) => row.kind === 'league' && row.term === 'COLLEGE BASKETBALL EXTRA',
    );
    expect(cbbExtra?.status).toBe('canonical');
    expect(cbbExtra?.canonical).toBe('BASKETBALL');

    const nflFutures = audit.rows.find(
      (row) => row.kind === 'league' && row.term === 'NFL FUTURES',
    );
    expect(nflFutures?.status).toBe('canonical');
    expect(nflFutures?.canonical).toBe('FOOTBALL');
    expect(
      audit.rows.some(
        (row) => row.kind === 'league' && row.term === 'NFL FUTURES' && row.status === 'conflict',
      ),
    ).toBe(false);
  });
});
