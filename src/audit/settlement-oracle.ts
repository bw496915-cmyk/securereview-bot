import type { NormalizedLeg, NormalizedTicket } from './types.ts';

export type SettlementOutcome = 'win' | 'loss' | 'push';
export type ExpectedSettlementOutcome = SettlementOutcome | 'unsupported';

export interface SettlementOracleRow {
  ticketId: string;
  betId: string;
  playerId: string;
  eventId: string;
  sport: string;
  market: string;
  marketId: string;
  period: string;
  selection: string;
  line: number;
  eventResult: string;
  expected: ExpectedSettlementOutcome;
  actual: SettlementOutcome;
  status: 'match' | 'mismatch';
}

export interface SettlementMarketSummary {
  legs: number;
  covered: number;
  matched: number;
  mismatches: number;
  pushes: number;
  skipped: number;
  skipReasons: Record<string, number>;
}

export interface SettlementOracleSummary {
  legs: number;
  covered: number;
  matched: number;
  mismatches: number;
  pushes: number;
  skipped: number;
  skippedByReason: Record<string, number>;
  coverageRate: number;
  directSettledLegs: number;
  scoreVerifiableLegs: number;
  scoreVerifiableCoverageRate: number;
  byMarket: Record<string, SettlementMarketSummary>;
}

export interface SettlementOracleResult {
  rows: SettlementOracleRow[];
  summary: SettlementOracleSummary;
}

interface ParsedScore {
  team1: number;
  team2: number;
  points1: number;
  points2: number;
  segments: Array<[number, number]>;
}

function parseSegments(text: string): Array<[number, number]> {
  const segments: Array<[number, number]> = [];
  const re = /(-?\d+)-(-?\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    segments.push([Number(match[1]), Number(match[2])]);
  }
  return segments;
}

function classifyNonScoreResult(rawResult: string): string | null {
  if (!rawResult) return null;
  if (/settled directly/i.test(rawResult)) return 'settled_directly';
  if (/confirmation failed/i.test(rawResult)) return 'confirmation_failed';
  if (/manually graded/i.test(rawResult)) return 'manually_graded';
  if (/no action/i.test(rawResult)) return 'no_action';
  if (/early wager cashout/i.test(rawResult)) return 'early_wager_cashout';
  if (/dead[\s_-]?heat/i.test(rawResult)) return 'dead_heat';
  if (/in the money/i.test(rawResult)) return 'in_the_money';
  if (/out of the money/i.test(rawResult)) return 'out_of_the_money';
  return null;
}

function parseScore(leg: NormalizedLeg): ParsedScore | null {
  const raw = leg.eventResult.trim();
  if (!raw) return null;
  if (
    /settled directly|confirmation failed|no action|early wager cashout|dead[\s_-]?heat/i.test(raw)
  ) {
    return null;
  }
  if (/in the money|out of the money/i.test(raw)) {
    if (leg.marketId === '30') {
      return { team1: 0, team2: 0, points1: 0, points2: 0, segments: [] };
    }
    return null;
  }

  const leading = raw.match(/^(-?\d+)-(-?\d+)(?:\((.*)\))?/);
  if (!leading) {
    const onlyParens = raw.match(/^\(([^)]*)\)/);
    if (!onlyParens) return null;
    const segments = parseSegments(onlyParens[1] ?? '');
    if (segments.length !== 1) {
      if (segments.length === 0) return null;
      const sum1 = segments.reduce((sum, item) => sum + item[0], 0);
      const sum2 = segments.reduce((sum, item) => sum + item[1], 0);
      return { team1: sum1, team2: sum2, points1: sum1, points2: sum2, segments };
    }
    const pair = segments[0] ?? [0, 0];
    return {
      team1: pair[0],
      team2: pair[1],
      points1: pair[0],
      points2: pair[1],
      segments: [pair],
    };
  }

  const first = Number(leading[1]);
  const second = Number(leading[2]);
  if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
  const segments = parseSegments(leading[3] ?? '');
  const sum1 = segments.reduce((sum, item) => sum + item[0], 0);
  const sum2 = segments.reduce((sum, item) => sum + item[1], 0);
  const isSoccer = leg.sportName.toUpperCase().includes('SOCCER');

  if (isSoccer) {
    const regulation =
      segments.length >= 2
        ? {
            team1: (segments[0]?.[0] ?? 0) + (segments[1]?.[0] ?? 0),
            team2: (segments[0]?.[1] ?? 0) + (segments[1]?.[1] ?? 0),
          }
        : { team1: first, team2: second };
    return {
      team1: regulation.team1,
      team2: regulation.team2,
      points1: regulation.team1,
      points2: regulation.team2,
      segments,
    };
  }

  return {
    team1: first,
    team2: second,
    points1: segments.length > 0 ? sum1 : first,
    points2: segments.length > 0 ? sum2 : second,
    segments,
  };
}

