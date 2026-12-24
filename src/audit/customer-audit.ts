import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';

import {
  escapeHtmlBasic,
  isPlainRecord as isRecord,
  toFiniteNumber as num,
} from '../core/coerce.ts';
import { formatMoney as money } from '../core/format-math.ts';
import { callBookdeskOpsTool } from '../mcp/client.ts';
import type { McpEnv } from '../mcp/types.ts';
import { writeTextAtomic } from './atomic-write.ts';
import { toCsv } from './csv.ts';
import {
  buildCustomerAuditByDomain,
  buildCustomerDomainRatings,
  CUSTOMER_DOMAIN_RATING_COLUMNS,
  type CustomerAuditDomainCoverage,
} from './domain-ratings.ts';
import { getF402FlagCounts } from './fantasy402.ts';
import { round2 } from './math.ts';

/**
 * customer-patterns is produced on a 15-minute cadence. A snapshot older than one hour
 * is not "current behaviour": its styles/CLV/sharp-axis/ring fields must not add score
 * or emit rules until a fresh snapshot is loaded (fail closed).
 */
const CUSTOMER_PATTERNS_MAX_AGE_MS = 60 * 60_000;

export interface Fantasy402CustomerAuditSlice {
  summary: { asOf: string };
  players: Array<{
    playerId: string;
    agent: string;
    wagers: number;
    openRisk: number;
    flagsCount: number;
    customerFlagsCount?: number;
    contextFlagsCount?: number;
    alertWriterWagers: number;
    blockedWriterWagers: number;
    crossWriterWagers: number;
    flagRules: string;
  }>;
  flags: Array<{ rule: string; playerIds: string }>;
}

export interface CustomerPatternRow {
  customerId?: unknown;
  agentId?: unknown;
  masterAgentId?: unknown;
  styles?: unknown;
  sharpAxisScore?: unknown;
  volumeAxisScore?: unknown;
  clvBps?: unknown;
  betCount?: unknown;
  handleUsd?: unknown;
  netUsd?: unknown;
  holdPct?: unknown;
  liveSharePct?: unknown;
  lastBetAt?: unknown;
  ringClusterId?: unknown;
  [key: string]: unknown;
}

export interface CustomerPatternsCache {
  generatedAt: string | null;
  uploadedAt: string | null;
  windowDays: number;
  rowCount: number;
  rows: CustomerPatternRow[];
}

export interface CustomerAuditRuleInfo {
  label: string;
  description: string;
}

export const CUSTOMER_RULE_INFO: Record<string, CustomerAuditRuleInfo> = {
  book_alert_clean_elsewhere: {
    label: 'Book ALERT/BLOCKED, active & clean on other book',
    description:
      'Routed to fantasy402 ALERT/BLOCKED writer, active on gsLive and/or gsBuilder, and not flagged (low/med/high) on either (true cross-book blind spot)',
  },
  f402_alert_only_unlinked: {
    label: 'F402 ALERT/BLOCKED only (absent on gsLive/gsB)',
    description:
      'Routed to fantasy402 ALERT/BLOCKED writer and absent from both gsLive and gsBuilder — F402-only, NOT verified clean on other books',
  },
  cross_domain_flagged: {
    label: 'Multi-domain flagged',
    description:
      'Flagged (low/med/high severity) or carrying customer-targeted fantasy402 rule flags across 2+ of gsLive, gsBuilder, and fantasy402',
  },
  closing_line_sharp: {
    label: 'Closing-line / sharp CLV profile',
    description:
      'closing_line_sharp or key-number style, or CLV >= 300 bps corroborated by sharpAxis >= 50 in customer-patterns window',
  },
  ring_cluster_member: {
    label: 'Ring / cluster member',
    description: 'Member of a customer-patterns ringClusterId or gsLive linkage ring cluster',
  },
  cross_domain_unthrottled: {
    label: 'Sharp flow without throttle',
    description:
      'Flagged/sharp customer on unthrottled gsLive template or >=2 cross-writer tickets into F402',
  },
  f402_opposite_side_flags: {
    label: 'Opposite-side rule flag',
    description:
      'Appears in a resolved fantasy402 opposite-side rule flag (same or across customers)',
  },
  f402_clone_or_replay: {
    label: 'F402 clone / batch-replay flag',
    description: 'Resolved fantasy402 clone_bet or batch_replay rule flag on open wager patterns',
  },
  settlement_or_profile_anomaly: {
    label: 'Regrade / profile switch signals',
    description:
      'gsLive custom risk profile switch, >=8 supplemental rejections, or >=12 regrade/clawback legs (top-tail outliers)',
  },
  statistical_edge_gslive: {
    label: 'gsLive statistical edge',
    description: 'gsLive severity screen triggered at low/medium/high statistical or CUSUM screen',
  },
  ev_hunter_ppm: {
    label: 'gsBuilder +EV hunter',
    description: 'Matches gsBuilder ev_hunter qualification channel (net positive book EV sum > 0)',
  },
};

export type CustomerAuditTier = 'high' | 'medium' | 'watch' | 'none';

export type CustomerAuditRow = {
  customerId: string;
  agent: string;
  masterAgent: string;
  baseStem: string;
  domainsCount: number;
  inGsLive: string;
  inGsBuilder: string;
  inF402Live: string;
  inCustomerPatterns: string;
  cpStyles: string;
  cpSharpAxis: number;
  cpClvBps: string | number;
  cpBetCount: number;
  cpHandleUsd: number;
  cpNetUsd: string | number;
  cpHoldPct: string | number;
  cpPnlConsistent: string;
  cpBetCountCapped: string;
  cpLastBetAt: string;
  cpRingId: string;
  gsSeverity: string;
  gsTickets: number;
  gsProfit: number;
  gsWinZ: number;
  gsThrottle: string;
  gsMaxDelaySec: number;
  gsSuppRejected: number;
  gsRegrades: number;
  gsProfileSwitched: string;
  gsRingId: string;
  ppmSeverity: string;
  ppmLegs: number;
  ppmProfit: number;
  ppmPosEvLegs: number;
  f402Wagers: number;
  f402OpenRisk: number;
  f402AlertWagers: number;
  f402BlockedWagers: number;
  f402CrossWriterWagers: number;
  f402Flags: number;
  f402ContextFlags: number;
  f402Rules: string;
  auditScore: number;
  tier: string;
  ruleCount: number;
  rules: string;
  reasons: string;
  priorityRank: number;
};

