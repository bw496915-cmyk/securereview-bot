import { join } from 'node:path';

import { normalizeAuditDomain } from '../audit/domains.ts';
import type { WinnerBreakdownSummary } from '../audit/winner-breakdowns.ts';
import { toFiniteNumber as num } from '../core/coerce.ts';
import { type CsvRecord, parseCsvRecords } from '../core/csv.ts';
import { numOrNull, optEnum, optInt, optNum, optStr, str, toolPolicy } from './shared.ts';
import { AuditToolInputError } from './types.ts';

export interface WinnersStoreSlice {
  winnerBreakdownRows: CsvRecord[];
  winnerBreakdownSummary: WinnerBreakdownSummary | null;
}

type WinnersSortBy =
  'playerNetUsd' | 'winRate' | 'bookHoldPct' | 'count' | 'riskUsd' | 'openRiskUsd';

interface ParsedWinnersQuery {
  dimension: string;
  domain: string;
  channel: string | undefined;
  betType: string | undefined;
  subSport: string | undefined;
  marketId: string | undefined;
  sortBy: WinnersSortBy;
  sortOrder: 'desc' | 'asc';
  policyId: string;
  policyWinnerMinCount: number;
  minCount: number;
  limit: number;
}

export function mapWinnerRow(r: CsvRecord): Record<string, unknown> {
  return {
    dimension: str(r.dimension),
    domain: str(r.domain),
    sliceKey: str(r.sliceKey),
    marketLabel: str(r.marketLabel),
    channel: str(r.channel),
    betType: str(r.betType),
    subSport: str(r.subSport),
    marketId: str(r.marketId),
    metricScope: str(r.metricScope),
    unitBasis: str(r.unitBasis),
    count: num(r.count),
    wins: numOrNull(r.wins),
    losses: numOrNull(r.losses),
    winRate: numOrNull(r.winRate),
    riskUsd: numOrNull(r.riskUsd),
    playerNetUsd: numOrNull(r.playerNetUsd),
    bookHoldPct: numOrNull(r.bookHoldPct),
    openTickets: num(r.openTickets),
    openRiskUsd: num(r.openRiskUsd),
    openToWinUsd: num(r.openToWinUsd),
    evSumUsd: numOrNull(r.evSumUsd),
    distinctTickets: num(r.distinctTickets),
    customers: num(r.customers),
    sampleFlag: str(r.sampleFlag),
  };
}

function parseWinnersQueryInput(input: Record<string, unknown> = {}): ParsedWinnersQuery {
  const dimensions = [
    'domain',
    'channel',
    'betType',
    'subSport',
    'marketId',
    'subSport_betType',
    'channel_betType',
    'channel_subSport',
    'subSport_marketId',
  ];
  const dimension = optEnum(input, 'dimension', dimensions, '');
  const rawDomain = optStr(input, 'domain', 30)?.toLowerCase();
  const domain = rawDomain && rawDomain !== 'all' ? (normalizeAuditDomain(rawDomain) ?? '') : '';
  if (rawDomain && rawDomain !== 'all' && !domain) {
    throw new AuditToolInputError('"domain" must be gslive, gsbuilder, fantasy402 or all');
  }
  const channel = optStr(input, 'channel', 80)?.toLowerCase();
  const betType = optStr(input, 'betType', 60)?.toLowerCase();
  const subSport = optStr(input, 'subSport', 60)?.toLowerCase();
  const marketId = optStr(input, 'marketId', 40);
  const sortBy = optEnum(
    input,
    'sortBy',
    ['playerNetUsd', 'winRate', 'bookHoldPct', 'count', 'riskUsd', 'openRiskUsd'],
    'playerNetUsd',
  ) as WinnersSortBy;
  const sortOrder = optEnum(input, 'sortOrder', ['desc', 'asc'], 'desc') as 'desc' | 'asc';
  const { policy } = toolPolicy(input);
  const minCount = optNum(input, 'minCount', 0, 1_000_000_000, policy.winnerMinCount) ?? 0;
  const limit = optInt(input, 'limit', 1, 200, 25);
  return {
    dimension,
    domain,
    channel,
    betType,
    subSport,
    marketId,
    sortBy,
    sortOrder,
    policyId: policy.id,
    policyWinnerMinCount: policy.winnerMinCount,
    minCount,
    limit,
  };
}

