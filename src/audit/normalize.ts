import {
  getManagerToolsBetTypeName,
  isManagerToolsManualLineWager,
} from './manager-tools-contract.ts';
import { resolveMarketKind } from './market-registry.ts';
import type {
  EventRecord,
  MarketTemplate,
  NormalizedLeg,
  NormalizedTicket,
  RawBet,
  ReportingMetadata,
  TicketSettlement,
} from './types.ts';

export interface MarketContext {
  eventMap: Map<string, EventRecord>;
  metadata: ReportingMetadata;
  marketName(raw: RawBet, details: BetDetails): string;
  marketKind(details: BetDetails, resolvedName: string): string;
  periodName(raw: RawBet): string;
  sportGroup(raw: RawBet): string;
  sportName(raw: RawBet): string;
  leagueName(raw: RawBet): string;
}

export interface BetDetails {
  m: string;
  k: number;
  raw: Record<string, unknown>;
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

export function toNumber(value: unknown): number {
  if (value === null || value === undefined || value === '') return Number.NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function toUnixSeconds(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value > 10_000_000_000 ? Math.floor(value / 1000) : Math.floor(value);
  }
  const text = textOf(value).trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const numeric = Number(text);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : Math.floor(numeric);
  }
  const millis = Date.parse(text);
  if (!Number.isFinite(millis)) return null;
  return Math.floor(millis / 1000);
}

export function parseBetDetails(raw: RawBet): BetDetails {
  const text = raw.betDetails;
  if (typeof text !== 'string' || text.trim() === '') {
    return { m: '', k: Number.NaN, raw: {} };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { m: '', k: Number.NaN, raw: {} };
    }
    const record = parsed as Record<string, unknown>;
    return {
      m: textOf(record.m),
      k: toNumber(record.k),
      raw: record,
    };
  } catch {
    return { m: '', k: Number.NaN, raw: {} };
  }
}

export function getPeriodGroup(period: string): string {
  const normalized = period.trim().toLowerCase();
  if (normalized === 'm') return 'GAME';
  if (normalized === 'h1' || normalized === 'h2' || normalized === 'ht') return 'HALF';
  if (/^s\d+$/.test(normalized)) return 'PERIOD';
  return normalized ? normalized.toUpperCase() : 'UNKNOWN';
}

function lookupMarketOverride(
  markets: Record<string, Record<string, string>> | undefined,
  id: string,
  marketId: string,
): string | undefined {
  if (!markets || !marketId) return undefined;
  const group = markets[id];
  if (!group) return undefined;
  return group[marketId];
}

export function resolveMetadataPeriodName(
  metadata: ReportingMetadata | undefined,
  rawPeriod: string,
  sportId = '',
  leagueId = '',
  displaySportId = '',
): string | undefined {
  const code = rawPeriod.trim();
  if (!code || !metadata) return undefined;
  const leagueHit = leagueId ? metadata.leaguePeriods?.periods?.[leagueId]?.[code] : undefined;
  if (leagueHit) return leagueHit;
  const displayOverrideHit = displaySportId
    ? metadata.sportOverridePeriods?.periods?.[displaySportId]?.[code]
    : undefined;
  if (displayOverrideHit) return displayOverrideHit;
  const sportOverrideHit = sportId
    ? metadata.sportOverridePeriods?.periods?.[sportId]?.[code]
    : undefined;
  if (sportOverrideHit) return sportOverrideHit;
  const syntheticPnHit = displaySportId
    ? metadata.eventsMetadata?.syntheticSports?.[displaySportId]?.pn?.[code]
    : sportId
      ? metadata.eventsMetadata?.syntheticSports?.[sportId]?.pn?.[code]
      : undefined;
  if (syntheticPnHit) return syntheticPnHit;
  const sportPnHit = sportId ? metadata.eventsMetadata?.sports?.[sportId]?.pn?.[code] : undefined;
  if (sportPnHit) return sportPnHit;
  const displayPeriodHit = displaySportId
    ? metadata.sportPeriods?.periods?.[displaySportId]?.[code]
    : undefined;
  if (displayPeriodHit) return displayPeriodHit;
  const sportPeriodHit = sportId ? metadata.sportPeriods?.periods?.[sportId]?.[code] : undefined;
  if (sportPeriodHit) return sportPeriodHit;
  const abbrevHit = sportId ? metadata.sportPeriods?.abbreviations?.[sportId]?.[code] : undefined;
  if (abbrevHit) return abbrevHit;
  return undefined;
}