export const CUSTOMER_AUDIT_COLUMNS: readonly (keyof CustomerAuditRow)[] = [
  'priorityRank',
  'customerId',
  'agent',
  'masterAgent',
  'tier',
  'auditScore',
  'ruleCount',
  'rules',
  'reasons',
  'domainsCount',
  'inGsLive',
  'inGsBuilder',
  'inF402Live',
  'inCustomerPatterns',
  'baseStem',
  'cpStyles',
  'cpSharpAxis',
  'cpClvBps',
  'cpBetCount',
  'cpHandleUsd',
  'cpNetUsd',
  'cpHoldPct',
  'cpPnlConsistent',
  'cpBetCountCapped',
  'cpLastBetAt',
  'cpRingId',
  'gsSeverity',
  'gsTickets',
  'gsProfit',
  'gsWinZ',
  'gsThrottle',
  'gsMaxDelaySec',
  'gsSuppRejected',
  'gsRegrades',
  'gsProfileSwitched',
  'gsRingId',
  'ppmSeverity',
  'ppmLegs',
  'ppmProfit',
  'ppmPosEvLegs',
  'f402Wagers',
  'f402OpenRisk',
  'f402AlertWagers',
  'f402BlockedWagers',
  'f402CrossWriterWagers',
  'f402Flags',
  'f402ContextFlags',
  'f402Rules',
];

export interface CustomerWagersByStateInfo {
  windowText: string;
  capturedAt: string | null;
  wagers: number;
  wagerRisk: number;
  legRisk: number;
  legResult: number;
  winResultNonPositive: number;
  loseResultNonNegative: number;
  gradeLagP50: number | null;
  gradeLagP90: number | null;
}

export interface CustomerAuditSummary {
  generatedAt: string;
  totalCustomers: number;
  flaggedOrWatchCustomers: number;
  byTier: { high: number; medium: number; watch: number; none: number };
  byRule: Record<string, number>;
  bookAlertCleanElsewhereCount: number;
  f402AlertOnlyUnlinkedCount: number;
  crossDomainFlaggedCount: number;
  closingLineSharpCount: number;
  ringCustomerCount: number;
  unthrottledSharpCount: number;
  customerPatternsGeneratedAt: string | null;
  customerPatternsUploadedAt: string | null;
  customerPatternsAgeDays: number | null;
  customerPatternsStale: boolean;
  customerPatternsWindowDays: number;
  customerPatternsMaxBetCount: number | null;
  customerPatternsCappedBetCountRows: number;
  customerPatternsPnlCheckedRows: number;
  customerPatternsPnlInconsistentRows: number;
  f402TickerAsOf: string | null;
  wagersByState: CustomerWagersByStateInfo | null;
  sourceWarnings: string[];
  byDomain?: Record<string, CustomerAuditDomainCoverage>;
  topAgentsByHigh: Array<{
    agent: string;
    highCount: number;
    mediumCount: number;
    totalCustomers: number;
  }>;
}

export interface CustomerAuditReport {
  summary: CustomerAuditSummary;
  rows: CustomerAuditRow[];
}

export interface CustomerAuditBuildInput {
  customerPatterns: CustomerPatternsCache | null;
  wagersByState: Record<string, unknown> | null;
  fantasy402Report: Fantasy402CustomerAuditSlice;
  gsLivePlayers: ReadonlyMap<string, object>;
  gsBetlog: ReadonlyMap<string, object>;
  gsPatterns: ReadonlyMap<string, object>;
  gsBuilderPlayers: ReadonlyMap<string, object>;
  /**
   * Source-coverage gate supplied by the audit runner. Defaults to all feeds
   * fresh so direct callers/tests keep their existing semantics; the runner
   * passes the actual per-feed coverage status so stale feeds cannot score.
   */
  coverageGate?: {
    gsLive?: boolean;
    gsBuilder?: boolean;
    f402?: boolean;
    customerPatterns?: boolean;
  };
}

function str(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v.trim() || fallback;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
}

function isSevFlagged(sev: string): boolean {
  const s = sev.trim().toLowerCase();
  return s === 'low' || s === 'medium' || s === 'high';
}

function baseStemOf(id: string): string {
  const u = id.trim().toUpperCase();
  const s = u.replace(/_\d+$/, '');
  return s || u;
}

function lookupMap(
  map: ReadonlyMap<string, object>,
  key: string,
): Record<string, unknown> | undefined {
  const value = map.get(key) ?? map.get(key.toUpperCase());
  return isRecord(value) ? value : undefined;
}

function extractWagersByStateInfo(
  raw: Record<string, unknown> | null,
): CustomerWagersByStateInfo | null {
  if (!raw) return null;
  const totals = isRecord(raw.totals) ? raw.totals : {};
  const quality = isRecord(raw.quality) ? raw.quality : {};
  const coherence = isRecord(quality.coherenceViolations) ? quality.coherenceViolations : {};
  const lag = isRecord(quality.gradeLagMinutes) ? quality.gradeLagMinutes : {};
  const win = isRecord(raw.window) ? raw.window : {};
  const wagers = num(totals.wagers) || num(quality.distinctWagers);
  if (!Object.keys(totals).length && !wagers) return null;
  const from = str(win.observedStart);
  const to = str(win.observedEnd);
  return {
    windowText: from && to ? `${from.slice(0, 16)} → ${to.slice(0, 16)} UTC` : 'window n/a',
    capturedAt: str(raw.capturedAt) || str(raw.generatedAt) || null,
    wagers,
    wagerRisk: round2(num(totals.wagerRisk)),
    legRisk: round2(num(totals.legRisk)),
    legResult: round2(num(totals.legResult)),
    winResultNonPositive: num(coherence.winResultNonPositive),
    loseResultNonNegative: num(coherence.loseResultNonNegative),
    gradeLagP50: lag.p50 === null || lag.p50 === undefined ? null : num(lag.p50),
    gradeLagP90: lag.p90 === null || lag.p90 === undefined ? null : num(lag.p90),
  };
}

