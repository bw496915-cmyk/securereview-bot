import { mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { resolveAuditPaths } from '../core/audit-paths.ts';
import { isPlainRecord as isRecord } from '../core/coerce.ts';
import type { CustomerPatternsCache } from './customer-audit.ts';
import { type AuditDomainId, isGsLiveBundleFile } from './domains.ts';
import { detectFantasy402MoneyUnit } from './fantasy402.ts';
import { resolveMarketKind } from './market-registry.ts';
import { baseStemOf, round, round2 } from './math.ts';
export { baseStemOf };
import { americanToDecimal, isGsBuilderBundleFile, type PpmLeg } from './ppm.ts';
import { canonicalSportOf } from './sport-league.ts';
import type { MarketTemplate, NormalizedTicket } from './types.ts';

export { canonicalSportOf };

export type ProfileDomain = AuditDomainId;
export type LegOutcome = 'win' | 'loss' | 'push' | 'void' | 'cashout' | 'pending' | 'other';

/**
 * Unified leg record across gsLive, gsBuilder/PPM and Fantasy402 for profiling & slice analysis.
 *
 * Risk/P&L basis is explicit per leg:
 * - gsLive: ticket bet and groupResult pro-rated per leg (`ticket_pro_rata`), so summing slice
 *   totals across any partition reconciles to ticket P&L without over-counting parlay stakes.
 * - gsBuilder/PPM: leg-scoped `risk` and `result` from PPM export (`leg`).
 * - Fantasy402: OPEN ticker legs only (`open_alloc`, risk = amountWagered/100/legs, net = 0, outcome = pending).
 *   F402 settled W/L is never fabricated.
 */
export interface ProfileLeg {
  domain: ProfileDomain;
  playerId: string;
  agent: string;
  profile: string;
  betType: string;
  ticketId: string;
  legId: string;
  eventId: string;
  sport: string;
  sportId?: string;
  subSport: string;
  leagueId?: string;
  marketId: string;
  marketKind: string;
  marketLabel: string;
  canonicalMarket: string;
  period: string;
  canonicalPeriod: string;
  periodGroup: string;
  odds: number;
  openingOdds: number;
  outcome: LegOutcome;
  riskUsd: number;
  netUsd: number;
  riskBasis: 'leg' | 'ticket_pro_rata' | 'open_alloc';
  evUsd: number | null;
  uncorrelatedOdds: number;
  acceptLatencySec: number | null;
  configuredDelaySec: number | null;
  acceptCode: string;
  acceptAnyMove: boolean;
  supplementalState: string;
  feedSource: string;
  gradeAfterResultSec: number | null;
  betToGradeSec: number | null;
  live: boolean;
  ipAddress: string;
  timestamp: number | null;
}

export interface PipelineClvLeg {
  betId: string;
  playerId: string;
  eventId: string;
  marketId: string;
  period: string;
  offeredOdds: number;
  closingOdds: number;
  clvBps: number;
}

export interface HarvestBreakdownItem {
  key: string;
  n: number;
  riskUsd: number;
  netUsd: number;
}

export interface HarvestProfile {
  customerId: string;
  agentId: string;
  masterAgent: string;
  contextType: string;
  status: string;
  /** Non-zero clvBps from customer-profiles book; 0 is treated as unmeasured in harvest. */
  measuredClvBps: number | null;
  rawClvBps: number | null;
  sharpScore: number | null;
  /** Non-zero delaySeconds from customer-profiles book; 0 is an unmeasured placeholder in harvest. */
  measuredDelaySec: number | null;
  wagerLimitUsd: number | null;
  lifetimeVolumeUsd: number | null;
  lifetimeNetUsd: number | null;
  holdPct: number | null;
  churnHazard: number | null;
  ipSubnet: string;
  sampleTickets: number;
  sampleRiskUsd: number;
  sampleNetUsd: number;
  openPositions: number;
  openRiskUsd: number;
  byLeague: HarvestBreakdownItem[];
  byMarket: Array<{ key: string; n: number; riskUsd: number; netUsd: number }>;
  byChannel: HarvestBreakdownItem[];
  flags: string[];
}

const FUTURES_PERIOD_RE =
  /^(AFC|NFC|CHAMPIONSHIP|FUTURES|FUTURE|SEASON|OUTRIGHT|TOURNAMENT|SERIES|CONFERENCE|DIVISION)$/;

const MATCHUP_TITLE_PERIOD_RE = /\bVS\.?\b|\s@\s/i;

const WORD_NUM_TO_DIGIT: Readonly<Record<string, string>> = {
  FIRST: '1',
  SECOND: '2',
  THIRD: '3',
  FOURTH: '4',
};

export function canonicalPeriodOf(raw: string, periodGroup = ''): string {
  const trimmed = raw.trim();
  const p = trimmed.toUpperCase();
  const pg = periodGroup.trim().toUpperCase();
  if (p && MATCHUP_TITLE_PERIOD_RE.test(trimmed)) return 'UNKNOWN';
  if (
    p === 'M' ||
    p === 'GAME' ||
    p === 'FULL GAME' ||
    p === 'MATCH' ||
    p.startsWith('MATCH (') ||
    p === 'REGULATION' ||
    p === 'REGULATION TIME' ||
    p === '90 MINUTES'
  ) {
    return 'FULL_GAME';
  }
  if (p === 'H1' || p === '1ST HALF' || p === 'FIRST HALF') return '1H';
  if (p === 'H2' || p === '2ND HALF' || p === 'SECOND HALF') return '2H';
  if (p === 'HT' || p === 'HALFTIME' || p === 'HALF TIME') return 'HALF_OTHER';
  if (p === 'Q1' || p === '1ST QUARTER' || p === 'FIRST QUARTER') return 'Q1';
  if (p === 'Q2' || p === '2ND QUARTER' || p === 'SECOND QUARTER') return 'Q2';
  if (p === 'Q3' || p === '3RD QUARTER' || p === 'THIRD QUARTER') return 'Q3';
  if (p === 'Q4' || p === '4TH QUARTER' || p === 'FOURTH QUARTER') return 'Q4';
  if (p === 'OT' || p === 'OVERTIME' || p === 'EXTRA TIME') return 'OT';
  if (/^S\d+$/.test(p)) return 'PERIOD_' + p.slice(1);
  const ordinalUnit = /^(\d+)(?:ST|ND|RD|TH)\s+(?:PERIOD|SET|INNING|MAP|FRAME|ROUND)$/.exec(p);
  if (ordinalUnit) return 'PERIOD_' + ordinalUnit[1];
  const wordUnit = /^(FIRST|SECOND|THIRD|FOURTH)\s+(?:PERIOD|SET|INNING|MAP|FRAME|ROUND)$/.exec(p);
  if (wordUnit) return 'PERIOD_' + (WORD_NUM_TO_DIGIT[wordUnit[1]!] ?? wordUnit[1]!);
  if (FUTURES_PERIOD_RE.test(p)) return 'FUTURES';
  if (pg === 'GAME') return 'FULL_GAME';
  if (pg === 'HALF') return 'HALF_OTHER';
  if (pg === 'PERIOD') return 'PERIOD_OTHER';
  if (pg === 'FUTURES') return 'FUTURES';
  return p || 'UNKNOWN';
}

export function classifyPeriodGroup(
  raw: string,
  canonicalPeriod?: string,
): 'GAME' | 'HALF' | 'PERIOD' | 'FUTURES' | 'UNKNOWN' {
  const cp = canonicalPeriod ?? canonicalPeriodOf(raw);
  if (cp === 'FULL_GAME') return 'GAME';
  if (cp === '1H' || cp === '2H' || cp === 'HALF_OTHER') return 'HALF';
  if (cp === 'FUTURES') return 'FUTURES';
  if (cp === 'UNKNOWN') return 'UNKNOWN';
  if (cp === 'OT' || /^Q[1-4]$/.test(cp) || /^PERIOD_\d+$/.test(cp) || cp === 'PERIOD_OTHER') {
    return 'PERIOD';
  }
  const lower = raw.trim().toLowerCase();
  if (!lower || MATCHUP_TITLE_PERIOD_RE.test(raw)) return 'UNKNOWN';
  if (lower.includes('half')) return 'HALF';
  if (lower === 'game' || lower.startsWith('match')) return 'GAME';
  return 'PERIOD';
}

export function canonicalMarketOf(marketKind: string): string {
  const mk = marketKind.trim().toLowerCase();
  if (mk === 'spread') return 'SPREAD';
  if (mk === 'total') return 'TOTAL';
  if (mk === 'moneyline') return 'MONEYLINE';
  if (mk === 'team_total') return 'TEAM_TOTAL';
  if (mk === 'player_prop') return 'PLAYER_PROP';
  if (mk === 'game_prop' || mk === 'event_prop' || mk === 'period_market') return 'GAME_PROP';
  if (mk === 'outright') return 'OUTRIGHT';
  return mk ? 'OTHER' : 'UNKNOWN';
}

function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function fin(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fin0(v: unknown): number {
  return fin(v) ?? 0;
}

function gsOutcome(isWin: string, state: string, settlement: string): LegOutcome {
  if (isWin === '1') return 'win';
  if (isWin === '0') return 'loss';
  if (isWin === '-1') return 'push';
  if (isWin === '-2') return 'void';
  if (state === '2' || settlement !== 'pending') return 'other';
  return 'pending';
}

function gsBetType(t: NormalizedTicket): string {
  if (t.legCount <= 1 && t.type === '0') return 'straight';
  if (t.hasTeaser) return 'teaser';
  if (t.hasIfBet) return 'if_bet';
  if (t.legCount <= 1) return 'straight';
  return 'parlay';
}

export function gsLiveTicketsToProfileLegs(tickets: readonly NormalizedTicket[]): ProfileLeg[] {
  const out: ProfileLeg[] = [];
  for (const t of tickets) {
    const legCount = Math.max(1, t.legCount || t.legs.length || 1);
    const bet = Number.isFinite(t.bet) && t.bet > 0 ? t.bet : 0;
    const net = Number.isFinite(t.groupResult) ? t.groupResult : 0;
    const betType = gsBetType(t);
    for (const leg of t.legs) {
      const odds = Number.isFinite(leg.odds) && leg.odds > 0 ? leg.odds : 0;
      const openingOdds =
        Number.isFinite(leg.openingOdds) && leg.openingOdds > 0 ? leg.openingOdds : 0;
      out.push({
        domain: 'gslive',
        playerId: t.playerId,
        agent: t.agent,
        profile: t.profile,
        betType,
        ticketId: t.ticketId,
        legId: leg.betId,
        eventId: leg.eventId || t.ticketId,
        sport: canonicalSportOf(leg.sportName || leg.sportGroup),
        ...(leg.sportId ? { sportId: leg.sportId } : {}),
        subSport: (leg.leagueName || '').trim().toUpperCase() || leg.sportGroup,
        ...(leg.leagueId ? { leagueId: leg.leagueId } : {}),
        marketId: leg.marketId,
        marketKind: leg.marketKind,
        marketLabel: leg.marketName || leg.marketKind,
        canonicalMarket: canonicalMarketOf(leg.marketKind),
        period: leg.period,
        canonicalPeriod: canonicalPeriodOf(leg.period, leg.periodGroup),
        periodGroup: leg.periodGroup || 'UNKNOWN',
        odds: round(odds, 3),
        openingOdds: round(openingOdds, 3),
        outcome: gsOutcome(leg.isWin, leg.state, t.settlement),
        riskUsd: round2(bet / legCount),
        netUsd: round(net / legCount, 3),
        riskBasis: 'ticket_pro_rata',
        evUsd: null,
        uncorrelatedOdds: 0,
        acceptLatencySec:
          leg.acceptLatencySeconds !== null && Number.isFinite(leg.acceptLatencySeconds)
            ? round(leg.acceptLatencySeconds, 3)
            : null,
        configuredDelaySec: Number.isFinite(leg.delay) ? round(leg.delay, 3) : null,
        acceptCode: leg.accept,
        acceptAnyMove: leg.accept === '2',
        supplementalState: leg.supplementalConfirmationState,
        feedSource: leg.feedSource,
        gradeAfterResultSec:
          leg.gradeLatencySeconds !== null && Number.isFinite(leg.gradeLatencySeconds)
            ? round(leg.gradeLatencySeconds, 3)
            : null,
        betToGradeSec: null,
        live: leg.live,
        ipAddress: leg.ipAddress,
        timestamp: leg.logTime ?? t.logTime,
      });
    }
  }
  return out;
}

function ppmOutcome(state: string): LegOutcome {
  const s = state.trim().toLowerCase();
  if (s === 'win') return 'win';
  if (s === 'loss' || s === 'lose') return 'loss';
  if (s === 'push') return 'push';
  if (s === 'cancel' || s === 'canceled' || s === 'void') return 'void';
  if (s === 'cashout') return 'cashout';
  if (s === 'pending' || s === '') return 'pending';
  return 'other';
}

function ppmBetType(type: string): string {
  const t = type.trim().toLowerCase();
  if (t === 'straight') return 'straight';
  if (t === 'parlay') return 'parlay';
  return t || 'unknown';
}

export function ppmLegsToProfileLegs(
  legs: readonly PpmLeg[],
  templates: Record<string, MarketTemplate> = {},
): ProfileLeg[] {
  const out: ProfileLeg[] = [];
  for (const leg of legs) {
    const marketKind = resolveMarketKind(leg.marketId, templates[leg.marketId], leg.market);
    const outcome = ppmOutcome(leg.state);
    const odds = Number.isFinite(leg.decimalOdds) && leg.decimalOdds > 0 ? leg.decimalOdds : 0;
    const uncorr =
      leg.uncorrelatedOdds && Number.isFinite(leg.uncorrelatedOdds) && leg.uncorrelatedOdds > 1
        ? leg.uncorrelatedOdds
        : 0;
    const delay = leg.delay !== undefined && Number.isFinite(leg.delay) ? leg.delay : null;
    const betToGrade =
      leg.gradeTime !== null && leg.betTime !== null && leg.gradeTime >= leg.betTime
        ? leg.gradeTime - leg.betTime
        : null;
    const ppmCanonicalPeriod = canonicalPeriodOf(leg.period, leg.period === 'Game' ? 'GAME' : '');
    out.push({
      domain: 'gsbuilder',
      playerId: leg.playerId,
      agent: leg.agent,
      profile: leg.profile,
      betType: ppmBetType(leg.type),
      ticketId: leg.betGroup || leg.ticket || leg.id,
      legId: leg.id,
      eventId: leg.eventId,
      sport: canonicalSportOf(leg.sport),
      ...(leg.sportId ? { sportId: leg.sportId } : {}),
      subSport: (leg.league || '').trim().toUpperCase() || canonicalSportOf(leg.sport),
      ...(leg.leagueId ? { leagueId: leg.leagueId } : {}),
      marketId: leg.marketId,
      marketKind,
      marketLabel: leg.market || marketKind,
      canonicalMarket: canonicalMarketOf(marketKind),
      period: leg.period,
      canonicalPeriod: ppmCanonicalPeriod,
      periodGroup: classifyPeriodGroup(leg.period, ppmCanonicalPeriod),
      odds: round(odds, 3),
      openingOdds: 0,
      outcome,
      riskUsd: round2(fin0(leg.risk)),
      netUsd: round(fin0(leg.result), 3),
      riskBasis: 'leg',
      evUsd: Number.isFinite(leg.ev) ? round(leg.ev, 3) : null,
      uncorrelatedOdds: round(uncorr, 3),
      acceptLatencySec: null,
      configuredDelaySec: delay !== null ? round(delay, 3) : null,
      acceptCode: leg.acceptType,
      acceptAnyMove: false,
      supplementalState: '',
      feedSource: '',
      gradeAfterResultSec: null,
      betToGradeSec: betToGrade !== null ? round(betToGrade, 3) : null,
      live: false,
      ipAddress: leg.ipAddress ?? '',
      timestamp: leg.betTime,
    });
  }
  return out;
}

function f402OddsFromText(text: string): number {
  const m = text.match(/([+-]\d{3,4})(?:\s|$)/g);
  if (!m || m.length === 0) return 0;
  const last = (m[m.length - 1] ?? '').trim();
  const dec = americanToDecimal(last);
  return Number.isFinite(dec) && dec > 1 ? dec : 0;
}

export function f402BundleToProfileLegs(bundle: unknown): ProfileLeg[] {
  if (
    !isRecord(bundle) ||
    !isRecord(bundle.liveWagers) ||
    !Array.isArray(bundle.liveWagers.wagers)
  ) {
    return [];
  }
  const out: ProfileLeg[] = [];
  const moneyUnit = detectFantasy402MoneyUnit(bundle.liveWagers.wagers);
  const moneyDivisor = moneyUnit === 'cents' ? 100 : 1;
  for (const rawW of bundle.liveWagers.wagers) {
    if (!isRecord(rawW)) continue;
    const w = rawW;
    const betType = str(w.wagerType).trim() || 'UNK';
    const legsArr = Array.isArray(w.legs) ? w.legs.filter(isRecord) : [];
    const count = Math.max(1, legsArr.length);
    const wagerRiskUsd = fin0(w.amountWagered) / moneyDivisor;
    const tsRaw = str(w.insertedAt).replace(' ', 'T');
    const tsMs = tsRaw ? Date.parse(tsRaw.endsWith('Z') ? tsRaw : tsRaw + 'Z') : Number.NaN;
    const timestamp = Number.isFinite(tsMs) ? Math.floor(tsMs / 1000) : null;
    const playerId = str(w.customerId).trim();
    const agent = str(w.agentId || w.agentLogin).trim();
    const writer = str(w.writer || w.ticketWriter).trim();
    for (let i = 0; i < legsArr.length; i += 1) {
      const l = legsArr[i]!;
      const period = str(l.period).trim();
      const pickText = str(l.pick) || str(l.raw);
      const f402CanonicalPeriod = canonicalPeriodOf(period, period === 'Game' ? 'GAME' : '');
      const f402MarketKey = 'f402_' + betType.toLowerCase();
      out.push({
        domain: 'fantasy402',
        playerId,
        agent,
        profile: writer,
        betType: betType.toUpperCase(),
        ticketId: str(w.wagerNumber),
        legId: `${str(w.wagerNumber)}:${i + 1}`,
        eventId: str(l.gameNumber) || str(w.wagerNumber),
        sport: canonicalSportOf(str(l.sport)),
        subSport: '',
        marketId: betType,
        marketKind: f402MarketKey,
        marketLabel: `F402 wagerType ${betType}`,
        canonicalMarket: f402MarketKey,
        period,
        canonicalPeriod: f402CanonicalPeriod,
        periodGroup: classifyPeriodGroup(period, f402CanonicalPeriod),
        odds: round(f402OddsFromText(str(l.pick) || pickText), 3),
        openingOdds: 0,
        outcome: 'pending',
        riskUsd: round2(wagerRiskUsd / count),
        netUsd: 0,
        riskBasis: 'open_alloc',
        evUsd: null,
        uncorrelatedOdds: 0,
        acceptLatencySec: null,
        configuredDelaySec: null,
        acceptCode: '',
        acceptAnyMove: false,
        supplementalState: '',
        feedSource: '',
        gradeAfterResultSec: null,
        betToGradeSec: null,
        live: l.live === true || w.live === true,
        ipAddress: '',
        timestamp,
      });
    }
  }
  return out;
}

export function parsePipelineClvRows(rows: readonly Record<string, string>[]): PipelineClvLeg[] {
  const out: PipelineClvLeg[] = [];
  for (const r of rows) {
    const clvRatio = fin(r.clv);
    if (clvRatio === null) continue;
    out.push({
      betId: str(r.betId).trim(),
      playerId: str(r.playerId).trim(),
      eventId: str(r.eventId).trim(),
      marketId: str(r.marketId).trim(),
      period: str(r.period).trim(),
      offeredOdds: fin0(r.offeredOdds),
      closingOdds: fin0(r.closingOdds),
      clvBps: Math.round(clvRatio * 10_000 * 100) / 100,
    });
  }
  return out;
}

function harvestBreakdown(obj: unknown): HarvestBreakdownItem[] {
  if (!isRecord(obj)) return [];
  const items: HarvestBreakdownItem[] = [];
  for (const [key, raw] of Object.entries(obj)) {
    if (!isRecord(raw)) continue;
    items.push({
      key,
      n: fin0(raw.n),
      riskUsd: round2(fin0(raw.riskUsd)),
      netUsd: round2(fin0(raw.netUsd)),
    });
  }
  return items.sort((a, b) => b.riskUsd - a.riskUsd || b.n - a.n).slice(0, 10);
}

export function extractCustomerProfilesHarvest(payload: unknown): {
  generatedAt: string | null;
  rows: HarvestProfile[];
} {
  const root = isRecord(payload) && isRecord(payload.data) ? payload.data : payload;
  if (!isRecord(root) || !Array.isArray(root.profiles)) return { generatedAt: null, rows: [] };
  const generatedAt = typeof root.generatedAt === 'string' ? root.generatedAt : null;
  const rows: HarvestProfile[] = [];
  for (const p of root.profiles) {
    if (!isRecord(p)) continue;
    const customerId = str(p.customerId).trim();
    const agentId = str(p.agentId).trim();
    const masterAgent = str(p.masterAgent).trim();
    if (!customerId) continue;
    if (
      customerId.toUpperCase().startsWith('SYNTH_') ||
      agentId.toUpperCase().startsWith('SYNTH_')
    ) {
      continue;
    }
    const book = isRecord(p.book) ? p.book : {};
    const tickets = isRecord(p.tickets) ? p.tickets : {};
    const positions = Array.isArray(p.positions) ? p.positions.filter(isRecord) : [];
    const rawClv = fin(book.clvBps) ?? fin(p.clvBps);
    const rawDelay = fin(book.delaySeconds) ?? fin(p.delaySeconds);
    const downline = isRecord(p.downline) ? p.downline : {};
    if (str(downline.agentType).toUpperCase().includes('SYNTH')) continue;
    rows.push({
      customerId,
      agentId,
      masterAgent,
      contextType: str(p.contextType).trim(),
      status: str(p.status).trim(),
      // Harvest uses exact 0 as an unmeasured placeholder for clvBps and delaySeconds (99%+ zeros).
      measuredClvBps: rawClv !== null && rawClv !== 0 ? rawClv : null,
      rawClvBps: rawClv,
      sharpScore: fin(book.sharpScore) ?? fin(p.sharpScore),
      measuredDelaySec: rawDelay !== null && rawDelay > 0 ? rawDelay : null,
      wagerLimitUsd: fin(book.wagerLimitUsd),
      lifetimeVolumeUsd: fin(book.lifetimeVolumeUsd),
      lifetimeNetUsd: fin(book.lifetimeNetUsd),
      holdPct: fin(book.holdPct),
      churnHazard: fin(book.churnHazard),
      ipSubnet: str(book.ipSubnet).trim(),
      sampleTickets: fin0(tickets.n),
      sampleRiskUsd: round2(fin0(tickets.riskUsd)),
      sampleNetUsd: round2(fin0(tickets.netUsd)),
      openPositions: positions.length,
      openRiskUsd: round2(positions.reduce((sum, pos) => sum + fin0(pos.risk_usd), 0)),
      byLeague: harvestBreakdown(tickets.byLeague),
      byMarket: harvestBreakdown(tickets.byMarket),
      byChannel: harvestBreakdown(tickets.byChannel),
      flags: Array.isArray(p.flags)
        ? p.flags
            .map((f) => str(f))
            .filter(Boolean)
            .slice(0, 8)
        : [],
    });
  }
  return { generatedAt, rows };
}

export interface ProfilingPathOptions {
  dataDir?: string;
  ppmDir?: string;
  fantasy402Dir?: string;
  r2Dir?: string;
  outDir?: string;
  env?: Record<string, string | undefined>;
  /** Workspace root override for deterministic tests; defaults to the package root. */
  rootDir?: string;
}

export function resolveProfilingPaths(options: ProfilingPathOptions = {}): {
  dataDir: string;
  ppmDir: string;
  fantasy402Dir: string;
  r2Dir: string;
  outDir: string;
} {
  const env = options.env ?? process.env;
  const meta = import.meta as { dir?: string; dirname?: string; url?: string };
  const baseDir =
    meta.dir ?? meta.dirname ?? (meta.url ? dirname(Bun.fileURLToPath(meta.url)) : process.cwd());
  const paths = resolveAuditPaths({
    rootDir: options.rootDir ? resolve(options.rootDir) : join(baseDir, '..', '..'),
    env,
    flags: {
      dataDir: options.dataDir,
      ppmDir: options.ppmDir,
      fantasy402Dir: options.fantasy402Dir,
      r2Dir: options.r2Dir,
      outDir: options.outDir,
    },
  });
  return {
    dataDir: paths.gsLiveDir,
    ppmDir: paths.ppmDir,
    fantasy402Dir: paths.fantasy402Dir,
    r2Dir: paths.r2Dir,
    outDir: paths.outDir,
  };
}

async function fingerprintFiles(
  dir: string,
  matcher: (name: string) => boolean,
): Promise<string[]> {
  try {
    const names = (await readdir(dir)).filter((n) => matcher(n)).sort((a, b) => a.localeCompare(b));
    const rows = await Promise.all(
      names.map(async (name) => {
        const info = await stat(join(dir, name));
        return info.isFile() ? `${name}:${info.size}:${Math.round(info.mtimeMs)}` : null;
      }),
    );
    return rows.filter((part): part is string => part !== null);
  } catch {
    return [];
  }
}

export async function fingerprintProfilingSources(
  paths: { dataDir: string; ppmDir: string; fantasy402Dir: string },
  fromSec: number | null,
  toSec: number | null,
): Promise<string> {
  const [gsFiles, ppmFiles, f402Files] = await Promise.all([
    fingerprintFiles(paths.dataDir, (n) =>
      ((n) =>
        /^(bets-.*\.json|events.*\.json|mt-meta\.json|metadata\.json|price-snapshots.*\.json)$/i.test(
          n,
        ) || isGsLiveBundleFile(n))(n),
    ),
    fingerprintFiles(paths.ppmDir, (n) => /^.*\.csv$/i.test(n) || isGsBuilderBundleFile(n)),
    fingerprintFiles(paths.fantasy402Dir, (n) => /^live-bundle\.json$/i.test(n)),
  ]);
  return new Bun.CryptoHasher('sha256')
    .update(JSON.stringify({ fromSec, toSec, gsFiles, ppmFiles, f402Files }))
    .digest('hex');
}

export interface CachedLegsEnvelope {
  version: 1;
  fingerprint: string;
  builtAt: string;
  legs: ProfileLeg[];
  pipelineClvEntries?: [string, number][];
  pipelineClvLegs?: PipelineClvLeg[];
}

export interface CachedLegsEnvelopeV2 {
  version: 2;
  format: 'columnar';
  fingerprint: string;
  builtAt: string;
  count: number;
  columns: { [K in keyof ProfileLeg]: Array<ProfileLeg[K]> };
  pipelineClvEntries?: [string, number][];
  pipelineClvLegs?: PipelineClvLeg[];
}

const PROFILE_LEG_KEYS: ReadonlyArray<keyof ProfileLeg> = [
  'domain',
  'playerId',
  'agent',
  'profile',
  'betType',
  'ticketId',
  'legId',
  'eventId',
  'sport',
  'subSport',
  'marketId',
  'marketKind',
  'marketLabel',
  'canonicalMarket',
  'period',
  'canonicalPeriod',
  'periodGroup',
  'odds',
  'openingOdds',
  'outcome',
  'riskUsd',
  'netUsd',
  'riskBasis',
  'evUsd',
  'uncorrelatedOdds',
  'acceptLatencySec',
  'configuredDelaySec',
  'acceptCode',
  'acceptAnyMove',
  'supplementalState',
  'feedSource',
  'gradeAfterResultSec',
  'betToGradeSec',
  'live',
  'ipAddress',
  'timestamp',
];

const OPTIONAL_PROFILE_LEG_KEYS: ReadonlyArray<'sportId' | 'leagueId'> = ['sportId', 'leagueId'];

export function encodeCachedProfileLegsEnvelope(
  envelope: CachedLegsEnvelope,
): CachedLegsEnvelopeV2 {
  const n = envelope.legs.length;
  const cols: Record<string, unknown[]> = {};
  for (const key of PROFILE_LEG_KEYS) {
    cols[key] = [];
  }
  for (let i = 0; i < n; i += 1) {
    const leg = envelope.legs[i]!;
    for (const key of PROFILE_LEG_KEYS) {
      cols[key]![i] = leg[key];
    }
  }
  for (const key of OPTIONAL_PROFILE_LEG_KEYS) {
    if (envelope.legs.some((leg) => leg[key] !== undefined)) {
      cols[key] = envelope.legs.map((leg) => leg[key] ?? '');
    }
  }
  const out: CachedLegsEnvelopeV2 = {
    version: 2,
    format: 'columnar',
    fingerprint: envelope.fingerprint,
    builtAt: envelope.builtAt,
    count: n,
    columns: cols as CachedLegsEnvelopeV2['columns'],
  };
  if (envelope.pipelineClvEntries !== undefined) {
    out.pipelineClvEntries = envelope.pipelineClvEntries;
  }
  if (envelope.pipelineClvLegs !== undefined) {
    out.pipelineClvLegs = envelope.pipelineClvLegs;
  }
  return out;
}

export function decodeCachedProfileLegsEnvelope(parsed: unknown): CachedLegsEnvelope | null {
  if (!parsed || !isRecord(parsed)) return null;
  const version = parsed.version;
  const fingerprint = typeof parsed.fingerprint === 'string' ? parsed.fingerprint : '';
  const builtAt = typeof parsed.builtAt === 'string' ? parsed.builtAt : '';
  const pipelineClvEntries = Array.isArray(parsed.pipelineClvEntries)
    ? (parsed.pipelineClvEntries as [string, number][])
    : undefined;
  const pipelineClvLegs = Array.isArray(parsed.pipelineClvLegs)
    ? (parsed.pipelineClvLegs as PipelineClvLeg[])
    : undefined;

  if (version === 1) {
    if (!Array.isArray(parsed.legs)) return null;
    return {
      version: 1,
      fingerprint,
      builtAt,
      legs: parsed.legs as ProfileLeg[],
      pipelineClvEntries,
      pipelineClvLegs,
    };
  }

  if (version === 2 && parsed.format === 'columnar' && isRecord(parsed.columns)) {
    const count =
      typeof parsed.count === 'number' && Number.isInteger(parsed.count) && parsed.count >= 0
        ? parsed.count
        : 0;
    const cols = parsed.columns;
    const legs: ProfileLeg[] = [];
    for (const key of PROFILE_LEG_KEYS) {
      const col = cols[key];
      if (!Array.isArray(col) || col.length < count) return null;
    }
    const cDomain = cols.domain as ProfileLeg['domain'][];
    const cPlayerId = cols.playerId as ProfileLeg['playerId'][];
    const cAgent = cols.agent as ProfileLeg['agent'][];
    const cProfile = cols.profile as ProfileLeg['profile'][];
    const cBetType = cols.betType as ProfileLeg['betType'][];
    const cTicketId = cols.ticketId as ProfileLeg['ticketId'][];
    const cLegId = cols.legId as ProfileLeg['legId'][];
    const cEventId = cols.eventId as ProfileLeg['eventId'][];
    const cSport = cols.sport as ProfileLeg['sport'][];
    const cSportId = Array.isArray(cols.sportId)
      ? (cols.sportId as Array<string | undefined>)
      : null;
    const cSubSport = cols.subSport as ProfileLeg['subSport'][];
    const cLeagueId = Array.isArray(cols.leagueId)
      ? (cols.leagueId as Array<string | undefined>)
      : null;
    const cMarketId = cols.marketId as ProfileLeg['marketId'][];
    const cMarketKind = cols.marketKind as ProfileLeg['marketKind'][];
    const cMarketLabel = cols.marketLabel as ProfileLeg['marketLabel'][];
    const cCanonicalMarket = cols.canonicalMarket as ProfileLeg['canonicalMarket'][];
    const cPeriod = cols.period as ProfileLeg['period'][];
    const cCanonicalPeriod = cols.canonicalPeriod as ProfileLeg['canonicalPeriod'][];
    const cPeriodGroup = cols.periodGroup as ProfileLeg['periodGroup'][];
    const cOdds = cols.odds as ProfileLeg['odds'][];
    const cOpeningOdds = cols.openingOdds as ProfileLeg['openingOdds'][];
    const cOutcome = cols.outcome as ProfileLeg['outcome'][];
    const cRiskUsd = cols.riskUsd as ProfileLeg['riskUsd'][];
    const cNetUsd = cols.netUsd as ProfileLeg['netUsd'][];
    const cRiskBasis = cols.riskBasis as ProfileLeg['riskBasis'][];
    const cEvUsd = cols.evUsd as ProfileLeg['evUsd'][];
    const cUncorrelatedOdds = cols.uncorrelatedOdds as ProfileLeg['uncorrelatedOdds'][];
    const cAcceptLatencySec = cols.acceptLatencySec as ProfileLeg['acceptLatencySec'][];
    const cConfiguredDelaySec = cols.configuredDelaySec as ProfileLeg['configuredDelaySec'][];
    const cAcceptCode = cols.acceptCode as ProfileLeg['acceptCode'][];
    const cAcceptAnyMove = cols.acceptAnyMove as ProfileLeg['acceptAnyMove'][];
    const cSupplementalState = cols.supplementalState as ProfileLeg['supplementalState'][];
    const cFeedSource = cols.feedSource as ProfileLeg['feedSource'][];
    const cGradeAfterResultSec = cols.gradeAfterResultSec as ProfileLeg['gradeAfterResultSec'][];
    const cBetToGradeSec = cols.betToGradeSec as ProfileLeg['betToGradeSec'][];
    const cLive = cols.live as ProfileLeg['live'][];
    const cIpAddress = cols.ipAddress as ProfileLeg['ipAddress'][];
    const cTimestamp = cols.timestamp as ProfileLeg['timestamp'][];
    for (let i = 0; i < count; i += 1) {
      const sportIdVal = cSportId?.[i];
      const leagueIdVal = cLeagueId?.[i];
      legs.push({
        domain: cDomain[i]!,
        playerId: cPlayerId[i]!,
        agent: cAgent[i]!,
        profile: cProfile[i]!,
        betType: cBetType[i]!,
        ticketId: cTicketId[i]!,
        legId: cLegId[i]!,
        eventId: cEventId[i]!,
        sport: cSport[i]!,
        ...(sportIdVal ? { sportId: sportIdVal } : {}),
        subSport: cSubSport[i]!,
        ...(leagueIdVal ? { leagueId: leagueIdVal } : {}),
        marketId: cMarketId[i]!,
        marketKind: cMarketKind[i]!,
        marketLabel: cMarketLabel[i]!,
        canonicalMarket: cCanonicalMarket[i]!,
        period: cPeriod[i]!,
        canonicalPeriod: cCanonicalPeriod[i]!,
        periodGroup: cPeriodGroup[i]!,
        odds: cOdds[i]!,
        openingOdds: cOpeningOdds[i]!,
        outcome: cOutcome[i]!,
        riskUsd: cRiskUsd[i]!,
        netUsd: cNetUsd[i]!,
        riskBasis: cRiskBasis[i]!,
        evUsd: cEvUsd[i]!,
        uncorrelatedOdds: cUncorrelatedOdds[i]!,
        acceptLatencySec: cAcceptLatencySec[i]!,
        configuredDelaySec: cConfiguredDelaySec[i]!,
        acceptCode: cAcceptCode[i]!,
        acceptAnyMove: cAcceptAnyMove[i]!,
        supplementalState: cSupplementalState[i]!,
        feedSource: cFeedSource[i]!,
        gradeAfterResultSec: cGradeAfterResultSec[i]!,
        betToGradeSec: cBetToGradeSec[i]!,
        live: cLive[i]!,
        ipAddress: cIpAddress[i]!,
        timestamp: cTimestamp[i]!,
      });
    }
    return {
      version: 1,
      fingerprint,
      builtAt,
      legs,
      pipelineClvEntries,
      pipelineClvLegs,
    };
  }

  return null;
}

export function legsCachePath(outDir: string): string {
  return join(outDir, 'profiling_legs.json');
}

export async function readCachedProfileLegs(
  outDir: string,
  expectedFingerprint: string,
): Promise<ProfileLeg[] | null> {
  const path = legsCachePath(outDir);
  try {
    const file = Bun.file(path);
    if (!(await file.exists())) return null;
    const decoded = decodeCachedProfileLegsEnvelope(await file.json());
    if (!decoded || decoded.fingerprint !== expectedFingerprint) {
      return null;
    }
    return decoded.legs;
  } catch {
    return null;
  }
}

export async function writeCachedProfileLegs(
  outDir: string,
  envelope: CachedLegsEnvelope,
): Promise<void> {
  const path = legsCachePath(outDir);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, JSON.stringify(encodeCachedProfileLegsEnvelope(envelope)));
}

export interface CustomerProfilesHarvestCacheFile {
  fetchedAt: string;
  generatedAt: string | null;
  sourceKey: string;
  rows: HarvestProfile[];
}

export const HARVEST_CACHE_FILENAME = 'customer-profiles-harvest.json';
export const LEGACY_HARVEST_CACHE_FILENAME = 'customer_profiles_harvest.json';

export function harvestCachePath(outDir: string): string {
  return join(outDir, HARVEST_CACHE_FILENAME);
}

export function legacyHarvestCachePath(outDir: string): string {
  return join(outDir, LEGACY_HARVEST_CACHE_FILENAME);
}

export async function resolveHarvestCacheFile(
  primaryDir: string | undefined,
  legacyFallbackDir?: string,
): Promise<{ path: string; legacyFilename: boolean; fromFallbackDir: boolean } | null> {
  const dirs: Array<{ dir: string; fromFallbackDir: boolean }> = [];
  if (primaryDir) dirs.push({ dir: primaryDir, fromFallbackDir: false });
  if (legacyFallbackDir && legacyFallbackDir !== primaryDir) {
    dirs.push({ dir: legacyFallbackDir, fromFallbackDir: true });
  }
  for (const { dir, fromFallbackDir } of dirs) {
    const canonical = harvestCachePath(dir);
    if (await Bun.file(canonical).exists()) {
      return { path: canonical, legacyFilename: false, fromFallbackDir };
    }
    const legacy = legacyHarvestCachePath(dir);
    if (await Bun.file(legacy).exists()) {
      return { path: legacy, legacyFilename: true, fromFallbackDir };
    }
  }
  return null;
}

export async function readCachedHarvest(
  primaryDir: string,
  legacyFallbackDir?: string,
): Promise<CustomerProfilesHarvestCacheFile | null> {
  // Prefer primaryDir (data/r2), falling back to legacyFallbackDir (e.g. reports/audit/latest).
  const resolved = await resolveHarvestCacheFile(primaryDir, legacyFallbackDir);
  if (!resolved) return null;
  let parsed: CustomerProfilesHarvestCacheFile | null;
  try {
    parsed = (await Bun.file(resolved.path).json()) as CustomerProfilesHarvestCacheFile | null;
  } catch {
    return null;
  }
  if (parsed === null) return null;
  if (resolved.legacyFilename) {
    console.warn(
      `warning: ${LEGACY_HARVEST_CACHE_FILENAME} is deprecated; rename it to ${HARVEST_CACHE_FILENAME}.`,
    );
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.rows)) return null;
  return parsed;
}

export async function writeCachedHarvest(
  outDir: string,
  cache: CustomerProfilesHarvestCacheFile,
): Promise<void> {
  const path = harvestCachePath(outDir);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(cache, null, 2)}\n`);
}

export type { CustomerPatternsCache };
