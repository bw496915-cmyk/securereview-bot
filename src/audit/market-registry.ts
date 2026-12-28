import type { SettlementMarketSummary } from './settlement-oracle.ts';
import type { MarketTemplate } from './types.ts';

export interface MarketRuleDefinition {
  ruleKey: string;
  ruleFamily: string;
  supported: boolean;
  requires: string;
  notes: string;
  statId?: string;
  statName?: string;
}

export interface MarketRegistryRow extends MarketRuleDefinition {
  marketId: string;
  description: string;
  category: string;
  behavior: string;
  flags: string;
  observedLegs: number;
  coveredLegs: number;
  coverageRate: number;
  mismatches: number;
  pushes: number;
  skipped: number;
  skipReasons: Record<string, number>;
}

export interface MarketRegistrySummary {
  totalTemplates: number;
  observedMarkets: number;
  supportedObservedMarkets: number;
  unsupportedObservedMarkets: number;
  observedLegs: number;
  coveredLegs: number;
  mismatches: number;
  coverageRate: number;
  byRuleFamily: Record<
    string,
    {
      markets: number;
      supportedMarkets: number;
      observedMarkets: number;
      observedLegs: number;
      coveredLegs: number;
    }
  >;
  observedUnsupportedMarketIds: string[];
}

type ObservedMarket = Omit<SettlementMarketSummary, 'pushes' | 'skipReasons'> &
  Partial<Pick<SettlementMarketSummary, 'pushes' | 'skipReasons'>>;