function outcomeCode(team1: number, team2: number): 1 | 2 | 3 {
  if (team1 > team2) return 1;
  if (team1 < team2) return 2;
  return 3;
}

function periodScore(
  score: ParsedScore,
  leg: NormalizedLeg,
  eventSegmentCount?: number,
): [number, number] | null {
  const period = leg.period;
  if (period === 'm') return [score.team1, score.team2];
  const totalSegments = Math.max(score.segments.length, eventSegmentCount ?? 0);
  const isSoccer = leg.sportName.toUpperCase().includes('SOCCER');
  const isBaseball =
    leg.sportId === '1' ||
    leg.sportName.toUpperCase().includes('BASEBALL') ||
    leg.sportGroup.toUpperCase().includes('BASEBALL') ||
    leg.sportGroup.toUpperCase().includes('MLB');
  const sumSegments = (items: Array<[number, number]>): [number, number] => [
    items.reduce((sum, item) => sum + item[0], 0),
    items.reduce((sum, item) => sum + item[1], 0),
  ];
  // Manager Tools sportOverridePeriods for Baseball (sportId=1):
  // s11 = "1st 7 Innings", s12 = "1st 3 Innings".
  if (isBaseball && period === 's11') {
    return score.segments.length >= 7 ? sumSegments(score.segments.slice(0, 7)) : null;
  }
  if (isBaseball && period === 's12') {
    return score.segments.length >= 3 ? sumSegments(score.segments.slice(0, 3)) : null;
  }
  const segmentMatch = period.match(/^s(\d+)$/);
  if (segmentMatch) {
    const index = Number(segmentMatch[1]);
    if (score.segments.length >= index) {
      const segment = score.segments[index - 1];
      return segment ? [segment[0], segment[1]] : null;
    }
    return null;
  }
  if (period === 'h1') {
    const group = leg.sportGroup.toUpperCase();
    const firstSegment = (): [number, number] | null => {
      const segment = score.segments[0];
      return segment ? [segment[0], segment[1]] : null;
    };

    // Observed domain conventions:
    // - soccer and college basketball h1 = first half segment
    // - hockey h1 = regulation periods (exclude overtime when a 4th segment exists)
    // - baseball h1 = all listed innings/segments
    // - quarter-based sports: first half = first two segments; 2-segment half format = first segment
    if (isSoccer || group.includes('COLLEGE BASKETBALL')) {
      return firstSegment();
    }
    if (group.includes('HOCKEY') || group.includes('NHL')) {
      if (score.segments.length >= 4) return sumSegments(score.segments.slice(0, 3));
      if (score.segments.length > 0) return sumSegments(score.segments);
      return null;
    }
    if (group.includes('BASEBALL') || group.includes('MLB')) {
      if (score.segments.length > 0) return sumSegments(score.segments);
      return null;
    }
    if (eventSegmentCount === 2 && score.segments.length >= 2) return firstSegment();
    if (score.segments.length >= 2) return sumSegments(score.segments.slice(0, 2));
    if (score.segments.length === 1) return firstSegment();
    return null;
  }
  if (period === 'h2') {
    const group = leg.sportGroup.toUpperCase();
    if (isSoccer) {
      if (score.segments.length >= 2) {
        return [score.segments[1]?.[0] ?? 0, score.segments[1]?.[1] ?? 0];
      }
      return null;
    }
    if (group.includes('COLLEGE BASKETBALL')) {
      if (score.segments.length === 2 && totalSegments <= 2) {
        return [score.segments[1]?.[0] ?? 0, score.segments[1]?.[1] ?? 0];
      }
      if (score.segments.length >= 2) {
        return [
          score.segments.slice(1).reduce((sum, item) => sum + item[0], 0),
          score.segments.slice(1).reduce((sum, item) => sum + item[1], 0),
        ];
      }
      return null;
    }
    if (score.segments.length === 2) {
      return [score.segments[1]?.[0] ?? 0, score.segments[1]?.[1] ?? 0];
    }
    if (score.segments.length === 3) {
      return [
        (score.segments[1]?.[0] ?? 0) + (score.segments[2]?.[0] ?? 0),
        (score.segments[1]?.[1] ?? 0) + (score.segments[2]?.[1] ?? 0),
      ];
    }
    if (score.segments.length >= 4) {
      return [
        score.segments.slice(2).reduce((sum, item) => sum + item[0], 0),
        score.segments.slice(2).reduce((sum, item) => sum + item[1], 0),
      ];
    }
    return null;
  }
  return null;
}