export function buildMarketContext(
  metadata: ReportingMetadata,
  eventMap: Map<string, EventRecord>,
): MarketContext {
  const leagueMarkets = metadata.leagueMarkets?.markets;
  const sportOverrides = metadata.sportOverrideMarkets?.markets;
  const templates: Record<string, MarketTemplate> = metadata.marketTemplatesById ?? {};
  const simpleNames = metadata.priceDisplay?.simpleMarketNames ?? {};
  const sports = {
    ...metadata.eventsMetadata?.sports,
    ...metadata.eventsMetadata?.syntheticSports,
  };
  const leagues = metadata.eventsMetadata?.leagues ?? {};

  return {
    eventMap,
    metadata,
    marketName(raw: RawBet, details: BetDetails): string {
      const marketId = details.m;
      const leagueId = raw.lID ? String(raw.lID) : '';
      const sportId = raw.sID ? String(raw.sID) : '';
      const displaySportId = raw.displaySportId ? String(raw.displaySportId) : '';
      const fromLeague = lookupMarketOverride(leagueMarkets, leagueId, marketId);
      const fromSport = lookupMarketOverride(sportOverrides, sportId, marketId);
      const fromSyntheticMn =
        marketId && displaySportId
          ? metadata.eventsMetadata?.syntheticSports?.[displaySportId]?.mn?.[marketId]
          : marketId && sportId
            ? metadata.eventsMetadata?.syntheticSports?.[sportId]?.mn?.[marketId]
            : undefined;
      const fromSportMn =
        marketId && sportId
          ? metadata.eventsMetadata?.sports?.[sportId]?.mn?.[marketId]
          : undefined;
      const templateName = marketId ? templates[marketId]?.description : undefined;
      const simple = marketId ? simpleNames[marketId] : undefined;
      const name =
        fromLeague ??
        fromSport ??
        fromSyntheticMn ??
        fromSportMn ??
        templateName ??
        simple ??
        (marketId ? 'MARKET_' + marketId : 'UNKNOWN MARKET');
      return String(name).toUpperCase();
    },
    marketKind(details: BetDetails, resolvedName: string): string {
      const marketId = details.m;
      return resolveMarketKind(marketId, marketId ? templates[marketId] : undefined, resolvedName);
    },
    periodName(raw: RawBet): string {
      const rawPeriod = String(raw.period ?? '').trim();
      if (!rawPeriod) return '';
      const resolved = resolveMetadataPeriodName(
        metadata,
        rawPeriod,
        raw.sID ? String(raw.sID) : '',
        raw.lID ? String(raw.lID) : '',
        raw.displaySportId ? String(raw.displaySportId) : '',
      );
      return resolved ?? (rawPeriod.toLowerCase() === 'm' ? 'Game' : rawPeriod);
    },
    sportGroup(raw: RawBet): string {
      const eventId = raw.eID ? String(raw.eID) : '';
      const event = eventMap.get(eventId);
      if (event) {
        const name = event.isMajorLeague ? event.league : event.sport;
        if (name) return name.toUpperCase();
      }
      const sportId = raw.sID ? String(raw.sID) : '';
      const sport = sports[sportId];
      return String(sport?.n ?? 'SPORT_' + (sportId || 'UNKNOWN')).toUpperCase();
    },
    sportName(raw: RawBet): string {
      const eventId = raw.eID ? String(raw.eID) : '';
      const event = eventMap.get(eventId);
      if (event?.sport) return event.sport.toUpperCase();
      const displaySportId = raw.displaySportId ? String(raw.displaySportId) : '';
      if (displaySportId && sports[displaySportId]?.n) {
        return String(sports[displaySportId]?.n).toUpperCase();
      }
      const leagueId = raw.lID ? String(raw.lID) : '';
      const leagueEntry = leagues[leagueId];
      const fallbackSportId =
        leagueEntry?.platformSport ?? (leagueEntry?.s !== undefined ? String(leagueEntry.s) : '');
      const sportId = raw.sID ? String(raw.sID) : displaySportId || fallbackSportId;
      const sport = sports[sportId];
      return String(sport?.n ?? 'SPORT_' + (sportId || 'UNKNOWN')).toUpperCase();
    },
    leagueName(raw: RawBet): string {
      const eventId = raw.eID ? String(raw.eID) : '';
      const event = eventMap.get(eventId);
      if (event?.league) return event.league.toUpperCase();
      const leagueId = raw.lID ? String(raw.lID) : '';
      const league = leagues[leagueId];
      return String(
        league?.n ?? (leagueId ? 'LEAGUE_' + leagueId : 'UNKNOWN LEAGUE'),
      ).toUpperCase();
    },
  };
}

function hasMeaningfulValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const text = textOf(value).trim().toLowerCase();
  return text !== '' && text !== '0' && text !== 'null' && text !== 'false';
}

function sameRawValue(values: unknown[]): boolean {
  if (values.length <= 1) return true;
  const first = values[0];
  return values.every((value) => textOf(value) === textOf(first));
}

function collectFieldInconsistencies(group: RawBet[]): string[] {
  if (group.length <= 1) return [];
  const checks: Array<[string, unknown[]]> = [
    ['bet', group.map((row) => row.bet)],
    ['toWin', group.map((row) => row.betGroupToWin)],
    ['finalOdds', group.map((row) => row.betGroupFinalOdds)],
    ['groupResult', group.map((row) => row.betGroupResult)],
    ['type', group.map((row) => row.type)],
    ['currency', group.map((row) => row.currency)],
  ];
  return checks.filter(([, values]) => !sameRawValue(values)).map(([name]) => name);
}

function settlementTolerance(bet: number, toWin: number): number {
  const magnitude = Math.max(Math.abs(bet), Math.abs(toWin), 1);
  return Math.max(0.02, magnitude * 0.0001);
}

function classifySettlement(
  state: string,
  bet: number,
  toWin: number,
  groupResult: number,
): TicketSettlement {
  if (state === '3') return 'cashout';
  if (state !== '2') return 'pending';
  if (!Number.isFinite(groupResult)) return 'invalid';
  const tolerance = settlementTolerance(bet, toWin);
  if (Number.isFinite(toWin) && Math.abs(groupResult - toWin) <= tolerance) return 'win';
  if (Number.isFinite(bet) && Math.abs(groupResult + bet) <= tolerance) return 'loss';
  if (Math.abs(groupResult) <= tolerance) return 'push';
  return 'partial';
}

interface ParsedSupplementalConfirmation {
  state: string;
  windowEndMs: number | null;
}

function parseSupplementalConfirmation(value: unknown): ParsedSupplementalConfirmation {
  if (!value) return { state: '', windowEndMs: null };
  let record: Record<string, unknown> | null = null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    record = value as Record<string, unknown>;
  } else {
    const text = textOf(value).trim();
    if (!text) return { state: '', windowEndMs: null };
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        record = parsed as Record<string, unknown>;
      }
    } catch {
      record = null;
    }
  }
  if (!record) return { state: '', windowEndMs: null };
  const state = typeof record.state === 'string' ? record.state.trim().toUpperCase() : '';
  const rawEnd = toNumber(record.windowEndTime);
  const windowEndMs =
    Number.isFinite(rawEnd) && rawEnd > 0
      ? rawEnd > 10_000_000_000
        ? Math.floor(rawEnd)
        : Math.floor(rawEnd * 1000)
      : null;
  return { state, windowEndMs };
}

function parseFreeBetMeta(value: unknown): { freeBetId: string; freeBetName: string } {
  if (!value) return { freeBetId: '', freeBetName: '' };
  let record: Record<string, unknown> | null = null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    record = value as Record<string, unknown>;
  } else {
    const text = textOf(value).trim();
    if (!text) return { freeBetId: '', freeBetName: '' };
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        record = parsed as Record<string, unknown>;
      }
    } catch {
      record = null;
    }
  }
  if (!record) return { freeBetId: '', freeBetName: '' };
  return {
    freeBetId: textOf(record.freeBetId).trim(),
    freeBetName: textOf(record.freeBetName || record.freeBetDisplayName).trim(),
  };
}