const SPECIFIC_RULES: Record<string, MarketRuleDefinition> = {
  '1': {
    ruleKey: 'three_way',
    ruleFamily: 'moneyline',
    supported: true,
    requires: 'score',
    notes: 'Full-game 3-way result; selection 1=team1, 2=team2, 3=draw.',
  },
  '2': {
    ruleKey: 'double_chance',
    ruleFamily: 'moneyline',
    supported: true,
    requires: 'score',
    notes: 'Double chance; selection 1=team1/draw, 2=team2/draw, 3=no draw (either team wins).',
  },
  '3': {
    ruleKey: 'two_way',
    ruleFamily: 'moneyline',
    supported: true,
    requires: 'score',
    notes: '2-way moneyline; draw is a push when a draw is possible.',
  },
  '4': {
    ruleKey: 'draw_no_bet',
    ruleFamily: 'moneyline',
    supported: true,
    requires: 'score',
    notes: 'Draw no bet; draw refunds the stake.',
  },
  '5': {
    ruleKey: 'total',
    ruleFamily: 'total',
    supported: true,
    requires: 'score',
    notes: 'Over/under total; selectionKey 1=over, 2=under.',
  },
  '6': {
    ruleKey: 'spread',
    ruleFamily: 'spread',
    supported: true,
    requires: 'score',
    notes: 'Point spread; selectionKey 1=team1, 2=team2.',
  },
  '7': {
    ruleKey: 'team_1_total',
    ruleFamily: 'team_total',
    supported: true,
    requires: 'score',
    notes: 'Team 1 total over/under.',
  },
  '8': {
    ruleKey: 'team_2_total',
    ruleFamily: 'team_total',
    supported: true,
    requires: 'score',
    notes: 'Team 2 total over/under.',
  },
  '9': {
    ruleKey: 'odd_even',
    ruleFamily: 'parity',
    supported: true,
    requires: 'score',
    notes: 'Odd/even total; selection 1=odd, 2=even.',
  },
  '10': {
    ruleKey: 'exact_total',
    ruleFamily: 'exact_score',
    supported: true,
    requires: 'score',
    notes:
      'Exact total points/goals; selectionKey 1=exactly, 2=anything but; line is the selected total.',
  },
  '11': {
    ruleKey: 'exact_margin',
    ruleFamily: 'exact_score',
    supported: true,
    requires: 'score',
    notes:
      'Exact margin; selectionKey 1=exactly, 2=anything but; k encodes signed team2-minus-team1 margin.',
  },
  '30': {
    ruleKey: 'outright_winner',
    ruleFamily: 'outright',
    supported: true,
    requires: 'settlement_result_token',
    notes:
      'Outright winner; eventResult exposes in the money (1st place) / out of the money tokens; other in-the-money places are losses for winner markets.',
  },
  '16': {
    ruleKey: 'exact_score',
    ruleFamily: 'exact_score',
    supported: true,
    requires: 'score_and_period_scores',
    notes: 'Exact score; k encodes home<<16 | away. Period segments are used for sN/h1 markets.',
  },
  '60': {
    ruleKey: 'winning_margin_band',
    ruleFamily: 'margin_band',
    supported: true,
    requires: 'score_and_period_scores',
    notes:
      'Winning margin band; abs(k)=low<<16 | high, sign selects team1 (negative) or team2 (positive); high=0 means >=low.',
  },
  '12': {
    ruleKey: 'exact_team_1_total',
    ruleFamily: 'exact_score',
    supported: true,
    requires: 'score',
    notes: 'Exact team 1 total; selectionKey 1=exactly, 2=anything but.',
  },
  '13': {
    ruleKey: 'exact_team_2_total',
    ruleFamily: 'exact_score',
    supported: true,
    requires: 'score',
    notes: 'Exact team 2 total; selectionKey 1=exactly, 2=anything but.',
  },
  '14': {
    ruleKey: 'odd_even_team_1',
    ruleFamily: 'parity',
    supported: true,
    requires: 'score',
    notes: 'Team 1 odd/even; selection 1=odd, 2=even.',
  },
  '15': {
    ruleKey: 'odd_even_team_2',
    ruleFamily: 'parity',
    supported: true,
    requires: 'score',
    notes: 'Team 2 odd/even; selection 1=odd, 2=even.',
  },
  '17': {
    ruleKey: 'halftime_fulltime',
    ruleFamily: 'score_combo',
    supported: true,
    requires: 'period_scores',
    notes: 'HT/FT result; descriptor uses 1/2/X notation.',
  },
  '22': {
    ruleKey: 'both_to_score',
    ruleFamily: 'binary_score',
    supported: true,
    requires: 'score',
    notes: 'Both teams to score.',
  },
  '71': {
    ruleKey: 'set_spread',
    ruleFamily: 'set_market',
    supported: true,
    requires: 'set_score',
    notes: 'Set handicap using the match set score.',
  },
  '72': {
    ruleKey: 'set_total',
    ruleFamily: 'set_market',
    supported: true,
    requires: 'set_score',
    notes: 'Total sets using the match set score.',
  },
  '146': {
    ruleKey: 'will_there_be_a_draw',
    ruleFamily: 'binary_score',
    supported: true,
    requires: 'score',
    notes: 'Yes/no draw market.',
  },
  '150': {
    ruleKey: 'team_1_win_no_bet',
    ruleFamily: 'moneyline',
    supported: true,
    requires: 'score',
    notes: 'Team 1 win refunds stake; resolves Team 2 vs Draw.',
  },
  '151': {
    ruleKey: 'team_2_win_no_bet',
    ruleFamily: 'moneyline',
    supported: true,
    requires: 'score',
    notes: 'Team 2 win refunds stake; resolves Team 1 vs Draw.',
  },
  '196': {
    ruleKey: 'highest_scoring_period',
    ruleFamily: 'period_market',
    supported: true,
    requires: 'period_scores',
    notes: 'Highest scoring period / multiple periods the same.',
  },
  '329': {
    ruleKey: 'three_way_and_btts',
    ruleFamily: 'score_combo',
    supported: true,
    requires: 'score',
    notes: 'Combined 1X2 result and both teams to score from descriptor.',
  },
  '371': {
    ruleKey: 'team_1_score_both_halves',
    ruleFamily: 'score_combo',
    supported: true,
    requires: 'period_scores',
    notes: 'Team 1 scores in both halves (requires segment scores).',
  },
  '372': {
    ruleKey: 'team_2_score_both_halves',
    ruleFamily: 'score_combo',
    supported: true,
    requires: 'period_scores',
    notes: 'Team 2 scores in both halves (requires segment scores).',
  },
  '448': {
    ruleKey: 'total_point_bands',
    ruleFamily: 'score_band',
    supported: true,
    requires: 'score',
    notes: 'Total points within the descriptor band.',
  },
  '534': {
    ruleKey: 'most_periods_won',
    ruleFamily: 'period_market',
    supported: true,
    requires: 'period_scores',
    notes: 'Team winning the most segments (1=team1, 2=team2, 3=tie).',
  },
};

function flagList(template: MarketTemplate): string[] {
  const flags: string[] = [];
  if (template.isTotal === true) flags.push('total');
  if (template.isSpread === true) flags.push('spread');
  if (template.isMoneyLine === true) flags.push('moneyline');
  if (template.isThreeWay === true) flags.push('three_way');
  if (template.isPlayerProp === true) flags.push('player_prop');
  if (template.hasFigure === true) flags.push('figure');
  return flags;
}