export interface CustomerPatternsQuality {
  maxBetCount: number | null;
  betCountCap: number | null;
  cappedBetCountRows: number;
  pnlCheckedRows: number;
  pnlInconsistentRows: number;
  warnings: string[];
}

export function analyzeCustomerPatternsQuality(cp: CustomerPatternsCache | null): {
  quality: CustomerPatternsQuality;
  byId: Map<string, { pnlConsistent: string; betCountCapped: string }>;
} {
  const byId = new Map<string, { pnlConsistent: string; betCountCapped: string }>();
  if (!cp || cp.rows.length === 0) {
    return {
      quality: {
        maxBetCount: null,
        betCountCap: null,
        cappedBetCountRows: 0,
        pnlCheckedRows: 0,
        pnlInconsistentRows: 0,
        warnings: [],
      },
      byId,
    };
  }

  // Detect a hard betCount ceiling: a high maximum (>=16) with multiple rows sitting exactly on it and none above.
  const betCountFreq = new Map<number, number>();
  let maxBetCount = 0;
  for (const r of cp.rows) {
    const b = num(r.betCount);
    if (b > maxBetCount) maxBetCount = b;
    betCountFreq.set(b, (betCountFreq.get(b) ?? 0) + 1);
  }
  const betCountCap =
    maxBetCount >= 16 && (betCountFreq.get(maxBetCount) ?? 0) >= 5 ? maxBetCount : null;
  const cappedBetCountRows = betCountCap !== null ? (betCountFreq.get(betCountCap) ?? 0) : 0;

  const isFin = (v: unknown): boolean =>
    v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

  let pnlCheckedRows = 0;
  let pnlInconsistentRows = 0;
  for (const r of cp.rows) {
    const id = str(r.customerId).toUpperCase();
    let pnlConsistent = '';
    if (isFin(r.handleUsd) && isFin(r.netUsd) && isFin(r.holdPct) && num(r.handleUsd) > 0) {
      pnlCheckedRows += 1;
      const handle = num(r.handleUsd);
      const netRaw = num(r.netUsd);
      const hold = num(r.holdPct);
      // Accept either customer-return sign or book-hold sign, and netUsd expressed in dollars or cents.
      const candidates = [
        (netRaw / handle) * 100,
        (-netRaw / handle) * 100,
        (netRaw / 100 / handle) * 100,
        (-netRaw / 100 / handle) * 100,
      ];
      const consistent = candidates.some(
        (c) => Math.abs(c - hold) <= Math.max(0.6, Math.abs(hold) * 0.06),
      );
      pnlConsistent = consistent ? 'true' : 'false';
      if (!consistent) pnlInconsistentRows += 1;
    }
    const betCountCapped =
      betCountCap !== null && num(r.betCount) >= betCountCap ? 'true' : 'false';
    if (id) byId.set(id, { pnlConsistent, betCountCapped });
  }

  const warnings: string[] = [];
  if (betCountCap !== null) {
    warnings.push(
      `customer-patterns betCount hits a hard ceiling at ${betCountCap} for ${cappedBetCountRows} accounts (zero rows above ${betCountCap}) — betCount is a capped sample, NOT total 30-day tickets. Do not compute per-ticket averages from it.`,
    );
  }
  if (pnlCheckedRows >= 5 && pnlInconsistentRows / pnlCheckedRows >= 0.5) {
    warnings.push(
      `customer-patterns P&L fields do not reconcile: holdPct disagrees with netUsd/handleUsd (under both dollars and cents, and either sign convention) on ${pnlInconsistentRows} of ${pnlCheckedRows} non-null rows — upstream unit/window mismatch. netUsd is kept raw in CSV (cpPnlConsistent='false') and NOT shown as dollar P&L.`,
    );
  }
  return {
    quality: {
      maxBetCount: maxBetCount > 0 ? maxBetCount : null,
      betCountCap,
      cappedBetCountRows,
      pnlCheckedRows,
      pnlInconsistentRows,
      warnings,
    },
    byId,
  };
}

