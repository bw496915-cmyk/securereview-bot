import { describe, expect, test } from 'bun:test';

import {
  clampManagerToolsCirclePercent,
  findManagerToolsLineSetConflict,
  isValidManagerToolsGroupSleValue,
  MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS,
  managerToolsUsOddsToVig,
  managerToolsVigToUsOdds,
  normalizeManagerToolsLineSetName,
} from './manager-tools-component-logic.ts';
import { MANAGER_TOOLS_COMPONENTS } from './manager-tools-contract.ts';

function contract(component: string) {
  return MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS.find((entry) => entry.component === component);
}

describe('Manager Tools lazy component logic contracts', () => {
  test('covers every audited component and records unavailable source maps', () => {
    expect(MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS).toHaveLength(22);
    expect(MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS.map((entry) => entry.component)).toEqual([
      'usersList',
      'blockManager',
      'groupSle',
      'lineSets',
      'vigViewer',
      'ticker',
      'ungradedExotics',
      'lastBets',
      'liveEvents',
      'ticketWriter',
      'ewLines',
      'lp-data-service',
      'unremittable',
      'lines',
      'circleTemplateList',
      'circleTemplateEditor',
      'circleTemplateApplier',
      'freeBets',
      'freeBetEditor',
      'freeBetsUserList',
      'featuredBets',
      'featuredBetEditor',
    ]);
    const covered = new Set(
      MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS.map((entry) => entry.component),
    );
    for (const comp of MANAGER_TOOLS_COMPONENTS) {
      expect(covered.has(comp.name)).toBe(true);
    }
    for (const entry of MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS) {
      expect(entry.sourceMapStatus).toBe('referenced-not-served');
      expect(entry.rules.length).toBeGreaterThan(0);
    }
  });

  test('captures usersList, block kill-switch, group SLE and vig semantics', () => {
    expect(contract('usersList')?.rules.join(' ')).toContain(
      'partnerUserId is a link query parameter',
    );
    expect(contract('blockManager')?.rules.join(' ')).toContain(
      '{ group, sports, leagues, events, markets, marketTypeCategories }',
    );
    expect(contract('groupSle')?.rules.join(' ')).toContain('minAllowedOdd and maxAllowedOdd');
    expect(contract('vigViewer')?.rules.join(' ')).toContain(
      'no SGP, parlay, overround or correlation calculation',
    );
    expect(contract('lineSets')?.endpoints.join(' ')).toContain(
      'PUT /manager-tools/lineSets/index.php',
    );
    expect(contract('lineSets')?.rules.join(' ')).toContain('DOM-XSS risk');

    expect(isValidManagerToolsGroupSleValue('enableParlays', 0)).toBe(true);
    expect(isValidManagerToolsGroupSleValue('enableParlays', 1)).toBe(true);
    expect(isValidManagerToolsGroupSleValue('enableParlays', 2)).toBe(false);
    expect(isValidManagerToolsGroupSleValue('maxSpreadTotalParlayRatio', '1.5')).toBe(true);
    expect(isValidManagerToolsGroupSleValue('sgpLiveBetMaxParlay', 0)).toBe(true);
    expect(isValidManagerToolsGroupSleValue('sgpLiveBetMaxParlay', -1)).toBe(false);
    expect(isValidManagerToolsGroupSleValue('figureShade', 0)).toBe(true);
    expect(isValidManagerToolsGroupSleValue('liveBetMaxStraight', 0)).toBe(false);
  });

  test('captures ticker, grading, last-bets, live-event and ticket-writer behavior', () => {
    const ticker = contract('ticker')?.rules.join(' ');
    expect(ticker).toContain('accepted_time is milliseconds');
    expect(ticker).toContain('15552000 ms (4.32 hours)');
    expect(ticker).toContain('large=200 and very-large=500');
    expect(ticker).toContain('wagertype === 1155');
    expect(ticker).toContain('30 wagers / 120s');

    expect(contract('ungradedExotics')?.rules.join(' ')).toContain(
      'no automatic correlation-aware settlement engine',
    );
    expect(contract('lastBets')?.rules.join(' ')).toContain('not a syndicate detector');
    expect(contract('liveEvents')?.rules.join(' ')).toContain(
      'setEventActive posts action=unfinish-event',
    );
    expect(contract('ticketWriter')?.rules.join(' ')).toContain('admin-freeze-coefficients');
    expect(contract('ewLines')?.endpoints.join(' ')).toContain('getLines.php');
    const lpDataRules = contract('lp-data-service')?.rules.join(' ') ?? '';
    expect(lpDataRules).toContain('{flavor}.{flow}.{lineset}.eventCoefficients.{eventId}');
    expect(lpDataRules).toContain('socket.onAny');
    expect(lpDataRules).toContain('LpTopicEnvelope');
    expect(lpDataRules).toContain('getCache([room])');
    expect(lpDataRules).toContain('43200000 ms');
    expect(lpDataRules).toContain('half-patched');
    expect(lpDataRules).toContain('ti.lfh');
    expect(lpDataRules).toContain('in-flight getCache refetches to 1 per room');
    expect(contract('lp-data-service')?.actions).toContain('getCache');
  });

  test('normalizes line-set conflicts and vig conversions at boundaries', () => {
    expect(normalizeManagerToolsLineSetName('  My_Set 1 ')).toBe('my-set-1');
    expect(normalizeManagerToolsLineSetName(null)).toBe('');
    expect(findManagerToolsLineSetConflict('MY SET 1', ['my-set-1'], [])).toBe('line_set');
    expect(findManagerToolsLineSetConflict('Foo', [], [{ store: ' fOO ' }])).toBe('store');
    expect(findManagerToolsLineSetConflict('  ', ['x'], [{ store: 'x' }])).toBeNull();
    expect(findManagerToolsLineSetConflict('other', ['x'], [{ store: 'y' }])).toBeNull();
    expect(findManagerToolsLineSetConflict('missing')).toBeNull();

    expect(managerToolsUsOddsToVig(100)).toBe(0);
    expect(managerToolsUsOddsToVig(200)).toBe(0.25);
    expect(managerToolsUsOddsToVig(-200)).toBe(0.25);
    expect(managerToolsUsOddsToVig(99)).toBeNull();
    expect(managerToolsUsOddsToVig('bad')).toBeNull();
    expect(managerToolsVigToUsOdds(0.75)).toBe(200);
    expect(managerToolsVigToUsOdds(0.5)).toBeNull();
    expect(managerToolsVigToUsOdds(-0.1)).toBeNull();
  });

  test('covers unremittable, lines, circleTemplate*, freeBet*, featuredBet* and circle percent clamping', () => {
    expect(contract('unremittable')?.actions).toEqual(['retry', 'delete', 'pause']);
    expect(contract('lines')?.rules.join(' ')).toContain('<old-lines>');
    expect(contract('circleTemplateList')?.actions).toEqual(['apply', 'remove']);
    expect(contract('circleTemplateEditor')?.rules.join(' ')).toContain('boundMinMax');
    expect(contract('circleTemplateApplier')?.rules.join(' ')).toContain('eventIds');
    expect(contract('freeBets')?.actions).toEqual(['disable', 'edit', 'enable']);
    expect(contract('freeBetEditor')?.rules.join(' ')).toContain('tri-state-checkbox');
    expect(contract('freeBetsUserList')?.endpoints.join(' ')).toContain(
      '/manager-tools/freeBets/users/index.php',
    );
    expect(contract('featuredBets')?.actions).toEqual(['disable']);
    expect(contract('featuredBetEditor')?.rules.join(' ')).toContain('blockedGroups');

    expect(clampManagerToolsCirclePercent('')).toBeUndefined();
    expect(clampManagerToolsCirclePercent(null)).toBeUndefined();
    expect(clampManagerToolsCirclePercent(undefined)).toBeUndefined();
    expect(clampManagerToolsCirclePercent('bad')).toBeUndefined();
    expect(clampManagerToolsCirclePercent(-0.25)).toBe(0);
    expect(clampManagerToolsCirclePercent(0.65)).toBe(0.65);
    expect(clampManagerToolsCirclePercent(1.75)).toBe(1);
  });
});