export function resolveMarketRule(
  marketId: string,
  template: MarketTemplate | undefined,
  statDef?: { id?: number | string; name?: string },
): MarketRuleDefinition {
  const statName = (statDef?.name ?? template?.statistic ?? '').trim();
  const statId =
    statDef?.id !== undefined && String(statDef.id).trim() !== ''
      ? String(statDef.id).trim()
      : undefined;
  const attachStat = (rule: MarketRuleDefinition): MarketRuleDefinition => ({
    ...rule,
    ...(statId ? { statId } : {}),
    ...(statName ? { statName } : {}),
  });

  const specific = SPECIFIC_RULES[marketId];
  if (specific) return attachStat(specific);

  const behavior =
    template?.behavior === null || template?.behavior === undefined
      ? ''
      : String(template.behavior);
  const category = String(template?.category ?? '');
  const isPlayerProp = template?.isPlayerProp === true || behavior === '74' || behavior === '87';
  if (isPlayerProp) {
    return attachStat({
      ruleKey: 'player_prop_total',
      ruleFamily: 'player_prop',
      supported: false,
      requires: 'player_stat_feed',
      notes: 'Requires per-player statistics; eventResult only provides a settled flag.',
    });
  }

  const playerMarketBehaviors = new Set([
    '61',
    '63',
    '64',
    '65',
    '69',
    '70',
    '90',
    '120',
    '144',
    '145',
    '153',
    '277',
  ]);
  if (playerMarketBehaviors.has(behavior)) {
    return attachStat({
      ruleKey: 'player_or_team_component_prop',
      ruleFamily: 'player_prop',
      supported: false,
      requires: 'player_or_team_stat_feed',
      notes: 'Player/team component prop; requires detailed participant statistics.',
    });
  }

  if (statName) {
    const slug = statName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const ruleFamily =
      behavior === '5' || template?.isTotal === true
        ? 'total'
        : behavior === '6' || template?.isSpread === true
          ? 'spread'
          : behavior === '7' || behavior === '8'
            ? 'team_total'
            : behavior === '9'
              ? 'parity'
              : behavior === '1' ||
                  behavior === '2' ||
                  behavior === '3' ||
                  behavior === '4' ||
                  template?.isMoneyLine === true
                ? 'moneyline'
                : 'event_prop';
    return attachStat({
      ruleKey: `stat_feed_${ruleFamily}`,
      ruleFamily,
      supported: false,
      requires: `stat_feed:${slug || 'unknown'}`,
      notes: `Requires upstream ${statName} stat feed; Manager Tools eventResult reports "Settled directly".`,
    });
  }

  if (behavior === '5' || template?.isTotal === true) {
    return {
      ruleKey: 'generic_total',
      ruleFamily: 'total',
      supported: true,
      requires: 'score_or_stat_feed',
      notes:
        'Domain behavior 5/isTotal generic total rule; usable only when eventResult exposes the relevant total.',
    };
  }
  if (behavior === '6' || template?.isSpread === true) {
    return {
      ruleKey: 'generic_spread',
      ruleFamily: 'spread',
      supported: true,
      requires: 'score_or_stat_feed',
      notes:
        'Domain behavior 6/isSpread generic spread rule; usable only when eventResult exposes the relevant margin.',
    };
  }
  if (behavior === '7' || behavior === '8') {
    return {
      ruleKey: 'generic_team_total',
      ruleFamily: 'team_total',
      supported: true,
      requires: 'score_or_stat_feed',
      notes: 'Domain team-total behavior; usable only when eventResult exposes the team total.',
    };
  }
  if (behavior === '9') {
    return {
      ruleKey: 'generic_odd_even',
      ruleFamily: 'parity',
      supported: true,
      requires: 'score_or_stat_feed',
      notes: 'Domain behavior 9 odd/even; usable only when eventResult exposes the relevant total.',
    };
  }

  if (behavior === '1') {
    if (category === 'Main Lines') {
      return {
        ruleKey: 'generic_main_line',
        ruleFamily: 'moneyline',
        supported: true,
        requires: 'score',
        notes: 'Main-lines 3-way rule from domain behavior flags.',
      };
    }
    return {
      ruleKey: 'period_or_component_three_way',
      ruleFamily: 'moneyline',
      supported: false,
      requires: 'period_or_component_score_feed',
      notes:
        'Time-sliced or component 3-way market; requires period/component scores, not just final score.',
    };
  }
  if (behavior === '2') {
    return {
      ruleKey: category === 'Main Lines' ? 'generic_double_chance' : 'component_double_chance',
      ruleFamily: 'moneyline',
      supported: category === 'Main Lines',
      requires: category === 'Main Lines' ? 'score' : 'component_stat_feed',
      notes:
        category === 'Main Lines'
          ? 'Double chance from domain behavior 2.'
          : 'Component double chance; requires underlying component outcomes.',
    };
  }
  if (behavior === '3') {
    return {
      ruleKey: category === 'Main Lines' ? 'generic_two_way' : 'component_winner',
      ruleFamily: 'moneyline',
      supported: category === 'Main Lines',
      requires: category === 'Main Lines' ? 'score' : 'component_stat_feed',
      notes:
        category === 'Main Lines'
          ? '2-way moneyline from domain behavior 3.'
          : 'Component winner market; requires the relevant component score/stat.',
    };
  }
  if (behavior === '4') {
    return {
      ruleKey: category === 'Main Lines' ? 'generic_draw_no_bet' : 'component_draw_no_bet',
      ruleFamily: 'moneyline',
      supported: category === 'Main Lines',
      requires: category === 'Main Lines' ? 'score' : 'component_stat_feed',
      notes: 'Draw-no-bet variant from domain behavior 4.',
    };
  }

  const outrightBehaviors = new Set(['125', '30', '194', '276']);
  if (outrightBehaviors.has(behavior)) {
    return {
      ruleKey: 'outright_or_future',
      ruleFamily: 'outright',
      supported: false,
      requires: 'settlement_feed',
      notes: 'Outright/futures market; requires official competition or settlement data.',
    };
  }

  const binaryBehaviors = new Set(['95', '99', '100', '146', '162', '278']);
  if (binaryBehaviors.has(behavior)) {
    return {
      ruleKey: 'binary_component_market',
      ruleFamily: 'binary',
      supported: false,
      requires: 'component_result_feed',
      notes: 'Yes/no component market; requires the underlying event/component result.',
    };
  }

  const timelineBehaviors = new Set([
    '18',
    '37',
    '73',
    '109',
    '110',
    '121',
    '147',
    '148',
    '150',
    '151',
    '275',
    '477',
    '534',
  ]);
  if (timelineBehaviors.has(behavior)) {
    return {
      ruleKey: 'event_timeline_or_component_prop',
      ruleFamily: 'event_prop',
      supported: false,
      requires: 'event_timeline_or_component_feed',
      notes: 'Event-order or team-component prop; requires timeline/component events.',
    };
  }

  if (behavior === '321' || behavior === '329') {
    return {
      ruleKey: 'combo_or_binary_market',
      ruleFamily: 'combo',
      supported: false,
      requires: 'component_stat_feed',
      notes: 'Composite combined market; requires component results.',
    };
  }

  if (category === 'Outrights' || category === 'Futures') {
    return {
      ruleKey: 'outright_or_future',
      ruleFamily: 'outright',
      supported: false,
      requires: 'settlement_feed',
      notes: 'Outright/futures market; requires official settlement data.',
    };
  }
  if (category === 'Player Props') {
    return {
      ruleKey: 'player_prop_market',
      ruleFamily: 'player_prop',
      supported: false,
      requires: 'player_stat_feed',
      notes: 'Player prop; requires per-player statistics.',
    };
  }
  if (category === 'Score Props') {
    return {
      ruleKey: 'unregistered_score_prop',
      ruleFamily: 'score_prop',
      supported: false,
      requires: 'event_timeline_or_stat_feed',
      notes: 'Score/event prop without a registered decoder; requires detailed event data.',
    };
  }
  if (category === 'Game Props') {
    return {
      ruleKey: 'unregistered_game_prop',
      ruleFamily: 'game_prop',
      supported: false,
      requires: 'period_or_component_feed',
      notes: 'Game prop without a registered rule; requires period/component data.',
    };
  }
  return {
    ruleKey: 'unsupported',
    ruleFamily: 'unsupported',
    supported: false,
    requires: 'external_result_feed',
    notes: 'No registered settlement rule yet; requires external statistics or settlement data.',
  };
}