export function buildCustomerAuditReport(input: CustomerAuditBuildInput): CustomerAuditReport {
  const cpRows = input.customerPatterns?.rows ?? [];
  const cpById = new Map<string, CustomerPatternRow>();
  for (const r of cpRows) {
    const id = str(r.customerId).toUpperCase();
    if (id) cpById.set(id, r);
  }
  const cpGeneratedAt = input.customerPatterns?.generatedAt ?? null;
  const cpGeneratedMs = cpGeneratedAt ? Date.parse(cpGeneratedAt) : Number.NaN;
  const cpAgeDays =
    cpGeneratedAt && Number.isFinite(cpGeneratedMs)
      ? Math.round(((Date.now() - cpGeneratedMs) / 86_400_000) * 100) / 100
      : null;
  const cpStale =
    Boolean(input.customerPatterns) &&
    (!Number.isFinite(cpGeneratedMs) || Date.now() - cpGeneratedMs > CUSTOMER_PATTERNS_MAX_AGE_MS);
  const gate = {
    gsLive: input.coverageGate?.gsLive !== false,
    gsBuilder: input.coverageGate?.gsBuilder !== false,
    f402: input.coverageGate?.f402 !== false,
    customerPatterns: input.coverageGate?.customerPatterns !== false,
  };
  // Missing snapshot ⇒ nothing to score. Stale snapshot ⇒ same (fail closed).
  const cpScorable = Boolean(input.customerPatterns) && !cpStale && gate.customerPatterns;

  // Customer IDs flagged inside resolved fantasy402 opposite-side flags
  const oppositeAcrossIds = new Set<string>();
  const oppositeSameIds = new Set<string>();
  for (const f of input.fantasy402Report.flags) {
    const isAcross = f.rule === 'opposite_sides_across_customers';
    const isSame = f.rule === 'opposite_sides_same_customer';
    if (!isAcross && !isSame) continue;
    for (const pid of f.playerIds.split(';')) {
      const k = pid.trim().toUpperCase();
      if (!k) continue;
      if (isAcross) oppositeAcrossIds.add(k);
      if (isSame) oppositeSameIds.add(k);
    }
  }

  const universe = new Set<string>();
  for (const k of cpById.keys()) universe.add(k);
  for (const r of input.fantasy402Report.players) {
    const k = r.playerId.toUpperCase();
    if (k) universe.add(k);
  }
  for (const k of input.gsLivePlayers.keys()) universe.add(k.toUpperCase());
  for (const k of input.gsBuilderPlayers.keys()) universe.add(k.toUpperCase());
  universe.delete('');

  const f402PlayerMap = new Map<string, (typeof input.fantasy402Report.players)[number]>();
  for (const p of input.fantasy402Report.players) f402PlayerMap.set(p.playerId.toUpperCase(), p);
  const { quality: cpQuality, byId: cpQualityById } = analyzeCustomerPatternsQuality(
    input.customerPatterns,
  );

  const rows: CustomerAuditRow[] = [];
  for (const key of universe) {
    const cp = cpById.get(key);
    const gs = lookupMap(input.gsLivePlayers, key);
    const bet = lookupMap(input.gsBetlog, key);
    const pat = lookupMap(input.gsPatterns, key);
    const ppm = lookupMap(input.gsBuilderPlayers, key);
    const f402 = f402PlayerMap.get(key);

    const customerId =
      str(cp?.customerId) || str(f402?.playerId) || str(gs?.playerId) || str(ppm?.playerId) || key;
    const agent = str(cp?.agentId) || str(f402?.agent) || str(gs?.agent) || str(ppm?.agent) || '—';
    const masterAgent = str(cp?.masterAgentId);

    const styles =
      cp && Array.isArray(cp.styles) ? cp.styles.map((s) => str(s)).filter(Boolean) : [];
    const stylesJoined = styles.join(';');
    const cpRing = cpScorable ? str(cp?.ringClusterId) : '';
    const gsRing = str(bet?.ringClusterId) || str(pat?.ringClusterId);

    const gsSeverity = gs ? str(gs.severity, 'none') : 'absent';
    const ppmSeverity = ppm ? str(ppm.severity, 'none') : 'absent';
    const gsFlagged = isSevFlagged(gsSeverity);
    const ppmFlagged = isSevFlagged(ppmSeverity);
    const fCounts = f402 ? getF402FlagCounts(f402) : { customer: 0, context: 0 };
    const f402Flags = fCounts.customer;
    const f402ContextFlags = fCounts.context;
    const f402Flagged = f402Flags > 0;

    const f402Alert = f402 ? num(f402.alertWriterWagers) : 0;
    const f402Blocked = f402 ? num(f402.blockedWriterWagers) : 0;
    const f402CrossWriter = f402 ? num(f402.crossWriterWagers) : 0;
    const gsThrottle = bet ? str(bet.throttleStatus) : '';
    const psRaw = bet ? bet.profileSwitched : undefined;
    const gsProfileSwitched = psRaw === true || psRaw === 'true' ? 'true' : 'false';
    const gsSuppRejected = bet ? num(bet.suppRejectedLegs) : 0;
    const gsRegrades = bet ? num(bet.regradeClawbackLegs) : 0;

    const cpSharpAxis = cp ? num(cp.sharpAxisScore) : 0;
    const cpClvBps = cp && cp.clvBps !== null && cp.clvBps !== undefined ? num(cp.clvBps) : '';
    const cpHasNet = Boolean(cp && cp.netUsd !== null && cp.netUsd !== undefined);
    const cpHasHold = Boolean(cp && cp.holdPct !== null && cp.holdPct !== undefined);
    const cpQ = cp ? cpQualityById.get(key) : undefined;
    const isSharpStyle =
      cpScorable &&
      (styles.includes('closing_line_sharp') ||
        styles.includes('key_number_buyer') ||
        styles.includes('football_key_number_discipline'));
    const clvSharp =
      isSharpStyle || (cpScorable && cpClvBps !== '' && num(cpClvBps) >= 300 && cpSharpAxis >= 50);

    const domainsCount = (gs ? 1 : 0) + (ppm ? 1 : 0) + (f402 ? 1 : 0);

    let score = 0;
    const ruleCodes: string[] = [];
    const reasonParts: string[] = [];
    const addRule = (code: string, pts: number, reason: string): void => {
      ruleCodes.push(code);
      score += pts;
      reasonParts.push(reason);
    };

    if (gate.f402 && f402Alert + f402Blocked > 0 && !gsFlagged && !ppmFlagged) {
      const cleanOnGs = gate.gsLive && Boolean(gs);
      const cleanOnPpm = gate.gsBuilder && Boolean(ppm);
      if (cleanOnGs || cleanOnPpm) {
        // Cross-book blind spot: ACTIVE on gsLive/gsBuilder and unflagged there, yet book risk flags on F402.
        const strong = f402Blocked > 0 || f402Alert >= 3;
        const activeOn = [cleanOnGs ? 'gsLive' : '', cleanOnPpm ? 'gsBuilder' : '']
          .filter(Boolean)
          .join(' & ');
        addRule(
          'book_alert_clean_elsewhere',
          strong ? 30 : 18,
          `F402 ALERT/BLOCKED routing (${f402Alert} alert / ${f402Blocked} blocked tix), active & unflagged on ${activeOn}`,
        );
      } else if (!gs && !ppm && gate.gsLive && gate.gsBuilder) {
        // Mis-scope guard: absent from gsLive/gsBuilder != proven clean on them. Track separately at context weight.
        addRule(
          'f402_alert_only_unlinked',
          8,
          `F402 ALERT/BLOCKED routing (${f402Alert} alert / ${f402Blocked} blocked tix) on account absent from gsLive & gsBuilder (F402-only, not cross-book clean)`,
        );
      }
    }

    const flaggedDomains =
      (gate.gsLive && gsFlagged ? 1 : 0) +
      (gate.gsBuilder && ppmFlagged ? 1 : 0) +
      (gate.f402 && f402Flagged ? 1 : 0);
    if (flaggedDomains >= 2) {
      addRule(
        'cross_domain_flagged',
        32,
        `Flagged on ${flaggedDomains} domains (gsLive:${gsSeverity}, gsBuilder:${ppmSeverity}, F402 customer flags:${f402Flags}${f402ContextFlags > 0 ? ' +' + f402ContextFlags + ' context' : ''})`,
      );
    }

    if (clvSharp) {
      addRule(
        'closing_line_sharp',
        20 + (cpSharpAxis >= 75 ? 8 : 0),
        `Sharp style [${stylesJoined}] · sharpAxis ${cpSharpAxis} · CLV ${cpClvBps === '' ? 'n/a' : cpClvBps + 'bps'}`,
      );
    }

    const gsRingGated = gate.gsLive ? gsRing : '';
    if (cpRing || gsRingGated) {
      const combo =
        clvSharp ||
        (gate.gsLive && gsFlagged) ||
        (gate.gsBuilder && ppmFlagged) ||
        (gate.f402 && f402Flagged);
      addRule(
        'ring_cluster_member',
        14 + (combo ? 6 : 0),
        `Ring/cluster member (${[cpRing, gsRingGated].filter(Boolean).join(', ')})${combo ? ' + flagged/sharp overlap' : ''}`,
      );
    }

    if (
      (clvSharp || (gate.gsLive && (gsSeverity === 'high' || gsSeverity === 'medium'))) &&
      ((gate.gsLive && gsThrottle === 'unthrottled_sharp') || (gate.f402 && f402CrossWriter >= 2))
    ) {
      addRule(
        'cross_domain_unthrottled',
        22,
        `Sharp/flagged with open flow (gsLive throttle=${gsThrottle || 'n/a'}, F402 cross-writer tix=${f402CrossWriter})`,
      );
    }

    if (gate.f402 && (oppositeAcrossIds.has(key) || oppositeSameIds.has(key))) {
      addRule(
        'f402_opposite_side_flags',
        oppositeAcrossIds.has(key) ? 26 : 18,
        `In F402 opposite-side flag (${oppositeAcrossIds.has(key) ? 'across customers' : 'same customer'})`,
      );
    }

    const f402RuleList = f402
      ? str(f402.flagRules)
          .split(';')
          .map((x) => x.trim())
      : [];
    const hasClone = f402RuleList.includes('clone_bet');
    const hasReplay = f402RuleList.includes('batch_replay');
    if (gate.f402 && (hasClone || hasReplay)) {
      addRule(
        'f402_clone_or_replay',
        hasClone && hasReplay ? 26 : 18,
        `F402 integrity flag: ${[hasClone ? 'clone_bet' : '', hasReplay ? 'batch_replay' : ''].filter(Boolean).join(' + ')}`,
      );
    }

    if (gate.gsLive && (gsProfileSwitched === 'true' || gsSuppRejected >= 8 || gsRegrades >= 12)) {
      addRule(
        'settlement_or_profile_anomaly',
        14,
        `gsLive execution/settlement signals (profile switch=${gsProfileSwitched}, suppRej=${gsSuppRejected}, regrades=${gsRegrades})`,
      );
    }

    if (gate.gsLive && gs && gsFlagged) {
      const pts =
        gsSeverity === 'high' ? 24 : gsSeverity === 'medium' ? 16 : gsSeverity === 'low' ? 10 : 6;
      addRule(
        'statistical_edge_gslive',
        pts,
        `gsLive ${gsSeverity} statistical screen (Z ${num(gs.winZ).toFixed(2)}/${num(gs.profitZ).toFixed(2)})`,
      );
    }

    const ppmChannels = ppm ? str(ppm.qualificationChannels) : '';
    if (gate.gsBuilder && ppmChannels.split(';').includes('ev_hunter')) {
      addRule(
        'ev_hunter_ppm',
        10,
        `gsBuilder +EV hunter (${ppm ? num(ppm.positiveEvLegs) : 0} +EV legs)`,
      );
    }

    score = Math.min(100, Math.round(score));
    const tier: CustomerAuditTier =
      score >= 50 ? 'high' : score >= 25 ? 'medium' : score >= 10 ? 'watch' : 'none';

    rows.push({
      customerId,
      agent,
      masterAgent,
      baseStem: baseStemOf(customerId),
      domainsCount,
      inGsLive: gs ? 'true' : 'false',
      inGsBuilder: ppm ? 'true' : 'false',
      inF402Live: f402 ? 'true' : 'false',
      inCustomerPatterns: cp ? 'true' : 'false',
      cpStyles: stylesJoined,
      cpSharpAxis,
      cpClvBps,
      cpBetCount: cp ? num(cp.betCount) : 0,
      cpHandleUsd: cp ? round2(num(cp.handleUsd)) : 0,
      cpNetUsd: cpHasNet && cp ? round2(num(cp.netUsd)) : '',
      cpHoldPct: cpHasHold && cp ? num(cp.holdPct) : '',
      cpPnlConsistent: cpQ?.pnlConsistent ?? '',
      cpBetCountCapped: cp ? (cpQ?.betCountCapped ?? 'false') : '',
      cpLastBetAt: str(cp?.lastBetAt),
      cpRingId: cpRing,
      gsSeverity,
      gsTickets: gs ? num(gs.tickets) : 0,
      gsProfit: gs ? round2(num(gs.profit)) : 0,
      gsWinZ: gs ? round2(num(gs.winZ)) : 0,
      gsThrottle,
      gsMaxDelaySec: bet ? num(bet.maxDelaySec) : 0,
      gsSuppRejected,
      gsRegrades,
      gsProfileSwitched,
      gsRingId: gsRing,
      ppmSeverity,
      ppmLegs: ppm ? num(ppm.legs) : 0,
      ppmProfit: ppm ? round2(num(ppm.profit)) : 0,
      ppmPosEvLegs: ppm ? num(ppm.positiveEvLegs) : 0,
      f402Wagers: f402 ? num(f402.wagers) : 0,
      f402OpenRisk: f402 ? num(f402.openRisk) : 0,
      f402AlertWagers: f402Alert,
      f402BlockedWagers: f402Blocked,
      f402CrossWriterWagers: f402CrossWriter,
      f402Flags,
      f402ContextFlags,
      f402Rules: f402 ? str(f402.flagRules) : '',
      auditScore: score,
      tier,
      ruleCount: ruleCodes.length,
      rules: ruleCodes.join(';'),
      reasons: reasonParts.join(' | '),
      priorityRank: 0,
    });
  }

  const tieProfit = (r: CustomerAuditRow): number =>
    Math.max(Math.abs(r.gsProfit), Math.abs(r.ppmProfit), r.f402OpenRisk);
  rows.sort(
    (a, b) =>
      b.auditScore - a.auditScore ||
      tieProfit(b) - tieProfit(a) ||
      a.customerId.localeCompare(b.customerId),
  );
  rows.forEach((r, i) => {
    r.priorityRank = i + 1;
  });

  const byTier = { high: 0, medium: 0, watch: 0, none: 0 };
  const byRule: Record<string, number> = {};
  for (const code of Object.keys(CUSTOMER_RULE_INFO)) byRule[code] = 0;
  const countRule = (code: string): number =>
    rows.filter((r) => r.rules.split(';').includes(code)).length;
  for (const code of Object.keys(byRule)) byRule[code] = countRule(code);
  for (const r of rows) {
    if (r.tier in byTier) byTier[r.tier as keyof typeof byTier] += 1;
  }

  const genAt = cpGeneratedAt;
  const upAt = input.customerPatterns?.uploadedAt ?? null;

  const sourceWarnings: string[] = [];
  if (!input.customerPatterns) {
    sourceWarnings.push(
      'customer-patterns R2 snapshot is not cached yet — sharp/CLV/ring rules from customer-patterns are inactive until /customers refresh runs.',
    );
  } else if (cpStale) {
    sourceWarnings.push(
      `customer-patterns snapshot generated ${genAt ?? 'n/a'}${cpAgeDays !== null ? ` (~${cpAgeDays.toFixed(1)} days ago)` : ''} — styles, CLV and sharp scores reflect that historical window, NOT live today. Stale-derived closing_line_sharp and pattern-side ring_cluster_member scoring are suppressed until a fresh snapshot is loaded (producer job for customer-patterns/latest.json is stale in R2 SLA audit).`,
    );
  }
  for (const w of cpQuality.warnings) sourceWarnings.push(w);

  const wbs = extractWagersByStateInfo(input.wagersByState);
  if (wbs) {
    sourceWarnings.push(
      `gsLive wagers-by-state rollup (source live-ajax.php, ${wbs.windowText}) reports coherence checks: winResultNonPositive=${wbs.winResultNonPositive}, loseResultNonNegative=${wbs.loseResultNonNegative}, gradeLagMinutes p50=${wbs.gradeLagP50 ?? 'n/a'}m (likely partial/cashout/push allocations — review basis before treating as misgrades).`,
    );
  }

  const agentAgg = new Map<
    string,
    { agent: string; highCount: number; mediumCount: number; totalCustomers: number }
  >();
  for (const r of rows) {
    if (!r.agent || r.agent === '—') continue;
    const a = agentAgg.get(r.agent) ?? {
      agent: r.agent,
      highCount: 0,
      mediumCount: 0,
      totalCustomers: 0,
    };
    a.totalCustomers += 1;
    if (r.tier === 'high') a.highCount += 1;
    if (r.tier === 'medium') a.mediumCount += 1;
    agentAgg.set(r.agent, a);
  }
  const topAgentsByHigh = [...agentAgg.values()]
    .sort(
      (a, b) =>
        b.highCount - a.highCount ||
        b.mediumCount - a.mediumCount ||
        b.totalCustomers - a.totalCustomers,
    )
    .slice(0, 10);

  const f402AsOfRaw = input.fantasy402Report.summary.asOf;
  const summary: CustomerAuditSummary = {
    generatedAt: new Date().toISOString(),
    totalCustomers: rows.length,
    flaggedOrWatchCustomers: rows.length - byTier.none,
    byTier,
    byRule,
    bookAlertCleanElsewhereCount: byRule.book_alert_clean_elsewhere ?? 0,
    f402AlertOnlyUnlinkedCount: byRule.f402_alert_only_unlinked ?? 0,
    crossDomainFlaggedCount: byRule.cross_domain_flagged ?? 0,
    closingLineSharpCount: byRule.closing_line_sharp ?? 0,
    ringCustomerCount: byRule.ring_cluster_member ?? 0,
    unthrottledSharpCount: byRule.cross_domain_unthrottled ?? 0,
    customerPatternsGeneratedAt: genAt,
    customerPatternsUploadedAt: upAt,
    customerPatternsAgeDays: cpAgeDays,
    customerPatternsStale: cpStale,
    customerPatternsWindowDays: input.customerPatterns?.windowDays ?? 0,
    customerPatternsMaxBetCount: cpQuality.maxBetCount,
    customerPatternsCappedBetCountRows: cpQuality.cappedBetCountRows,
    customerPatternsPnlCheckedRows: cpQuality.pnlCheckedRows,
    customerPatternsPnlInconsistentRows: cpQuality.pnlInconsistentRows,
    f402TickerAsOf: f402AsOfRaw || null,
    wagersByState: wbs,
    sourceWarnings,
    byDomain: buildCustomerAuditByDomain(rows),
    topAgentsByHigh,
  };

  return { summary, rows };
}