function formatWinnersResponse(
  store: WinnersStoreSlice,
  parsed: ParsedWinnersQuery,
  rows: readonly CsvRecord[],
  totalMatched: number,
): Record<string, unknown> {
  const s = store.winnerBreakdownSummary;
  return {
    filters: {
      dimension: parsed.dimension || null,
      domain: parsed.domain || null,
      channel: parsed.channel ?? null,
      betType: parsed.betType ?? null,
      subSport: parsed.subSport ?? null,
      marketId: parsed.marketId ?? null,
      sortBy: parsed.sortBy,
      sortOrder: parsed.sortOrder,
      minCount: parsed.minCount,
      limit: parsed.limit,
    },
    totalMatched,
    returned: Math.min(parsed.limit, totalMatched),
    policy: { profile: parsed.policyId, winnerMinCount: parsed.policyWinnerMinCount },
    windowText: s?.windowText ?? null,
    domainCards: s?.domainCards ?? [],
    subSportComparison: s?.subSportComparison ?? [],
    basisNotes: s?.basisNotes ?? [],
    sourceWarnings: s?.sourceWarnings ?? [],
    rows: rows.slice(0, parsed.limit).map(mapWinnerRow),
  };
}

export async function loadWinnersFromOutDir(outDir: string): Promise<WinnersStoreSlice> {
  const csvFile = Bun.file(join(outDir, 'winner_breakdowns.csv'));
  const summaryFile = Bun.file(join(outDir, 'winner_breakdowns_summary.json'));
  const [winnerBreakdownRows, winnerBreakdownSummary] = await Promise.all([
    csvFile.exists().then(async (ok) => (ok ? parseCsvRecords(await csvFile.text()) : [])),
    summaryFile.exists().then(async (ok) => {
      if (!ok) return null;
      try {
        return (await summaryFile.json()) as WinnerBreakdownSummary;
      } catch {
        return null;
      }
    }),
  ]);
  return { winnerBreakdownRows, winnerBreakdownSummary };
}

export function queryWinners(
  store: WinnersStoreSlice,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const parsed = parseWinnersQueryInput(input);
  const filtered = store.winnerBreakdownRows.filter((r) => {
    if (parsed.dimension && str(r.dimension) !== parsed.dimension) return false;
    if (parsed.domain && str(r.domain) !== parsed.domain) return false;
    if (
      parsed.channel &&
      !(
        str(r.channel).toLowerCase().includes(parsed.channel) ||
        str(r.sliceKey).toLowerCase().includes(parsed.channel)
      )
    ) {
      return false;
    }
    if (parsed.betType && !str(r.betType).toLowerCase().includes(parsed.betType)) return false;
    if (parsed.subSport && !str(r.subSport).toLowerCase().includes(parsed.subSport)) return false;
    if (
      parsed.marketId &&
      str(r.marketId) !== parsed.marketId &&
      str(r.sliceKey) !== parsed.marketId
    ) {
      return false;
    }
    if (num(r.count) < parsed.minCount) return false;
    return true;
  });

  const sign = parsed.sortOrder === 'desc' ? -1 : 1;
  const metricVal = (r: CsvRecord): number => {
    const n = numOrNull(r[parsed.sortBy]);
    if (n === null) return parsed.sortOrder === 'desc' ? -Number.MAX_VALUE : Number.MAX_VALUE;
    return n;
  };
  const sorted = [...filtered].sort((a, b) => {
    const diff = (metricVal(a) - metricVal(b)) * sign;
    return diff !== 0 ? diff : str(a.sliceKey).localeCompare(str(b.sliceKey));
  });

  return formatWinnersResponse(store, parsed, sorted, sorted.length);
}