export function resolveMarketKind(
  marketId: string,
  template: MarketTemplate | undefined,
  marketNameFallback = '',
): string {
  const rule = resolveMarketRule(marketId, template);
  if (rule.ruleFamily !== 'unsupported') return rule.ruleFamily;
  const upper = marketNameFallback.toUpperCase();
  if (
    upper.includes('PLAYER') ||
    upper.includes('PITCHER') ||
    upper.includes('BATTER') ||
    upper.includes('GOALSCORER')
  ) {
    return 'player_prop';
  }
  if (upper.includes('TEAM') && upper.includes('TOTAL')) return 'team_total';
  if (upper.includes('TOTAL') || upper.includes('OVER/UNDER')) return 'total';
  if (
    upper.includes('SPREAD') ||
    upper.includes('HANDICAP') ||
    upper.includes('RUN LINE') ||
    upper.includes('PUCK LINE')
  ) {
    return 'spread';
  }
  if (
    upper.includes('MONEYLINE') ||
    upper.includes('2 WAY') ||
    upper.includes('2-WAY') ||
    upper.includes('3 WAY') ||
    upper.includes('3-WAY')
  ) {
    return 'moneyline';
  }
  if (upper.includes('OUTRIGHT') || upper.includes('FUTURE') || upper.includes('WINNER'))
    return 'outright';
  if (upper.includes('ODD/EVEN')) return 'parity';
  return 'other';
}

