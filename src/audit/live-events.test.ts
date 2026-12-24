import { describe, expect, test } from 'bun:test';

import {
  asCountryId,
  normalizeLiveEventRow,
  parseLiveEventState,
  summarizeLiveEvents,
} from './live-events.ts';

describe('liveEvents lifecycle state and metadata normalizer', () => {
  test('maps all 4 liveEvents lifecycle states (0..3) and button gates distinctly from bet rows', () => {
    expect(parseLiveEventState(0)).toEqual({
      code: 0,
      label: 'bettable',
      cssSuffix: '-event-bettable',
      canActivate: false,
      canInactivate: true,
    });
    expect(parseLiveEventState('1')).toEqual({
      code: 1,
      label: 'blocked',
      cssSuffix: '-event-blocked',
      canActivate: false,
      canInactivate: false,
    });
    expect(parseLiveEventState(2)).toEqual({
      code: 2,
      label: 'not_bettable',
      cssSuffix: '-event-not-bettable',
      canActivate: true,
      canInactivate: false,
    });
    expect(parseLiveEventState('3')).toEqual({
      code: 3,
      label: 'finished',
      cssSuffix: '-event-finished',
      canActivate: false,
      canInactivate: false,
    });
  });

  test('rejects out-of-range, float, string-word, and nullish liveEvents state values', () => {
    for (const bad of [-1, 4, 1.5, '2.0', 'settled', '', null, undefined, true]) {
      expect(parseLiveEventState(bad)).toEqual({
        code: null,
        label: 'unknown',
        cssSuffix: null,
        canActivate: false,
        canInactivate: false,
      });
    }
  });

  test('resolves sId/cId/lId, sID/lID, and sportId/leagueId against eventsMetadata', () => {
    const metadata = {
      sports: { '1': 'Soccer', '2': 'Basketball' },
      countries: { '44': 'England' },
      leagues: { '100': 'Premier League', '200': 'NBA' },
    };

    const legacy = normalizeLiveEventRow(
      { id: 5001, sId: 1, cId: 44, lId: 100, state: 0, isAdminBlocked: false },
      metadata,
    );
    expect(legacy).toEqual({
      id: '5001',
      sportId: 1,
      countryId: asCountryId(44),
      leagueId: 100,
      sportName: 'Soccer',
      countryName: 'England',
      leagueName: 'Premier League',
      state: parseLiveEventState(0),
      isAdminBlocked: false,
      team1: null,
      team2: null,
      startTimeSec: null,
      finishTimeSec: null,
      wagerCount: null,
      halftime: false,
      templateNames: [],
      awaitingResults: false,
    });

    const upper = normalizeLiveEventRow(
      { eventId: '5002', sID: '2', lID: '200', state: '2', isAdminBlocked: 1 },
      metadata,
    );
    expect(upper?.sportName).toBe('Basketball');
    expect(upper?.countryId).toBeNull();
    expect(upper?.leagueName).toBe('NBA');
    expect(upper?.state.canActivate).toBe(true);
    expect(upper?.isAdminBlocked).toBe(true);

    const longKeys = normalizeLiveEventRow(
      { id: 5003, sportId: 2, countryId: '44', leagueId: 200, state: 3 },
      metadata,
    );
    expect(longKeys?.sportName).toBe('Basketball');
    expect(longKeys?.countryName).toBe('England');
    expect(longKeys?.leagueName).toBe('NBA');
    expect(longKeys?.state.label).toBe('finished');
  });

  test('returns null for rows missing an event id or non-object inputs', () => {
    expect(normalizeLiveEventRow(null)).toBeNull();
    expect(normalizeLiveEventRow({ sId: 1, state: 0 })).toBeNull();
    expect(normalizeLiveEventRow({ id: '   ', state: 0 })).toBeNull();
  });

  test('normalizes extended liveEvents fields and summarizes states/backlogs', () => {
    const active = normalizeLiveEventRow({
      id: 7001,
      sId: 2,
      lId: 200,
      state: 0,
      team1: 'Lakers',
      team2: 'Celtics',
      startTime: 1798000000000,
      wagerCount: '42',
      halftime: '1',
      templateNames: 'Sharp NBA, Low Delay',
    });
    const awaiting = normalizeLiveEventRow({
      id: 7002,
      sId: 1,
      state: 3,
      finishTime: 1798007200,
      wagerCount: 18,
      results: '',
      isAdminBlocked: true,
    });
    const graded = normalizeLiveEventRow({
      id: 7003,
      sId: 1,
      state: 3,
      wagerCount: 5,
      results: '2-1',
      templateNames: ['Soccer Core'],
    });
    expect(active).toMatchObject({
      team1: 'Lakers',
      team2: 'Celtics',
      startTimeSec: 1798000000,
      wagerCount: 42,
      halftime: true,
      templateNames: ['Sharp NBA', 'Low Delay'],
      awaitingResults: false,
    });
    expect(awaiting?.awaitingResults).toBe(true);
    expect(graded?.awaitingResults).toBe(false);

    const rows = [active, awaiting, graded].filter((r) => r !== null);
    expect(summarizeLiveEvents(rows)).toEqual({
      total: 3,
      byState: {
        bettable: 1,
        blocked: 0,
        not_bettable: 0,
        finished: 2,
        unknown: 0,
      },
      adminBlockedCount: 1,
      awaitingResultsCount: 1,
      halftimeCount: 1,
      circledEventCount: 2,
      totalWagerCount: 65,
    });
  });
});