function actualOutcome(isWin: string): SettlementOutcome | null {
  if (isWin === '1') return 'win';
  if (isWin === '0') return 'loss';
  if (isWin === '-1') return 'push';
  return null;
}

function hasUnsupportedLine(line: number): boolean {
  if (!Number.isFinite(line)) return true;
  return Math.abs(line * 4 - Math.round(line * 4)) > 1e-6;
}

function isQuarterLine(line: number): boolean {
  return Math.abs(line * 2 - Math.round(line * 2)) > 1e-6;
}

function settleHalfAdjusted(adjusted: number, selectionKey: string): SettlementOutcome {
  if (Math.abs(adjusted) < 1e-9) return 'push';
  const selection1Wins = adjusted > 0;
  return (selectionKey === '1') === selection1Wins ? 'win' : 'loss';
}

function settleLineAdjusted(
  adjusted: number,
  line: number,
  selectionKey: string,
): ExpectedSettlementOutcome {
  if (hasUnsupportedLine(line)) return 'unsupported';
  if (selectionKey !== '1' && selectionKey !== '2') return 'unsupported';
  if (!isQuarterLine(line)) return settleHalfAdjusted(adjusted, selectionKey);
  const first = settleHalfAdjusted(adjusted - 0.25, selectionKey);
  const second = settleHalfAdjusted(adjusted + 0.25, selectionKey);
  if (first === 'win' && second === 'win') return 'win';
  if (first === 'loss' && second === 'loss') return 'loss';
  if (first === 'push' && second === 'push') return 'push';
  if ((first === 'win' && second === 'push') || (first === 'push' && second === 'win')) {
    return 'win';
  }
  if ((first === 'loss' && second === 'push') || (first === 'push' && second === 'loss')) {
    return 'loss';
  }
  return 'unsupported';
}

function settleTotalLine(
  total: number,
  line: number,
  selectionKey: string,
): ExpectedSettlementOutcome {
  return settleLineAdjusted(total - line, line, selectionKey);
}

function settleSpreadLine(
  diff: number,
  line: number,
  selectionKey: string,
): ExpectedSettlementOutcome {
  return settleLineAdjusted(diff + line, line, selectionKey);
}

function exactSelectionMatches(
  selectionKey: string,
  valuesMatch: boolean,
): 'win' | 'loss' | 'unsupported' {
  const key = selectionKey.trim();
  if (key === '' || key === '1') return valuesMatch ? 'win' : 'loss';
  if (key === '2') return valuesMatch ? 'loss' : 'win';
  return 'unsupported';
}