export function buildMarketRegistry(
  templates: Record<string, MarketTemplate>,
  observedByMarket: Record<string, ObservedMarket>,
  statIds?: Readonly<Record<string, { id?: number | string; name?: string }>>,
): { rows: MarketRegistryRow[]; summary: MarketRegistrySummary } {
  const rows: MarketRegistryRow[] = [];
  const seen = new Set<string>();

  for (const [marketId, template] of Object.entries(templates)) {
    seen.add(marketId);
    const rule = resolveMarketRule(marketId, template, statIds?.[marketId]);
    const observed = observedByMarket[marketId] ?? {
      legs: 0,
      covered: 0,
      matched: 0,
      mismatches: 0,
      skipped: 0,
    };
    rows.push({
      marketId,
      description: String(template.description ?? ''),
      category: String(template.category ?? ''),
      behavior:
        template.behavior === null || template.behavior === undefined
          ? ''
          : String(template.behavior),
      flags: flagList(template).join(';'),
      ...rule,
      observedLegs: observed.legs,
      coveredLegs: observed.covered,
      coverageRate: observed.legs > 0 ? observed.covered / observed.legs : 0,
      mismatches: observed.mismatches,
      pushes: observed.pushes ?? 0,
      skipped: observed.skipped ?? 0,
      skipReasons: observed.skipReasons ?? {},
    });
  }

  for (const [marketId, observed] of Object.entries(observedByMarket)) {
    if (seen.has(marketId)) continue;
    const rule = resolveMarketRule(marketId, undefined, statIds?.[marketId]);
    rows.push({
      marketId,
      description: 'UNKNOWN_TEMPLATE',
      category: '',
      behavior: '',
      flags: '',
      ...rule,
      observedLegs: observed.legs,
      coveredLegs: observed.covered,
      coverageRate: observed.legs > 0 ? observed.covered / observed.legs : 0,
      mismatches: observed.mismatches,
      pushes: observed.pushes ?? 0,
      skipped: observed.skipped ?? 0,
      skipReasons: observed.skipReasons ?? {},
    });
  }

  rows.sort(
    (a, b) =>
      b.observedLegs - a.observedLegs ||
      Number(a.supported === b.supported ? 0 : a.supported ? -1 : 1) ||
      a.marketId.localeCompare(b.marketId),
  );

  const byRuleFamily: MarketRegistrySummary['byRuleFamily'] = {};
  let observedMarkets = 0;
  let supportedObservedMarkets = 0;
  let observedLegs = 0;
  let coveredLegs = 0;
  let mismatches = 0;
  const observedUnsupportedMarketIds: string[] = [];

  for (const row of rows) {
    const family = byRuleFamily[row.ruleFamily] ?? {
      markets: 0,
      supportedMarkets: 0,
      observedMarkets: 0,
      observedLegs: 0,
      coveredLegs: 0,
    };
    byRuleFamily[row.ruleFamily] = family;
    family.markets += 1;
    if (row.supported) family.supportedMarkets += 1;
    if (row.observedLegs > 0) {
      family.observedMarkets += 1;
      family.observedLegs += row.observedLegs;
      family.coveredLegs += row.coveredLegs;
      observedMarkets += 1;
      observedLegs += row.observedLegs;
      coveredLegs += row.coveredLegs;
      mismatches += row.mismatches;
      if (row.supported) supportedObservedMarkets += 1;
      else observedUnsupportedMarketIds.push(row.marketId);
    }
  }

  return {
    rows,
    summary: {
      totalTemplates: Object.keys(templates).length,
      observedMarkets,
      supportedObservedMarkets,
      unsupportedObservedMarkets: observedUnsupportedMarketIds.length,
      observedLegs,
      coveredLegs,
      mismatches,
      coverageRate: observedLegs > 0 ? coveredLegs / observedLegs : 0,
      byRuleFamily,
      observedUnsupportedMarketIds,
    },
  };
}