export async function loadCustomerAuditCaches(dir?: string): Promise<{
  customerPatterns: CustomerPatternsCache | null;
  wagersByState: Record<string, unknown> | null;
}> {
  if (!dir) return { customerPatterns: null, wagersByState: null };
  const dirFile = Bun.file(join(dir, 'customer-patterns.json'));
  if (!(await dirFile.exists()) && !(await Bun.file(join(dir, 'wagers-by-state.json')).exists())) {
    return { customerPatterns: null, wagersByState: null };
  }
  const readJson = async (name: string): Promise<unknown> => {
    const file = Bun.file(join(dir, name));
    if (!(await file.exists())) return null;
    try {
      return await file.json();
    } catch {
      return null;
    }
  };
  const cpRaw = await readJson('customer-patterns.json');
  const wbsRaw = await readJson('wagers-by-state.json');
  let customerPatterns: CustomerPatternsCache | null = null;
  if (isRecord(cpRaw) && Array.isArray(cpRaw.rows)) {
    customerPatterns = {
      generatedAt: typeof cpRaw.generatedAt === 'string' ? cpRaw.generatedAt : null,
      uploadedAt: typeof cpRaw.uploadedAt === 'string' ? cpRaw.uploadedAt : null,
      windowDays: num(cpRaw.windowDays),
      rowCount: num(cpRaw.rowCount) || cpRaw.rows.length,
      rows: cpRaw.rows.filter(isRecord),
    };
  }
  const wagersByState = isRecord(wbsRaw) ? wbsRaw : null;
  return { customerPatterns, wagersByState };
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await Bun.write(tmp, JSON.stringify(value));
  await rename(tmp, path);
}