function parseLocalLatencySeconds(
  localTimeRaw: unknown,
  refUnixSeconds: number | null,
  maxAbsSeconds = 600,
): number | null {
  if (refUnixSeconds === null || !Number.isFinite(refUnixSeconds)) return null;
  const text = textOf(localTimeRaw).trim();
  if (!text) return null;
  const isoCandidate = text.includes('T')
    ? text.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(text)
      ? text
      : text + 'Z'
    : text.replace(' ', 'T') + 'Z';
  const millis = Date.parse(isoCandidate);
  if (!Number.isFinite(millis)) return null;
  const rawDiff = millis / 1000 - refUnixSeconds;
  const nearestHourOffset = Math.round(rawDiff / 3600) * 3600;
  if (Math.abs(nearestHourOffset) > 14 * 3600) return null;
  const elapsed = rawDiff - nearestHourOffset;
  if (!Number.isFinite(elapsed) || Math.abs(elapsed) > maxAbsSeconds) return null;
  return elapsed;
}

function sequenceOf(raw: RawBet): number {
  const sequence = toNumber(raw.sequenceNumber);
  return Number.isFinite(sequence) ? sequence : Number.MAX_SAFE_INTEGER;
}

function roundRobinAverageOdds(legOdds: readonly number[], rrMask: number): number {
  const n = legOdds.length;
  if (n < 2 || n > 12 || rrMask <= 0) return Number.NaN;
  const sizes: number[] = [];
  for (let size = 2; size <= n; size += 1) {
    if ((rrMask & (1 << (size - 1))) !== 0) sizes.push(size);
  }
  if (sizes.length === 0) return Number.NaN;
  let sumProducts = 0;
  let totalCombos = 0;
  const walk = (start: number, remaining: number, acc: number): void => {
    if (remaining === 0) {
      sumProducts += acc;
      totalCombos += 1;
      return;
    }
    for (let i = start; i <= n - remaining; i += 1) {
      walk(i + 1, remaining - 1, acc * (legOdds[i] ?? 1));
    }
  };
  for (const size of sizes) walk(0, size, 1);
  return totalCombos > 0 ? sumProducts / totalCombos : Number.NaN;
}