function expectedOutcome(
  leg: NormalizedLeg,
  score: ParsedScore,
  eventSegmentCount?: number,
): ExpectedSettlementOutcome {
  const marketId = leg.marketId;
  const line = leg.line;
  const selectionIndex = Math.round(line);
  const selectionKey = leg.selectionKey.trim();
  const periodPair = leg.period === 'm' ? null : periodScore(score, leg, eventSegmentCount);
  if (
    leg.period !== 'm' &&
    !periodPair &&
    marketId !== '17' &&
    marketId !== '196' &&
    marketId !== '371' &&
    marketId !== '372' &&
    marketId !== '534'
  ) {
    return 'unsupported';
  }
  const outcomePair = periodPair ?? [score.team1, score.team2];
  const aggregatePair: [number, number] =
    leg.period === 'm'
      ? [score.points1, score.points2]
      : (periodPair ?? [score.points1, score.points2]);
  const outcome = leg.sportGroup.toUpperCase().includes('GOLF')
    ? outcomeCode(outcomePair[1], outcomePair[0])
    : outcomeCode(outcomePair[0], outcomePair[1]);

  if (marketId === '30') {
    const raw = leg.eventResult.trim().toLowerCase();
    if (/^in the money \(1st place\)$/.test(raw)) return 'win';
    if (/^out of the money$/.test(raw)) return 'loss';
    if (/^in the money\b/.test(raw)) return 'loss';
    return 'unsupported';
  }

  if (marketId === '1') {
    if (![1, 2, 3].includes(selectionIndex)) return 'unsupported';
    return selectionIndex === outcome ? 'win' : 'loss';
  }
  if (marketId === '2') {
    if (selectionIndex === 1) return outcome === 1 || outcome === 3 ? 'win' : 'loss';
    if (selectionIndex === 2) return outcome === 2 || outcome === 3 ? 'win' : 'loss';
    if (selectionIndex === 3) return outcome !== 3 ? 'win' : 'loss';
    return 'unsupported';
  }
  if (marketId === '3' || marketId === '4') {
    if (selectionIndex !== 1 && selectionIndex !== 2) return 'unsupported';
    if (outcome === 3) return 'push';
    return (selectionIndex === 1 && outcome === 1) || (selectionIndex === 2 && outcome === 2)
      ? 'win'
      : 'loss';
  }
  if (marketId === '5') {
    const total = aggregatePair[0] + aggregatePair[1];
    return settleTotalLine(total, line, selectionKey);
  }
  if (marketId === '6') {
    const diff = aggregatePair[0] - aggregatePair[1];
    return settleSpreadLine(diff, line, selectionKey);
  }
  if (marketId === '7' || marketId === '8') {
    const total = marketId === '7' ? aggregatePair[0] : aggregatePair[1];
    return settleTotalLine(total, line, selectionKey);
  }
  if (marketId === '9') {
    if (selectionIndex !== 1 && selectionIndex !== 2) return 'unsupported';
    const total = aggregatePair[0] + aggregatePair[1];
    const odd = Math.abs(total % 2) > 0.5;
    return (selectionIndex === 1 && odd) || (selectionIndex === 2 && !odd) ? 'win' : 'loss';
  }
  if (marketId === '10') {
    if (!Number.isFinite(line)) return 'unsupported';
    const matches = Math.abs(aggregatePair[0] + aggregatePair[1] - line) < 1e-9;
    return exactSelectionMatches(selectionKey, matches);
  }
  if (marketId === '11') {
    if (!Number.isFinite(line)) return 'unsupported';
    const margin = Math.round(outcomePair[1] - outcomePair[0]);
    return exactSelectionMatches(selectionKey, margin === Math.round(line));
  }
  if (marketId === '16') {
    if (!Number.isFinite(line)) return 'unsupported';
    const encoded = Math.abs(Math.round(line));
    const home = Math.floor(encoded / 65536);
    const away = encoded % 65536;
    const actual = periodScore(score, leg, eventSegmentCount);
    if (!actual) return 'unsupported';
    return actual[0] === home && actual[1] === away ? 'win' : 'loss';
  }
  if (marketId === '60') {
    if (!Number.isFinite(line)) return 'unsupported';
    const absK = Math.abs(Math.round(line));
    if (absK < 65536) return 'unsupported';
    const low = Math.floor(absK / 65536);
    const high = absK % 65536;
    const actual = periodScore(score, leg, eventSegmentCount);
    if (!actual) return 'unsupported';
    const margin = Math.abs(actual[0] - actual[1]);
    const winner = actual[0] > actual[1] ? 1 : actual[1] > actual[0] ? 2 : 0;
    const side = line < 0 ? 1 : 2;
    const inRange = high === 0 ? margin >= low : margin >= low && margin <= high;
    return winner === side && inRange ? 'win' : 'loss';
  }
  if (marketId === '12' || marketId === '13') {
    if (!Number.isFinite(line)) return 'unsupported';
    const teamTotal = marketId === '12' ? aggregatePair[0] : aggregatePair[1];
    return exactSelectionMatches(selectionKey, Math.abs(teamTotal - line) < 1e-9);
  }
  if (marketId === '14' || marketId === '15') {
    if (selectionIndex !== 1 && selectionIndex !== 2) return 'unsupported';
    const teamTotal = marketId === '14' ? aggregatePair[0] : aggregatePair[1];
    const odd = Math.abs(teamTotal % 2) > 0.5;
    return (selectionIndex === 1 && odd) || (selectionIndex === 2 && !odd) ? 'win' : 'loss';
  }
  if (marketId === '17') {
    if (score.segments.length < 2) return 'unsupported';
    const halfSize = score.segments.length >= 4 ? Math.floor(score.segments.length / 2) : 1;
    const halfSegments = score.segments.slice(0, halfSize);
    const half1 = halfSegments.reduce((sum, item) => sum + item[0], 0);
    const half2 = halfSegments.reduce((sum, item) => sum + item[1], 0);
    const full1 = score.segments.reduce((sum, item) => sum + item[0], 0);
    const full2 = score.segments.reduce((sum, item) => sum + item[1], 0);
    const label = (code: 1 | 2 | 3): string => (code === 3 ? 'X' : String(code));
    const predicted = label(outcomeCode(half1, half2)) + '/' + label(outcomeCode(full1, full2));
    const descriptor = leg.descriptor.trim().toUpperCase();
    if (!descriptor) return 'unsupported';
    return descriptor === predicted ? 'win' : 'loss';
  }
  if (marketId === '22') {
    if (selectionIndex !== 1 && selectionIndex !== 2) return 'unsupported';
    const both = outcomePair[0] > 0 && outcomePair[1] > 0;
    return (selectionIndex === 1 && both) || (selectionIndex === 2 && !both) ? 'win' : 'loss';
  }
  if (marketId === '71') {
    const diff = score.team1 - score.team2;
    return settleSpreadLine(diff, line, selectionKey);
  }
  if (marketId === '72') {
    const total = score.team1 + score.team2;
    return settleTotalLine(total, line, selectionKey);
  }
  if (marketId === '146') {
    if (selectionIndex !== 1 && selectionIndex !== 2) return 'unsupported';
    const draw = outcome === 3;
    return (selectionIndex === 1 && draw) || (selectionIndex === 2 && !draw) ? 'win' : 'loss';
  }
  if (marketId === '150') {
    // 2-way T1 Win No Bet (isThreeWay=false): push on T1 win; selection 1 = T2, selection 2/3/Draw = Draw.
    if (outcome === 1) return 'push';
    const desc = leg.descriptor.trim().toLowerCase();
    if (desc === 'x' || /\bdraw\b/.test(desc) || selectionIndex === 2 || selectionIndex === 3) {
      return outcome === 3 ? 'win' : 'loss';
    }
    if (selectionIndex === 1) return outcome === 2 ? 'win' : 'loss';
    return 'unsupported';
  }
  if (marketId === '151') {
    // 2-way T2 Win No Bet (isThreeWay=false): push on T2 win; selection 1 = T1, selection 2/3/Draw = Draw.
    if (outcome === 2) return 'push';
    const desc = leg.descriptor.trim().toLowerCase();
    if (desc === 'x' || /\bdraw\b/.test(desc) || selectionIndex === 2 || selectionIndex === 3) {
      return outcome === 3 ? 'win' : 'loss';
    }
    if (selectionIndex === 1) return outcome === 1 ? 'win' : 'loss';
    return 'unsupported';
  }
  if (marketId === '329') {
    const match = leg.descriptor
      .trim()
      .toUpperCase()
      .match(/^(1|2|X|DRAW)\s*(?:&|\/|AND)\s*(YES|NO)$/);
    if (!match) return 'unsupported';
    const side = match[1]!;
    const wantBtts = match[2] === 'YES';
    const sideMatches =
      (side === '1' && outcome === 1) ||
      (side === '2' && outcome === 2) ||
      ((side === 'X' || side === 'DRAW') && outcome === 3);
    const btts = outcomePair[0] > 0 && outcomePair[1] > 0;
    return sideMatches && btts === wantBtts ? 'win' : 'loss';
  }
  if (marketId === '371' || marketId === '372') {
    if (score.segments.length < 2) return 'unsupported';
    if (selectionIndex !== 1 && selectionIndex !== 2) return 'unsupported';
    const halfSize = score.segments.length >= 4 ? Math.floor(score.segments.length / 2) : 1;
    const teamIdx = marketId === '371' ? 0 : 1;
    const firstHalf = score.segments
      .slice(0, halfSize)
      .reduce((sum, item) => sum + item[teamIdx], 0);
    const secondHalf = score.segments.slice(halfSize).reduce((sum, item) => sum + item[teamIdx], 0);
    const both = firstHalf > 0 && secondHalf > 0;
    return (selectionIndex === 1 && both) || (selectionIndex === 2 && !both) ? 'win' : 'loss';
  }
  if (marketId === '534') {
    if (score.segments.length < 2) return 'unsupported';
    if (![1, 2, 3].includes(selectionIndex)) return 'unsupported';
    let wins1 = 0;
    let wins2 = 0;
    for (const seg of score.segments) {
      if (seg[0] > seg[1]) wins1 += 1;
      else if (seg[1] > seg[0]) wins2 += 1;
    }
    return selectionIndex === outcomeCode(wins1, wins2) ? 'win' : 'loss';
  }
  if (marketId === '196') {
    if (score.segments.length < 2) return 'unsupported';
    const totals = score.segments.map((item) => item[0] + item[1]);
    const max = Math.max(...totals);
    const winners = totals
      .map((value, index) => (value === max ? index + 1 : 0))
      .filter((value) => value > 0);
    const descriptor = leg.descriptor.trim().toLowerCase();
    if (descriptor === 'multiple periods the same') return winners.length >= 2 ? 'win' : 'loss';
    const match = descriptor.match(/^(\d+)(?:st|nd|rd|th) period$/);
    if (match) {
      const target = Number(match[1]);
      return winners.length === 1 && winners[0] === target ? 'win' : 'loss';
    }
    return 'unsupported';
  }
  if (marketId === '448') {
    const descriptor = leg.descriptor.trim();
    const total = aggregatePair[0] + aggregatePair[1];
    const match = descriptor.match(/^(\d+)-(\d+)$/);
    if (match) {
      const low = Number(match[1]);
      const high = Number(match[2]);
      return total >= low && total <= high ? 'win' : 'loss';
    }
    const orMore = descriptor.match(/^(\d+)\s+or\s+more$/i);
    if (orMore) {
      return total >= Number(orMore[1]) ? 'win' : 'loss';
    }
    const orLess = descriptor.match(/^(\d+)\s+or\s+(?:less|fewer)$/i);
    if (orLess) {
      return total <= Number(orLess[1]) ? 'win' : 'loss';
    }
    return 'unsupported';
  }

  // Domain-metadata-driven generic fallbacks. Specific market rules above take precedence.
  const totalRule = leg.marketIsTotal || leg.marketBehavior === '5';
  if (totalRule) {
    const total = aggregatePair[0] + aggregatePair[1];
    return settleTotalLine(total, line, selectionKey);
  }
  const spreadRule = leg.marketIsSpread || leg.marketBehavior === '6';
  if (spreadRule) {
    const diff = aggregatePair[0] - aggregatePair[1];
    return settleSpreadLine(diff, line, selectionKey);
  }
  if (leg.marketBehavior === '7' || leg.marketBehavior === '8') {
    const total = leg.marketBehavior === '7' ? aggregatePair[0] : aggregatePair[1];
    return settleTotalLine(total, line, selectionKey);
  }
  if (leg.marketBehavior === '9') {
    if (selectionIndex !== 1 && selectionIndex !== 2) return 'unsupported';
    const total = aggregatePair[0] + aggregatePair[1];
    const odd = Math.abs(total % 2) > 0.5;
    return (selectionIndex === 1 && odd) || (selectionIndex === 2 && !odd) ? 'win' : 'loss';
  }
  if (leg.marketTypeCategory === 'MAIN LINES') {
    if (leg.marketBehavior === '2') {
      if (selectionIndex === 1) return outcome === 1 || outcome === 3 ? 'win' : 'loss';
      if (selectionIndex === 2) return outcome === 2 || outcome === 3 ? 'win' : 'loss';
    }
    if (leg.marketBehavior === '1' && [1, 2, 3].includes(selectionIndex)) {
      return selectionIndex === outcome ? 'win' : 'loss';
    }
    if (
      (leg.marketBehavior === '3' || leg.marketBehavior === '4') &&
      (selectionIndex === 1 || selectionIndex === 2)
    ) {
      if (outcome === 3 && leg.marketBehavior === '4') return 'push';
      return (selectionIndex === 1 && outcome === 1) || (selectionIndex === 2 && outcome === 2)
        ? 'win'
        : 'loss';
    }
  }
  return 'unsupported';
}