export async function saveCustomerAuditCaches(
  dir: string,
  customerPatterns: CustomerPatternsCache | null,
  wagersByState: Record<string, unknown> | null,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const jobs: Promise<void>[] = [];
  if (customerPatterns) {
    jobs.push(writeJsonAtomic(join(dir, 'customer-patterns.json'), customerPatterns));
  }
  if (wagersByState) {
    jobs.push(writeJsonAtomic(join(dir, 'wagers-by-state.json'), wagersByState));
  }
  await Promise.all(jobs);
}

export async function fetchCustomerAuditCachesFromMcp(
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{
  customerPatterns: CustomerPatternsCache | null;
  wagersByState: Record<string, unknown> | null;
}> {
  const fetchOpts = {
    env: options.env,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs ?? 25_000,
  };
  const { customerPatterns: cpRes, wagersByState: wbsRes } = await Promise.allKeyed({
    customerPatterns: callBookdeskOpsTool(
      'r2_get_json_report',
      { key: 'customer-patterns/latest.json', maxBytes: 2_500_000 },
      fetchOpts,
    ),
    wagersByState: callBookdeskOpsTool(
      'r2_get_json_report',
      { key: 'wagers-by-state/latest.json', maxBytes: 200_000 },
      fetchOpts,
    ),
  });
  const cpObj = isRecord(cpRes) ? cpRes : {};
  const cpData = isRecord(cpObj.data) ? cpObj.data : null;
  let customerPatterns: CustomerPatternsCache | null = null;
  if (cpObj.found !== false && cpData && Array.isArray(cpData.rows)) {
    const rows = cpData.rows.filter(isRecord);
    customerPatterns = {
      generatedAt: typeof cpData.generatedAt === 'string' ? cpData.generatedAt : null,
      uploadedAt: typeof cpObj.uploaded === 'string' ? cpObj.uploaded : null,
      windowDays: num(cpData.windowDays),
      rowCount: num(cpData.rowCount) || rows.length,
      rows,
    };
  }
  const wbsObj = isRecord(wbsRes) ? wbsRes : {};
  const wagersByState = wbsObj.found !== false && isRecord(wbsObj.data) ? wbsObj.data : null;
  if (!customerPatterns && !wagersByState) {
    throw new Error(
      'bookdeskops MCP did not return customer-patterns or wagers-by-state R2 objects (check bookdeskops MCP auth)',
    );
  }
  return { customerPatterns, wagersByState };
}

export const CUSTOMER_AUDIT_HTML_STYLE =
  'body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#0a0e17;color:#e5e7eb;margin:0;padding:24px;line-height:1.45}h1,h2{margin:0 0 10px}h2{margin-top:26px;font-size:17px;color:#93c5fd}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px}.card{background:#111827;border:1px solid #1f2937;border-radius:10px;padding:12px;margin-bottom:10px}.kpi{font-size:24px;font-weight:700}.muted{color:#94a3b8;font-size:12px}table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #1f2937;vertical-align:top}th{color:#93a4b8}code{color:#e5e7eb}a{color:#60a5fa}';

function esc(v: unknown): string {
  return escapeHtmlBasic(str(v));
}

export function buildCustomerAuditHtmlReport(report: CustomerAuditReport): string {
  const s = report.summary;
  const badge = (tier: string): string => {
    const color =
      tier === 'high'
        ? '#ef4444'
        : tier === 'medium'
          ? '#f59e0b'
          : tier === 'watch'
            ? '#38bdf8'
            : '#64748b';
    return `<span style="color:${color};font-weight:700;text-transform:uppercase">${esc(tier)}</span>`;
  };
  const renderRows = (list: CustomerAuditRow[], limit: number): string =>
    list
      .slice(0, limit)
      .map(
        (r) =>
          `<tr><td>${r.priorityRank}</td><td><code>${esc(r.customerId)}</code><br><span class="muted">${esc(r.agent)}${r.masterAgent ? ' / ' + esc(r.masterAgent) : ''}</span></td><td>${badge(r.tier)} (${r.auditScore})</td><td><b>F402 risk:</b> ${money(r.f402OpenRisk)}<br><b>gsLive P&amp;L:</b> ${money(r.gsProfit)} · <b>gsB:</b> ${money(r.ppmProfit)}</td><td>${esc(r.reasons)}</td></tr>`,
      )
      .join('');

  const tierRow = (title: string, list: CustomerAuditRow[]): string =>
    `<h2>${esc(title)}</h2><div class="card" style="overflow-x:auto"><table><thead><tr><th>#</th><th>Customer / Agent</th><th>Tier / Score</th><th>Exposure / P&amp;L context</th><th>Why flagged for audit</th></tr></thead><tbody>${
      list.length
        ? renderRows(list, 200)
        : '<tr><td colspan="5" class="muted">No rows in this bucket.</td></tr>'
    }</tbody></table></div>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Customer Audit Across Domains</title><style>${CUSTOMER_AUDIT_HTML_STYLE}</style></head><body>
<h1>🧾 Cross-Domain Customer Audit</h1>
<div class="muted">Generated: ${esc(s.generatedAt)} · ${s.totalCustomers.toLocaleString('en-US')} customers across customer-patterns (${s.customerPatternsWindowDays}d window, generated ${esc(s.customerPatternsGeneratedAt ?? 'n/a')}), fantasy402 live ticker (${esc(s.f402TickerAsOf ?? 'n/a')}), gsLive &amp; gsBuilder statistical audit.</div>
<div class="grid" style="margin-top:14px">
  <div class="card"><div class="muted">High Priority</div><div class="kpi" style="color:#ef4444">${s.byTier.high}</div><div class="muted">score ≥ 50</div></div>
  <div class="card"><div class="muted">Medium</div><div class="kpi" style="color:#f59e0b">${s.byTier.medium}</div><div class="muted">score 25–49</div></div>
  <div class="card"><div class="muted">Watch</div><div class="kpi" style="color:#38bdf8">${s.byTier.watch}</div><div class="muted">score 10–24</div></div>
  <div class="card"><div class="muted">Book ALERT + Active &amp; Clean</div><div class="kpi">${s.bookAlertCleanElsewhereCount}</div><div class="muted">cross-book blind spots (+${s.f402AlertOnlyUnlinkedCount} F402-only)</div></div>
  <div class="card"><div class="muted">Cross-Domain Flagged</div><div class="kpi">${s.crossDomainFlaggedCount}</div><div class="muted">2+ domains</div></div>
  <div class="card"><div class="muted">Closing-Line Sharp</div><div class="kpi">${s.closingLineSharpCount}</div><div class="muted">styles / CLV window</div></div>
</div>
${s.sourceWarnings.length ? `<div class="card" style="border-color:#f59e0b"><b>⚠️ Source window &amp; pipeline notes</b><ul>${s.sourceWarnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
${
  '<h2>🏷️ Coverage by brand / domain</h2><div class="grid">' +
  Object.values(s.byDomain ?? {})
    .map(
      (d) =>
        '<div class="card" style="border-color:' +
        esc(d.brand.accent) +
        '"><div class="muted">' +
        esc(d.brand.emoji + ' ' + d.brand.label) +
        ' <span class="pill">' +
        esc(d.brand.shortTag) +
        '</span></div><div class="kpi" style="color:' +
        esc(d.brand.accent) +
        '">' +
        d.customersPresent.toLocaleString('en-US') +
        '</div><div class="muted">customers present · ' +
        d.tiers.high +
        ' high / ' +
        d.tiers.medium +
        ' medium / ' +
        d.tiers.watch +
        ' watch</div><div class="muted">' +
        esc(d.channel) +
        ' · ' +
        (d.settledDataAvailable ? 'settled screen' : 'open-only') +
        ' · ' +
        esc(d.note) +
        '</div></div>',
    )
    .join('') +
  '</div>'
}
${tierRow(
  '🔴 High-priority customer audit candidates',
  report.rows.filter((r) => r.tier === 'high'),
)}
${tierRow(
  '🟠 Medium-priority customer audit candidates',
  report.rows.filter((r) => r.tier === 'medium'),
)}
<h2>📏 Rule breakdown</h2>
<div class="card" style="overflow-x:auto"><table><thead><tr><th>Rule code</th><th>Label</th><th>Customers</th><th>What it means</th></tr></thead><tbody>
${Object.entries(CUSTOMER_RULE_INFO)
  .map(
    ([code, info]) =>
      `<tr><td><code>${esc(code)}</code></td><td>${esc(info.label)}</td><td><b>${s.byRule[code] ?? 0}</b></td><td>${esc(info.description)}</td></tr>`,
  )
  .join('')}
</tbody></table></div>
</body></html>`;
}

export async function writeCustomerAuditOutputs(
  outDir: string,
  report: CustomerAuditReport,
): Promise<void> {
  const dir = join(outDir, 'customer_audit');
  await mkdir(dir, { recursive: true });
  await Promise.all([
    writeTextAtomic(
      join(outDir, 'customer_audit_summary.json'),
      JSON.stringify(report.summary, null, 2) + '\n',
    ),
    writeTextAtomic(join(outDir, 'customer_audit.csv'), toCsv(CUSTOMER_AUDIT_COLUMNS, report.rows)),
    writeTextAtomic(
      join(outDir, 'customer_brand_ratings.csv'),
      toCsv(CUSTOMER_DOMAIN_RATING_COLUMNS, buildCustomerDomainRatings(report)),
    ),
    writeTextAtomic(join(dir, 'index.html'), buildCustomerAuditHtmlReport(report)),
  ]);
}