export function normalizeTickets(
  rawBets: readonly RawBet[],
  context: MarketContext,
): NormalizedTicket[] {
  const grouped = new Map<string, RawBet[]>();
  for (const raw of rawBets) {
    const key = raw.betGroupId || 'single:' + raw.id;
    const existing = grouped.get(key);
    if (existing) existing.push(raw);
    else grouped.set(key, [raw]);
  }

  const tickets: NormalizedTicket[] = [];
  for (const [ticketId, group] of grouped) {
    const sorted = [...group].sort((a, b) => sequenceOf(a) - sequenceOf(b));
    const first = sorted[0];
    if (!first) continue;

    const legs: NormalizedLeg[] = sorted.map((raw) => {
      const details = parseBetDetails(raw);
      const odds = toNumber(raw.fVal_new);
      const openingOdds = toNumber(raw.fVal);
      const template = context.metadata.marketTemplatesById?.[details.m];
      const rawMarketStyleId = details.raw.ms;
      const marketStyleId = hasMeaningfulValue(rawMarketStyleId)
        ? String(rawMarketStyleId)
        : template?.marketStyleId !== null && template?.marketStyleId !== undefined
          ? String(template.marketStyleId)
          : '';
      const resolvedMarketName = context.marketName(raw, details);
      const logTimeSec = toUnixSeconds(raw.logTime);
      const eventStartSec = toUnixSeconds(raw.eventStartTime);
      const calcTimeSec = toUnixSeconds(raw.calcTime);
      const resultTimeSec = toUnixSeconds(raw.resultTime);
      const acceptLatencySeconds = parseLocalLatencySeconds(raw.acceptTime, logTimeSec, 600);
      const gradeLatencySeconds = parseLocalLatencySeconds(
        raw.gradeTime,
        resultTimeSec ?? calcTimeSec,
        1800,
      );
      const regradeGapSeconds =
        calcTimeSec !== null && resultTimeSec !== null ? calcTimeSec - resultTimeSec : null;
      const supp = parseSupplementalConfirmation(raw.supplementalConfirmation);
      const acceptEpochMs =
        logTimeSec !== null && acceptLatencySeconds !== null
          ? (logTimeSec + acceptLatencySeconds) * 1000
          : null;
      const supplementalMarginSeconds =
        supp.windowEndMs !== null && acceptEpochMs !== null
          ? (supp.windowEndMs - acceptEpochMs) / 1000
          : null;
      const lgRaw = details.raw.lg;
      const hasCorrelatedLegGroup =
        typeof lgRaw === 'object' && lgRaw !== null && !Array.isArray(lgRaw);
      const correlatedLegPairs =
        hasCorrelatedLegGroup && Array.isArray((lgRaw as Record<string, unknown>).s)
          ? ((lgRaw as Record<string, unknown>).s as unknown[]).length
          : 0;
      const isMarketSet = hasMeaningfulValue(details.raw.ms);
      const freeMeta = parseFreeBetMeta(raw.freeBetDetails);
      const rawWagerType =
        raw.wagertype ?? raw.wagerType ?? details.raw.wagertype ?? details.raw.wagerType;
      const parsedWagerType =
        typeof rawWagerType === 'number' && Number.isSafeInteger(rawWagerType)
          ? rawWagerType
          : typeof rawWagerType === 'string' && /^-?\d+$/.test(rawWagerType.trim())
            ? Number(rawWagerType.trim())
            : null;
      const wagerTypeCode =
        parsedWagerType !== null && Number.isSafeInteger(parsedWagerType) ? parsedWagerType : null;
      const hasManualLine = isManagerToolsManualLineWager({
        hasManualLine: raw.hasManualLine ?? details.raw.hasManualLine,
        wagertype: wagerTypeCode ?? rawWagerType,
      });
      return {
        betId: raw.id,
        eventId: raw.eID ? String(raw.eID) : '',
        sportGroup: context.sportGroup(raw),
        sportName: context.sportName(raw),
        leagueName: context.leagueName(raw),
        sportId: raw.sID ? String(raw.sID) : '',
        displaySportId: raw.displaySportId ? String(raw.displaySportId) : '',
        leagueId: raw.lID ? String(raw.lID) : '',
        marketId: details.m,
        marketKind: context.marketKind(details, resolvedMarketName),
        marketName: resolvedMarketName,
        marketTypeCategory: String(raw.marketTypeCategory ?? '').toUpperCase(),
        marketBehavior:
          template?.behavior === null || template?.behavior === undefined
            ? ''
            : String(template.behavior),
        marketIsTotal: template?.isTotal === true,
        marketIsSpread: template?.isSpread === true,
        marketIsMoneyLine: template?.isMoneyLine === true,
        marketIsThreeWay: template?.isThreeWay === true,
        marketIsPlayerProp: template?.isPlayerProp === true,
        marketHasFigure: template?.hasFigure === true,
        ...(marketStyleId ? { marketStyleId } : {}),
        period: String(raw.period ?? '').trim(),
        periodGroup: getPeriodGroup(String(raw.period ?? '')),
        odds: Number.isFinite(odds) && odds > 0 ? odds : Number.NaN,
        openingOdds: Number.isFinite(openingOdds) && openingOdds > 0 ? openingOdds : Number.NaN,
        line: details.k,
        isWin: String(raw.isWin ?? ''),
        result: toNumber(raw.result),
        free: hasMeaningfulValue(raw.freeBetDetails) || hasMeaningfulValue(raw.isFreePlay),
        reversed: hasMeaningfulValue(raw.reversedCredit),
        reversedCreditAmount: hasMeaningfulValue(raw.reversedCredit)
          ? toNumber(raw.reversedCredit)
          : 0,
        reversedCreditTime: toUnixSeconds(raw.reversedCreditTime),
        manualLogExists: hasMeaningfulValue(raw.manualLogExists),
        state: String(raw.state ?? ''),
        logTime: logTimeSec,
        eventStartTime: eventStartSec,
        calcTime: calcTimeSec,
        resultTime: resultTimeSec,
        team1: textOf(raw.team1),
        team2: textOf(raw.team2),
        eventResult: textOf(raw.eventResult),
        selectionKey: textOf(details.raw.sk),
        descriptor: textOf(details.raw.d),
        wagerLimit:
          Number.isFinite(toNumber(details.raw.lim)) && toNumber(details.raw.lim) > 0
            ? toNumber(details.raw.lim)
            : null,
        isAltLine: details.raw.alt === true,
        feedSource: textOf(details.raw.f),
        ipAddress: textOf(raw.ipAddress),
        userGroupId: textOf(raw.userGroupId),
        isSuspectedBot: textOf(raw.isSuspectedBot) === '1',
        live: logTimeSec !== null && eventStartSec !== null && logTimeSec > eventStartSec,
        delay: Number.isFinite(toNumber(raw.delay)) ? toNumber(raw.delay) : 0,
        accept: textOf(raw.accept),
        acceptTimeIso: textOf(raw.acceptTime),
        acceptLatencySeconds,
        gradeTime: textOf(raw.gradeTime),
        gradeLatencySeconds,
        regradeGapSeconds,
        supplementalConfirmationState: supp.state,
        supplementalWindowEndMs: supp.windowEndMs,
        supplementalMarginSeconds,
        hasCorrelatedLegGroup,
        correlatedLegPairs,
        isMarketSet,
        freeBetId: freeMeta.freeBetId,
        freeBetName: freeMeta.freeBetName,
        timeUntilScore: Number.isFinite(toNumber(raw.timeUntilScore))
          ? toNumber(raw.timeUntilScore)
          : null,
        finalUncorrelatedOdds:
          Number.isFinite(toNumber(raw.finalUncorrelatedOdds)) &&
          toNumber(raw.finalUncorrelatedOdds) > 1
            ? toNumber(raw.finalUncorrelatedOdds)
            : Number.NaN,
        adminUser: textOf(raw.adminUser).trim(),
        ...(hasManualLine ? { hasManualLine: true } : {}),
        ...(wagerTypeCode !== null ? { wagerTypeCode } : {}),
      };
    });

    const bet = toNumber(first.bet);
    const toWin = toNumber(first.betGroupToWin);
    const finalOdds = toNumber(first.betGroupFinalOdds);
    const groupResult = toNumber(first.betGroupResult);
    const rawProduct = legs.reduce((product, leg) => {
      if (!Number.isFinite(product) || !Number.isFinite(leg.odds) || leg.odds <= 0) {
        return Number.NaN;
      }
      return product * leg.odds;
    }, 1);
    const rrMask = toNumber(first.rrSizeMap);
    const isRoundRobin =
      legs.length >= 3 &&
      Number.isFinite(rrMask) &&
      rrMask >= 2 &&
      rrMask !== 1 << (legs.length - 1);
    const oddsProduct =
      isRoundRobin && Number.isFinite(rawProduct)
        ? roundRobinAverageOdds(
            legs.map((leg) => leg.odds),
            Math.floor(rrMask),
          )
        : rawProduct;
    const expectedToWin =
      Number.isFinite(bet) && bet > 0 && Number.isFinite(finalOdds) && finalOdds > 1
        ? bet * (finalOdds - 1)
        : Number.NaN;
    const payoutDelta =
      Number.isFinite(toWin) && Number.isFinite(expectedToWin) ? toWin - expectedToWin : Number.NaN;
    const payoutRelDelta =
      Number.isFinite(payoutDelta) && Number.isFinite(expectedToWin)
        ? Math.abs(payoutDelta) / Math.max(Math.abs(expectedToWin), 0.01)
        : Number.NaN;
    const oddsProductRelDelta =
      Number.isFinite(oddsProduct) && Number.isFinite(finalOdds) && finalOdds > 0
        ? Math.abs(oddsProduct - finalOdds) / Math.max(Math.abs(finalOdds), 0.01)
        : Number.NaN;
    const rawStates = sorted.map((row) => String(row.state ?? ''));
    const state = rawStates.every((value) => value === '2')
      ? '2'
      : rawStates.every((value) => value === '3')
        ? '3'
        : (rawStates[0] ?? '');

    const eventTimes = legs
      .map((leg) => leg.eventStartTime)
      .filter((value): value is number => value !== null);
    const logTimes = legs
      .map((leg) => leg.logTime)
      .filter((value): value is number => value !== null);
    const calcTimes = legs
      .map((leg) => leg.calcTime)
      .filter((value): value is number => value !== null);

    const ipAddresses = [...new Set(legs.map((leg) => leg.ipAddress).filter(Boolean))];
    const userGroupIds = [...new Set(legs.map((leg) => leg.userGroupId).filter(Boolean))];
    const legLimits = legs
      .map((leg) => leg.wagerLimit)
      .filter((value): value is number => value !== null && value > 0);
    const offeredLimit = legLimits.length > 0 ? Math.min(...legLimits) : null;
    const isMaxLimit =
      offeredLimit !== null &&
      ((Number.isFinite(bet) && bet >= offeredLimit * 0.95) ||
        (Number.isFinite(toWin) && toWin >= offeredLimit * 0.95));
    const isToWinSized =
      Number.isFinite(toWin) &&
      Number.isFinite(bet) &&
      toWin >= 25 &&
      Math.abs(toWin - Math.round(toWin / 25) * 25) <= 0.05 &&
      Math.abs(bet - Math.round(bet / 5) * 5) >= 0.1;
    const hasAltLine = legs.some((leg) => leg.isAltLine);
    const profiles = [
      ...new Set(sorted.map((row) => String(row.profile ?? '').trim()).filter(Boolean)),
    ];
    const configuredDelay = legs.reduce((max, leg) => Math.max(max, leg.delay), 0);
    const acceptLatencies = legs
      .map((leg) => leg.acceptLatencySeconds)
      .filter((value): value is number => value !== null && Number.isFinite(value));
    const maxAcceptLatencySeconds =
      acceptLatencies.length > 0 ? Math.max(...acceptLatencies) : null;
    const suppStates = [
      ...new Set(legs.map((leg) => leg.supplementalConfirmationState).filter(Boolean)),
    ];
    const supplementalState = suppStates.includes('REJECTED')
      ? 'REJECTED'
      : suppStates.includes('PENDING')
        ? 'PENDING'
        : (suppStates[0] ?? '');
    const feedSources = [...new Set(legs.map((leg) => leg.feedSource).filter(Boolean))];
    const hasCorrelatedSgp = legs.some((leg) => leg.hasCorrelatedLegGroup);
    const hasMarketSet = legs.some((leg) => leg.isMarketSet);
    const eventIds = new Set(legs.map((leg) => leg.eventId).filter(Boolean));
    const sameEventMultiLeg = legs.length > 1 && eventIds.size === 1;
    const sgpEvidence = [
      ...(sameEventMultiLeg ? ['same_event_multi_leg'] : []),
      ...(hasCorrelatedSgp ? ['correlated_leg_group_lg'] : []),
    ];
    const isSameGameParlay = sgpEvidence.length > 0;
    const betType = getManagerToolsBetTypeName(first.type);
    const rawPremium = toNumber(first.betGroupPremiumAwarded);
    const premiumAwarded = Number.isFinite(rawPremium) ? rawPremium : 0;
    const freeCampaigns = [
      ...new Set(legs.map((leg) => leg.freeBetName || leg.freeBetId).filter(Boolean)),
    ];

    tickets.push({
      ticketId,
      playerId: first.partnerUserID || String(first.profile ?? ''),
      userId: String(first.userID ?? ''),
      agent: String(first.agent ?? ''),
      profile: String(first.profile ?? ''),
      profiles,
      currency: String(first.currency ?? 'USD'),
      ticketNumber: String(first.ticketNumber ?? ''),
      legs,
      legCount: legs.length,
      bet,
      toWin,
      finalOdds,
      groupResult,
      oddsProduct,
      expectedToWin,
      payoutDelta,
      payoutRelDelta,
      oddsProductRelDelta,
      state,
      type: String(first.type ?? ''),
      betType,
      isSameGameParlay,
      sgpEvidence,
      isFree: legs.some((leg) => leg.free),
      hasReversal: legs.some((leg) => leg.reversed),
      rrSizeMap: String(first.rrSizeMap ?? ''),
      hasIfBet: hasMeaningfulValue(first.ifBet),
      hasTeaser: hasMeaningfulValue(first.teaserName),
      hasOpenParlay: hasMeaningfulValue(first.openParlay) || hasMeaningfulValue(first.openSpots),
      logTime: logTimes.length > 0 ? Math.min(...logTimes) : null,
      eventStartTime: eventTimes.length > 0 ? Math.min(...eventTimes) : null,
      calcTime: calcTimes.length > 0 ? Math.max(...calcTimes) : null,
      ipAddresses,
      userGroupIds,
      isSuspectedBot: legs.some((leg) => leg.isSuspectedBot),
      offeredLimit,
      isMaxLimit,
      isToWinSized,
      hasAltLine,
      configuredDelay,
      maxAcceptLatencySeconds,
      hasSupplementalTrigger: suppStates.length > 0,
      supplementalState,
      feedSources,
      hasCorrelatedSgp,
      hasMarketSet,
      premiumAwarded,
      freeBetCampaign: freeCampaigns.join(';'),
      fieldInconsistencies: collectFieldInconsistencies(sorted),
      settlement: classifySettlement(state, bet, toWin, groupResult),
    });
  }

  return tickets;
}