export function runSettlementOracle(tickets: readonly NormalizedTicket[]): SettlementOracleResult {
  const rows: SettlementOracleRow[] = [];
  const byMarket: Record<string, SettlementMarketSummary> = {};
  let legsTotal = 0;
  let coveredTotal = 0;
  let matchedTotal = 0;
  let mismatchesTotal = 0;
  let pushesTotal = 0;
  let skippedTotal = 0;
  const skippedByReason: Record<string, number> = {};

  const marketEntry = (marketId: string): SettlementMarketSummary => {
    const existing = byMarket[marketId];
    if (existing) return existing;
    const created: SettlementMarketSummary = {
      legs: 0,
      covered: 0,
      matched: 0,
      mismatches: 0,
      pushes: 0,
      skipped: 0,
      skipReasons: {},
    };
    byMarket[marketId] = created;
    return created;
  };

  const recordSkip = (market: SettlementMarketSummary, reason: string): void => {
    skippedTotal += 1;
    market.skipped += 1;
    market.skipReasons[reason] = (market.skipReasons[reason] ?? 0) + 1;
    skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
  };

  const fullResultMarkets = new Set(['16', '17', '60', '196', '371', '372', '448', '534']);
  const eventSegmentCounts = new Map<string, number>();
  for (const ticket of tickets) {
    if (ticket.isFree || ticket.state !== '2') continue;
    for (const leg of ticket.legs) {
      if (leg.period !== 'm') continue;
      const raw = leg.eventResult.trim();
      let segmentText: string | null = null;
      const leading = raw.match(/^(-?\d+)-(-?\d+)(?:\((.*)\))?/);
      if (leading) segmentText = leading[3] ?? '';
      else {
        const parens = raw.match(/^\(([^)]*)\)/);
        if (parens) segmentText = parens[1] ?? '';
      }
      if (segmentText === null) continue;
      const count = parseSegments(segmentText).length;
      if (count > (eventSegmentCounts.get(leg.eventId) ?? 0)) {
        eventSegmentCounts.set(leg.eventId, count);
      }
    }
  }

  for (const ticket of tickets) {
    if (ticket.isFree || ticket.state !== '2') continue;
    for (const leg of ticket.legs) {
      legsTotal += 1;
      const market = marketEntry(leg.marketId);
      market.legs += 1;
      const rawResult = leg.eventResult.trim();
      const nonScoreReason = classifyNonScoreResult(rawResult);
      const isOutrightToken =
        leg.marketId === '30' &&
        (nonScoreReason === 'in_the_money' || nonScoreReason === 'out_of_the_money');
      const isVoidToken =
        nonScoreReason === 'confirmation_failed' || nonScoreReason === 'no_action';
      if (nonScoreReason && !isOutrightToken && !isVoidToken) {
        recordSkip(market, nonScoreReason);
        continue;
      }
      let expected: ExpectedSettlementOutcome;
      let actual: SettlementOutcome;
      if (isVoidToken) {
        expected = 'push';
        const voidActual =
          leg.isWin === '-1' || leg.isWin === '-2' ? 'push' : actualOutcome(leg.isWin);
        if (voidActual === null) {
          recordSkip(market, 'void_or_ungraded_is_win');
          continue;
        }
        actual = voidActual;
      } else {
        const graded = actualOutcome(leg.isWin);
        if (graded === null) {
          recordSkip(market, 'void_or_ungraded_is_win');
          continue;
        }
        actual = graded;
        const score = parseScore(leg);
        if (!score) {
          recordSkip(market, rawResult ? 'unparseable_result' : 'missing_result');
          continue;
        }
        expected = expectedOutcome(leg, score, eventSegmentCounts.get(leg.eventId));
      }
      if (expected === 'unsupported') {
        const score = parseScore(leg);
        const missingPeriodScore =
          leg.period !== 'm' &&
          !fullResultMarkets.has(leg.marketId) &&
          score !== null &&
          periodScore(score, leg, eventSegmentCounts.get(leg.eventId)) === null;
        const reason = missingPeriodScore ? 'non_main_period' : 'unsupported_rule_or_line';
        recordSkip(market, reason);
        continue;
      }
      const status = expected === actual ? 'match' : 'mismatch';
      coveredTotal += 1;
      market.covered += 1;
      if (status === 'match') {
        matchedTotal += 1;
        market.matched += 1;
      } else {
        mismatchesTotal += 1;
        market.mismatches += 1;
      }
      if (expected === 'push') {
        pushesTotal += 1;
        market.pushes += 1;
      }
      rows.push({
        ticketId: ticket.ticketId,
        betId: leg.betId,
        playerId: ticket.playerId,
        eventId: leg.eventId,
        sport: leg.sportGroup,
        market: leg.marketName,
        marketId: leg.marketId,
        period: leg.period,
        selection:
          ['5', '6', '7', '8', '71', '72'].includes(leg.marketId) ||
          leg.marketIsTotal ||
          leg.marketIsSpread ||
          ['5', '6', '7', '8'].includes(leg.marketBehavior)
            ? leg.selectionKey
            : String(Math.round(leg.line)),
        line: leg.line,
        eventResult: leg.eventResult,
        expected,
        actual,
        status,
      });
    }
  }

  const coverageRate = legsTotal > 0 ? coveredTotal / legsTotal : 0;
  const directSettledLegs = skippedByReason.settled_directly ?? 0;
  const excludedNonScoreLegs =
    directSettledLegs +
    (skippedByReason.manually_graded ?? 0) +
    (skippedByReason.void_or_ungraded_is_win ?? 0) +
    (skippedByReason.confirmation_failed ?? 0) +
    (skippedByReason.no_action ?? 0) +
    (skippedByReason.early_wager_cashout ?? 0);
  const scoreVerifiableLegs = Math.max(0, legsTotal - excludedNonScoreLegs);
  const scoreVerifiableCoverageRate =
    scoreVerifiableLegs > 0 ? coveredTotal / scoreVerifiableLegs : 1;
  return {
    rows,
    summary: {
      legs: legsTotal,
      covered: coveredTotal,
      matched: matchedTotal,
      mismatches: mismatchesTotal,
      pushes: pushesTotal,
      skipped: skippedTotal,
      skippedByReason,
      coverageRate,
      directSettledLegs,
      scoreVerifiableLegs,
      scoreVerifiableCoverageRate,
      byMarket,
    },
  };
}
