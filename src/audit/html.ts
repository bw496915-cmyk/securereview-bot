import { coerceText as textOf } from '../core/coerce.ts';
import { DASHBOARD_COMPILED_CSS } from '../core/compiled-css.generated.ts';
import { formatMoney as money, formatSignedMoney as moneySigned } from '../core/format-math.ts';
import { resolveGsLiveIngestUrl } from '../core/route-contracts.ts';
import type { BetlogMetaReport, ThrottleStatus } from './betlog-meta.ts';
import { buildBrandCandidateReport } from './brand-candidates.ts';
import { deriveAuditWindowSec } from './branded.ts';
import type { ClvReport, PriceMovementRow } from './clv.ts';
import type { CustomerAuditReport } from './customer-audit.ts';
import { buildDataCompletenessAudit, type DataCompletenessReport } from './data-completeness.ts';
import type { DictionaryAuditReport } from './dictionary-audit.ts';
import {
  APP_BRAND_VIEW,
  AUDIT_DOMAIN_BRANDING,
  AUDIT_DOMAIN_LIST,
  AUDIT_DOMAINS,
  getDomainAdapter,
  managerToolsBetHistoryUrl,
  renderDomainIcon,
} from './domains.ts';
import type { AgentSummaryRow, PlayerEvidenceRow } from './evidence.ts';
import type { Fantasy402Report } from './fantasy402.ts';
import type { AccountLinkageRow, OddsBucketRow, PlayerForensicRow } from './forensics.ts';
import { buildGroundingAccounting } from './grounding.ts';
import type { LinkageClusterRow, LinkageEdgeRow, LinkageReport, ShadowPeerRow } from './linkage.ts';
import type { MarketRegistryRow, MarketRegistrySummary } from './market-registry.ts';
import { round } from './math.ts';
import type { MicrostructureReport } from './microstructure.ts';
import {
  buildPatternArchetypes,
  buildPatternCooccurrence,
  type PatternArchetypeRow,
  type PatternCatalogRow,
  type PatternCooccurrenceRow,
  type PlayerPatternRow,
} from './patterns.ts';
import { buildPlatformRollup } from './platform-rollup.ts';
import {
  countPpmQualificationChannels,
  isPpmQualificationChannel,
  parsePpmQualificationChannels,
  PPM_QUALIFICATION_CHANNEL_KEYS,
  PPM_QUALIFICATION_CHANNELS,
  type PpmReport,
} from './ppm.ts';
import type {
  LogisticModel,
  PatternModel,
  PlayerPredictionRow,
  PredictionBacktestRow,
  PredictionBacktestSummary,
  SnapshotPlayerPredictionRow,
  SnapshotPredictionBacktestSummary,
} from './predictor.ts';
import type { ProfilingReport } from './profiling-engine.ts';
import type { ReportReconciliationRow, ReportReconciliationSummary } from './reconcile.ts';
import type { ReconciliationDiagnosticRow } from './reconciliation-diagnostics.ts';
import type { ReplayAlertRow, ReplayEventRow, ReplaySummary } from './replay.ts';
import type { SettlementOracleResult } from './settlement-oracle.ts';
import { compatibleTopLeague } from './sport-league.ts';
import type { PlayerStatisticalRow } from './statistics.ts';
import type {
  SummaryReconciliationRow,
  SummaryReconciliationSummary,
} from './summary-reconciliation.ts';
import { buildThemeToggleJs, renderThemeBootScript, renderThemeToggle } from './theme-tokens.ts';
import type { AuditIssue, AuditRunSummary, MarketScore, PlayerScore } from './types.ts';

// Immediate Queue (#1–#7) + 3 Syndicate Ring Shadow Peers (17 total)
export const IMMEDIATE_QUEUE_AND_RING_IDS = [
  'EMM102',
  'GOLF74630',
  'CH2817',
  'CRNK35',
  'BREN1023',
  'RILYYOR569',
  'J549547470',
  'G440',
  'RMD100',
  'MM1017',
  'NJD500',
  'RR930',
  'BREN1005',
  'BREN1034',
  'BREN1033',
  'CF302',
  'CRNK85',
] as const;

export interface PullInManifest {
  bundles: number;
  betLogs: number;
  activityLogs: number;
  fromIso: string;
  toIso: string;
  targetedSnippet: string;
  fullSnippet: string;
}

function escapeAttr(value: unknown): string {
  return htmlEscape(value);
}

export function buildImmediateQueuePullSnippet(fromIso: string, toIso: string): string {
  return `await window.gsliveCollect({ partnerId: 118, from: '${fromIso}', to: '${toIso}', dateFilterBys: ['calcTime','logTime','eventStartTime','resultTime'], maxLogBets: 400, maxEventLogs: 120, includeActivityLog: true, includeSystemPlayers: true, focusPlayerIds: ${JSON.stringify(IMMEDIATE_QUEUE_AND_RING_IDS)}, ingestUrl: '${resolveGsLiveIngestUrl()}' })`;
}

export function renderPullInManifestBox(manifest: PullInManifest): string {
  const hasDeepLogs = manifest.bundles > 0 && (manifest.betLogs > 0 || manifest.activityLogs > 0);
  const coverageClass = hasDeepLogs ? 'coverage-badge is-ready' : 'coverage-badge is-empty';
  const coverageState = hasDeepLogs ? 'success' : 'warn';
  const immediateSnippet = buildImmediateQueuePullSnippet(manifest.fromIso, manifest.toIso);

  return `
  <section class="manifest-box" id="pull-in-manifest">
    <div class="manifest-header">
      <h3>Pull-In Coverage &amp; Manifest</h3>
      <span id="bundle-coverage-badge" class="${coverageClass}" data-state="${coverageState}" data-bundles="${manifest.bundles}" data-betlogs="${manifest.betLogs}" data-activity="${manifest.activityLogs}">
        ${manifest.bundles} bundles · ${manifest.betLogs} betLogs · ${manifest.activityLogs} activity
      </span>
    </div>
    <div class="manifest-actions">
      <button type="button" class="btn-manifest" data-copy-snippet="${escapeAttr(manifest.targetedSnippet)}">
        Copy Targeted Pull (10 Flagged)
      </button>
      <button type="button" class="btn-manifest btn-manifest-primary" data-copy-snippet="${escapeAttr(immediateSnippet)}">
        Copy Immediate Queue + Rings Pull (17 Accounts)
      </button>
      <button type="button" class="btn-manifest" data-copy-snippet="${escapeAttr(manifest.fullSnippet)}">
        Copy Full Window Pull
      </button>
    </div>
  </section>`;
}

export interface HtmlReportData {
  summary: AuditRunSummary;
  issues: AuditIssue[];
  playerScores: PlayerScore[];
  marketScores: MarketScore[];
  playerEvidence: PlayerEvidenceRow[];
  agentSummary: AgentSummaryRow[];
  reconciliation: { rows: ReportReconciliationRow[]; summary: ReportReconciliationSummary } | null;
  reconciliationDiagnostics: ReconciliationDiagnosticRow[];
  playerForensics: PlayerForensicRow[];
  oddsBuckets: OddsBucketRow[];
  accountLinkage: AccountLinkageRow[];
  linkageReport?: LinkageReport;
  playerStatistics?: PlayerStatisticalRow[];
  summaryReconciliation?: {
    rows: SummaryReconciliationRow[];
    summary: SummaryReconciliationSummary;
  } | null;
  playerPatterns?: PlayerPatternRow[];
  patternCatalog?: PatternCatalogRow[];
  patternArchetypes?: PatternArchetypeRow[];
  patternCooccurrence?: PatternCooccurrenceRow[];
  replayEvents?: ReplayEventRow[];
  replayAlerts?: ReplayAlertRow[];
  replaySummary?: ReplaySummary;
  predictionModel?: PatternModel;
  predictionBacktest?: PredictionBacktestRow[];
  predictionBacktestSummary?: PredictionBacktestSummary;
  playerPredictions?: PlayerPredictionRow[];
  replaySnapshots?: unknown[];
  snapshotPredictionModel?: LogisticModel;
  snapshotPredictionBacktestSummary?: SnapshotPredictionBacktestSummary;
  snapshotPlayerPredictions?: SnapshotPlayerPredictionRow[];
  settlementOracle?: SettlementOracleResult;
  marketRegistry?: { rows: MarketRegistryRow[]; summary: MarketRegistrySummary };
  clvReport?: ClvReport;
  priceMovement?: PriceMovementRow[];
  ppmReport?: PpmReport | null;
  fantasy402Report?: Fantasy402Report;
  customerAuditReport?: CustomerAuditReport;
  profilingReport?: ProfilingReport;
  microstructureReport?: MicrostructureReport;
  betlogMetaReport?: BetlogMetaReport;
  dataCompleteness?: DataCompletenessReport;
  dictionaryAudit?: DictionaryAuditReport;
}

interface Cell {
  html: string;
  sortValue?: string | number;
  numeric?: boolean;
  className?: string;
}

type TableRow = {
  cells: Cell[];
  attrs?: Record<string, string>;
};

interface TableHeader {
  label: string;
  numeric?: boolean;
  sortType?: 'text' | 'num';
}

export function htmlEscape(value: unknown): string {
  return textOf(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function safeFileName(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9._-]/g, '_');
  return sanitized || 'player';
}

const NUM_FMT_CACHE = new Map<number, Intl.NumberFormat>();

function getNumFormatter(digits: number): Intl.NumberFormat {
  let fmt = NUM_FMT_CACHE.get(digits);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    NUM_FMT_CACHE.set(digits, fmt);
  }
  return fmt;
}

function percent(value: number): string {
  return round(value * 100, 1) + '%';
}

function num(value: number, digits = 2): string {
  const rounded = round(value, digits);
  if (digits === 0 && Number.isFinite(rounded)) {
    return (rounded === 0 ? 0 : rounded).toLocaleString('en-US');
  }
  return getNumFormatter(digits).format(rounded);
}

function cell(
  text: string | number,
  options: {
    numeric?: boolean;
    sortValue?: string | number;
    className?: string;
    rawHtml?: string;
  } = {},
): Cell {
  return {
    html: options.rawHtml ?? htmlEscape(text),
    sortValue: options.sortValue ?? text,
    numeric: options.numeric,
    className: options.className,
  };
}

function profitCell(value: number, signed = true): Cell {
  const cls = value > 0.005 ? 'pos' : value < -0.005 ? 'neg' : 'muted';
  return cell(signed ? moneySigned(value) : money(value), {
    numeric: true,
    sortValue: round(value, 3),
    className: cls,
  });
}

function pctCell(value: number, signed = false): Cell {
  const cls = signed ? (value > 0.0005 ? 'pos' : value < -0.0005 ? 'neg' : 'muted') : undefined;
  const label = (signed && value > 0.0005 ? '+' : '') + percent(value);
  return cell(label, { numeric: true, sortValue: round(value, 6), className: cls });
}

function zCell(value: number): Cell {
  const cls = value >= 3 ? 'z-high' : value >= 2 ? 'z-med' : value <= -2 ? 'neg' : undefined;
  return cell(num(value, 2), { numeric: true, sortValue: round(value, 4), className: cls });
}

function severityBadge(severity: string): string {
  const safe = htmlEscape(severity || 'none');
  if (severity === 'watch') return '<span class="badge badge-watch">' + safe + '</span>';
  const state =
    severity === 'high'
      ? 'danger'
      : severity === 'medium'
        ? 'warn'
        : severity === 'low'
          ? 'info'
          : 'muted';
  return '<span class="badge state-pill" data-state="' + state + '">' + safe + '</span>';
}

export function ppmTriggerPills(raw: string): string {
  const tags = parsePpmQualificationChannels(raw);
  if (tags.length === 0) return '<span class="muted">—</span>';
  return tags
    .map((tag) => {
      const meta = isPpmQualificationChannel(tag) ? PPM_QUALIFICATION_CHANNELS[tag] : undefined;
      const title = meta ? `${tag} (${meta.maxSeverity}): ${meta.rule}` : tag;
      return (
        '<span class="pill" title="' +
        htmlEscape(title) +
        '">' +
        htmlEscape(meta?.label ?? tag) +
        '</span>'
      );
    })
    .join(' ');
}

export function renderPpmTriggerLegend(
  players: readonly { qualificationChannels: string }[],
): string {
  const counts = countPpmQualificationChannels(players);
  const items = PPM_QUALIFICATION_CHANNEL_KEYS.map((tag) => {
    const meta = PPM_QUALIFICATION_CHANNELS[tag];
    const n = counts[tag];
    return (
      '<div class="kv-row" style="gap:10px"><span><span class="pill">' +
      htmlEscape(meta.label) +
      '</span> <code>' +
      htmlEscape(tag) +
      '</code> <span class="muted">(' +
      n +
      ' · max ' +
      htmlEscape(meta.maxSeverity) +
      ')</span></span><span class="muted" style="font-size:12px">' +
      htmlEscape(meta.rule) +
      '</span></div>'
    );
  }).join('');
  return (
    '<details class="exports-drawer" style="margin:6px 0 10px">' +
    '<summary>What are PPM Triggers? (6 rules / ' +
    PPM_QUALIFICATION_CHANNEL_KEYS.length +
    ' tags — gsBuilder-only, not betting channels)</summary>' +
    '<div style="padding:8px 0 2px">' +
    items +
    '</div></details>'
  );
}

function flagPills(flags: string): string {
  if (!flags.trim()) return '<span class="muted">—</span>';
  return flags
    .split(/[,;|]+/)
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => {
      const warn =
        f === 'single_win_dependent' ||
        f === 'multiple_flagged_same_user_group' ||
        f === 'suspected_bot' ||
        f === 'extreme_odds_movement';
      return '<span class="pill' + (warn ? ' pill-warn' : '') + '">' + htmlEscape(f) + '</span>';
    })
    .join(' ');
}

function playerLink(playerId: string, dossierSet: Set<string>, prefix = 'dossiers/'): string {
  if (dossierSet.has(playerId)) {
    return (
      '<a class="player-link" href="' +
      prefix +
      htmlEscape(safeFileName(playerId)) +
      '.html">' +
      htmlEscape(playerId) +
      '</a>'
    );
  }
  return htmlEscape(playerId);
}

function miniBar(ratio: number, tone: 'accent' | 'warn' | 'pos' | 'neg' = 'accent'): string {
  const pct = Math.max(0, Math.min(100, round(ratio * 100, 1)));
  return (
    '<div class="minibar-wrap"><div class="minibar">' +
    '<div class="minibar-fill minibar-' +
    tone +
    '" style="width:' +
    pct +
    '%"></div></div><span class="minibar-label">' +
    pct +
    '%</span></div>'
  );
}

function renderTable(
  id: string,
  headers: readonly TableHeader[],
  rows: readonly TableRow[],
  options: { emptyText?: string; searchable?: boolean } = {},
): string {
  if (!rows.length) {
    return '<p class="muted empty-state">' + htmlEscape(options.emptyText ?? 'No rows.') + '</p>';
  }
  const head = headers
    .map((h, i) => {
      const cls = ['sortable', h.numeric ? 'num' : ''].filter(Boolean).join(' ');
      return (
        '<th class="' +
        cls +
        '" role="button" tabindex="0" aria-sort="none" data-col="' +
        i +
        '" data-type="' +
        (h.sortType ?? (h.numeric ? 'num' : 'text')) +
        '">' +
        htmlEscape(h.label) +
        '<span class="sort-ind" aria-hidden="true"></span></th>'
      );
    })
    .join('');
  const body = rows
    .map((row) => {
      const attrStr = row.attrs
        ? Object.entries(row.attrs)
            .map(([k, v]) => ' ' + k + '="' + htmlEscape(v) + '"')
            .join('')
        : '';
      const tds = row.cells
        .map((c) => {
          const cls = [c.numeric ? 'num' : '', c.className ?? ''].filter(Boolean).join(' ');
          const sv =
            c.sortValue !== undefined ? ' data-sort="' + htmlEscape(c.sortValue) + '"' : '';
          return '<td' + (cls ? ' class="' + cls + '"' : '') + sv + '>' + c.html + '</td>';
        })
        .join('');
      return '<tr' + attrStr + '>' + tds + '</tr>';
    })
    .join('');
  return (
    '<div class="table-wrap"><table id="' +
    htmlEscape(id) +
    '" data-table><thead><tr>' +
    head +
    '</tr></thead><tbody>' +
    body +
    '</tbody></table></div>'
  );
}

function tableToolbar(
  tableId: string,
  options: {
    placeholder?: string;
    filters?: readonly string[];
    filterAttr?: string;
    total: number;
    filterCounts?: Record<string, number>;
    exportName?: string;
  },
): string {
  const filterButtons =
    options.filters && options.filters.length
      ? '<div class="filter-group" data-filter-for="' +
        htmlEscape(tableId) +
        '" data-filter-attr="' +
        htmlEscape(options.filterAttr ?? 'data-severity') +
        '">' +
        options.filters
          .map((f, idx) => {
            const count = options.filterCounts?.[f];
            const label = f + (count === undefined ? '' : ' (' + count + ')');
            return (
              '<button type="button" class="filter-btn' +
              (idx === 0 ? ' active' : '') +
              '" data-filter-val="' +
              htmlEscape(f.toLowerCase()) +
              '" aria-pressed="' +
              (idx === 0 ? 'true' : 'false') +
              '">' +
              htmlEscape(label) +
              '</button>'
            );
          })
          .join('') +
        '</div>'
      : '';
  return (
    '<div class="toolbar">' +
    '<input type="search" class="search-input" data-search-for="' +
    htmlEscape(tableId) +
    '" aria-label="' +
    htmlEscape(options.placeholder ?? 'Filter rows') +
    '" placeholder="' +
    htmlEscape(options.placeholder ?? 'Filter rows…') +
    '">' +
    filterButtons +
    (options.exportName
      ? '<button type="button" class="export-btn" data-export-for="' +
        htmlEscape(tableId) +
        '" data-export-name="' +
        htmlEscape(options.exportName) +
        '">Export visible CSV</button>'
      : '') +
    '<span class="row-count muted" aria-live="polite" data-count-for="' +
    htmlEscape(tableId) +
    '">Showing ' +
    options.total +
    ' of ' +
    options.total +
    '</span></div>'
  );
}

function renderKvCard(
  title: string,
  items: readonly { label: string; html: string }[],
  id?: string,
): string {
  const rows = items
    .map(
      (item) =>
        '<div class="kv-row"><span class="kv-label">' +
        htmlEscape(item.label) +
        '</span><div class="kv-val">' +
        item.html +
        '</div></div>',
    )
    .join('');
  return (
    '<div class="kv-card"' +
    (id ? ' id="' + htmlEscape(id) + '"' : '') +
    '><h3>' +
    htmlEscape(title) +
    '</h3><div class="kv-list">' +
    rows +
    '</div></div>'
  );
}

function renderHorizontalBarChart(
  title: string,
  items: readonly { label: string; value: number; display?: string; tone?: string }[],
  emptyText = 'No data.',
): string {
  if (!items.length)
    return (
      '<div class="chart-card"><h3>' +
      htmlEscape(title) +
      '</h3><p class="muted">' +
      htmlEscape(emptyText) +
      '</p></div>'
    );
  const maxVal = Math.max(...items.map((item) => Math.abs(item.value)), 1);
  const rows = items
    .map((item) => {
      const pct = Math.max(2, round((Math.abs(item.value) / maxVal) * 100, 1));
      const tone = item.tone ?? 'accent';
      const display = item.display ?? String(item.value);
      return (
        '<div class="hbar-row">' +
        '<div class="hbar-label" title="' +
        htmlEscape(item.label) +
        '">' +
        htmlEscape(item.label) +
        '</div>' +
        '<div class="hbar-track"><div class="hbar-fill hbar-' +
        tone +
        '" style="width:' +
        pct +
        '%"></div></div>' +
        '<div class="hbar-val">' +
        htmlEscape(display) +
        '</div>' +
        '</div>'
      );
    })
    .join('');
  return (
    '<div class="chart-card"><h3>' +
    htmlEscape(title) +
    '</h3><div class="hbar-list">' +
    rows +
    '</div></div>'
  );
}

function renderForensicComparisonChart(
  forensics: readonly PlayerForensicRow[],
  dossierSet: Set<string>,
): string {
  const top = [...forensics]
    .filter((row) => row.severity !== 'none')
    .sort((a, b) => b.profit - a.profit)
    .slice(0, 12);
  if (!top.length) return '';
  const maxAbs = Math.max(
    ...top.flatMap((r) => [Math.abs(r.profit), Math.abs(r.profitExcludingTopWin)]),
    1,
  );
  const rows = top
    .map((row) => {
      const pPct = Math.max(1, round((Math.max(0, row.profit) / maxAbs) * 100, 1));
      const exPos = row.profitExcludingTopWin >= 0;
      const exPct = Math.max(1, round((Math.abs(row.profitExcludingTopWin) / maxAbs) * 100, 1));
      const warn = row.topWinShare >= 0.5;
      return (
        '<div class="cmp-row">' +
        '<div class="cmp-name">' +
        playerLink(row.playerId, dossierSet) +
        ' ' +
        severityBadge(row.severity) +
        '</div>' +
        '<div class="cmp-bars">' +
        '<div class="cmp-track"><div class="cmp-fill cmp-total" style="width:' +
        pPct +
        '%"></div><span class="cmp-txt">' +
        htmlEscape(money(row.profit)) +
        '</span></div>' +
        '<div class="cmp-track"><div class="cmp-fill ' +
        (exPos ? (warn ? 'cmp-warn' : 'cmp-ex') : 'cmp-neg') +
        '" style="width:' +
        exPct +
        '%"></div><span class="cmp-txt">' +
        htmlEscape(money(row.profitExcludingTopWin)) +
        ' ex-top (' +
        percent(row.topWinShare) +
        ' max)</span></div>' +
        '</div></div>'
      );
    })
    .join('');
  return (
    '<div class="chart-card">' +
    '<div class="chart-head"><h3>Profit vs. Profit Excluding Largest Win</h3>' +
    '<div class="legend"><span class="dot dot-total"></span>Total profit <span class="dot dot-ex"></span>Ex-top win <span class="dot dot-warn"></span>≥50% top-win share</div></div>' +
    '<div class="cmp-list">' +
    rows +
    '</div></div>'
  );
}

function renderOutcomeStrip(ordered: readonly PlayerEvidenceRow[]): string {
  if (!ordered.length) return '';
  const pips = ordered
    .map((row) => {
      const cls = row.won ? 'wl-pip wl-win' : 'wl-pip wl-loss';
      const tip =
        row.eventStartTimeIso.slice(0, 10) +
        ' · #' +
        row.ticketNumber +
        (row.ticketEventId ? ' · ev ' + row.ticketEventId : '') +
        ' · ' +
        row.ticketSport +
        ' / ' +
        row.ticketLeague +
        ' · [' +
        row.ticketMarketId +
        ' ' +
        row.ticketMarketKind +
        '] ' +
        row.ticketMarket +
        ' · ' +
        moneySigned(row.groupResult);
      return (
        '<span class="' +
        cls +
        '" title="' +
        htmlEscape(tip) +
        '">' +
        (row.won ? 'W' : 'L') +
        '</span>'
      );
    })
    .join('');
  return (
    '<div class="chart-card" style="margin-bottom:14px">' +
    '<div class="chart-head"><h3>Chronological outcome strip</h3>' +
    '<span class="muted">Hover any pill for ticket detail · ' +
    ordered.filter((r) => r.won).length +
    'W – ' +
    ordered.filter((r) => !r.won).length +
    'L</span></div>' +
    '<div class="wl-strip">' +
    pips +
    '</div></div>'
  );
}

function renderEvidenceBreakdown(
  title: string,
  evidence: readonly PlayerEvidenceRow[],
  keyFn: (row: PlayerEvidenceRow) => string,
): string {
  const map = new Map<string, { tickets: number; wins: number; profit: number; risk: number }>();
  for (const row of evidence) {
    const key = keyFn(row) || 'UNKNOWN';
    const entry = map.get(key) ?? { tickets: 0, wins: 0, profit: 0, risk: 0 };
    entry.tickets += 1;
    if (row.won) entry.wins += 1;
    entry.profit += row.groupResult;
    entry.risk += row.bet;
    map.set(key, entry);
  }
  const items = [...map.entries()]
    .sort((a, b) => b[1].profit - a[1].profit || b[1].tickets - a[1].tickets)
    .map(([label, e]) => ({
      label: label + ' (' + e.wins + '/' + e.tickets + ')',
      value: e.profit,
      display: moneySigned(e.profit) + ' · ' + percent(e.risk > 0 ? e.profit / e.risk : 0),
      tone: e.profit >= 0 ? 'pos' : 'neg',
    }));
  return renderHorizontalBarChart(title, items);
}

function renderCumulativeProfitSvg(evidence: readonly PlayerEvidenceRow[]): string {
  const ordered = [...evidence].sort(
    (a, b) =>
      a.eventStartTimeIso.localeCompare(b.eventStartTimeIso) ||
      a.ticketId.localeCompare(b.ticketId),
  );
  if (ordered.length < 2) {
    return '<div class="chart-card"><h3>Cumulative Profit Curve</h3><p class="muted">Not enough ticket rows to plot a curve.</p></div>';
  }
  const points: {
    x: number;
    y: number;
    profit: number;
    ticketId: string;
    date: string;
    delta: number;
  }[] = [];
  let running = 0;
  let maxDeltaIdx = 0;
  let maxDelta = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < ordered.length; i += 1) {
    const row = ordered[i]!;
    running += row.groupResult;
    if (row.groupResult > maxDelta) {
      maxDelta = row.groupResult;
      maxDeltaIdx = i;
    }
    points.push({
      x: i,
      y: running,
      profit: running,
      ticketId: row.ticketId,
      date: row.eventStartTimeIso.slice(0, 10),
      delta: row.groupResult,
    });
  }
  const values = [0, ...points.map((p) => p.y)];
  const minY = Math.min(...values);
  const maxY = Math.max(...values);
  const spanY = Math.max(maxY - minY, 1);
  const w = 720;
  const h = 220;
  const padL = 56;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const sx = (idx: number) => padL + (idx / Math.max(points.length - 1, 1)) * plotW;
  const sy = (val: number) => padT + ((maxY - val) / spanY) * plotH;
  const zeroY = sy(0);

  const linePath = points
    .map((p, i) => (i === 0 ? 'M' : 'L') + round(sx(i), 1) + ',' + round(sy(p.y), 1))
    .join(' ');
  const areaPath =
    linePath +
    ' L' +
    round(sx(points.length - 1), 1) +
    ',' +
    round(zeroY, 1) +
    ' L' +
    round(sx(0), 1) +
    ',' +
    round(zeroY, 1) +
    ' Z';

  const peak = points[maxDeltaIdx]!;
  const last = points[points.length - 1]!;
  const finalPositive = last.y >= 0;
  const stroke = finalPositive ? 'var(--success-border)' : 'var(--danger-border)';
  const fill = finalPositive ? 'rgba(52,211,153,0.14)' : 'rgba(248,113,113,0.14)';

  return (
    '<div class="chart-card">' +
    '<div class="chart-head"><h3>Cumulative Profit Curve (' +
    points.length +
    ' evidence tickets)</h3>' +
    '<span class="muted">Final: <b class="' +
    (finalPositive ? 'pos' : 'neg') +
    '">' +
    htmlEscape(moneySigned(last.y)) +
    '</b> · Peak single win: <b class="amber">' +
    htmlEscape(money(maxDelta)) +
    '</b></span></div>' +
    '<svg viewBox="0 0 ' +
    w +
    ' ' +
    h +
    '" class="svg-chart" role="img" aria-label="Cumulative profit chart">' +
    '<line x1="' +
    padL +
    '" y1="' +
    round(zeroY, 1) +
    '" x2="' +
    (w - padR) +
    '" y2="' +
    round(zeroY, 1) +
    '" stroke="#3b4252" stroke-dasharray="4 4"/>' +
    '<text x="' +
    (padL - 6) +
    '" y="' +
    round(padT + 4, 1) +
    '" text-anchor="end" fill="#98a2b3" font-size="10">' +
    htmlEscape(money(maxY)) +
    '</text>' +
    '<text x="' +
    (padL - 6) +
    '" y="' +
    round(zeroY + 3, 1) +
    '" text-anchor="end" fill="#98a2b3" font-size="10">$0</text>' +
    (minY < 0
      ? '<text x="' +
        (padL - 6) +
        '" y="' +
        round(h - padB, 1) +
        '" text-anchor="end" fill="#98a2b3" font-size="10">' +
        htmlEscape(money(minY)) +
        '</text>'
      : '') +
    '<path d="' +
    areaPath +
    '" fill="' +
    fill +
    '"/>' +
    '<path d="' +
    linePath +
    '" fill="none" stroke="' +
    stroke +
    '" stroke-width="2.2" stroke-linejoin="round"/>' +
    '<circle cx="' +
    round(sx(maxDeltaIdx), 1) +
    '" cy="' +
    round(sy(peak.y), 1) +
    '" r="4.5" fill="var(--warn-border)" stroke="var(--bg)" stroke-width="1.5">' +
    '<title>Largest win ' +
    htmlEscape(money(maxDelta)) +
    ' on ' +
    htmlEscape(peak.date) +
    ' (ticket ' +
    htmlEscape(peak.ticketId) +
    ')</title></circle>' +
    '<text x="' +
    padL +
    '" y="' +
    (h - 8) +
    '" fill="#6e788a" font-size="10">' +
    htmlEscape(points[0]!.date) +
    '</text>' +
    '<text x="' +
    (w - padR) +
    '" y="' +
    (h - 8) +
    '" text-anchor="end" fill="#6e788a" font-size="10">' +
    htmlEscape(last.date) +
    '</text>' +
    '</svg>' +
    '</div>'
  );
}

function renderOddsBucketChart(buckets: readonly OddsBucketRow[]): string {
  if (!buckets.length) {
    return '<div class="chart-card"><h3>Profit by Odds Bucket</h3><p class="muted">No odds-bucket rows.</p></div>';
  }
  const items = buckets.map((b) => ({
    label: b.bucket + ' (' + b.tickets + 't)',
    value: b.profit,
    display: moneySigned(b.profit) + ' · Z ' + num(b.winZ, 2),
    tone: b.profit >= 0 ? 'pos' : 'neg',
  }));
  return renderHorizontalBarChart('Profit by Odds Bucket', items);
}

function patternCategoryBadge(cat: string): string {
  if (cat === 'concentration') {
    return '<span class="badge badge-watch">' + htmlEscape(cat.replace('_', ' ')) + '</span>';
  }
  const state = cat === 'linkage_ring' ? 'warn' : cat === 'sharp_execution' ? 'info' : 'muted';
  return (
    '<span class="badge state-pill" data-state="' +
    state +
    '">' +
    htmlEscape(cat.replace('_', ' ')) +
    '</span>'
  );
}

function renderPatternFingerprintMatrix(
  playerPatterns: readonly PlayerPatternRow[],
  dossierSet: Set<string>,
): string {
  const focus = playerPatterns
    .filter(
      (r) =>
        r.severity !== 'none' ||
        (r.ringClusterId !== '' && r.profit > 0) ||
        (r.dedicatedIpPeers > 0 && r.profit > 0),
    )
    .sort((a, b) => {
      const rank = (s: string) =>
        s === 'high' ? 0 : s === 'medium' ? 1 : s === 'low' ? 2 : s === 'watch' ? 3 : 4;
      return (
        rank(a.severity) - rank(b.severity) ||
        (b.ringClusterId ? 1 : 0) - (a.ringClusterId ? 1 : 0) ||
        b.profit - a.profit
      );
    })
    .slice(0, 24);
  if (!focus.length) return '';

  const cols: readonly { key: string; short: string; tone: string }[] = [
    { key: 'ring_member', short: 'Ring', tone: '#fbbf24' },
    { key: 'collar_circumvention', short: 'Collar', tone: '#f87171' },
    { key: 'dedicated_ip_linked', short: 'Ded.IP', tone: '#fbbf24' },
    { key: 'group_linked', short: 'GrpLink', tone: '#a78bfa' },
    { key: 'limit_maxer', short: 'MaxLim', tone: '#f87171' },
    { key: 'to_win_sizer', short: 'ToWin', tone: '#22d3ee' },
    { key: 'alt_line_specialist', short: 'AltLine', tone: '#60a5fa' },
    { key: 'live_only', short: 'Live', tone: '#34d399' },
    { key: 'hot_streak', short: 'Streak', tone: '#34d399' },
    { key: 'flat_staker', short: 'Flat', tone: '#60a5fa' },
    { key: 'same_event_stacker', short: 'Stack', tone: '#60a5fa' },
    { key: 'league_concentrated', short: 'League', tone: '#a78bfa' },
    { key: 'market_concentrated', short: 'Market', tone: '#a78bfa' },
    { key: 'single_win_dependent', short: '1-Win', tone: '#f87171' },
  ];

  const head =
    '<th>Account</th><th>Role</th><th>Ring</th><th>Archetype</th><th class="num">Profit</th>' +
    cols
      .map(
        (c) =>
          '<th style="text-align:center;padding:8px 6px" title="' +
          htmlEscape(c.key) +
          '">' +
          htmlEscape(c.short) +
          '</th>',
      )
      .join('');

  const body = focus
    .map((r) => {
      const set = new Set(r.patterns.split(';').filter(Boolean));
      const roleHtml =
        r.severity !== 'none'
          ? severityBadge(r.severity)
          : '<span class="pill pill-warn">shadow</span>';
      const ringHtml = r.ringClusterId
        ? '<span class="pill pill-warn">' + htmlEscape(r.ringClusterId) + '</span>'
        : '<span class="muted">—</span>';
      const dots = cols
        .map((c) => {
          const on = set.has(c.key);
          return (
            '<td style="text-align:center;padding:6px">' +
            (on
              ? '<span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:' +
                c.tone +
                ';box-shadow:0 0 6px ' +
                c.tone +
                '" title="' +
                htmlEscape(r.playerId + ': ' + c.key) +
                '"></span>'
              : '<span style="display:inline-block;width:5px;height:5px;border-radius:50%;background:var(--border)"></span>') +
            '</td>'
          );
        })
        .join('');
      return (
        '<tr><td>' +
        playerLink(r.playerId, dossierSet) +
        '</td><td>' +
        roleHtml +
        '</td><td>' +
        ringHtml +
        '</td><td><code>' +
        htmlEscape(r.archetype) +
        '</code></td><td class="num ' +
        (r.profit >= 0 ? 'pos' : 'neg') +
        '">' +
        htmlEscape(moneySigned(r.profit)) +
        '</td>' +
        dots +
        '</tr>'
      );
    })
    .join('');

  return (
    '<div class="chart-card" style="margin:14px 0 18px">' +
    '<div class="chart-head"><h3>Flagged &amp; Profitable Shadow Ring Fingerprint Matrix</h3>' +
    '<span class="muted">Side-by-side linkage, execution, concentration, and outlier markers across alerts &amp; ring peers</span></div>' +
    '<div class="table-wrap" style="border:none"><table style="font-size:12px"><thead><tr>' +
    head +
    '</tr></thead><tbody>' +
    body +
    '</tbody></table></div></div>'
  );
}

function renderClusterCards(
  clusters: readonly LinkageClusterRow[],
  playerById: Map<string, PlayerScore>,
  shadowById: Map<string, ShadowPeerRow>,
  dossierSet: Set<string>,
): string {
  if (!clusters.length) return '';
  const cards = clusters
    .map((c) => {
      const members = c.members.split(';').filter(Boolean);
      const memberHtml = members
        .map((id) => {
          const p = playerById.get(id);
          const sh = shadowById.get(id);
          const sev = p?.severity ?? 'none';
          const isFlagged = sev !== 'none';
          const pnl = p?.profit ?? sh?.profit ?? 0;
          const tks = p?.tickets ?? sh?.tickets ?? 0;
          const ag = p?.agent ?? sh?.agent ?? '';
          const badge = isFlagged
            ? severityBadge(sev)
            : '<span class="pill' +
              (pnl > 0 ? ' pill-warn' : '') +
              '">shadow · ' +
              tks +
              't</span>';
          return (
            '<div class="ring-member">' +
            playerLink(id, dossierSet) +
            ' ' +
            badge +
            (ag
              ? ' <span class="muted" style="font-size:11px">' + htmlEscape(ag) + '</span>'
              : '') +
            '<span class="ring-profit ' +
            (pnl >= 0 ? 'pos' : 'neg') +
            '">' +
            htmlEscape(moneySigned(pnl)) +
            '</span></div>'
          );
        })
        .join('');
      const metaBits: string[] = [];
      if (c.userGroups)
        metaBits.push(
          'Groups: <code>' + htmlEscape(c.userGroups.replaceAll(';', ', ')) + '</code>',
        );
      if (c.dedicatedIps)
        metaBits.push(
          'Dedicated IP: <code>' + htmlEscape(c.dedicatedIps.replaceAll(';', ', ')) + '</code>',
        );
      if (c.agents)
        metaBits.push('Agents: <b>' + htmlEscape(c.agents.replaceAll(';', ', ')) + '</b>');

      return (
        '<div class="ring-card">' +
        '<div class="ring-head"><div><span class="pill pill-warn">' +
        htmlEscape(c.clusterId) +
        '</span> <b>' +
        htmlEscape(c.label) +
        '</b></div><span class="badge badge-watch">' +
        c.flaggedCount +
        ' flagged' +
        (c.shadowCount > 0 ? ' + ' + c.shadowCount + ' shadow' : '') +
        '</span></div>' +
        '<div class="muted" style="font-size:11.5px;margin-bottom:10px;display:flex;flex-wrap:wrap;gap:10px">' +
        metaBits.join(' · ') +
        '</div>' +
        '<div class="ring-members">' +
        memberHtml +
        '</div>' +
        '<div class="ring-foot muted" style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px">' +
        '<span>Combined (' +
        c.totalTickets +
        't): <b class="' +
        (c.combinedProfit >= 0 ? 'pos' : 'neg') +
        '">' +
        htmlEscape(moneySigned(c.combinedProfit)) +
        '</b> (' +
        percent(c.combinedRoi) +
        ' ROI)</span>' +
        (c.shadowCount > 0
          ? '<span>Flagged ' +
            htmlEscape(moneySigned(c.flaggedProfit)) +
            ' · Shadow <b class="' +
            (c.shadowProfit >= 0 ? 'pos' : 'neg') +
            '">' +
            htmlEscape(moneySigned(c.shadowProfit)) +
            '</b></span>'
          : '') +
        '</div></div>'
      );
    })
    .join('');
  return '<div class="ring-grid">' + cards + '</div>';
}

function renderLinkageNetworkSvg(
  clusters: readonly LinkageClusterRow[],
  edges: readonly LinkageEdgeRow[],
  playerById: Map<string, PlayerScore>,
  shadowById: Map<string, ShadowPeerRow>,
  dossierSet: Set<string>,
): string {
  if (!clusters.length) return '';
  const pods = clusters.slice(0, 6);
  const cols = Math.min(pods.length, pods.length === 1 ? 1 : 2);
  const rowsCount = Math.ceil(pods.length / cols);
  const podW = cols === 1 ? 920 : 465;
  const podH = 260;
  const gap = 18;
  const pad = 12;
  const totalW = pad * 2 + cols * podW + (cols - 1) * gap;
  const totalH = pad * 2 + rowsCount * podH + (rowsCount - 1) * gap;

  const nodeColor = (id: string): { fill: string; stroke: string; dashed: boolean } => {
    const sev = playerById.get(id)?.severity ?? 'none';
    if (sev === 'high') {
      return { fill: 'rgba(248,113,113,0.22)', stroke: 'var(--danger-border)', dashed: false };
    }
    if (sev === 'medium') {
      return { fill: 'rgba(251,191,36,0.20)', stroke: 'var(--warn-border)', dashed: false };
    }
    if (sev === 'low') {
      return { fill: 'rgba(96,165,250,0.20)', stroke: 'var(--info-border)', dashed: false };
    }
    if (sev === 'watch') {
      return { fill: 'rgba(167,139,250,0.20)', stroke: 'var(--watch)', dashed: false };
    }
    const pnl = playerById.get(id)?.profit ?? shadowById.get(id)?.profit ?? 0;
    return pnl > 0
      ? { fill: 'rgba(52,211,153,0.15)', stroke: 'var(--success-border)', dashed: true }
      : { fill: 'rgba(143,155,176,0.14)', stroke: 'var(--muted-border)', dashed: true };
  };

  const edgeStyle = (e: LinkageEdgeRow): { stroke: string; width: number; dash: string } => {
    if (e.dedicatedIps) return { stroke: 'var(--warn-border)', width: 2.5, dash: '' };
    if (e.sameAgent && e.handleStem) return { stroke: 'var(--info-border)', width: 2.2, dash: '' };
    if (e.primarySignal === 'flagged_user_group')
      return { stroke: 'var(--watch)', width: 1.7, dash: '5 3' };
    if (e.syncCoBets >= 2) return { stroke: 'var(--accent)', width: 1.6, dash: '2 3' };
    return { stroke: 'var(--muted-border)', width: 1.2, dash: '3 3' };
  };

  const svgParts: string[] = [];
  pods.forEach((pod, pIdx) => {
    const col = pIdx % cols;
    const row = Math.floor(pIdx / cols);
    const x0 = pad + col * (podW + gap);
    const y0 = pad + row * (podH + gap);
    svgParts.push(
      '<rect x="' +
        x0 +
        '" y="' +
        y0 +
        '" width="' +
        podW +
        '" height="' +
        podH +
        '" rx="10" fill="var(--surface)" stroke="var(--border)"/>',
    );
    svgParts.push(
      '<text x="' +
        (x0 + 14) +
        '" y="' +
        (y0 + 22) +
        '" fill="var(--text)" font-size="12" font-weight="650">' +
        htmlEscape(pod.clusterId) +
        '</text>',
    );
    svgParts.push(
      '<text x="' +
        (x0 + 14) +
        '" y="' +
        (y0 + 37) +
        '" fill="var(--muted)" font-size="10.5">' +
        htmlEscape(pod.label) +
        '</text>',
    );
    svgParts.push(
      '<text x="' +
        (x0 + podW - 14) +
        '" y="' +
        (y0 + 22) +
        '" text-anchor="end" fill="' +
        (pod.combinedProfit >= 0 ? 'var(--success-border)' : 'var(--danger-border)') +
        '" font-size="12" font-weight="700">' +
        htmlEscape(moneySigned(pod.combinedProfit)) +
        '</text>',
    );

    const members = pod.members.split(';').filter(Boolean);
    const memberSet = new Set(members);
    const cx = x0 + podW / 2;
    const cy = y0 + 146;
    const rx = Math.min(podW * 0.36, 55 + members.length * 16);
    const ry = Math.min(82, 42 + members.length * 6);
    const coords = new Map<string, { x: number; y: number }>();

    members.forEach((m, idx) => {
      if (members.length === 2) {
        coords.set(m, { x: cx + (idx === 0 ? -95 : 95), y: cy });
      } else {
        const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / members.length;
        coords.set(m, {
          x: round(cx + rx * Math.cos(angle), 1),
          y: round(cy + ry * Math.sin(angle), 1),
        });
      }
    });

    const podEdges = edges.filter((e) => memberSet.has(e.playerA) && memberSet.has(e.playerB));
    for (const e of podEdges) {
      const ca = coords.get(e.playerA);
      const cb = coords.get(e.playerB);
      if (!ca || !cb) continue;
      const st = edgeStyle(e);
      const tip =
        e.playerA +
        ' ↔ ' +
        e.playerB +
        ' · score ' +
        e.confidenceScore +
        ' · ' +
        e.signals +
        (e.dedicatedIps ? ' · IP ' + e.dedicatedIps : '') +
        (e.sharedGroups ? ' · grp ' + e.sharedGroups : '');
      svgParts.push(
        '<line x1="' +
          ca.x +
          '" y1="' +
          ca.y +
          '" x2="' +
          cb.x +
          '" y2="' +
          cb.y +
          '" stroke="' +
          st.stroke +
          '" stroke-width="' +
          st.width +
          '"' +
          (st.dash ? ' stroke-dasharray="' + st.dash + '"' : '') +
          ' opacity="0.82"><title>' +
          htmlEscape(tip) +
          '</title></line>',
      );
    }

    for (const m of members) {
      const c = coords.get(m);
      if (!c) continue;
      const nc = nodeColor(m);
      const p = playerById.get(m);
      const sh = shadowById.get(m);
      const pnl = p?.profit ?? sh?.profit ?? 0;
      const ag = p?.agent ?? sh?.agent ?? '';
      const tks = p?.tickets ?? sh?.tickets ?? 0;
      const tip =
        m +
        ' (' +
        (p?.severity && p.severity !== 'none' ? p.severity : 'shadow') +
        ') · agent ' +
        ag +
        ' · ' +
        tks +
        ' tickets · ' +
        moneySigned(pnl);
      const inner =
        '<g><title>' +
        htmlEscape(tip) +
        '</title>' +
        '<rect x="' +
        round(c.x - 44, 1) +
        '" y="' +
        round(c.y - 17, 1) +
        '" width="88" height="34" rx="8" fill="var(--surface)" stroke="' +
        nc.stroke +
        '" stroke-width="1.8"' +
        (nc.dashed ? ' stroke-dasharray="4 2"' : '') +
        '/>' +
        '<rect x="' +
        round(c.x - 44, 1) +
        '" y="' +
        round(c.y - 17, 1) +
        '" width="88" height="34" rx="8" fill="' +
        nc.fill +
        '"/>' +
        '<text x="' +
        c.x +
        '" y="' +
        round(c.y - 2, 1) +
        '" text-anchor="middle" fill="var(--text)" font-size="10.5" font-weight="700">' +
        htmlEscape(m.length > 11 ? m.slice(0, 10) + '…' : m) +
        '</text>' +
        '<text x="' +
        c.x +
        '" y="' +
        round(c.y + 11, 1) +
        '" text-anchor="middle" fill="' +
        (pnl >= 0 ? 'var(--success-fg)' : 'var(--danger-fg)') +
        '" font-size="9.5" font-weight="600">' +
        htmlEscape(moneySigned(pnl)) +
        '</text></g>';
      if (dossierSet.has(m)) {
        svgParts.push(
          '<a href="dossiers/' + htmlEscape(safeFileName(m)) + '.html">' + inner + '</a>',
        );
      } else {
        svgParts.push(inner);
      }
    }
  });

  return (
    '<div class="chart-card" style="margin:14px 0 18px">' +
    '<div class="chart-head"><h3>Multi-Signal Ring &amp; Cross-Group Bridge Topology</h3>' +
    '<div class="legend">' +
    '<span><span class="dot" style="background:var(--warn-border)"></span>Dedicated IP (≤5 users, non-relay)</span>' +
    '<span><span class="dot" style="background:var(--info-border)"></span>Same Agent + Handle Stem</span>' +
    '<span><span class="dot" style="background:var(--watch)"></span>Flagged User Group</span>' +
    '<span><span class="dot" style="background:var(--success-border)"></span>Dashed node = Unflagged shadow peer</span>' +
    '</div></div>' +
    '<svg viewBox="0 0 ' +
    totalW +
    ' ' +
    totalH +
    '" class="svg-chart" role="img" aria-label="Account linkage network topology">' +
    svgParts.join('') +
    '</svg></div>'
  );
}

function renderRingCards(
  accountLinkage: readonly AccountLinkageRow[],
  playerById: Map<string, PlayerScore>,
  dossierSet: Set<string>,
): string {
  const groups = new Map<string, AccountLinkageRow[]>();
  for (const row of accountLinkage) {
    if (!row.sameGroupIds) continue;
    for (const gid of row.sameGroupIds
      .split(/[,;|]+/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      const list = groups.get(gid) ?? [];
      list.push(row);
      groups.set(gid, list);
    }
  }
  const multi = [...groups.entries()]
    .filter(([, members]) => members.length >= 2)
    .sort((a, b) => b[1].length - a[1].length);
  if (!multi.length) return '';
  const cards = multi
    .map(([gid, members]) => {
      const combinedProfit = members.reduce(
        (sum, m) => sum + (playerById.get(m.playerId)?.profit ?? 0),
        0,
      );
      const memberHtml = members
        .map((m) => {
          const p = playerById.get(m.playerId);
          return (
            '<div class="ring-member">' +
            playerLink(m.playerId, dossierSet) +
            ' ' +
            severityBadge(m.severity) +
            '<span class="ring-profit ' +
            ((p?.profit ?? 0) >= 0 ? 'pos' : 'neg') +
            '">' +
            htmlEscape(moneySigned(p?.profit ?? 0)) +
            '</span></div>'
          );
        })
        .join('');
      return (
        '<div class="ring-card">' +
        '<div class="ring-head"><div><span class="muted">User Group</span> <b>' +
        htmlEscape(gid) +
        '</b></div><span class="badge badge-watch">' +
        members.length +
        ' flagged</span></div>' +
        '<div class="ring-members">' +
        memberHtml +
        '</div>' +
        '<div class="ring-foot muted">Combined profit: <b class="' +
        (combinedProfit >= 0 ? 'pos' : 'neg') +
        '">' +
        htmlEscape(moneySigned(combinedProfit)) +
        '</b></div></div>'
      );
    })
    .join('');
  return '<div class="ring-grid">' + cards + '</div>';
}

const SHARED_CSS = DASHBOARD_COMPILED_CSS;

const SHARED_JS = `
(() => {
  const getVal = (tr, idx, type) => {
    const td = tr.children[idx];
    if (!td) return type === 'num' ? -Infinity : '';
    const raw = td.getAttribute('data-sort') ?? td.textContent ?? '';
    if (type === 'num') {
      const cleaned = raw.replace(/[$,%+\\s,]/g, '');
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : -Infinity;
    }
    return raw.toLowerCase();
  };

  const PAGE_SIZE = 25;
  const pageState = new Map();
  const isDataRow = (row) => !row.hasAttribute('data-empty-row');
  const getDataRows = (tbody) => Array.from(tbody.rows).filter(isDataRow);

  const ensureEmptyRow = (table, show) => {
    const tbody = table.tBodies[0];
    if (!tbody) return;
    let emptyRow = tbody.querySelector('tr[data-empty-row]');
    if (!show) {
      if (emptyRow) emptyRow.remove();
      return;
    }
    if (!emptyRow) {
      const cols = table.tHead && table.tHead.rows[0] ? table.tHead.rows[0].cells.length : 1;
      emptyRow = document.createElement('tr');
      emptyRow.setAttribute('data-empty-row', '1');
      emptyRow.className = 'empty-row';
      const td = document.createElement('td');
      td.colSpan = Math.max(1, cols);
      td.textContent = 'No matching rows.';
      emptyRow.appendChild(td);
      tbody.appendChild(emptyRow);
    }
  };

  const renderTablePage = (tableId) => {
    const table = document.getElementById(tableId);
    if (!table || !table.tBodies[0]) return;
    const rows = getDataRows(table.tBodies[0]);
    const matching = rows.filter((r) => r.dataset.filteredOut !== '1');
    const st = pageState.get(tableId) || { page: 1, showAll: false };
    const totalMatches = matching.length;
    const totalPages = Math.max(1, Math.ceil(totalMatches / PAGE_SIZE));
    if (st.page > totalPages) st.page = totalPages;
    if (st.page < 1) st.page = 1;
    pageState.set(tableId, st);

    const shouldPaginate = !st.showAll && totalMatches > PAGE_SIZE;
    const startIdx = shouldPaginate ? (st.page - 1) * PAGE_SIZE : 0;
    const endIdx = shouldPaginate ? Math.min(totalMatches, startIdx + PAGE_SIZE) : totalMatches;

    for (const r of rows) {
      if (r.dataset.filteredOut === '1') r.style.display = 'none';
    }
    for (let i = 0; i < matching.length; i += 1) {
      matching[i].style.display = !shouldPaginate || (i >= startIdx && i < endIdx) ? '' : 'none';
    }

    ensureEmptyRow(table, totalMatches === 0);

    const counter = document.querySelector('[data-count-for="' + tableId + '"]');
    if (counter) {
      counter.textContent = shouldPaginate
        ? 'Showing ' + (startIdx + 1) + '–' + endIdx + ' of ' + totalMatches + (totalMatches < rows.length ? ' (' + rows.length + ' total)' : '')
        : 'Showing ' + totalMatches + ' of ' + rows.length;
    }

    const wrap = table.closest('.table-wrap');
    if (!wrap || !wrap.parentNode) return;
    let pager = wrap.nextElementSibling && wrap.nextElementSibling.getAttribute('data-pager-for') === tableId
      ? wrap.nextElementSibling
      : null;

    if (totalMatches <= PAGE_SIZE && !st.showAll) {
      if (pager) pager.remove();
      return;
    }

    if (!pager) {
      pager = document.createElement('div');
      pager.className = 'tbl-pager';
      pager.setAttribute('data-pager-for', tableId);
      wrap.parentNode.insertBefore(pager, wrap.nextSibling);
    }

    pager.textContent = '';
    const mkBtn = (label, disabled, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pager-btn';
      b.textContent = label;
      b.disabled = disabled;
      b.addEventListener('click', onClick);
      return b;
    };

    if (!st.showAll && totalPages > 1) {
      pager.appendChild(mkBtn('← Prev', st.page <= 1, () => {
        st.page -= 1;
        renderTablePage(tableId);
      }));
      const info = document.createElement('span');
      info.className = 'pager-info muted';
      info.textContent = 'Page ' + st.page + ' / ' + totalPages;
      pager.appendChild(info);
      pager.appendChild(mkBtn('Next →', st.page >= totalPages, () => {
        st.page += 1;
        renderTablePage(tableId);
      }));
    }
    pager.appendChild(mkBtn(st.showAll ? 'Show ' + PAGE_SIZE + '/page' : 'Show all (' + totalMatches + ')', false, () => {
      st.showAll = !st.showAll;
      st.page = 1;
      renderTablePage(tableId);
    }));
  };

  document.querySelectorAll('.search-input').forEach((input) => {
    if (!input.getAttribute('aria-label') && !input.getAttribute('aria-labelledby')) {
      const ph = (input.getAttribute('placeholder') || 'Filter rows').replace(/…$/, '').trim();
      input.setAttribute('aria-label', ph || 'Filter rows');
    }
  });
  document.querySelectorAll('.row-count').forEach((el) => {
    if (!el.getAttribute('aria-live')) el.setAttribute('aria-live', 'polite');
  });

  document.querySelectorAll('table[data-table] th.sortable').forEach((th) => {
    if (!th.hasAttribute('tabindex')) th.setAttribute('tabindex', '0');
    if (!th.hasAttribute('role')) th.setAttribute('role', 'button');
    if (!th.hasAttribute('aria-sort')) th.setAttribute('aria-sort', 'none');
    th.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        th.click();
      }
    });
    th.addEventListener('click', () => {
      const table = th.closest('table');
      if (!table || !table.tBodies[0]) return;
      const idx = Number(th.getAttribute('data-col'));
      const type = th.getAttribute('data-type') || 'text';
      const current = th.getAttribute('data-dir');
      const dir = current === 'desc' ? 'asc' : 'desc';
      table.querySelectorAll('th.sortable').forEach((other) => {
        other.removeAttribute('data-dir');
        other.setAttribute('aria-sort', 'none');
        const ind = other.querySelector('.sort-ind');
        if (ind) ind.textContent = '';
      });
      th.setAttribute('data-dir', dir);
      th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
      const ind = th.querySelector('.sort-ind');
      if (ind) ind.textContent = dir === 'asc' ? '▲' : '▼';
      const rows = getDataRows(table.tBodies[0]);
      rows.sort((a, b) => {
        const va = getVal(a, idx, type);
        const vb = getVal(b, idx, type);
        if (va < vb) return dir === 'asc' ? -1 : 1;
        if (va > vb) return dir === 'asc' ? 1 : -1;
        return 0;
      });
      rows.forEach((r) => table.tBodies[0].appendChild(r));
      const tid = table.id;
      if (tid) {
        const st = pageState.get(tid) || { page: 1, showAll: false };
        st.page = 1;
        pageState.set(tid, st);
        renderTablePage(tid);
      }
    });
  });

  const updateEvidenceSummary = (tableId) => {
    const strip = document.querySelector('[data-ev-summary-for="' + tableId + '"]');
    const table = document.getElementById(tableId);
    if (!strip || !table || !table.tBodies[0]) return;
    let count = 0;
    let wins = 0;
    let risk = 0;
    let profit = 0;
    for (const row of getDataRows(table.tBodies[0])) {
      if (row.dataset.filteredOut === '1') continue;
      count += 1;
      if (row.getAttribute('data-outcome') === 'win') wins += 1;
      risk += Number(row.getAttribute('data-bet') || 0);
      profit += Number(row.getAttribute('data-result') || 0);
    }
    const wr = count > 0 ? ((wins / count) * 100).toFixed(1) : '0.0';
    const roi = risk > 0 ? ((profit / risk) * 100).toFixed(1) : '0.0';
    const pSign = profit > 0 ? '+' : profit < 0 ? '-' : '';
    const pFmt = pSign + '$' + Math.abs(Math.round(profit)).toLocaleString('en-US');
    const rFmt = '$' + Math.round(risk).toLocaleString('en-US');
    const pCls = profit > 0.005 ? 'pos' : profit < -0.005 ? 'neg' : '';
    strip.innerHTML =
      '<span>Visible: <b>' + count + '</b></span>' +
      '<span>Record: <b>' + wins + 'W-' + (count - wins) + 'L</b> (' + wr + '%)</span>' +
      '<span>Risk: <b>' + rFmt + '</b></span>' +
      '<span>P&amp;L: <b class="' + pCls + '">' + pFmt + '</b></span>' +
      '<span>ROI: <b class="' + pCls + '">' + (profit > 0 ? '+' : '') + roi + '%</b></span>';
  };

  const updateIssueSummary = (tableId) => {
    const strip = document.querySelector('[data-issue-summary-for="' + tableId + '"]');
    const table = document.getElementById(tableId);
    if (!strip || !table || !table.tBodies[0]) return;
    let count = 0;
    const tickets = new Set();
    const players = new Set();
    const events = new Set();
    const seenTicketStake = new Set();
    let stake = 0;
    let reversed = 0;
    for (const row of getDataRows(table.tBodies[0])) {
      if (row.dataset.filteredOut === '1') continue;
      count += 1;
      const tid = row.getAttribute('data-ticket') || '';
      const pid = row.getAttribute('data-player') || '';
      const eid = row.getAttribute('data-event') || '';
      if (tid) tickets.add(tid);
      if (pid) players.add(pid);
      if (eid) events.add(eid);
      if (tid && !seenTicketStake.has(tid)) {
        seenTicketStake.add(tid);
        stake += Number(row.getAttribute('data-bet') || 0);
        reversed += Number(row.getAttribute('data-rev') || 0);
      }
    }
    const fmt = (v) => '$' + Math.round(v).toLocaleString('en-US');
    strip.innerHTML =
      '<span>Visible issues: <b>' + count + '</b></span>' +
      '<span>Unique tickets: <b>' + tickets.size + '</b></span>' +
      '<span>Players: <b>' + players.size + '</b></span>' +
      '<span>Events: <b>' + events.size + '</b></span>' +
      '<span>Stake exposed: <b>' + fmt(stake) + '</b></span>' +
      (reversed > 0 ? '<span>Reversed credit: <b class="amber">' + fmt(reversed) + '</b></span>' : '');
  };

  const quickDrill = new Map();
  const resetTableFilters = (tableId) => {
    document.querySelectorAll('[data-filter-for="' + tableId + '"]').forEach((group) => {
      const buttons = Array.from(group.querySelectorAll('.filter-btn'));
      buttons.forEach((button, idx) => {
        button.classList.toggle('active', idx === 0);
        button.setAttribute('aria-pressed', idx === 0 ? 'true' : 'false');
      });
    });
  };
  const renderQuickDrillStatus = (tableId) => {
    const el = document.querySelector('[data-quick-status-for="' + tableId + '"]');
    if (!el) return;
    const drill = quickDrill.get(tableId) || [];
    el.textContent = '';
    if (!drill.length) return;
    el.appendChild(
      document.createTextNode(
        'Drilldown: ' +
          drill
            .map((item) => item.attr.replace('data-', '') + '=' + item.val)
            .join(' + ') +
          ' ',
      ),
    );
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'filter-btn';
    clear.textContent = 'Clear';
    clear.addEventListener('click', () => {
      quickDrill.delete(tableId);
      const input = document.querySelector('[data-search-for="' + tableId + '"]');
      if (input) input.value = '';
      resetTableFilters(tableId);
      applyFilter(tableId);
      renderQuickDrillStatus(tableId);
    });
    el.appendChild(clear);
  };
  const applyFilter = (tableId) => {
    const table = document.getElementById(tableId);
    if (!table || !table.tBodies[0]) return;
    const input = document.querySelector('[data-search-for="' + tableId + '"]');
    const query = (input ? input.value : '').trim().toLowerCase();
    const groups = Array.from(document.querySelectorAll('[data-filter-for="' + tableId + '"]'));
    const activeFilters = groups.map((group) => {
      const activeBtn = group.querySelector('.filter-btn.active');
      return {
        val: activeBtn ? (activeBtn.getAttribute('data-filter-val') || 'all').toLowerCase() : 'all',
        attr: group.getAttribute('data-filter-attr') || 'data-severity',
      };
    });
    const drill = quickDrill.get(tableId) || [];
    const rows = getDataRows(table.tBodies[0]);
    for (const row of rows) {
      const textMatch = !query || row.textContent.toLowerCase().includes(query);
      const filterMatch = activeFilters.every((f) => {
        if (f.val === 'all') return true;
        return (row.getAttribute(f.attr) || '').toLowerCase() === f.val;
      });
      const drillMatch = drill.every(
        (item) =>
          (row.getAttribute(item.attr) || '').toLowerCase() === item.val.toLowerCase(),
      );
      const visible = textMatch && filterMatch && drillMatch;
      row.dataset.filteredOut = visible ? '' : '1';
    }
    const st = pageState.get(tableId) || { page: 1, showAll: false };
    st.page = 1;
    pageState.set(tableId, st);
    renderTablePage(tableId);
    updateEvidenceSummary(tableId);
    updateIssueSummary(tableId);
  };

  const applyQuickDrill = (tableId, items, searchValue) => {
    resetTableFilters(tableId);
    quickDrill.set(tableId, items);
    const input = document.querySelector('[data-search-for="' + tableId + '"]');
    if (input) input.value = searchValue;
    applyFilter(tableId);
    renderQuickDrillStatus(tableId);
    const table = document.getElementById(tableId);
    if (table) table.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  document.querySelectorAll('[data-quick-event-for]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tableId = btn.getAttribute('data-quick-event-for');
      const eventId = btn.getAttribute('data-quick-event-val') || '';
      applyQuickDrill(tableId, [{ attr: 'data-event', val: eventId }], eventId);
    });
  });

  document.querySelectorAll('[data-quick-drill-for]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tableId = btn.getAttribute('data-quick-drill-for');
      const eventId = btn.getAttribute('data-quick-event') || '';
      const code = btn.getAttribute('data-quick-code') || '';
      const player = btn.getAttribute('data-quick-player') || '';
      const items = [{ attr: 'data-event', val: eventId }];
      if (code) items.push({ attr: 'data-code', val: code });
      if (player) items.push({ attr: 'data-player', val: player });
      applyQuickDrill(tableId, items, eventId);
    });
  });

  document.querySelectorAll('.copy-id').forEach((el) => {
    el.addEventListener('click', () => {
      const val = el.getAttribute('data-copy') || el.textContent || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val).catch(() => {});
      }
      el.classList.add('copied');
      setTimeout(() => el.classList.remove('copied'), 900);
    });
  });

  document.querySelectorAll('[data-copy-snippet]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy-snippet') || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text).catch(() => {});
      }
      const orig = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = orig; }, 1400);
    });
  });

  if (location.protocol.startsWith('http')) {
    const badge = document.getElementById('bundle-coverage-badge');
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    try {
      const ws = new WebSocket(wsProto + '//' + location.host + '/ws');
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'gslive_bundle_ingested' && badge) {
            const nextBundles = Number(badge.dataset.bundles || 0) + 1;
            badge.dataset.bundles = String(nextBundles);
            badge.className = 'coverage-badge is-ready';
            badge.dataset.state = 'success';
            badge.textContent = nextBundles + ' bundles · ingested (reload to view)';
          }
        } catch { /* ignore non-JSON frames */ }
      });
    } catch { /* ignore socket failures */ }
  }

  document.querySelectorAll('[data-export-for]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tableId = btn.getAttribute('data-export-for');
      const table = document.getElementById(tableId);
      if (!table || !table.tBodies[0]) return;
      const esc = (s) => {
        const clean = String(s).replace(/\\s+/g, ' ').trim();
        return /[",\\n]/.test(clean) ? '"' + clean.replace(/"/g, '""') + '"' : clean;
      };
      const lines = [];
      const headers = Array.from(table.tHead.rows[0].cells).map((c) => esc(c.textContent.replace(/[▲▼]/g, '')));
      lines.push(headers.join(','));
      for (const row of getDataRows(table.tBodies[0])) {
        if (row.dataset.filteredOut === '1') continue;
        lines.push(
          Array.from(row.cells)
            .map((c) => {
              const clone = c.cloneNode(true);
              clone.querySelectorAll('details').forEach((d) => d.remove());
              return esc(clone.textContent);
            })
            .join(','),
        );
      }
      const blob = new Blob([lines.join('\\r\\n') + '\\r\\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (btn.getAttribute('data-export-name') || 'evidence.csv');
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  });

  document.querySelectorAll('[data-ev-summary-for]').forEach((el) => {
    updateEvidenceSummary(el.getAttribute('data-ev-summary-for'));
  });
  document.querySelectorAll('[data-issue-summary-for]').forEach((el) => {
    updateIssueSummary(el.getAttribute('data-issue-summary-for'));
  });
  document.querySelectorAll('[data-quick-search-for]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tableId = btn.getAttribute('data-quick-search-for');
      const val = btn.getAttribute('data-quick-search-val') || '';
      const input = document.querySelector('[data-search-for="' + tableId + '"]');
      if (input) {
        resetTableFilters(tableId);
        quickDrill.delete(tableId);
        renderQuickDrillStatus(tableId);
        input.value = val;
        applyFilter(tableId);
        input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  });

  document.querySelectorAll('.search-input[data-search-for]').forEach((input) => {
    input.addEventListener('input', () => {
      const tableId = input.getAttribute('data-search-for');
      quickDrill.delete(tableId);
      renderQuickDrillStatus(tableId);
      applyFilter(tableId);
    });
  });
  document.querySelectorAll('.filter-group .filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = btn.closest('.filter-group');
      group.querySelectorAll('.filter-btn').forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      applyFilter(group.getAttribute('data-filter-for'));
    });
  });

  document.querySelectorAll('table[data-table]').forEach((table) => {
    if (table.id) renderTablePage(table.id);
  });

  // Deep-link anchor offset + active nav highlighting (topbar wraps on narrower viewports).
  const topbar = document.querySelector('.topbar');
  const navLinks = Array.from(document.querySelectorAll('.nav-links a[href^="#"]'));
  const setActiveHref = (href) => {
    navLinks.forEach((a) => a.classList.toggle('nav-active', a.getAttribute('href') === href));
  };
  const syncTopbarOffset = () => {
    if (!topbar) return;
    const h = Math.ceil(topbar.getBoundingClientRect().height) + 12;
    document.documentElement.style.setProperty('--topbar-h', h + 'px');
  };
  syncTopbarOffset();
  if (typeof ResizeObserver !== 'undefined' && topbar) {
    new ResizeObserver(syncTopbarOffset).observe(topbar);
  }
  navLinks.forEach((a) => {
    a.addEventListener('click', () => setActiveHref(a.getAttribute('href')));
  });
  if (location.hash) setActiveHref(location.hash);
  const alignInitialHash = () => {
    if (!location.hash) return;
    const target = document.getElementById(location.hash.slice(1));
    if (target) target.scrollIntoView({ block: 'start', behavior: 'instant' });
    setActiveHref(location.hash);
  };
  if (location.hash) {
    requestAnimationFrame(alignInitialHash);
    window.addEventListener('load', alignInitialHash, { once: true });
  }
  if (typeof IntersectionObserver !== 'undefined' && navLinks.length) {
    const targets = navLinks.map((a) => {
      const id = (a.getAttribute('href') || '').slice(1);
      return id ? document.getElementById(id) : null;
    }).filter(Boolean);
    const visible = new Map();
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => visible.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0));
      let bestId = '';
      let bestScore = 0;
      visible.forEach((score, id) => { if (score > bestScore) { bestScore = score; bestId = id; } });
      if (bestId) setActiveHref('#' + bestId);
    }, { rootMargin: '-20% 0px -60% 0px', threshold: [0, 0.05, 0.25, 0.5] });
    targets.forEach((t) => io.observe(t));
  }
})();
`;

function buildBrandFaviconUri(): string {
  const brands = Object.values(AUDIT_DOMAIN_BRANDING);
  const count = Math.max(1, brands.length);
  const barWidth = count === 3 ? 10 : Math.max(4, Math.min(10, Math.floor(40 / count)));
  const gap =
    count === 1 ? 0 : count === 3 ? 5 : Math.max(1, (44 - barWidth * count) / (count - 1));
  const startX = count === 3 ? 12 : (64 - (barWidth * count + gap * (count - 1))) / 2;
  const rects = brands
    .map((brand, i) => {
      const height = count === 3 ? 20 + i * 10 : 12 + ((i + 1) * 32) / count;
      const y = count === 3 ? 32 - i * 10 : 52 - height;
      const x = startX + i * (barWidth + gap);
      return (
        '<rect x="' +
        x.toFixed(1) +
        '" y="' +
        y.toFixed(1) +
        '" width="' +
        barWidth +
        '" height="' +
        height.toFixed(1) +
        '" rx="3" fill="' +
        brand.accent +
        '"/>'
      );
    })
    .join('');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="' +
    APP_BRAND_VIEW.theme.background +
    '"/>' +
    rects +
    '</svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

const BRAND_FAVICON_URI = buildBrandFaviconUri();

/** Redacts local OS home directory prefixes (e.g. C:\Users\<name>\Downloads -> ~/Downloads) before rendering in HTML. */
export function sanitizeDisplaySourcePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'n/a';
  const normalized = trimmed.replaceAll('\\', '/');
  const winHome = /^[A-Za-z]:\/Users\/[^/]+(?:\/(.*))?$/i.exec(normalized);
  if (winHome) return winHome[1] ? `~/${winHome[1]}` : '~';
  const unixHome = /^\/(?:Users|home)\/[^/]+(?:\/(.*))?$/i.exec(normalized);
  if (unixHome) return unixHome[1] ? `~/${unixHome[1]}` : '~';
  return normalized;
}

function pageShell(title: string, topbarHtml: string, body: string[]): string {
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="theme-color" content="' + APP_BRAND_VIEW.theme.surface + '">',
    '<meta name="color-scheme" content="dark light">',
    '<link rel="icon" type="image/svg+xml" href="' + BRAND_FAVICON_URI + '">',
    '<title>' + htmlEscape(title) + '</title>',
    renderThemeBootScript(),
    '<style>' + SHARED_CSS + '</style></head><body>',
    topbarHtml,
    '<main>',
    ...body,
    '</main>',
    '<script>' + SHARED_JS + '</script>',
    '<script>(()=>{' + buildThemeToggleJs(APP_BRAND_VIEW.theme.surface) + '\n})();</script>',
    '</body></html>',
  ].join('\n');
}

export function buildDossierHtml(
  player: PlayerScore,
  outputs: HtmlReportData,
  dossierPlayers: readonly PlayerScore[] = outputs.playerScores.filter(
    (s) => s.severity !== 'none',
  ),
): string {
  const dossierSet = new Set(dossierPlayers.map((p) => p.playerId));
  const idx = dossierPlayers.findIndex((p) => p.playerId === player.playerId);
  const prev = idx > 0 ? dossierPlayers[idx - 1] : undefined;
  const next = idx >= 0 && idx < dossierPlayers.length - 1 ? dossierPlayers[idx + 1] : undefined;

  const forensic = outputs.playerForensics.find((row) => row.playerId === player.playerId);
  const linkage = outputs.accountLinkage.find((row) => row.playerId === player.playerId);
  const diagnostic = outputs.reconciliationDiagnostics.find(
    (row) => row.playerId === player.playerId,
  );
  const statRow = outputs.playerStatistics?.find((row) => row.playerId === player.playerId);
  const patternRow = outputs.playerPatterns?.find((row) => row.playerId === player.playerId);
  const predictionRow = outputs.playerPredictions?.find((row) => row.playerId === player.playerId);
  const snapshotPredictionRow = outputs.snapshotPlayerPredictions?.find(
    (row) => row.playerId === player.playerId,
  );
  const ppmPlayerRow = outputs.ppmReport?.players.find((row) => row.playerId === player.playerId);
  const microRow = outputs.microstructureReport?.players.find(
    (row) => row.playerId === player.playerId,
  );
  const betlogRow = outputs.betlogMetaReport?.players.find(
    (row) => row.playerId === player.playerId,
  );
  const traderAction = outputs.betlogMetaReport?.traderActions.find(
    (act) =>
      act.targetId === player.playerId ||
      act.linkedAccounts.split(';').filter(Boolean).includes(player.playerId),
  );
  const buckets = outputs.oddsBuckets.filter((row) => row.playerId === player.playerId);
  const allEvidence = outputs.playerEvidence.filter((row) => row.playerId === player.playerId);
  const evidence = [...allEvidence]
    .sort(
      (a, b) =>
        Math.abs(b.groupResult) - Math.abs(a.groupResult) ||
        b.eventStartTimeIso.localeCompare(a.eventStartTimeIso),
    )
    .slice(0, 150);

  const topbar =
    '<header class="topbar"><div class="topbar-inner">' +
    '<div class="brand"><img src="/brand/icon.png?size=64" width="22" height="22" class="brand-logo" alt="Securereview app icon"><a href="../index.html" style="color:inherit">Betting Audit</a> <span class="muted">/</span> <a href="index.html" style="color:inherit">gsLive Dossiers</a> <span class="muted">/</span> ' +
    htmlEscape(player.playerId) +
    '</div>' +
    '<nav class="nav-links">' +
    '<a href="#overview">Overview</a>' +
    '<a href="#charts">Charts</a>' +
    '<a href="#profile">Profile</a>' +
    '<a href="#odds">Odds</a>' +
    '<a href="#linkage">Linkage</a>' +
    '<a href="#evidence">Evidence</a>' +
    '</nav>' +
    '<div class="pager">' +
    (prev
      ? '<a href="' +
        htmlEscape(safeFileName(prev.playerId)) +
        '.html">← ' +
        htmlEscape(prev.playerId) +
        '</a>'
      : '') +
    (next
      ? '<a href="' +
        htmlEscape(safeFileName(next.playerId)) +
        '.html">' +
        htmlEscape(next.playerId) +
        ' →</a>'
      : '') +
    '</div>' +
    renderThemeToggle() +
    '</div></header>';

  const profitCardCls = player.profit >= 0 ? 'card card-pos' : 'card card-neg';
  const exTop = forensic?.profitExcludingTopWin ?? 0;
  const exTopCls =
    exTop >= 0
      ? (forensic?.topWinShare ?? 0) >= 0.5
        ? 'card card-warn'
        : 'card card-pos'
      : 'card card-neg';

  const cards = [
    '<div class="cards" id="overview">',
    '<div class="card card-accent"><span class="card-label">Tickets</span><b>' +
      player.tickets +
      '</b><span class="card-sub">' +
      player.wins +
      'W / ' +
      player.losses +
      'L · exp ' +
      num(player.expectedWins, 1) +
      '</span></div>',
    '<div class="' +
      profitCardCls +
      '"><span class="card-label">Profit</span><b class="' +
      (player.profit >= 0 ? 'pos' : 'neg') +
      '">' +
      htmlEscape(moneySigned(player.profit)) +
      '</b><span class="card-sub">ROI ' +
      htmlEscape(percent(player.roi)) +
      ' · Risk ' +
      htmlEscape(money(player.risk)) +
      '</span></div>',
    '<div class="' +
      exTopCls +
      '"><span class="card-label">Profit ex-top win</span><b class="' +
      (exTop >= 0 ? 'pos' : 'neg') +
      '">' +
      htmlEscape(moneySigned(exTop)) +
      '</b><span class="card-sub">Top win ' +
      htmlEscape(money(forensic?.maxWin ?? 0)) +
      ' (' +
      percent(forensic?.topWinShare ?? 0) +
      ')</span></div>',
    '<div class="card"><span class="card-label">Win Z / Profit Z</span><b>' +
      num(player.winZ, 2) +
      ' / ' +
      num(player.profitZ, 2) +
      '</b><span class="card-sub">Win Q ' +
      num(player.winQ, 4) +
      '</span></div>',
    '<div class="card"><span class="card-label">CUSUM ratio</span><b>' +
      num(player.cusumWinRatio, 2) +
      '</b><span class="card-sub">Profit CUSUM ' +
      num(player.cusumProfitRatio, 2) +
      '</span></div>',
    '<div class="card"><span class="card-label">Live / Parlay share</span><b>' +
      percent(forensic?.liveShare ?? 0) +
      '</b><span class="card-sub">Parlay ' +
      percent(forensic?.parlayShare ?? 0) +
      ' · ' +
      (forensic?.longestWinStreak ?? 0) +
      'W max streak</span></div>',
    '<div class="card"><span class="card-label">Predicted + next window</span><b>' +
      percent(predictionRow?.predictedPositiveProb ?? 0) +
      '</b><span class="card-sub">' +
      htmlEscape(
        (predictionRow?.topDrivers || 'no drivers')
          .split(/[,;|]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .join(' · '),
      ) +
      '</span></div>',
    '</div>',
  ];

  const diagBanner =
    (traderAction
      ? '<div class="callout"><b>Trader Remediation Queue (#' +
        traderAction.priorityRank +
        ' · ' +
        htmlEscape(traderAction.urgency.toUpperCase()) +
        ' · <code>' +
        htmlEscape(traderAction.vulnerability) +
        '</code>):</b> ' +
        htmlEscape(traderAction.recommendedActionSpec) +
        ' <span class="muted">(Target collar: <b>' +
        htmlEscape(traderAction.recommendedCollar) +
        '</b> · Target hold: <b>' +
        htmlEscape(traderAction.recommendedDelaySec) +
        '</b>)</span></div>'
      : '') +
    (diagnostic
      ? '<div class="callout"><b>Reconciliation mismatch detected:</b> Best matching basis is <code>' +
        htmlEscape(diagnostic.bestMatchingBasis) +
        '</code> — ' +
        htmlEscape(diagnostic.causeHint) +
        ' (leg diff: ' +
        htmlEscape(diagnostic.legDiff) +
        ', profit diff: ' +
        htmlEscape(moneySigned(diagnostic.profitDiff)) +
        ').</div>'
      : '');

  const formatPeerList = (raw: string): string => {
    if (!raw.trim()) return '<span class="muted">none</span>';
    return raw
      .split(/[,;|]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((id) => playerLink(id, dossierSet, ''))
      .join(', ');
  };

  const formatGroupPills = (raw: string): string => {
    if (!raw.trim()) return '<span class="muted">none</span>';
    return raw
      .split(/[,;|]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((g) => '<code>' + htmlEscape(g) + '</code>')
      .join(' ');
  };

  const preMatchTickets = Math.max(
    0,
    (forensic?.tickets ?? player.tickets) - (forensic?.liveTickets ?? 0),
  );
  const firstAt = forensic?.firstTicketAt ? forensic.firstTicketAt.slice(0, 10) : '—';
  const lastAt = forensic?.lastTicketAt ? forensic.lastTicketAt.slice(0, 10) : '—';
  const identityCard = renderKvCard('Identity, Concentration & Activity', [
    {
      label: 'User ID / Agent',
      html:
        '<span class="copy-id" data-copy="' +
        htmlEscape(player.userId) +
        '" title="Click to copy user ID">' +
        htmlEscape(player.userId) +
        '</span> <span class="muted">·</span> <b>' +
        htmlEscape(player.agent) +
        '</b>',
    },
    { label: 'Alert severity', html: severityBadge(player.severity) },
    { label: 'Screening flags', html: flagPills(player.flags) },
    ...(betlogRow
      ? [
          {
            label: 'Risk profile template',
            html:
              '<code>' +
              htmlEscape(betlogRow.primaryProfile) +
              '</code>' +
              (betlogRow.profileSwitched
                ? ' <span class="pill pill-warn" title="All profiles: ' +
                  htmlEscape(betlogRow.allProfiles) +
                  '">SWITCHED (' +
                  htmlEscape(betlogRow.allProfiles) +
                  ')</span>'
                : betlogRow.primaryProfile.startsWith('PLAYER_')
                  ? ' <span class="pill pill-warn">custom override</span>'
                  : ' <span class="muted">(agent sheet)</span>'),
          },
          {
            label: 'Live hold delay / accept latency',
            html:
              '<b>' +
              (betlogRow.minDelaySec === betlogRow.maxDelaySec
                ? betlogRow.maxDelaySec + 's'
                : betlogRow.minDelaySec + 's → ' + betlogRow.maxDelaySec + 's') +
              '</b> cfg <span class="muted">·</span> med <b>' +
              num(betlogRow.medianAcceptLatencySec, 2) +
              's</b> / max <b>' +
              num(betlogRow.maxAcceptLatencySec, 2) +
              's</b> <span class="pill' +
              (betlogRow.throttleStatus === 'unthrottled_sharp' ||
              betlogRow.throttleStatus === 'heavy_bot_delay' ||
              betlogRow.throttleStatus === 'bot_flagged'
                ? ' pill-warn'
                : '') +
              '">' +
              htmlEscape(betlogRow.throttleStatus) +
              '</span>',
          },
        ]
      : []),
    {
      label: 'Top sport',
      html:
        '<b>' +
        htmlEscape(player.topSport) +
        '</b>' +
        (patternRow ? ' ' + miniBar(patternRow.topSportShare, 'accent') : ''),
    },
    {
      label: 'Top league',
      html:
        '<b>' +
        htmlEscape(player.topLeague) +
        '</b>' +
        (patternRow ? ' ' + miniBar(patternRow.topLeagueShare, 'accent') : ''),
    },
    {
      label: 'Top market',
      html:
        '<code>' +
        htmlEscape(player.topMarketId) +
        '</code> <b>' +
        htmlEscape(player.topMarket) +
        '</b>' +
        (patternRow ? ' ' + miniBar(patternRow.topMarketShare, 'accent') : ''),
    },
    {
      label: 'Active window',
      html:
        htmlEscape(firstAt + ' → ' + lastAt) +
        (patternRow
          ? ' <span class="muted">(' +
            patternRow.activeDays +
            'd · ' +
            num(patternRow.ticketsPerActiveDay, 1) +
            '/d · max ' +
            patternRow.maxTicketsInHour +
            '/hr)</span>'
          : ''),
    },
    {
      label: 'Live vs. pre-match',
      html:
        '<b>' +
        (forensic?.liveTickets ?? 0) +
        '</b> live / ' +
        preMatchTickets +
        ' pre <span class="muted">(' +
        percent(forensic?.liveShare ?? 0) +
        ' live)</span>',
    },
    {
      label: 'Straight vs. parlay',
      html:
        '<b>' +
        (forensic?.straightTickets ?? 0) +
        '</b> straight / ' +
        (forensic?.parlayTickets ?? 0) +
        ' parlay <span class="muted">(' +
        (forensic?.legs ?? player.tickets) +
        ' legs)</span>',
    },
  ]);

  const topShare = forensic?.topWinShare ?? 0;
  const stakeCard = renderKvCard('Stake, Pricing & Streak Forensics', [
    {
      label: 'Total risk / profit / ROI',
      html:
        htmlEscape(money(player.risk)) +
        ' <span class="muted">·</span> <span class="' +
        (player.profit >= 0 ? 'pos' : 'neg') +
        '">' +
        htmlEscape(moneySigned(player.profit)) +
        '</span> <span class="muted">·</span> <span class="' +
        (player.roi >= 0 ? 'pos' : 'neg') +
        '">' +
        htmlEscape((player.roi >= 0 ? '+' : '') + percent(player.roi)) +
        '</span>',
    },
    {
      label: 'Profit excluding top win',
      html:
        '<span class="' +
        (exTop >= 0 ? 'pos' : 'neg') +
        '">' +
        htmlEscape(moneySigned(exTop)) +
        '</span>',
    },
    {
      label: 'Largest single win',
      html:
        '<b>' +
        htmlEscape(money(forensic?.maxWin ?? 0)) +
        '</b> ' +
        miniBar(topShare, topShare >= 0.5 ? 'warn' : 'pos'),
    },
    {
      label: 'Longest / current win streak',
      html:
        '<b>' +
        (forensic?.longestWinStreak ?? 0) +
        'W</b> longest <span class="muted">·</span> <b>' +
        (forensic?.currentWinStreak ?? 0) +
        'W</b> current',
    },
    {
      label: 'Average stake',
      html: '<b>' + htmlEscape(money(forensic?.avgStake ?? 0)) + '</b>',
    },
    {
      label: 'Stake HHI / escalation',
      html:
        'HHI <b>' +
        num(forensic?.stakeHhi ?? 0, 4) +
        '</b>' +
        (patternRow
          ? ' <span class="muted">·</span> <b>' +
            num(patternRow.stakeEscalation, 2) +
            '×</b> late/early'
          : ''),
    },
    {
      label: 'Average / median decimal odds',
      html:
        '<b>' +
        num(forensic?.avgOdds ?? player.avgOdds, 2) +
        '</b> avg <span class="muted">·</span> <b>' +
        num(forensic?.medianOdds ?? player.avgOdds, 2) +
        '</b> med',
    },
    ...(microRow
      ? [
          {
            label: 'Wager collar (avg / first → last)',
            html:
              '<b>' +
              htmlEscape(money(microRow.avgOfferedLimit)) +
              '</b> <span class="muted">(' +
              htmlEscape(money(microRow.firstOfferedLimit)) +
              ' → ' +
              htmlEscape(money(microRow.lastOfferedLimit)) +
              ')</span> · <code>' +
              htmlEscape(microRow.collarStatus) +
              '</code>',
          },
          {
            label: 'Max-limit / to-win / alt-line share',
            html:
              'MaxLim <b>' +
              percent(microRow.maxLimitShare) +
              '</b> <span class="muted">·</span> To-Win <b>' +
              percent(microRow.toWinSizingShare) +
              '</b> <span class="muted">·</span> Alt <b>' +
              percent(microRow.altLineShare) +
              '</b>',
          },
        ]
      : []),
    ...(betlogRow
      ? [
          {
            label: 'Danger-zone confirm / feed / SGP',
            html:
              'Supp <b>' +
              betlogRow.suppTriggeredLegs +
              '</b> (' +
              percent(betlogRow.suppTriggerShare) +
              (betlogRow.suppRejectedLegs > 0
                ? ' · <span class="neg">' + betlogRow.suppRejectedLegs + ' rej</span>'
                : '') +
              ') <span class="muted">·</span> Acc=2 <b>' +
              percent(betlogRow.acceptAnyMovementShare) +
              '</b>' +
              (betlogRow.correlatedSgpLegs > 0
                ? ' <span class="muted">·</span> SGP <b>' + betlogRow.correlatedSgpLegs + '</b>'
                : '') +
              (betlogRow.marketSetLegs > 0
                ? ' <span class="muted">·</span> MS <b>' + betlogRow.marketSetLegs + '</b>'
                : '') +
              (betlogRow.nonOmegaFeedLegs > 0
                ? ' <span class="muted">·</span> <span class="pill pill-warn">main:' +
                  betlogRow.nonOmegaFeedLegs +
                  '</span>'
                : ''),
          },
        ]
      : []),
    ...(ppmPlayerRow
      ? [
          {
            label: 'Cross-platform PPM (legs / EV / P&L)',
            html:
              '<b>' +
              ppmPlayerRow.legs +
              '</b> legs · EV <b>' +
              htmlEscape(moneySigned(ppmPlayerRow.evSum)) +
              '</b> · <span class="' +
              (ppmPlayerRow.profit >= 0 ? 'pos' : 'neg') +
              '">' +
              htmlEscape(moneySigned(ppmPlayerRow.profit)) +
              '</span>',
          },
        ]
      : []),
    ...(patternRow
      ? [
          {
            label: 'Price tier mix',
            html:
              'Fav ' +
              percent(patternRow.favoriteShare) +
              ' <span class="muted">·</span> Mid ' +
              percent(patternRow.midOddsShare) +
              ' <span class="muted">·</span> Long ' +
              percent(patternRow.longshotShare),
          },
        ]
      : []),
  ]);

  const statsCard = renderKvCard('Statistical Rigor & Predictive Models', [
    {
      label: 'Win Z / BH q-value',
      html:
        '<span class="' +
        (player.winZ >= 3 ? 'z-high' : player.winZ >= 2 ? 'z-med' : '') +
        '">' +
        num(player.winZ, 2) +
        '</span> <span class="muted">(q = ' +
        num(player.winQ, 4) +
        ')</span>',
    },
    {
      label: 'Profit Z / BH q-value',
      html:
        '<span class="' +
        (player.profitZ >= 3 ? 'z-high' : player.profitZ >= 2 ? 'z-med' : '') +
        '">' +
        num(player.profitZ, 2) +
        '</span> <span class="muted">(q = ' +
        num(player.profitQ, 4) +
        ')</span>',
    },
    {
      label: 'CUSUM persistence (win / profit)',
      html:
        '<b>' +
        num(player.cusumWinRatio, 2) +
        '</b> <span class="muted">(peak ' +
        num(player.cusumWinPeak, 1) +
        ')</span> · <b>' +
        num(player.cusumProfitRatio, 2) +
        '</b> <span class="muted">(peak ' +
        num(player.cusumProfitPeak, 1) +
        ')</span>',
    },
    ...(statRow
      ? [
          {
            label: 'Exact Poisson-binomial tail',
            html:
              'p = <b>' +
              num(statRow.exactWinP, 6) +
              '</b> <span class="muted">· q = ' +
              num(statRow.exactWinQ, 4) +
              '</span>',
          },
          {
            label: 'Bootstrap 95% ROI CI',
            html:
              '<span class="' +
              (statRow.roiCiLow > 0 ? 'pos' : '') +
              '">' +
              (statRow.roiCiLow > 0 ? '+' : '') +
              percent(statRow.roiCiLow) +
              ' → ' +
              (statRow.roiCiHigh > 0 ? '+' : '') +
              percent(statRow.roiCiHigh) +
              '</span> <span class="muted">(' +
              statRow.bootstrapIterations +
              ' draws)</span>',
          },
        ]
      : []),
    ...(patternRow
      ? [
          {
            label: 'Behavioral archetype',
            html:
              '<code>' +
              htmlEscape(patternRow.archetype) +
              '</code>' +
              (patternRow.ringClusterId
                ? ' <span class="pill pill-warn">' +
                  htmlEscape(patternRow.ringClusterId) +
                  '</span>'
                : ''),
          },
          {
            label: 'Max same-event stack / line move +',
            html:
              '<b>' +
              patternRow.maxEventStack +
              '</b> tickets/event <span class="muted">·</span> <b>' +
              percent(patternRow.positiveOddsMoveShare) +
              '</b> beat opening odds',
          },
          { label: 'Behavioral patterns', html: flagPills(patternRow.patterns) },
        ]
      : []),
    ...(predictionRow
      ? [
          {
            label: 'Pattern model next-window +',
            html:
              '<b>' +
              percent(predictionRow.predictedPositiveProb) +
              '</b> <span class="muted">(' +
              (predictionRow.expectedLift >= 0 ? '+' : '') +
              percent(predictionRow.expectedLift) +
              ' lift)</span>',
          },
          { label: 'Pattern model drivers', html: flagPills(predictionRow.topDrivers) },
        ]
      : []),
    ...(snapshotPredictionRow
      ? [
          {
            label: 'Snapshot logistic next-window +',
            html:
              '<b>' +
              percent(snapshotPredictionRow.predictedPositiveProb) +
              '</b> <span class="muted">(' +
              (snapshotPredictionRow.expectedLift >= 0 ? '+' : '') +
              percent(snapshotPredictionRow.expectedLift) +
              ' lift)</span>',
          },
          { label: 'Snapshot logistic drivers', html: flagPills(snapshotPredictionRow.topDrivers) },
        ]
      : []),
  ]);

  const linkageCard = renderKvCard(
    'Account Linkage & Ring Context',
    [
      {
        label: 'Max linkage confidence',
        html:
          linkage && linkage.linkageScore > 0
            ? miniBar(linkage.linkageScore / 100, linkage.linkageScore >= 60 ? 'warn' : 'accent')
            : '<span class="muted">0%</span>',
      },
      {
        label: 'User group ID(s)',
        html: formatGroupPills(linkage?.sameGroupIds || forensic?.userGroupIds || ''),
      },
      {
        label: 'Same-group peers',
        html:
          '<b>' +
          (linkage?.sameGroupPeerCount ?? 0) +
          '</b> total <span class="muted">·</span> <b>' +
          (forensic?.sameGroupFlaggedPeers ?? linkage?.sameGroupFlaggedPeerCount ?? 0) +
          '</b> flagged',
      },
      {
        label: 'Flagged group peers',
        html: formatPeerList(linkage?.sameGroupFlaggedPeers ?? ''),
      },
      {
        label: 'Dedicated IP peers (non-NAT)',
        html:
          linkage && linkage.dedicatedIpPeerCount > 0
            ? '<b>' +
              linkage.dedicatedIpPeerCount +
              '</b> <span class="muted">·</span> ' +
              formatPeerList(linkage.dedicatedIpPeers)
            : '<span class="muted">none</span>',
      },
      {
        label: 'Relay / CGNAT IP peers',
        html:
          '<b>' +
          (linkage?.relayIpPeerCount ?? 0) +
          '</b> <span class="muted">(filtered from ring clustering)</span>',
      },
      {
        label: 'Synchronized co-bet peers (≤180s)',
        html:
          linkage && linkage.syncCoBetPeerCount > 0
            ? '<b>' +
              linkage.syncCoBetPeerCount +
              '</b> <span class="muted">·</span> ' +
              formatPeerList(linkage.syncCoBetPeers)
            : '<span class="muted">none</span>',
      },
      {
        label: 'Distinct IPs / suspected bot',
        html:
          '<b>' +
          (forensic?.ipCount ?? linkage?.ipCount ?? 0) +
          '</b> IPs <span class="muted">·</span> ' +
          ((forensic?.suspectedBot ?? linkage?.suspectedBot)
            ? '<span class="pill pill-warn">suspected bot</span>'
            : '<span class="badge badge-none">not flagged as bot</span>'),
      },
      {
        label: 'Linkage flags',
        html: flagPills(linkage?.flags ?? ''),
      },
      ...(ppmPlayerRow
        ? [
            {
              label: 'gsBuilder (Props & Parlays / PPM)',
              html:
                '<b>' +
                ppmPlayerRow.legs +
                '</b> legs (' +
                ppmPlayerRow.tickets +
                ' tickets) <span class="muted">·</span> <b class="' +
                (ppmPlayerRow.profit >= 0 ? 'pos' : 'neg') +
                '">' +
                htmlEscape(moneySigned(ppmPlayerRow.profit)) +
                '</b> (' +
                percent(ppmPlayerRow.roi) +
                ' ROI · Z ' +
                num(ppmPlayerRow.winZ, 2) +
                '/' +
                num(ppmPlayerRow.profitZ, 2) +
                ') <span class="muted">· Combined:</span> <b class="' +
                (ppmPlayerRow.combinedProfit >= 0 ? 'pos' : 'neg') +
                '">' +
                htmlEscape(moneySigned(ppmPlayerRow.combinedProfit)) +
                '</b>' +
                (outputs.ppmReport?.sharpPlayers.some((sp) => sp.playerId === player.playerId)
                  ? ' · <a href="../gsbuilder-dossiers/' +
                    htmlEscape(safeFileName(player.playerId)) +
                    '.html">Open gsBuilder dossier →</a>'
                  : ''),
            },
          ]
        : []),
    ],
    'linkage',
  );

  const bucketRows: TableRow[] = buckets.map((row) => ({
    cells: [
      cell(row.bucket),
      cell(row.tickets, { numeric: true }),
      cell(row.wins, { numeric: true }),
      cell(num(row.expectedWins, 2), { numeric: true, sortValue: row.expectedWins }),
      zCell(row.winZ),
      profitCell(row.profit),
      pctCell(row.roi, true),
    ],
  }));

  const allChronologicalEvidence = [...allEvidence].sort(
    (a, b) =>
      a.eventStartTimeIso.localeCompare(b.eventStartTimeIso) ||
      a.ticketId.localeCompare(b.ticketId),
  );
  const chronologicalEvidence = [...evidence].sort(
    (a, b) =>
      a.eventStartTimeIso.localeCompare(b.eventStartTimeIso) ||
      a.ticketId.localeCompare(b.ticketId),
  );
  const startTimeCounts = new Map<string, number>();
  for (const row of allEvidence) {
    startTimeCounts.set(
      row.eventStartTimeIso,
      (startTimeCounts.get(row.eventStartTimeIso) ?? 0) + 1,
    );
  }
  const cumProfitByTicket = new Map<string, number>();
  let runningPnl = 0;
  for (const row of allChronologicalEvidence) {
    runningPnl += row.groupResult;
    cumProfitByTicket.set(row.ticketId, runningPnl);
  }
  const evidenceHeading =
    evidence.length < allEvidence.length
      ? evidence.length +
        ' of ' +
        allEvidence.length +
        ' tickets shown - largest by result; cumulative P&L over full history'
      : evidence.length + ' tickets, chronological with cumulative P&L';

  const evidenceRows: TableRow[] = chronologicalEvidence.map((row) => {
    const cluster = startTimeCounts.get(row.eventStartTimeIso) ?? 1;
    const cumPnl = cumProfitByTicket.get(row.ticketId) ?? 0;
    const dateShort = row.eventStartTimeIso.replace('T', ' ').slice(0, 16);
    const settledShort = row.calcTimeIso ? row.calcTimeIso.replace('T', ' ').slice(0, 16) : '—';
    return {
      attrs: {
        'data-outcome': row.won ? 'win' : 'loss',
        'data-bet': String(round(row.bet, 2)),
        'data-result': String(round(row.groupResult, 3)),
      },
      cells: [
        cell(dateShort, {
          sortValue: row.eventStartTimeIso,
          rawHtml:
            htmlEscape(dateShort) +
            (cluster >= 2
              ? '<span class="cluster-tag" title="' +
                cluster +
                ' tickets share this event start timestamp">×' +
                cluster +
                '</span>'
              : ''),
        }),
        cell(settledShort, { sortValue: row.calcTimeIso || '' }),
        cell(row.ticketId, {
          rawHtml:
            '<span class="copy-id" data-copy="' +
            htmlEscape(row.ticketId) +
            '" title="Click to copy ticket ID">' +
            htmlEscape(row.ticketId) +
            '</span>',
        }),
        cell(row.ticketNumber, {
          rawHtml:
            '<span class="copy-id" data-copy="' +
            htmlEscape(row.ticketNumber) +
            '" title="Click to copy ticket number">' +
            htmlEscape(row.ticketNumber) +
            '</span>',
        }),
        cell(row.ticketEventId || '—', {
          rawHtml: row.ticketEventId
            ? '<span class="copy-id" data-copy="' +
              htmlEscape(row.ticketEventId) +
              '" title="Click to copy event ID">' +
              htmlEscape(row.ticketEventId) +
              '</span>'
            : '<span class="muted">—</span>',
        }),
        cell(row.ticketSport),
        cell(row.ticketLeague),
        cell(row.ticketMarketId, {
          numeric: true,
          sortValue: /^\d+$/.test(row.ticketMarketId)
            ? Number(row.ticketMarketId)
            : row.ticketMarketId,
          rawHtml: '<code>' + htmlEscape(row.ticketMarketId) + '</code>',
        }),
        cell(row.ticketMarketKind || 'other', {
          rawHtml: '<span class="pill">' + htmlEscape(row.ticketMarketKind || 'other') + '</span>',
        }),
        cell(row.ticketMarket, {
          rawHtml:
            htmlEscape(row.ticketMarket) +
            (row.hasAltLine
              ? ' <span class="pill pill-warn" title="Alternate / derivative line">ALT</span>'
              : '') +
            (row.hasCorrelatedSgp
              ? ' <span class="pill" title="Correlated / SGP leg group (betDetails.lg)">SGP</span>'
              : '') +
            (row.hasMarketSet
              ? ' <span class="pill" title="Market-set flag (betDetails.ms=1)">MS</span>'
              : ''),
        }),
        cell(
          (row.acceptLatencySec !== null ? num(row.acceptLatencySec, 1) + 's' : '—') +
            ' / ' +
            row.configuredDelay +
            's',
          {
            numeric: true,
            sortValue: row.acceptLatencySec ?? row.configuredDelay,
            rawHtml:
              '<span title="Actual acceptTime latency vs configured hold delay (profile ' +
              htmlEscape(row.profile || 'n/a') +
              ')">' +
              (row.acceptLatencySec !== null ? num(row.acceptLatencySec, 1) + 's' : '—') +
              '<span class="muted">/' +
              row.configuredDelay +
              's</span></span>' +
              (row.supplementalState
                ? ' <span class="pill' +
                  (row.supplementalState === 'REJECTED' ? ' pill-warn' : '') +
                  '" title="Supplemental live confirmation: ' +
                  htmlEscape(row.supplementalState) +
                  '">' +
                  (row.supplementalState === 'REJECTED' ? 'SUPP:REJ' : 'SUPP') +
                  '</span>'
                : '') +
              (row.feedSource && row.feedSource !== 'omega'
                ? ' <span class="pill pill-warn" title="Non-omega pricing feed: ' +
                  htmlEscape(row.feedSource) +
                  '">' +
                  htmlEscape(row.feedSource.toUpperCase()) +
                  '</span>'
                : '') +
              (row.acceptMode === '2'
                ? ' <span class="pill" title="accept=2 (accepted any odds movement)">A2</span>'
                : ''),
          },
        ),
        cell(money(row.bet), {
          numeric: true,
          sortValue: row.bet,
          rawHtml:
            htmlEscape(money(row.bet)) +
            (row.isMaxLimit
              ? ' <span class="pill pill-warn" title="Hit ≥95% of offered wager limit' +
                (row.offeredLimit ? ' ($' + round(row.offeredLimit, 0) + ')' : '') +
                '">MAX</span>'
              : row.isToWinSized
                ? ' <span class="pill" title="Fractional risk sized to win round unit">TW</span>'
                : ''),
        }),
        cell(num(row.finalOdds, 3), { numeric: true, sortValue: row.finalOdds }),
        cell(money(row.toWin), { numeric: true, sortValue: row.toWin }),
        profitCell(row.groupResult),
        profitCell(cumPnl),
        cell(row.won ? 'win' : 'loss', {
          rawHtml: row.won
            ? '<span class="badge state-pill" data-state="success">win</span>'
            : '<span class="badge state-pill" data-state="muted">loss</span>',
        }),
        cell(num(row.expectedWinProb, 4), { numeric: true, sortValue: row.expectedWinProb }),
        zCell(row.winZContribution),
        zCell(row.profitZContribution),
      ],
    };
  });

  return pageShell('Player dossier ' + player.playerId, topbar, [
    '<div class="hero">',
    '<h1>' + htmlEscape(player.playerId) + ' ' + severityBadge(player.severity) + '</h1>',
    '<p class="subhead">' +
      htmlEscape(player.agent) +
      (betlogRow ? ' · <code>' + htmlEscape(betlogRow.primaryProfile) + '</code>' : '') +
      ' · user <span class="copy-id" data-copy="' +
      htmlEscape(player.userId) +
      '" title="Click to copy user ID">' +
      htmlEscape(player.userId) +
      '</span> · ' +
      htmlEscape(player.topSport) +
      ' / ' +
      htmlEscape(player.topLeague) +
      ' · <code>' +
      htmlEscape(player.topMarketId) +
      '</code> ' +
      htmlEscape(player.topMarket) +
      '</p>',
    '<div style="margin-top:8px">' + flagPills(player.flags) + '</div>',
    '</div>',
    diagBanner,
    ...cards,
    '<section id="charts"><div class="grid-2">' +
      renderCumulativeProfitSvg(allEvidence) +
      renderOddsBucketChart(buckets) +
      '</div></section>',
    '<section id="profile"><h2>Forensic profile</h2><div class="grid-2">' +
      identityCard +
      stakeCard +
      statsCard +
      linkageCard +
      '</div></section>',
    '<section id="odds"><h2>Odds bucket performance</h2>' +
      renderTable(
        'dossier-buckets',
        [
          { label: 'Bucket' },
          { label: 'Tickets', numeric: true },
          { label: 'Wins', numeric: true },
          { label: 'Exp. wins', numeric: true },
          { label: 'Win Z', numeric: true },
          { label: 'Profit', numeric: true },
          { label: 'ROI', numeric: true },
        ],
        bucketRows,
        { emptyText: 'No odds-bucket rows.' },
      ) +
      '</section>',
    '<section id="evidence"><h2>Ticket evidence <span class="muted" style="font-size:13px;font-weight:400">(' +
      htmlEscape(evidenceHeading) +
      ')</span></h2>' +
      renderOutcomeStrip(allChronologicalEvidence) +
      (allEvidence.length
        ? '<div class="grid-3" style="margin-bottom:14px">' +
          renderEvidenceBreakdown('By Sport', allEvidence, (r) => r.ticketSport) +
          renderEvidenceBreakdown('By League', allEvidence, (r) => r.ticketLeague) +
          renderEvidenceBreakdown(
            'By Market',
            allEvidence,
            (r) => (r.ticketMarketId ? '[' + r.ticketMarketId + '] ' : '') + r.ticketMarket,
          ) +
          '</div>'
        : '') +
      '<div class="ev-summary" data-ev-summary-for="dossier-evidence"></div>' +
      '<div class="toolbar">' +
      '<input type="search" class="search-input" data-search-for="dossier-evidence" placeholder="Search ticket #, sport, league, market ID, market…">' +
      '<div class="filter-group" data-filter-for="dossier-evidence" data-filter-attr="data-outcome">' +
      '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
      '<button type="button" class="filter-btn" data-filter-val="win">Win</button>' +
      '<button type="button" class="filter-btn" data-filter-val="loss">Loss</button>' +
      '</div>' +
      '<button type="button" class="export-btn" data-export-for="dossier-evidence" data-export-name="' +
      htmlEscape(safeFileName(player.playerId)) +
      '-evidence.csv">Export visible CSV</button>' +
      '<span class="row-count muted" data-count-for="dossier-evidence">Showing ' +
      evidenceRows.length +
      ' of ' +
      evidenceRows.length +
      '</span></div>' +
      renderTable(
        'dossier-evidence',
        [
          { label: 'Event start' },
          { label: 'Settled' },
          { label: 'Ticket ID' },
          { label: 'Ticket #' },
          { label: 'Event ID' },
          { label: 'Sport' },
          { label: 'League' },
          { label: 'Market ID', numeric: true },
          { label: 'Market Kind' },
          { label: 'Market' },
          { label: 'Hold / Meta', numeric: true },
          { label: 'Bet', numeric: true },
          { label: 'Odds', numeric: true },
          { label: 'To win', numeric: true },
          { label: 'Result', numeric: true },
          { label: 'Cum. P&L', numeric: true },
          { label: 'Outcome' },
          { label: 'Break-even p', numeric: true },
          { label: 'Win Z Δ', numeric: true },
          { label: 'Profit Z Δ', numeric: true },
        ],
        evidenceRows,
        { emptyText: 'No evidence rows.' },
      ) +
      '</section>',
  ]);
}

function isHtmlReportData(
  value: HtmlReportData | readonly PlayerForensicRow[],
): value is HtmlReportData {
  return !Array.isArray(value);
}

export function buildDossierIndexHtml(
  dossierPlayers: readonly PlayerScore[],
  outputsOrForensics: HtmlReportData | readonly PlayerForensicRow[] = [],
): string {
  const fullOutputs = isHtmlReportData(outputsOrForensics) ? outputsOrForensics : null;
  const playerForensics: readonly PlayerForensicRow[] = fullOutputs
    ? fullOutputs.playerForensics
    : (outputsOrForensics as readonly PlayerForensicRow[]);
  const playerStatistics = fullOutputs?.playerStatistics ?? [];
  const playerPatterns = fullOutputs?.playerPatterns ?? [];
  const snapshotPredictions = fullOutputs?.snapshotPlayerPredictions ?? [];
  const playerPredictions = fullOutputs?.playerPredictions ?? [];
  const accountLinkage = fullOutputs?.accountLinkage ?? [];
  const diagnostics = fullOutputs?.reconciliationDiagnostics ?? [];
  const allIssues = fullOutputs?.issues ?? [];

  const forensicMap = new Map(playerForensics.map((row) => [row.playerId, row]));
  const statMap = new Map(playerStatistics.map((row) => [row.playerId, row]));
  const patternMap = new Map(playerPatterns.map((row) => [row.playerId, row]));
  const snapPredMap = new Map(snapshotPredictions.map((row) => [row.playerId, row]));
  const predMap = new Map(playerPredictions.map((row) => [row.playerId, row]));
  const diagMap = new Map(diagnostics.map((row) => [row.playerId, row]));
  const issueCountByPlayer = new Map<string, number>();
  for (const item of allIssues) {
    issueCountByPlayer.set(item.playerId, (issueCountByPlayer.get(item.playerId) ?? 0) + 1);
  }
  const dossierSet = new Set(dossierPlayers.map((p) => p.playerId));
  const playerById = new Map(dossierPlayers.map((p) => [p.playerId, p]));

  const topbar =
    '<header class="topbar"><div class="topbar-inner">' +
    '<div class="brand"><img src="/brand/icon.png?size=64" width="22" height="22" class="brand-logo" alt="Securereview app icon"><a href="../index.html" style="color:inherit">Betting Audit</a> <span class="muted">/</span> gsLive Dossiers</div>' +
    '<nav class="nav-links">' +
    '<a href="#triage-charts">Overview</a>' +
    '<a href="#triage-table">Triage table</a>' +
    (fullOutputs?.ppmReport && fullOutputs.ppmReport.sharpPlayers.length > 0
      ? '<a href="../gsbuilder-dossiers/index.html" style="color:var(--watch)">gsBuilder Dossiers (' +
        fullOutputs.ppmReport.sharpPlayers.length +
        ')</a>'
      : '') +
    '<a href="../index.html">← Dashboard</a>' +
    '</nav>' +
    '<div class="pager"><a href="/">← Mini App</a></div>' +
    renderThemeToggle() +
    '</div></header>';

  const highCount = dossierPlayers.filter((p) => p.severity === 'high').length;
  const medCount = dossierPlayers.filter((p) => p.severity === 'medium').length;
  const lowCount = dossierPlayers.filter((p) => p.severity === 'low').length;
  const watchCount = dossierPlayers.filter((p) => p.severity === 'watch').length;
  const totalProfit = dossierPlayers.reduce((sum, p) => sum + p.profit, 0);
  const totalExTop = dossierPlayers.reduce(
    (sum, p) => sum + (forensicMap.get(p.playerId)?.profitExcludingTopWin ?? p.profit),
    0,
  );
  const flaggedIssuesTotal = dossierPlayers.reduce(
    (sum, p) => sum + (issueCountByPlayer.get(p.playerId) ?? 0),
    0,
  );
  const reconAffected = dossierPlayers.filter((p) => diagMap.has(p.playerId)).length;

  const rows: TableRow[] = dossierPlayers.map((player) => {
    const f = forensicMap.get(player.playerId);
    const s = statMap.get(player.playerId);
    const pat = patternMap.get(player.playerId);
    const pred = snapPredMap.get(player.playerId) ?? predMap.get(player.playerId);
    const diag = diagMap.get(player.playerId);
    const issueCount = issueCountByPlayer.get(player.playerId) ?? 0;
    const topShare = f?.topWinShare ?? 0;
    const marketLabel =
      (player.topMarketId ? '[' + player.topMarketId + '] ' : '') + player.topMarket;
    const playerHtml =
      playerLink(player.playerId, dossierSet, '') +
      (diag
        ? ' <span class="pill pill-warn" title="Reconciliation mismatch: ' +
          htmlEscape(diag.causeHint) +
          '">recon</span>'
        : '');
    return {
      attrs: {
        'data-severity': player.severity,
        'data-bet': String(round(player.risk, 2)),
        'data-result': String(round(player.profit, 3)),
        'data-outcome': player.profit > 0 ? 'win' : 'loss',
      },
      cells: [
        cell(player.playerId, { rawHtml: playerHtml }),
        cell(player.agent),
        cell(player.severity, { rawHtml: severityBadge(player.severity) }),
        cell(player.topSport || '—'),
        cell(compatibleTopLeague(player.topSport, player.topLeague) || '—'),
        cell(marketLabel, {
          rawHtml:
            (player.topMarketId ? '<code>' + htmlEscape(player.topMarketId) + '</code> ' : '') +
            htmlEscape(player.topMarket),
        }),
        cell(player.tickets, { numeric: true }),
        cell(money(player.risk), { numeric: true, sortValue: round(player.risk, 3) }),
        profitCell(player.profit),
        pctCell(player.roi, true),
        profitCell(f?.profitExcludingTopWin ?? player.profit),
        cell(percent(topShare), {
          numeric: true,
          sortValue: topShare,
          rawHtml: miniBar(topShare, topShare >= 0.5 ? 'warn' : 'accent'),
        }),
        cell(f?.longestWinStreak ?? 0, { numeric: true }),
        zCell(player.winZ),
        zCell(player.profitZ),
        cell(num(player.cusumWinRatio, 2), { numeric: true, sortValue: player.cusumWinRatio }),
        cell(s ? num(s.exactWinP, 4) : '—', {
          numeric: true,
          sortValue: s ? s.exactWinP : 1,
        }),
        cell(
          s &&
            player.tickets >= 20 &&
            s.roiCiHigh > s.roiCiLow &&
            !(s.roiCiLow === 0 && s.roiCiHigh === 0)
            ? percent(s.roiCiLow) + ' \u2192 ' + percent(s.roiCiHigh)
            : 'insufficient_sample',
          {
            numeric: true,
            sortValue: s && player.tickets >= 20 && s.roiCiHigh > s.roiCiLow ? s.roiCiLow : -99,
          },
        ),
        cell(pred ? percent(pred.predictedPositiveProb) : '—', {
          numeric: true,
          sortValue: pred ? pred.predictedPositiveProb : -1,
        }),
        cell(issueCount, {
          numeric: true,
          rawHtml:
            issueCount > 0
              ? '<span class="pill pill-warn">' + issueCount + '</span>'
              : '<span class="muted">0</span>',
        }),
        cell(f?.sameGroupFlaggedPeers ?? 0, { numeric: true }),
        cell(pat?.patterns || player.flags, {
          rawHtml: flagPills(
            [
              ...new Set(
                [pat?.patterns || '', player.flags || '']
                  .join(';')
                  .split(';')
                  .map((f) => f.trim())
                  .filter(Boolean),
              ),
            ].join(';'),
          ),
        }),
      ],
    };
  });

  const ringHtml = renderRingCards(accountLinkage, playerById, dossierSet).replaceAll(
    'href="dossiers/',
    'href="',
  );
  const cmpHtml = renderForensicComparisonChart(playerForensics, dossierSet).replaceAll(
    'href="dossiers/',
    'href="',
  );

  return pageShell('Player dossiers', topbar, [
    '<div class="hero">',
    '<h1>Player dossiers</h1>',
    '<p class="subhead">Flagged and watch candidates ranked with separated Sport/League/Market concentration, exact Poisson-binomial significance, next-window persistence probability, account rings, and deterministic issue counts.</p>',
    '</div>',
    '<div class="cards">',
    '<div class="card card-accent"><span class="card-label">Total dossiers</span><b>' +
      dossierPlayers.length +
      '</b><span class="card-sub">' +
      highCount +
      ' high · ' +
      medCount +
      ' med · ' +
      lowCount +
      ' low · ' +
      watchCount +
      ' watch</span></div>',
    '<div class="card card-pos"><span class="card-label">Combined profit</span><b class="pos">' +
      htmlEscape(moneySigned(totalProfit)) +
      '</b><span class="card-sub">Across all flagged &amp; watch players</span></div>',
    '<div class="card card-pos"><span class="card-label">Combined ex-top win</span><b class="pos">' +
      htmlEscape(moneySigned(totalExTop)) +
      '</b><span class="card-sub">' +
      percent(totalProfit > 0 ? totalExTop / totalProfit : 0) +
      ' retained excluding each player’s max win</span></div>',
    '<div class="card card-warn"><span class="card-label">Issues / Recon flags</span><b>' +
      flaggedIssuesTotal +
      ' / ' +
      reconAffected +
      '</b><span class="card-sub">Deterministic issues · recon-mismatched accounts</span></div>',
    '</div>',
    '<section id="triage-charts">',
    cmpHtml,
    ringHtml ? '<h2 style="margin-top:20px">Linked user-group rings</h2>' + ringHtml : '',
    '</section>',
    '<section id="triage-table"><h2>Candidate triage matrix</h2>',
    '<div class="toolbar">' +
      '<input type="search" class="search-input" data-search-for="dossier-index" aria-label="Search dossiers" placeholder="Search player, agent, sport, league, market, pattern…">' +
      '<div class="filter-group" data-filter-for="dossier-index" data-filter-attr="data-severity">' +
      '<button type="button" class="filter-btn active" data-filter-val="all" aria-pressed="true">All (' +
      rows.length +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="high" aria-pressed="false">High (' +
      highCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="medium" aria-pressed="false">Medium (' +
      medCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="low" aria-pressed="false">Low (' +
      lowCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="watch" aria-pressed="false">Watch (' +
      watchCount +
      ')</button>' +
      '</div>' +
      '<button type="button" class="export-btn" data-export-for="dossier-index" data-export-name="player-dossiers-triage.csv">Export visible CSV</button>' +
      '<span class="row-count muted" data-count-for="dossier-index">Showing ' +
      rows.length +
      ' of ' +
      rows.length +
      '</span></div>',
    renderTable(
      'dossier-index',
      [
        { label: 'Player' },
        { label: 'Agent' },
        { label: 'Severity' },
        { label: 'Top Sport' },
        { label: 'Top League' },
        { label: 'Top Market' },
        { label: 'Tickets', numeric: true },
        { label: 'Risk', numeric: true },
        { label: 'Profit', numeric: true },
        { label: 'ROI', numeric: true },
        { label: 'Ex-top win', numeric: true },
        { label: 'Top-win share', numeric: true },
        { label: 'Max streak', numeric: true },
        { label: 'Win Z', numeric: true },
        { label: 'Profit Z', numeric: true },
        { label: 'CUSUM', numeric: true },
        { label: 'Exact p', numeric: true },
        { label: '95% ROI CI', numeric: true },
        { label: 'Next +prob', numeric: true },
        { label: 'Issues', numeric: true },
        { label: 'Group peers', numeric: true },
        { label: 'Patterns & Flags' },
      ],
      rows,
      { emptyText: 'No dossiers.' },
    ),
    '</section>',
  ]);
}

export function buildDashboardHtml(outputs: HtmlReportData): string {
  const {
    summary,
    issues,
    playerScores,
    marketScores,
    agentSummary,
    reconciliation,
    reconciliationDiagnostics,
    playerForensics,
    accountLinkage,
    linkageReport,
    patternCatalog = [],
    playerPatterns = [],
    patternArchetypes: rawArchetypes,
    patternCooccurrence: rawCooccurrence,
    replayEvents = [],
    replaySummary,
    predictionModel,
    predictionBacktestSummary,
    playerPredictions = [],
    snapshotPredictionModel,
    snapshotPredictionBacktestSummary,
    snapshotPlayerPredictions = [],
    settlementOracle,
    marketRegistry,
    clvReport,
    priceMovement = [],
    ppmReport = null,
    fantasy402Report,
    customerAuditReport,
    profilingReport,
    microstructureReport,
    betlogMetaReport,
    dataCompleteness: rawDataCompleteness,
    dictionaryAudit,
  } = outputs;
  const dataCompleteness =
    rawDataCompleteness ??
    buildDataCompletenessAudit({
      runSummary: summary,
      ppmSummary: ppmReport?.summary,
      betlogSummary: betlogMetaReport?.summary,
      fantasy402Summary: fantasy402Report?.summary,
      crossDomainSummary: fantasy402Report?.crossDomain,
      customerAuditSummary: customerAuditReport?.summary,
      profilingSummary: profilingReport?.summary,
    });

  const playerAlerts = playerScores.filter(
    (score) => score.severity === 'high' || score.severity === 'medium' || score.severity === 'low',
  );
  const dossierPlayers = playerScores.filter((score) => score.severity !== 'none');
  const dossierSet = new Set(dossierPlayers.map((p) => p.playerId));
  const ppmSharpSet = new Set((ppmReport?.sharpPlayers ?? []).map((p) => p.playerId));
  const ppmPlayerLink = (id: string): string => {
    const hasPpm = ppmSharpSet.has(id);
    const hasGs = dossierSet.has(id);
    if (hasPpm) {
      const main =
        '<a class="player-link" href="gsbuilder-dossiers/' +
        htmlEscape(safeFileName(id)) +
        '.html">' +
        htmlEscape(id) +
        '</a>';
      return hasGs
        ? main +
            ' <a class="pill" href="dossiers/' +
            htmlEscape(safeFileName(id)) +
            '.html" title="Open gsLive dossier">gsLive</a>'
        : main;
    }
    return playerLink(id, dossierSet);
  };
  const playerById = new Map(playerScores.map((p) => [p.playerId, p]));
  const marketAlerts = marketScores.filter((score) => score.severity !== 'none');
  const flaggedAgents = agentSummary.filter((row) => row.flaggedPlayers > 0);
  const brandCoverage = buildBrandCandidateReport({
    playerScores,
    ppmReport,
    fantasy402Report: fantasy402Report ?? null,
    customerAuditReport: customerAuditReport ?? null,
    generatedAt: summary.generatedAt,
  });
  const brandCardsHtml =
    '<div class="cards">' +
    brandCoverage.brands
      .map(
        (b) =>
          '<div class="card" style="position:relative;overflow:hidden;border-left:4px solid ' +
          b.brand.accent +
          '">' +
          renderDomainIcon(b.brand.domain, 64, 'domain-card-watermark') +
          '<span class="card-label">' +
          htmlEscape(b.brand.emoji + ' ' + b.brand.label) +
          ' <span class="pill brand-pill" style="color:' +
          b.brand.accent +
          ';border-color:' +
          b.brand.accent +
          ';background:' +
          b.brand.badgeBg +
          '">' +
          renderDomainIcon(b.brand.domain, 12, 'domain-icon') +
          htmlEscape(b.brand.shortTag) +
          '</span></span><b>' +
          b.customersPresent.toLocaleString('en-US') +
          '</b><span class="card-sub">customers present · ' +
          b.candidates +
          ' candidates (' +
          b.candidateTiers.high +
          'H / ' +
          b.candidateTiers.medium +
          'M / ' +
          b.candidateTiers.low +
          'L / ' +
          b.candidateTiers.watch +
          'W) · ' +
          (b.settledDataAvailable ? 'settled screen' : 'open-only') +
          '</span><span class="card-sub">' +
          htmlEscape(b.channel) +
          ' · ' +
          htmlEscape(b.note) +
          '</span></div>',
      )
      .join('') +
    '</div>';
  const brandCandidateRows: TableRow[] = brandCoverage.candidates.map((c) => {
    const playerHtml =
      c.domain === 'gsbuilder'
        ? ppmPlayerLink(c.playerId)
        : c.domain === 'gslive'
          ? playerLink(c.playerId, dossierSet)
          : '<code>' + htmlEscape(c.playerId) + '</code>';
    const activity = c.tickets > 0 ? c.tickets + 'T' : c.legs + 'L';
    const exposure =
      c.settledData === 'true'
        ? moneySigned(c.profitUsd) + ' / ' + money(c.riskUsd) + ' risk'
        : money(c.openRiskUsd) + ' open';
    return {
      attrs: { 'data-severity': c.severity },
      cells: [
        cell(c.brandShortTag, {
          rawHtml:
            '<span class="pill" style="color:' +
            c.brandAccent +
            ';border-color:' +
            c.brandAccent +
            '">' +
            htmlEscape(c.brandEmoji + ' ' + c.brandShortTag) +
            '</span>',
        }),
        cell(c.channel),
        cell(c.playerId, { rawHtml: playerHtml }),
        cell(c.agent),
        cell(c.severity, { rawHtml: severityBadge(c.severity) }),
        cell(c.score.toFixed(2), { numeric: true, sortValue: c.score }),
        cell(activity, { numeric: true }),
        cell(exposure, { numeric: true }),
        cell(c.flags, { rawHtml: c.flags ? flagPills(c.flags) : '<span class="muted">—</span>' }),
      ],
    };
  });

  const highAlerts = playerAlerts.filter((p) => p.severity === 'high').length;
  const medAlerts = playerAlerts.filter((p) => p.severity === 'medium').length;
  const lowAlerts = playerAlerts.filter((p) => p.severity === 'low').length;
  const watchCount = dossierPlayers.filter((p) => p.severity === 'watch').length;

  const topbar =
    '<header class="topbar"><div class="topbar-inner">' +
    '<div class="brand"><img src="/brand/icon.png?size=64" width="22" height="22" class="brand-logo" alt="Securereview app icon">Betting Integrity &amp; Pricing Audit</div>' +
    '<nav class="nav-links">' +
    '<a href="#candidates">Candidates</a>' +
    '<a href="#forensics">Forensics</a>' +
    '<a href="#linkage">Linkage</a>' +
    '<a href="#agents">Agents</a>' +
    '<a href="#reconciliation">Reconciliation</a>' +
    '<a href="#pricing">Pricing</a>' +
    '<a href="#replay">Replay</a>' +
    '<a href="#patterns">Patterns</a>' +
    (summary.domains ? '<a href="#domains">Domains</a>' : '') +
    (profilingReport
      ? '<a href="#profiling" style="color:var(--pos)">Slices &amp; Profiling</a>'
      : '') +
    (microstructureReport ? '<a href="#microstructure">Microstructure</a>' : '') +
    (betlogMetaReport
      ? '<a href="#betlogs">Betlogs</a><a href="#trader-actions" style="color:var(--warn)">Actions</a>'
      : '') +
    '<a href="#predictions">Predictions</a>' +
    '<a href="#settlement">Settlement</a>' +
    '<a href="#clv">CLV</a>' +
    (dictionaryAudit ? '<a href="#dictionary-audit">Dictionary</a>' : '') +
    (ppmReport ? '<a href="#gsbuilder" style="color:var(--watch)">gsBuilder</a>' : '') +
    '<a href="#issues">Issues</a>' +
    '<a href="dossiers/index.html" style="color:var(--accent)">gsLive Dossiers (' +
    dossierPlayers.length +
    ')</a>' +
    (ppmReport && ppmReport.sharpPlayers.length > 0
      ? '<a href="gsbuilder-dossiers/index.html" style="color:var(--watch)">gsBuilder Dossiers (' +
        ppmReport.sharpPlayers.length +
        ')</a>'
      : '') +
    '</nav>' +
    '<div class="pager"><a href="/">← Mini App</a></div>' +
    renderThemeToggle() +
    '</div></header>';

  const reconSummary = summary.reportReconciliation;
  const reconMatchPct =
    reconSummary && reconSummary.players > 0
      ? round(((reconSummary.players - reconSummary.mismatches) / reconSummary.players) * 100, 1)
      : 0;

  const diagnosticCauseCounts = new Map<string, number>();
  for (const row of reconciliationDiagnostics) {
    diagnosticCauseCounts.set(row.causeHint, (diagnosticCauseCounts.get(row.causeHint) ?? 0) + 1);
  }
  const diagnosticCauseItems = [...diagnosticCauseCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([cause, count]) => ({
      label: cause,
      value: count,
      display: count + ' players',
      tone: cause.toLowerCase().includes('missing')
        ? 'warn'
        : cause.toLowerCase().includes('calc') || cause.toLowerCase().includes('settlement')
          ? 'accent'
          : 'watch',
    }));

  const issueCounts = Object.entries(summary.issueCounts).sort((a, b) => b[1] - a[1]);
  const issueItems = issueCounts.map(([code, count]) => ({
    label: code,
    value: count,
    display: String(count),
    tone: code.includes('INVALID') || code.includes('MISMATCH') ? 'neg' : 'warn',
  }));

  const playerRows: TableRow[] = playerAlerts.slice(0, 50).map((score) => ({
    attrs: { 'data-severity': score.severity },
    cells: [
      cell(score.playerId, { rawHtml: playerLink(score.playerId, dossierSet) }),
      cell(score.tickets, { numeric: true }),
      cell(score.wins, { numeric: true }),
      cell(num(score.expectedWins, 2), { numeric: true, sortValue: score.expectedWins }),
      zCell(score.winZ),
      zCell(score.profitZ),
      cell(num(score.cusumWinRatio, 2), { numeric: true, sortValue: score.cusumWinRatio }),
      cell(num(score.winQ, 4), { numeric: true, sortValue: score.winQ }),
      profitCell(score.profit),
      pctCell(score.roi, true),
      cell(score.severity, { rawHtml: severityBadge(score.severity) }),
      cell(score.flags, { rawHtml: flagPills(score.flags) }),
    ],
  }));

  const forensicRows: TableRow[] = [...playerForensics]
    .filter((row) => row.severity !== 'none')
    .sort((a, b) => b.profitExcludingTopWin - a.profitExcludingTopWin)
    .slice(0, 50)
    .map((row) => ({
      attrs: { 'data-severity': row.severity },
      cells: [
        cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
        cell(row.severity, { rawHtml: severityBadge(row.severity) }),
        cell(row.tickets, { numeric: true }),
        profitCell(row.profit),
        profitCell(row.profitExcludingTopWin),
        cell(money(row.maxWin), { numeric: true, sortValue: row.maxWin }),
        cell(percent(row.topWinShare), {
          numeric: true,
          sortValue: row.topWinShare,
          rawHtml: miniBar(row.topWinShare, row.topWinShare >= 0.5 ? 'warn' : 'accent'),
        }),
        pctCell(row.liveShare),
        pctCell(row.parlayShare),
        cell(num(row.stakeHhi, 3), { numeric: true, sortValue: row.stakeHhi }),
        cell(row.longestWinStreak, { numeric: true }),
        cell(row.sameGroupFlaggedPeers, { numeric: true }),
        cell(row.suspectedBot ? 'yes' : 'no', {
          rawHtml: row.suspectedBot
            ? '<span class="pill pill-warn">yes</span>'
            : '<span class="muted">no</span>',
        }),
      ],
    }));

  const formatInlinePeers = (raw: string): string => {
    if (!raw || !raw.trim()) return '<span class="muted">—</span>';
    return raw
      .split(/[,;|]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((id) => playerLink(id, dossierSet))
      .join(', ');
  };

  const linkageClusters = linkageReport?.clusters ?? [];
  const linkageEdges = linkageReport?.edges ?? [];
  const shadowPeers = linkageReport?.shadowPeers ?? [];
  const linkageSummary = linkageReport?.summary;
  const shadowById = new Map(shadowPeers.map((s) => [s.playerId, s]));

  const linkageEdgeRows: TableRow[] = linkageEdges.slice(0, 80).map((e) => ({
    attrs: { 'data-tier': e.confidenceTier },
    cells: [
      cell(e.playerA, {
        rawHtml:
          playerLink(e.playerA, dossierSet) +
          ' ' +
          (e.severityA !== 'none'
            ? severityBadge(e.severityA)
            : '<span class="pill">shadow</span>'),
      }),
      cell(e.agentA),
      cell(e.playerB, {
        rawHtml:
          playerLink(e.playerB, dossierSet) +
          ' ' +
          (e.severityB !== 'none'
            ? severityBadge(e.severityB)
            : '<span class="pill">shadow</span>'),
      }),
      cell(e.agentB),
      cell(e.confidenceScore + '%', {
        numeric: true,
        sortValue: e.confidenceScore,
        rawHtml: miniBar(
          e.confidenceScore / 100,
          e.confidenceTier === 'high' ? 'warn' : e.confidenceTier === 'medium' ? 'accent' : 'pos',
        ),
      }),
      cell(e.primarySignal, { rawHtml: '<code>' + htmlEscape(e.primarySignal) + '</code>' }),
      profitCell(e.combinedProfit),
      cell(e.dedicatedIps || e.relayIps || '—', {
        rawHtml: e.dedicatedIps
          ? e.dedicatedIps
              .split(';')
              .map(
                (ip) =>
                  '<span class="pill pill-warn" title="Dedicated residential/office IP (≤5 users)">' +
                  htmlEscape(ip) +
                  '</span>',
              )
              .join(' ')
          : e.relayIps
            ? e.relayIps
                .split(';')
                .map(
                  (ip) =>
                    '<span class="pill" title="Apple Private Relay / Carrier CGNAT">' +
                    htmlEscape(ip) +
                    ' (relay)</span>',
                )
                .join(' ')
            : '<span class="muted">—</span>',
      }),
      cell(e.sharedGroups || '—', {
        rawHtml: e.sharedGroups
          ? e.sharedGroups
              .split(';')
              .map((g) => '<code>' + htmlEscape(g) + '</code>')
              .join(' ')
          : '<span class="muted">—</span>',
      }),
      cell(
        e.syncCoBets > 0
          ? e.syncCoBets + (e.minCoBetDeltaSec !== null ? ' (' + e.minCoBetDeltaSec + 's)' : '')
          : '0',
        { numeric: true, sortValue: e.syncCoBets },
      ),
      cell(e.signals, { rawHtml: flagPills(e.signals) }),
    ],
  }));

  const shadowPeerRows: TableRow[] = shadowPeers.slice(0, 60).map((s) => ({
    attrs: { 'data-role': s.role },
    cells: [
      cell(s.playerId, { rawHtml: '<b>' + htmlEscape(s.playerId) + '</b>' }),
      cell(s.agent),
      cell(s.role, {
        rawHtml:
          s.role === 'profitable_shadow'
            ? '<span class="badge state-pill" data-state="warn">profitable shadow</span>'
            : s.role === 'suspected_bot'
              ? '<span class="badge state-pill" data-state="danger">suspected bot</span>'
              : '<span class="badge badge-watch">bridge peer</span>',
      }),
      cell(s.linkedFlaggedPlayers || '—', { rawHtml: formatInlinePeers(s.linkedFlaggedPlayers) }),
      cell(s.tickets, { numeric: true }),
      profitCell(s.profit),
      pctCell(s.roi, true),
      zCell(s.winZ),
      cell(s.whyUnflagged, { rawHtml: '<code>' + htmlEscape(s.whyUnflagged) + '</code>' }),
      cell(s.sharedDedicatedIps || '—', {
        rawHtml: s.sharedDedicatedIps
          ? s.sharedDedicatedIps
              .split(';')
              .map((ip) => '<span class="pill pill-warn">' + htmlEscape(ip) + '</span>')
              .join(' ')
          : '<span class="muted">—</span>',
      }),
      cell(s.syncCoBets, { numeric: true }),
      cell(s.signals, { rawHtml: flagPills(s.signals) }),
    ],
  }));

  const linkageRows: TableRow[] = accountLinkage.slice(0, 50).map((row) => {
    const isLinked =
      row.flags !== '' || (row.dedicatedIpPeerCount ?? 0) > 0 || (row.syncCoBetPeerCount ?? 0) > 0;
    return {
      attrs: { 'data-linked': isLinked ? 'linked' : 'unlinked' },
      cells: [
        cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
        cell(row.agent),
        cell(row.severity, { rawHtml: severityBadge(row.severity) }),
        cell((row.linkageScore ?? 0) + '%', {
          numeric: true,
          sortValue: row.linkageScore ?? 0,
          rawHtml: miniBar(
            (row.linkageScore ?? 0) / 100,
            (row.linkageScore ?? 0) >= 60 ? 'warn' : 'accent',
          ),
        }),
        cell(row.dedicatedIpPeers || '—', {
          rawHtml:
            (row.dedicatedIpPeerCount ?? 0) > 0
              ? '<b>' +
                row.dedicatedIpPeerCount +
                '</b> · ' +
                formatInlinePeers(row.dedicatedIpPeers)
              : '<span class="muted">0</span>',
          sortValue: row.dedicatedIpPeerCount ?? 0,
        }),
        cell(row.relayIpPeerCount ?? row.sharedIpPeerCount, { numeric: true }),
        cell(row.sameGroupIds || '—', {
          rawHtml: row.sameGroupIds
            ? '<code>' +
              htmlEscape(row.sameGroupIds) +
              '</code> <span class="muted">(' +
              row.sameGroupPeerCount +
              ')</span>'
            : '<span class="muted">—</span>',
        }),
        cell(row.sameGroupFlaggedPeers || '—', {
          rawHtml: formatInlinePeers(row.sameGroupFlaggedPeers),
        }),
        cell(row.syncCoBetPeers || '—', {
          rawHtml:
            (row.syncCoBetPeerCount ?? 0) > 0
              ? '<b>' + row.syncCoBetPeerCount + '</b> · ' + formatInlinePeers(row.syncCoBetPeers)
              : '<span class="muted">0</span>',
          sortValue: row.syncCoBetPeerCount ?? 0,
        }),
        cell(row.suspectedBot ? 'yes' : 'no', {
          rawHtml: row.suspectedBot
            ? '<span class="pill pill-warn">yes</span>'
            : '<span class="muted">no</span>',
        }),
        cell(row.flags, { rawHtml: flagPills(row.flags) }),
      ],
    };
  });

  const agentRows: TableRow[] = flaggedAgents.slice(0, 40).map((row) => ({
    cells: [
      cell(row.agent),
      cell(row.players, { numeric: true }),
      cell(row.tickets, { numeric: true }),
      cell(row.flaggedPlayers, { numeric: true }),
      cell(row.topFlaggedPlayer, { rawHtml: playerLink(row.topFlaggedPlayer, dossierSet) }),
      profitCell(row.profit),
      pctCell(row.roi, true),
      zCell(row.winZ),
      zCell(row.profitZ),
    ],
  }));

  const reconciliationMismatchRows: TableRow[] = (reconciliation?.rows ?? [])
    .filter((row) => !row.match)
    .slice(0, 65)
    .map((row) => ({
      cells: [
        cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
        cell(row.agent),
        profitCell(row.rawProfit),
        profitCell(row.reportProfit),
        profitCell(row.profitDiff),
        cell(num(row.rawLegCount, 1), { numeric: true, sortValue: row.rawLegCount }),
        cell(num(row.reportLegCount, 1), { numeric: true, sortValue: row.reportLegCount }),
        cell(num(row.legCountDiff, 1), { numeric: true, sortValue: row.legCountDiff }),
        cell(row.note),
      ],
    }));

  const diagnosticRows: TableRow[] = reconciliationDiagnostics.slice(0, 65).map((row) => ({
    cells: [
      cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
      cell(row.agent),
      cell(row.reportLegs, { numeric: true }),
      cell(row.eventLegs, { numeric: true }),
      cell(row.calcLegs, { numeric: true }),
      cell(row.logLegs, { numeric: true }),
      cell(row.resultLegs, { numeric: true }),
      profitCell(row.profitDiff),
      cell(row.bestMatchingBasis, {
        rawHtml: '<code>' + htmlEscape(row.bestMatchingBasis) + '</code>',
      }),
      cell(row.causeHint),
    ],
  }));

  const marketRows: TableRow[] = marketAlerts.slice(0, 40).map((score) => ({
    cells: [
      cell(score.sport),
      cell(score.marketTypeCategory),
      cell(score.market),
      cell(score.periodGroup),
      cell(score.tickets, { numeric: true }),
      cell(score.wins, { numeric: true }),
      cell(num(score.expectedWins, 2), { numeric: true, sortValue: score.expectedWins }),
      zCell(score.winZ),
      zCell(score.profitZ),
      pctCell(score.hold, true),
      profitCell(score.houseProfit),
      cell(score.severity, { rawHtml: severityBadge(score.severity) }),
      cell(score.flags, { rawHtml: flagPills(score.flags) }),
    ],
  }));

  const severityRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const sortedIssues = [...issues].sort(
    (a, b) =>
      (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) ||
      a.code.localeCompare(b.code) ||
      a.ticketId.localeCompare(b.ticketId),
  );
  const parseIssueEvidence = (raw: string): Record<string, unknown> => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };
  const formatIssueEvidence = (raw: string): string => {
    const parsed = parseIssueEvidence(raw);
    const entries = Object.entries(parsed).filter(
      ([, v]) => v !== null && v !== undefined && v !== '',
    );
    if (!entries.length) return htmlEscape(raw);
    return entries
      .slice(0, 8)
      .map(([k, v]) => {
        const val =
          typeof v === 'number'
            ? String(round(v, 3))
            : typeof v === 'string'
              ? v
              : JSON.stringify(v);
        const warn =
          k === 'reversedCredit' ||
          k === 'deltaSec' ||
          k === 'secondsAfterResult' ||
          k === 'secondsBeforeStart' ||
          k === 'timeUntilScoreSec';
        return (
          '<span class="pill' +
          (warn ? ' pill-warn' : '') +
          '">' +
          htmlEscape(k + '=' + val) +
          '</span>'
        );
      })
      .join(' ');
  };
  const mtWindow = deriveAuditWindowSec(summary);
  const mtEventLink = (eventId: string): string =>
    managerToolsBetHistoryUrl('gslive', {
      ...(mtWindow.from !== null ? { from: mtWindow.from } : {}),
      ...(mtWindow.to !== null ? { to: mtWindow.to } : {}),
      toTime: 86399,
      dateFilterBy: 'calcTime',
      eventId,
    });
  const mtGroupLink = (betGroupId: string): string =>
    managerToolsBetHistoryUrl('gslive', {
      ...(mtWindow.from !== null ? { from: mtWindow.from } : {}),
      ...(mtWindow.to !== null ? { to: mtWindow.to } : {}),
      toTime: 86399,
      dateFilterBy: 'calcTime',
      betGroupId,
    });

  const issueHighCount = issues.filter(
    (i) => i.severity === 'critical' || i.severity === 'high',
  ).length;
  const issueMedCount = issues.filter((i) => i.severity === 'medium').length;
  const issueLowCount = issues.filter((i) => i.severity === 'low').length;

  const issueUniqueTickets = new Set<string>();
  const issueUniquePlayers = new Set<string>();
  const issueUniqueEvents = new Set<string>();
  const issueTicketExposure = new Map<string, { bet: number; rev: number }>();
  const issueCodeCounts = new Map<string, number>();
  const eventIncidentMap = new Map<
    string,
    {
      eventId: string;
      sport: string;
      issues: number;
      highCount: number;
      tickets: Set<string>;
      players: Set<string>;
      playerCounts: Map<string, number>;
      codes: Map<string, number>;
      ticketStake: Map<string, number>;
      ticketRev: Map<string, number>;
      issueList: Array<{
        code: string;
        severity: string;
        playerId: string;
        ticketId: string;
        message: string;
      }>;
    }
  >();

  for (const item of issues) {
    if (item.ticketId) issueUniqueTickets.add(item.ticketId);
    if (item.playerId) issueUniquePlayers.add(item.playerId);
    if (item.eventId) issueUniqueEvents.add(item.eventId);
    issueCodeCounts.set(item.code, (issueCodeCounts.get(item.code) ?? 0) + 1);
    const evObj = parseIssueEvidence(item.evidence);
    const betVal = Number(evObj.bet);
    const revVal = Number(evObj.reversedCredit);
    const prevExp = issueTicketExposure.get(item.ticketId) ?? { bet: 0, rev: 0 };
    if (Number.isFinite(betVal) && betVal > prevExp.bet) prevExp.bet = betVal;
    if (Number.isFinite(revVal) && revVal > prevExp.rev) prevExp.rev = revVal;
    if (item.ticketId) issueTicketExposure.set(item.ticketId, prevExp);

    if (item.eventId) {
      const inc = eventIncidentMap.get(item.eventId) ?? {
        eventId: item.eventId,
        sport: item.sport,
        issues: 0,
        highCount: 0,
        tickets: new Set<string>(),
        players: new Set<string>(),
        playerCounts: new Map<string, number>(),
        codes: new Map<string, number>(),
        ticketStake: new Map<string, number>(),
        ticketRev: new Map<string, number>(),
        issueList: [],
      };
      eventIncidentMap.set(item.eventId, inc);
      inc.issues += 1;
      if (item.severity === 'high' || item.severity === 'critical') inc.highCount += 1;
      if (item.ticketId) inc.tickets.add(item.ticketId);
      if (item.playerId) {
        inc.players.add(item.playerId);
        inc.playerCounts.set(item.playerId, (inc.playerCounts.get(item.playerId) ?? 0) + 1);
      }
      inc.codes.set(item.code, (inc.codes.get(item.code) ?? 0) + 1);
      inc.issueList.push({
        code: item.code,
        severity: item.severity,
        playerId: item.playerId,
        ticketId: item.ticketId,
        message: item.message,
      });
      if (
        item.ticketId &&
        Number.isFinite(betVal) &&
        betVal > (inc.ticketStake.get(item.ticketId) ?? 0)
      ) {
        inc.ticketStake.set(item.ticketId, betVal);
      }
      if (
        item.ticketId &&
        Number.isFinite(revVal) &&
        revVal > (inc.ticketRev.get(item.ticketId) ?? 0)
      ) {
        inc.ticketRev.set(item.ticketId, revVal);
      }
    }
  }

  let issueTotalStakeExposed = 0;
  let issueTotalReversedCredit = 0;
  for (const exp of issueTicketExposure.values()) {
    issueTotalStakeExposed += exp.bet;
    issueTotalReversedCredit += exp.rev;
  }

  const allIncidentClusters = [...eventIncidentMap.values()]
    .filter((inc) => inc.issues >= 2)
    .sort(
      (a, b) => b.highCount - a.highCount || b.issues - a.issues || b.players.size - a.players.size,
    );
  const clusterHighEventCount = allIncidentClusters.filter((inc) => inc.highCount > 0).length;
  const clusterMajorEventCount = allIncidentClusters.filter((inc) => inc.issues >= 5).length;
  const incidentClusterRows: TableRow[] = allIncidentClusters.slice(0, 100).map((inc) => {
    const stake = [...inc.ticketStake.values()].reduce((s, v) => s + v, 0);
    const rev = [...inc.ticketRev.values()].reduce((s, v) => s + v, 0);
    const codeSummary = [...inc.codes.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(
        ([code, cnt]) =>
          '<button type="button" class="cluster-code-chip" data-quick-drill-for="tbl-issues" data-quick-event="' +
          htmlEscape(inc.eventId) +
          '" data-quick-code="' +
          htmlEscape(code) +
          '" title="Filter issues to this event and rule code">' +
          htmlEscape(code + ' ×' + cnt) +
          '</button>',
      )
      .join(' ');
    const sortedPlayers = [...inc.playerCounts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    const topPlayerEntry = sortedPlayers[0];
    const topPlayerHtml = topPlayerEntry
      ? playerLink(topPlayerEntry[0], dossierSet) +
        ' <span class="muted">×' +
        topPlayerEntry[1] +
        '</span> <button type="button" class="cluster-code-chip" data-quick-drill-for="tbl-issues" data-quick-event="' +
        htmlEscape(inc.eventId) +
        '" data-quick-player="' +
        htmlEscape(topPlayerEntry[0]) +
        '" title="Filter issues to this event and player">Filter</button>'
      : '—';
    const severityOrder: Record<string, number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
    };
    const sampleIssues = [...inc.issueList]
      .sort(
        (a, b) =>
          (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9) ||
          a.code.localeCompare(b.code),
      )
      .slice(0, 8);
    const sampleIssuesHtml = sampleIssues.length
      ? '<ul class="cluster-issue-list">' +
        sampleIssues
          .map(
            (issue) =>
              '<li><span class="pill' +
              (issue.severity === 'critical' || issue.severity === 'high' ? ' pill-warn' : '') +
              '">' +
              htmlEscape(issue.severity) +
              '</span> <code>' +
              htmlEscape(issue.code) +
              '</code>' +
              (issue.playerId ? ' · ' + playerLink(issue.playerId, dossierSet) : '') +
              (issue.ticketId
                ? ' · <span class="copy-id" data-copy="' +
                  htmlEscape(issue.ticketId) +
                  '">' +
                  htmlEscape(issue.ticketId) +
                  '</span>'
                : '') +
              '<div class="muted">' +
              htmlEscape(issue.message) +
              '</div></li>',
          )
          .join('') +
        '</ul>' +
        (inc.issueList.length > sampleIssues.length
          ? '<div class="muted">+' +
            (inc.issueList.length - sampleIssues.length) +
            ' more issues</div>'
          : '')
      : '<div class="muted">No issue samples.</div>';
    const playerBreakdownHtml = sortedPlayers
      .slice(0, 6)
      .map(
        ([playerId, count]) =>
          playerLink(playerId, dossierSet) + ' <span class="muted">×' + count + '</span>',
      )
      .join(' · ');
    const inspectHtml =
      '<button type="button" class="filter-btn" data-quick-event-for="tbl-issues" data-quick-event-val="' +
      htmlEscape(inc.eventId) +
      '" title="Filter the issue workbench to this event">Filter ↓</button>' +
      '<details class="cluster-inline-details"><summary>Inspect</summary>' +
      '<div class="cluster-detail-panel">' +
      '<div><b>Players:</b> ' +
      (playerBreakdownHtml || '—') +
      '</div>' +
      '<div style="margin-top:5px"><b>Sample issues</b>' +
      sampleIssuesHtml +
      '</div></div></details>';
    return {
      attrs: {
        'data-event': inc.eventId,
        'data-sport': inc.sport,
        'data-cluster-issues': String(inc.issues),
        'data-cluster-high': String(inc.highCount),
        'data-cluster-has-high': inc.highCount > 0 ? 'yes' : 'no',
        'data-cluster-size': inc.issues >= 5 ? 'major' : 'minor',
        'data-cluster-codes': [...inc.codes.keys()].join(';'),
      },
      cells: [
        cell(inc.eventId, {
          rawHtml:
            '<span class="copy-id" data-copy="' +
            htmlEscape(inc.eventId) +
            '" title="Click to copy event ID">' +
            htmlEscape(inc.eventId) +
            '</span> <a href="' +
            htmlEscape(mtEventLink(inc.eventId)) +
            '" target="_blank" rel="noopener" class="muted" style="font-size:11px" title="Open in Manager Tools Bet History">↗</a>',
        }),
        cell(inc.sport),
        cell(inc.issues, { numeric: true }),
        cell(inc.highCount, {
          numeric: true,
          className: inc.highCount > 0 ? 'neg' : 'muted',
        }),
        cell(inc.tickets.size, { numeric: true }),
        cell(inc.players.size, { numeric: true }),
        cell(topPlayerEntry ? topPlayerEntry[0] : '—', {
          rawHtml: topPlayerHtml,
          sortValue: topPlayerEntry ? topPlayerEntry[1] : 0,
        }),
        cell(money(stake), { numeric: true, sortValue: stake }),
        cell(rev > 0 ? money(rev) : '—', {
          numeric: true,
          sortValue: rev,
          className: rev > 0 ? 'amber' : 'muted',
        }),
        cell([...inc.codes.keys()].join(';'), { rawHtml: codeSummary }),
        cell('Filter', { rawHtml: inspectHtml }),
      ],
    };
  });

  const sortedIssueCodes = [...issueCodeCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  const clusterEventIds = new Set(allIncidentClusters.map((inc) => inc.eventId));
  const pinnedClusterIssues = sortedIssues
    .slice(750)
    .filter((item) => clusterEventIds.has(item.eventId));
  const issueRows: TableRow[] = [...sortedIssues.slice(0, 750), ...pinnedClusterIssues].map(
    (item) => {
      const evObj = parseIssueEvidence(item.evidence);
      const betAttr = Number.isFinite(Number(evObj.bet)) ? String(Number(evObj.bet)) : '0';
      const revAttr = Number.isFinite(Number(evObj.reversedCredit))
        ? String(Number(evObj.reversedCredit))
        : '0';
      return {
        attrs: {
          'data-severity': item.severity,
          'data-code': item.code,
          'data-ticket': item.ticketId,
          'data-player': item.playerId,
          'data-event': item.eventId,
          'data-bet': betAttr,
          'data-rev': revAttr,
        },
        cells: [
          cell(item.severity, { rawHtml: severityBadge(item.severity) }),
          cell(item.code, { rawHtml: '<code>' + htmlEscape(item.code) + '</code>' }),
          cell(item.playerId, { rawHtml: playerLink(item.playerId, dossierSet) }),
          cell(item.ticketId, {
            rawHtml:
              '<span class="copy-id" data-copy="' +
              htmlEscape(item.ticketId) +
              '" title="Click to copy ticket ID">' +
              htmlEscape(item.ticketId) +
              '</span>',
          }),
          cell(item.eventId || '—', {
            rawHtml: item.eventId
              ? '<span class="copy-id" data-copy="' +
                htmlEscape(item.eventId) +
                '" title="Click to copy event ID">' +
                htmlEscape(item.eventId) +
                '</span>'
              : '<span class="muted">—</span>',
          }),
          cell(item.sport),
          cell(item.marketId || '—', {
            numeric: true,
            sortValue: /^\d+$/.test(item.marketId) ? Number(item.marketId) : item.marketId,
            rawHtml: item.marketId
              ? '<code>' + htmlEscape(item.marketId) + '</code>'
              : '<span class="muted">—</span>',
          }),
          cell(item.marketKind || '—', {
            rawHtml: item.marketKind
              ? '<span class="pill">' + htmlEscape(item.marketKind) + '</span>'
              : '<span class="muted">—</span>',
          }),
          cell(item.market),
          cell(item.message),
          cell(item.evidence, { rawHtml: formatIssueEvidence(item.evidence) }),
        ],
      };
    },
  );

  const ppmIssueCodeCounts = new Map<string, number>();
  for (const it of ppmReport?.issues ?? []) {
    ppmIssueCodeCounts.set(it.code, (ppmIssueCodeCounts.get(it.code) ?? 0) + 1);
  }
  const sortedPpmIssueCodes = [...ppmIssueCodeCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const ppmIssueHighCount = (ppmReport?.issues ?? []).filter((i) => i.severity === 'high').length;
  const ppmIssueMedCount = (ppmReport?.issues ?? []).filter((i) => i.severity === 'medium').length;
  const ppmIssueLowCount = (ppmReport?.issues ?? []).filter((i) => i.severity === 'low').length;

  const replayRows: TableRow[] = replayEvents.map((row) => ({
    cells: [
      cell(row.cutoffIso.replace('T', ' ').slice(0, 16)),
      cell(row.lookbackTickets, { numeric: true }),
      cell(row.eligiblePlayers, { numeric: true }),
      cell(row.alerts, { numeric: true }),
      cell(row.observableAlerts, { numeric: true }),
      cell(row.futureTickets, { numeric: true }),
      profitCell(row.futureProfit),
      pctCell(row.futureRoi, true),
      pctCell(row.baselineFutureRoi, true),
      pctCell(row.lift, true),
      pctCell(row.precisionPositive, false),
    ],
  }));

  const patternArchetypes =
    rawArchetypes && rawArchetypes.length > 0
      ? rawArchetypes
      : buildPatternArchetypes(playerPatterns);
  const patternCooccurrence =
    rawCooccurrence && rawCooccurrence.length > 0
      ? rawCooccurrence
      : buildPatternCooccurrence(playerPatterns);

  const patternCatalogSorted = [...patternCatalog].sort(
    (a, b) =>
      b.flaggedCount - a.flaggedCount ||
      b.alertLift - a.alertLift ||
      b.shadowRingCount - a.shadowRingCount ||
      b.playerCount - a.playerCount,
  );
  const totalPatternPlayers = playerPatterns.length;
  const patternedPlayers = playerPatterns.filter((row) => row.patterns.trim()).length;
  const topLiftPattern = [...patternCatalog]
    .filter((row) => row.flaggedCount >= 2)
    .sort((a, b) => b.alertLift - a.alertLift || b.flaggedCount - a.flaggedCount)[0];
  const ringPatternMembers = playerPatterns.filter((row) => row.ringClusterId !== '');
  const ringPatternProfit = ringPatternMembers.reduce((sum, r) => sum + r.profit, 0);
  const topSharpArchetype = patternArchetypes.find(
    (a) => a.archetype !== 'recreational_baseline' && (a.flaggedCount > 0 || a.shadowRingCount > 0),
  );
  const broadPatterns = patternCatalog.filter((row) => row.playerCount >= 20);
  const bestBroadRoiPattern = [...broadPatterns].sort((a, b) => b.avgRoi - a.avgRoi)[0];
  const smallSamplePatterns = patternCatalog
    .filter((row) => row.playerCount < 20)
    .map((row) => row.pattern);

  const patternCategoryCounts: Record<string, number> = { All: patternCatalogSorted.length };
  for (const row of patternCatalogSorted) {
    const label =
      row.category === 'linkage_ring'
        ? 'Linkage_Ring'
        : row.category === 'sharp_execution'
          ? 'Sharp_Execution'
          : row.category === 'concentration'
            ? 'Concentration'
            : row.category === 'velocity_sizing'
              ? 'Velocity_Sizing'
              : 'Price_Variance';
    patternCategoryCounts[label] = (patternCategoryCounts[label] ?? 0) + 1;
  }

  const patternRows: TableRow[] = patternCatalogSorted.map((row) => {
    const flagRate = row.playerCount > 0 ? row.flaggedCount / row.playerCount : 0;
    const playerShare =
      row.populationShare ?? (totalPatternPlayers > 0 ? row.playerCount / totalPatternPlayers : 0);
    return {
      attrs: {
        'data-pattern': row.pattern,
        'data-cat': row.category,
      },
      cells: [
        cell(row.pattern, { rawHtml: '<code>' + htmlEscape(row.pattern) + '</code>' }),
        cell(row.category, { rawHtml: patternCategoryBadge(row.category) }),
        cell(row.playerCount, { numeric: true }),
        cell(percent(playerShare), { numeric: true, sortValue: playerShare }),
        cell(row.flaggedCount, { numeric: true }),
        cell(row.shadowRingCount ?? 0, {
          numeric: true,
          rawHtml:
            (row.shadowRingCount ?? 0) > 0
              ? '<span class="pill pill-warn">' + row.shadowRingCount + '</span>'
              : '<span class="muted">0</span>',
        }),
        cell(num(row.alertLift ?? 0, 2) + '×', {
          numeric: true,
          sortValue: row.alertLift ?? 0,
          className:
            (row.alertLift ?? 0) >= 3
              ? 'z-high'
              : (row.alertLift ?? 0) >= 1.5
                ? 'z-med'
                : undefined,
        }),
        cell(percent(flagRate), {
          numeric: true,
          sortValue: flagRate,
          rawHtml: miniBar(flagRate, flagRate >= 0.25 ? 'warn' : 'accent'),
        }),
        pctCell(row.profitableRate ?? 0, false),
        profitCell(row.flaggedProfit ?? 0),
        profitCell(row.totalProfit),
        pctCell(row.avgRoi, true),
      ],
    };
  });

  const archetypeRows: TableRow[] = patternArchetypes.map((row) => ({
    cells: [
      cell(row.archetype, { rawHtml: '<code>' + htmlEscape(row.archetype) + '</code>' }),
      cell(row.description),
      cell(row.playerCount, { numeric: true }),
      cell(row.flaggedCount, { numeric: true }),
      cell(row.shadowRingCount, {
        numeric: true,
        rawHtml:
          row.shadowRingCount > 0
            ? '<span class="pill pill-warn">' + row.shadowRingCount + '</span>'
            : '<span class="muted">0</span>',
      }),
      cell(num(row.alertLift, 2) + '×', {
        numeric: true,
        sortValue: row.alertLift,
        className: row.alertLift >= 3 ? 'z-high' : row.alertLift >= 1.5 ? 'z-med' : undefined,
      }),
      profitCell(row.flaggedProfit),
      profitCell(row.totalProfit),
      pctCell(row.avgRoi, true),
      cell(row.topPlayers || '—', { rawHtml: formatInlinePeers(row.topPlayers) }),
    ],
  }));

  const cooccurrenceRows: TableRow[] = patternCooccurrence.slice(0, 25).map((row) => ({
    cells: [
      cell(row.patternA + ' + ' + row.patternB, {
        rawHtml:
          '<code>' +
          htmlEscape(row.patternA) +
          '</code> <span class="muted">+</span> <code>' +
          htmlEscape(row.patternB) +
          '</code>',
      }),
      cell(row.coPlayerCount, { numeric: true }),
      cell(row.coFlaggedCount, { numeric: true }),
      cell(row.coRingCount, { numeric: true }),
      cell(num(row.alertLift, 2) + '×', {
        numeric: true,
        sortValue: row.alertLift,
        className: row.alertLift >= 4 ? 'z-high' : row.alertLift >= 2 ? 'z-med' : undefined,
      }),
      pctCell(row.sharpShare, false),
      profitCell(row.flaggedOrRingProfit),
      cell(row.examplePlayers || '—', { rawHtml: formatInlinePeers(row.examplePlayers) }),
    ],
  }));

  const patternLiftChart = renderHorizontalBarChart(
    'Alert Enrichment Lift (Alert Share ÷ Population Share)',
    [...patternCatalog]
      .filter((row) => row.flaggedCount >= 1)
      .sort((a, b) => (b.alertLift ?? 0) - (a.alertLift ?? 0))
      .slice(0, 12)
      .map((row) => ({
        label: row.pattern + ' (' + row.flaggedCount + '/' + row.playerCount + ')',
        value: row.alertLift ?? 0,
        display: num(row.alertLift ?? 0, 1) + '× lift',
        tone:
          row.category === 'linkage_ring' ? 'warn' : (row.alertLift ?? 0) >= 2 ? 'pos' : 'accent',
      })),
    'No pattern data.',
  );

  const archetypeProfitChart = renderHorizontalBarChart(
    'Flagged & Ring Cohort P&L by Behavioral Archetype',
    patternArchetypes
      .filter((row) => row.flaggedCount > 0 || row.shadowRingCount > 0)
      .map((row) => ({
        label:
          row.archetype +
          ' (' +
          row.flaggedCount +
          'f' +
          (row.shadowRingCount > 0 ? '+' + row.shadowRingCount + 's' : '') +
          ')',
        value: row.flaggedProfit,
        display: moneySigned(row.flaggedProfit) + ' · ' + num(row.alertLift, 1) + '×',
        tone: row.flaggedProfit >= 0 ? 'pos' : 'neg',
      })),
    'No flagged archetype data.',
  );

  const modelWeightRows: TableRow[] = (predictionModel?.patterns ?? []).slice(0, 20).map((row) => ({
    cells: [
      cell(row.pattern),
      cell(row.support, { numeric: true }),
      cell(row.positives, { numeric: true }),
      pctCell(row.positiveRate, false),
      cell(num(row.weight, 4), { numeric: true, sortValue: row.weight }),
      pctCell(row.avgFutureRoi, true),
    ],
  }));

  const predictionRows: TableRow[] = playerPredictions.slice(0, 30).map((row) => ({
    cells: [
      cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
      cell(row.severity, { rawHtml: severityBadge(row.severity) }),
      pctCell(row.predictedPositiveProb, false),
      pctCell(row.expectedLift, true),
      cell(row.tickets, { numeric: true }),
      profitCell(row.profit),
      pctCell(row.roi, true),
      cell(row.topDrivers || '—'),
      cell(row.patterns || '—'),
    ],
  }));

  const snapshotPredictionRows: TableRow[] = snapshotPlayerPredictions.slice(0, 30).map((row) => ({
    cells: [
      cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
      cell(row.severity, { rawHtml: severityBadge(row.severity) }),
      pctCell(row.predictedPositiveProb, false),
      pctCell(row.expectedLift, true),
      cell(row.tickets, { numeric: true }),
      profitCell(row.profit),
      pctCell(row.roi, true),
      cell(row.topDrivers || '—'),
      cell(row.patterns || '—'),
    ],
  }));

  const snapshotWeightRows: TableRow[] = (snapshotPredictionModel?.features ?? [])
    .slice()
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    .slice(0, 20)
    .map((row) => ({
      cells: [
        cell(row.feature),
        cell(num(row.mean, 4), { numeric: true }),
        cell(num(row.std, 4), { numeric: true }),
        cell(num(row.weight, 4), { numeric: true, sortValue: row.weight }),
      ],
    }));

  const settlementMismatchRows: TableRow[] = (settlementOracle?.rows ?? [])
    .filter((row) => row.status === 'mismatch')
    .slice(0, 50)
    .map((row) => ({
      cells: [
        cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
        cell(row.ticketId),
        cell(row.sport),
        cell(row.market),
        cell(row.selection),
        cell(num(row.line, 2), { numeric: true }),
        cell(row.eventResult),
        cell(row.expected),
        cell(row.actual),
      ],
    }));

  const settlementMarketRows: TableRow[] = settlementOracle
    ? Object.entries(settlementOracle.summary.byMarket)
        .filter(([, value]) => value.covered > 0)
        .sort((a, b) => b[1].covered - a[1].covered)
        .slice(0, 20)
        .map(([marketId, value]) => ({
          cells: [
            cell(marketId),
            cell(value.legs, { numeric: true }),
            cell(value.covered, { numeric: true }),
            cell(value.matched, { numeric: true }),
            cell(value.mismatches, { numeric: true }),
            cell(value.skipped, { numeric: true }),
          ],
        }))
    : [];

  const priceMovementRows: TableRow[] = [...priceMovement]
    .sort((a, b) => Math.abs(b.avgMovement) - Math.abs(a.avgMovement))
    .slice(0, 20)
    .map((row) => ({
      cells: [
        cell(row.playerId, { rawHtml: playerLink(row.playerId, dossierSet) }),
        cell(row.legs, { numeric: true }),
        pctCell(row.avgMovement, true),
        pctCell(row.medianMovement, true),
        pctCell(row.positiveMovementShare, false),
        cell(num(row.avgImpliedProbMove, 4), { numeric: true, sortValue: row.avgImpliedProbMove }),
        pctCell(row.liveShare, false),
      ],
    }));

  const registryRows: TableRow[] = (marketRegistry?.rows ?? [])
    .filter((row) => row.observedLegs > 0)
    .slice(0, 40)
    .map((row) => ({
      cells: [
        cell(row.marketId),
        cell(row.description),
        cell(row.behavior || '—'),
        cell(row.ruleKey),
        cell(row.supported ? 'yes' : 'no'),
        cell(row.requires),
        cell(row.observedLegs, { numeric: true }),
        cell(row.coveredLegs, { numeric: true }),
        pctCell(row.coverageRate, false),
        cell(row.mismatches, { numeric: true }),
        cell(row.pushes, { numeric: true }),
        cell(row.skipped, { numeric: true }),
        cell(
          Object.entries(row.skipReasons)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([reason, count]) => reason + ':' + count)
            .join('; '),
        ),
      ],
    }));

  const csvFiles = [
    'winning_player_anomalies.csv',
    'player_forensics.csv',
    'player_odds_buckets.csv',
    'account_linkage.csv',
    'linkage_clusters.csv',
    'linkage_edges.csv',
    'linkage_shadow_peers.csv',
    'linkage_summary.json',
    'player_statistics.csv',
    'player_anomaly_evidence.csv',
    'reconciliation_diagnostics.csv',
    'report_reconciliation.csv',
    'summary_reconciliation.csv',
    'player_patterns.csv',
    'pattern_catalog.csv',
    'pattern_archetypes.csv',
    'pattern_cooccurrence.csv',
    ...(microstructureReport
      ? [
          'player_microstructure.csv',
          'collar_evasion_diagnostics.csv',
          'microstructure_summary.json',
        ]
      : []),
    'dictionary_audit.csv',
    'dictionary_audit.json',
    ...(betlogMetaReport
      ? [
          'player_betlog_meta.csv',
          'profile_template_audit.csv',
          'betlog_special_slices.csv',
          'betlog_deep_events.csv',
          'cross_platform_profile_asymmetry.csv',
          'trader_action_queue.csv',
          'betlog_meta_summary.json',
        ]
      : []),
    'replay_events.csv',
    'replay_alerts.csv',
    'replay_summary.json',
    'prediction_model.json',
    'prediction_backtest.csv',
    'prediction_backtest_summary.json',
    'player_predictions.csv',
    'replay_snapshots.csv',
    'snapshot_prediction_model.json',
    'snapshot_prediction_backtest.csv',
    'snapshot_prediction_backtest_summary.json',
    'snapshot_player_predictions.csv',
    'settlement_oracle.csv',
    'settlement_oracle_market_summary.csv',
    'settlement_oracle_summary.json',
    'market_registry.csv',
    'market_registry_families.csv',
    'market_audit.csv',
    'market_registry_summary.json',
    'clv_report.csv',
    'clv_summary.json',
    'price_movement_proxy.csv',
    ...(ppmReport
      ? [
          'ppm_player_scores.csv',
          'ppm_market_ev.csv',
          'ppm_event_ev.csv',
          'ppm_issues.csv',
          'ppm_dossier_legs.csv',
          'ppm_odds_buckets.csv',
          'ppm_cobet_linkage.csv',
          'ppm_cobet_evidence.csv',
          'ppm_cobet_chains.csv',
          'ppm_summary.json',
        ]
      : []),
    ...(profilingReport
      ? ['slice_breakdowns.csv', 'player_profiles.csv', 'profiling_summary.json']
      : []),
    'agent_summary.csv',
    'pricing_exceptions.csv',
    'data_quality_issues.csv',
    'player_scores.csv',
    'market_pricing_scores.csv',
    'run_summary.json',
  ];

  const activeDomainSpecs = AUDIT_DOMAIN_LIST.filter((spec) => {
    if (summary.domains && Object.prototype.hasOwnProperty.call(summary.domains, spec.id)) {
      return true;
    }
    const adapter = getDomainAdapter(spec.id);
    if (adapter?.branding && spec.id === 'gslive') return true;
    if (spec.id === 'gsbuilder') return Boolean(ppmReport);
    if (spec.id === 'fantasy402') return Boolean(fantasy402Report);
    return false;
  });
  const heroDomainCards = AUDIT_DOMAIN_LIST.map((spec) => {
    const brand = AUDIT_DOMAIN_BRANDING[spec.id];
    let stats = (summary.domains?.[spec.id] ?? {}) as Record<string, unknown>;
    if (!summary.domains?.[spec.id]) {
      if (spec.id === 'gslive') {
        stats = {
          tickets: summary.tickets,
          scoredPlayers: summary.scoredPlayers,
          playerAlerts: summary.playerAlerts,
          deterministicIssues: summary.deterministicIssues,
          settlementCoverageRate: settlementOracle?.summary.coverageRate ?? 0,
          pricingExceptions: summary.pricingExceptions,
        };
      } else if (spec.id === 'gsbuilder' && ppmReport) {
        stats = {
          legs: ppmReport.summary.legs,
          tickets: ppmReport.summary.tickets,
          players: ppmReport.summary.players,
          sharpCandidates: ppmReport.sharpPlayers.length,
          positiveEvLegs: ppmReport.summary.positiveEvLegs,
          issues: ppmReport.summary.issues,
          coBetLinks: ppmReport.summary.coBetLinks,
          dedicatedIpLinks: ppmReport.summary.dedicatedIpLinks,
        };
      } else if (spec.id === 'fantasy402' && fantasy402Report) {
        stats = { ...fantasy402Report.summary };
      }
    }
    const metrics = brand.metrics;
    const first = metrics[0];
    const headline = first
      ? first.format === 'percent'
        ? percent(Number(stats[first.key] ?? 0))
        : Number(stats[first.key] ?? 0).toLocaleString('en-US')
      : '—';
    const detail = metrics
      .slice(1, 4)
      .map(
        (metric) =>
          htmlEscape(metric.label) +
          ': <b>' +
          (metric.format === 'percent'
            ? percent(Number(stats[metric.key] ?? 0))
            : Number(stats[metric.key] ?? 0).toLocaleString('en-US')) +
          '</b>',
      )
      .join(' · ');
    const dossierHref = htmlEscape(brand.dossierDir + '/index.html');
    return (
      '<article class="domain-card" data-domain="' +
      htmlEscape(spec.id) +
      '" style="--brand-accent:' +
      brand.accent +
      ';--brand-surface:' +
      brand.surface +
      ';--brand-badge-bg:' +
      brand.badgeBg +
      ';--brand-badge-text:' +
      brand.badgeText +
      ';--brand-text-on-accent:' +
      brand.textOnAccent +
      '">' +
      '<div class="domain-eyebrow">' +
      renderDomainIcon(spec.id, 16) +
      ' ' +
      htmlEscape(brand.label) +
      ' · ' +
      htmlEscape(brand.managerToolsHost) +
      '</div>' +
      '<div class="domain-kpi kpi-num">' +
      htmlEscape(headline) +
      ' ' +
      htmlEscape(first?.label ?? 'metrics') +
      '</div>' +
      '<div class="domain-meta">' +
      (detail ? detail + ' · ' : '') +
      '<a href="#' +
      htmlEscape(spec.id) +
      '">' +
      htmlEscape(brand.label) +
      ' ↓</a> · <a href="' +
      dossierHref +
      '">Dossiers →</a>' +
      '</div>' +
      '</article>'
    );
  }).join('');

  const domainCountLabel =
    activeDomainSpecs.length === 1 ? '1 Domain' : `${activeDomainSpecs.length} Domains`;
  const generatedAtUtc = summary.generatedAt.replace('T', ' ').slice(0, 19) + ' UTC';
  const windowRange =
    (summary.analysisFrom?.slice(0, 10) ?? 'n/a') +
    ' → ' +
    (summary.analysisTo?.slice(0, 10) ?? 'n/a');
  const sourceLabel = sanitizeDisplaySourcePath(summary.dataDir);

  const dictionaryRows: TableRow[] = (dictionaryAudit?.rows ?? []).map((row) => ({
    attrs: { 'data-status': row.status, 'data-scope': row.scope },
    cells: [
      cell(row.term),
      cell(row.kind),
      cell(row.scope),
      cell(row.domains.length ? row.domains.join(', ') : 'global'),
      cell(row.canonical || '—'),
      cell(row.variants.length ? row.variants.join(' | ') : '—'),
      cell(row.definedIn),
      cell(row.status),
      cell(row.note),
    ],
  }));

  const dictionaryFilterGroup = (
    attr: string,
    entries: readonly { value: string; label: string; count: number }[],
  ): string =>
    '<div class="filter-group" data-filter-for="tbl-dictionary-audit" data-filter-attr="' +
    attr +
    '">' +
    entries
      .map(
        (entry, idx) =>
          '<button type="button" class="filter-btn' +
          (idx === 0 ? ' active' : '') +
          '" data-filter-val="' +
          htmlEscape(entry.value) +
          '" aria-pressed="' +
          (idx === 0 ? 'true' : 'false') +
          '">' +
          htmlEscape(entry.label) +
          ' (' +
          entry.count +
          ')</button>',
      )
      .join('') +
    '</div>';

  const dictionaryStatusOrder = [
    'misdefined',
    'conflict',
    'missing',
    'unsupported',
    'domain-specific',
    'canonical',
  ] as const;
  const dictionaryToolbar = dictionaryAudit
    ? '<div class="toolbar">' +
      '<input type="search" class="search-input" data-search-for="tbl-dictionary-audit" aria-label="Search dictionary terms, definitions and misdefinitions" placeholder="Search sport, league, market, period, channel, domain, brand, defined-in, status…">' +
      dictionaryFilterGroup('data-status', [
        { value: 'all', label: 'All statuses', count: dictionaryAudit.summary.totalRows },
        ...dictionaryStatusOrder.map((status) => ({
          value: status,
          label: status,
          count: dictionaryAudit.summary.byStatus[status],
        })),
      ]) +
      dictionaryFilterGroup('data-scope', [
        { value: 'all', label: 'All scopes', count: dictionaryAudit.summary.totalRows },
        { value: 'global', label: 'Global', count: dictionaryAudit.summary.byScope.global },
        { value: 'domain', label: 'Domain', count: dictionaryAudit.summary.byScope.domain },
        { value: 'brand', label: 'Brand', count: dictionaryAudit.summary.byScope.brand },
      ]) +
      '<button type="button" class="export-btn" data-export-for="tbl-dictionary-audit" data-export-name="dictionary-audit.csv">Export visible CSV</button>' +
      '<span class="row-count muted" aria-live="polite" data-count-for="tbl-dictionary-audit">Showing ' +
      dictionaryAudit.summary.totalRows +
      ' of ' +
      dictionaryAudit.summary.totalRows +
      '</span></div>'
    : '';

  const dictionarySection = dictionaryAudit
    ? [
        '<section id="dictionary-audit"><h2>Dictionary audit — global vs domain vs brand</h2>',
        '<p class="section-desc">Search where sports, leagues, numeric markets, market kinds, periods, channels, domains and brands are defined — and where report surfaces disagree. ' +
          'Global: Manager Tools server metadata (/live/data sports/leagues + marketTemplatesById) plus sport families, league compatibility, numeric market rules and period mapping. ' +
          'Context: sport/league market-label overrides (leagueMarkets/sportOverrideMarkets) are intentional and shown as overrides, not conflicts. ' +
          'Domain: channels, F402 wagerType codes, F402 pseudo-kinds and marketId scope; leagueId identity is lost when only subSport names are retained. ' +
          'Brand: presentation tokens only (wordmark, emoji, accent, surface); brand never defines sport or market semantics.</p>',
        '<div class="cards">' +
          '<div class="card"><span class="card-label">Dictionary rows</span><b>' +
          dictionaryAudit.summary.totalRows.toLocaleString('en-US') +
          '</b><span class="card-sub">' +
          dictionaryAudit.summary.byScope.global +
          ' global · ' +
          dictionaryAudit.summary.byScope.domain +
          ' domain · ' +
          dictionaryAudit.summary.byScope.brand +
          ' brand</span></div>' +
          '<div class="card card-warn"><span class="card-label">Misdefined</span><b>' +
          dictionaryAudit.summary.byStatus.misdefined +
          '</b><span class="card-sub">' +
          dictionaryAudit.summary.byStatus.conflict +
          ' conflicts · ' +
          dictionaryAudit.summary.byStatus.missing +
          ' missing</span></div>' +
          '<div class="card"><span class="card-label">Unsupported observed</span><b>' +
          dictionaryAudit.summary.byStatus.unsupported +
          '</b><span class="card-sub">No registered score-based rule in the global market registry</span></div>' +
          '<div class="card card-accent"><span class="card-label">Canonical</span><b>' +
          dictionaryAudit.summary.byStatus.canonical +
          '</b><span class="card-sub">' +
          dictionaryAudit.summary.byStatus['domain-specific'] +
          ' explicitly domain-scoped</span></div>' +
          '</div>',
        dictionaryToolbar,
        renderTable(
          'tbl-dictionary-audit',
          [
            { label: 'Term' },
            { label: 'Kind' },
            { label: 'Scope' },
            { label: 'Domains' },
            { label: 'Canonical' },
            { label: 'Variants' },
            { label: 'Defined in' },
            { label: 'Status' },
            { label: 'Note' },
          ],
          dictionaryRows,
          { emptyText: 'No dictionary audit rows.' },
        ),
        '</section>',
      ].join('')
    : '';

  const scov = summary.sourceCoverage;
  const scovFeeds = scov
    ? scov.feeds.filter(
        (f) => f.status !== 'fresh' && !f.id.startsWith('stream.') && f.id !== 'clv',
      )
    : [];
  const coverageBits: string[] = [];
  if (scov) {
    for (const f of scovFeeds) {
      coverageBits.push(
        f.label +
          ' ' +
          f.status +
          (f.ageHours !== null
            ? ' (' + f.ageHours.toFixed(1) + 'h old, window ends ' + (f.windowTo ?? 'n/a') + ')'
            : ''),
      );
    }
    if (!scov.clv.available) {
      coverageBits.push(
        'CLV unavailable: ' +
          scov.clv.message +
          ' (priceSnapshots=' +
          scov.clv.priceSnapshots +
          ', eventLogs=' +
          scov.clv.eventLogs +
          ')',
      );
    }
    coverageBits.push(
      'profiles ' +
        scov.profiles.profilesMatched +
        '/' +
        scov.profiles.auditUniverse +
        ' matched' +
        (scov.profiles.matchRatePct !== null
          ? ' (' + scov.profiles.matchRatePct.toFixed(1) + '%)'
          : '') +
        ', lifetimeNet fill ' +
        scov.profiles.lifetimeNetNonZero +
        '/' +
        scov.profiles.harvestProfiles,
    );
  } else {
    coverageBits.push('not computed — rerun the audit');
  }
  const coverageBanner =
    '<p class="section-desc"><b>Source coverage ' +
    htmlEscape(scov ? scov.status : 'missing') +
    ':</b> ' +
    htmlEscape(coverageBits.join(' · ')) +
    ' <span class="muted">(computed from raw record timestamps, not artifact mtimes)</span></p>';

  const grounding =
    summary.groundingAccounting ??
    buildGroundingAccounting({
      runSummary: summary,
      sourceCoverage: scov,
      nowIso: summary.generatedAt,
    });
  const faceState = (status: 'discharged' | 'degraded' | 'blocked'): string =>
    status === 'discharged' ? 'ok' : status === 'degraded' ? 'warn' : 'bad';
  const missingExtChannels = grounding.threeSourceAccounting.externalChannels
    .filter((c) => c.id !== 'human_analyst_boundary' && c.status !== 'available')
    .map((c) => c.label);
  const groundingDetails: string[] = [];
  if (grounding.failClosedScoring.attributedSuppressions.length > 0) {
    groundingDetails.push(
      'suppressed: ' +
        grounding.failClosedScoring.attributedSuppressions
          .map((s) => s.rule + ' [' + s.face + ']')
          .join(', '),
    );
  }
  if (missingExtChannels.length > 0) {
    groundingDetails.push('external E gaps: ' + missingExtChannels.join(', '));
  }
  const groundingBanner =
    '<p class="section-desc"><b>Grounding (D/C/M):</b> ' +
    '<span class="state-pill" data-state="' +
    faceState(grounding.faces.determination.status) +
    '">Determination (D · witness): ' +
    htmlEscape(grounding.faces.determination.status) +
    '</span> ' +
    '<span class="state-pill" data-state="' +
    faceState(grounding.faces.certifiability.status) +
    '">Certifiability (C · voucher): ' +
    htmlEscape(grounding.faces.certifiability.status) +
    '</span> ' +
    '<span class="state-pill" data-state="' +
    faceState(grounding.faces.monotonicity.status) +
    '">Monotonicity (M · watcher): ' +
    htmlEscape(grounding.faces.monotonicity.status) +
    '</span>' +
    (groundingDetails.length > 0
      ? ' · <span class="muted">' + htmlEscape(groundingDetails.join(' · ')) + '</span>'
      : '') +
    '</p>';

  return pageShell('Betting Integrity & Pricing Audit', topbar, [
    '<header class="hero">',
    '<div class="hero-top">' +
      '<div class="hero-brand">' +
      '<img src="/logo.png" alt="Betting Integrity &amp; Pricing Audit" width="36" height="36" class="hero-logo">' +
      '<div>' +
      '<div class="hero-title-row"><h1>Betting Integrity &amp; Pricing Audit</h1>' +
      '<span class="hero-pill state-pill" data-state="info">' +
      htmlEscape(domainCountLabel) +
      '</span></div>' +
      '<p class="hero-sub">Generated ' +
      htmlEscape(generatedAtUtc) +
      ' · Window ' +
      htmlEscape(windowRange) +
      ' · <strong>' +
      htmlEscape(domainCountLabel) +
      '</strong> (' +
      activeDomainSpecs.map((spec) => htmlEscape(spec.label)).join(' · ') +
      ') · Source <code>' +
      htmlEscape(sourceLabel) +
      '</code></p>' +
      '</div></div>' +
      '<div class="hero-actions">' +
      '<a class="btn-primary" href="/reports/latest.zip">Download Bundle (.zip)</a>' +
      '<a class="btn-ghost" href="/status">Live Status</a>' +
      '<a class="btn-ghost" href="/brand/showcase">Brand Spec</a>' +
      '</div></div>',
    '<div class="hero-domains">' + heroDomainCards + '</div>',
    coverageBanner,
    groundingBanner,
    '<details class="exports-drawer">' +
      '<summary>Raw CSV &amp; JSON Artifacts (' +
      csvFiles.length +
      ' files)</summary>' +
      '<div class="exports-grid">' +
      csvFiles.map((f) => '<a class="csv-chip" href="' + f + '">' + f + '</a>').join('') +
      '</div>' +
      '</details>',
    '</header>',

    '<div class="cards">',
    '<div class="card card-accent"><span class="card-label">gsLive Tickets</span><b>' +
      summary.tickets.toLocaleString('en-US') +
      '</b><span class="card-sub">' +
      summary.settledTickets.toLocaleString('en-US') +
      ' settled · ' +
      summary.scoredTickets.toLocaleString('en-US') +
      ' scored</span></div>',
    '<div class="card"><span class="card-label">gsLive Scored Players</span><b>' +
      summary.scoredPlayers.toLocaleString('en-US') +
      '</b><span class="card-sub">' +
      summary.agentCount +
      ' agents · ' +
      summary.playerEvidenceRows.toLocaleString('en-US') +
      ' evidence rows</span></div>',
    '<div class="card card-neg"><span class="card-label">gsLive Player Alerts</span><b>' +
      summary.playerAlerts +
      '</b><span class="card-sub">' +
      highAlerts +
      ' high · ' +
      medAlerts +
      ' med · ' +
      lowAlerts +
      ' low · ' +
      watchCount +
      ' watch</span></div>',
    '<div class="card card-warn"><span class="card-label">gsLive Reconciliation</span><b>' +
      (reconSummary ? reconMatchPct + '%' : 'n/a') +
      '</b><span class="card-sub">' +
      (reconSummary
        ? reconSummary.mismatches +
          ' mismatches of ' +
          reconSummary.players +
          ' (' +
          moneySigned(reconSummary.profitDiff) +
          ')'
        : 'not run') +
      '</span></div>',
    '<div class="card"><span class="card-label">gsLive Pricing Exceptions</span><b>' +
      summary.pricingExceptions +
      '</b><span class="card-sub">' +
      summary.deterministicIssues +
      ' deterministic issues</span></div>',
    '<div class="card card-accent"><span class="card-label">gsLive Dossiers</span><b>' +
      summary.dossierCount +
      '</b><span class="card-sub"><a href="dossiers/index.html">Browse gsLive dossiers →</a></span></div>',
    ...(ppmReport && ppmReport.sharpPlayers.length > 0
      ? [
          '<div class="card card-watch"><span class="card-label">gsBuilder Sharp Dossiers</span><b style="color:var(--watch)">' +
            ppmReport.sharpPlayers.length +
            '</b><span class="card-sub"><a href="gsbuilder-dossiers/index.html">Showcase →</a> · <a href="gsbuilder-dossiers/index.html#linkage">#linkage →</a></span></div>',
        ]
      : []),
    '</div>',

    ...(summary.domains
      ? (() => {
          const cards = AUDIT_DOMAIN_LIST.flatMap((spec) => {
            const stats = summary.domains?.[spec.id];
            const adapter = getDomainAdapter(spec.id);
            if (!stats || !adapter) return [];
            const metrics = adapter.miniApp.metrics;
            const first = metrics[0];
            const headline = first
              ? first.format === 'percent'
                ? percent(Number(stats[first.key] ?? 0))
                : Number(stats[first.key] ?? 0).toLocaleString('en-US')
              : '—';
            const detail = metrics
              .slice(1)
              .map(
                (metric) =>
                  htmlEscape(metric.label) +
                  ': <b>' +
                  (metric.format === 'percent'
                    ? percent(Number(stats[metric.key] ?? 0))
                    : Number(stats[metric.key] ?? 0).toLocaleString('en-US')) +
                  '</b>',
              )
              .join(' · ');
            const href = htmlEscape(stats.managerToolsOrigin || spec.managerToolsOrigin);
            const brand = AUDIT_DOMAIN_BRANDING[spec.id];
            return [
              '<div class="card" style="border-top:2px solid ' +
                brand.accent +
                '"><span class="card-label" style="display:inline-flex;align-items:center;gap:6px">' +
                renderDomainIcon(spec.id, 12, 'domain-icon') +
                htmlEscape(spec.emoji + ' ' + stats.label) +
                ' (' +
                htmlEscape(spec.longLabel) +
                ')</span><b>' +
                headline +
                ' ' +
                htmlEscape(first?.label ?? 'metrics') +
                '</b><span class="card-sub">' +
                detail +
                '</span><span class="card-sub">' +
                '<a href="' +
                href +
                '" target="_blank" rel="noopener">' +
                href +
                '</a></span></div>',
            ];
          });
          if (cards.length === 0) return [];
          const rollup = buildPlatformRollup(summary);
          const fmtOptInt = (v: number | null): string =>
            v === null ? '—' : v.toLocaleString('en-US');
          const rollupRows: TableRow[] = rollup.rows.map((r) => ({
            attrs: r.isGrandTotal
              ? { 'data-rollup-kind': 'grand-total' }
              : r.isSubtotal
                ? { 'data-rollup-kind': 'subtotal' }
                : { 'data-rollup-kind': 'domain' },
            cells: [
              cell(r.platform, {
                rawHtml:
                  r.isGrandTotal || r.isSubtotal
                    ? '<b>' + htmlEscape(r.platform) + '</b>'
                    : htmlEscape(r.platform),
              }),
              cell(r.isGrandTotal ? 'all domains' : r.isSubtotal ? 'subtotal' : r.domain, {
                rawHtml: r.isGrandTotal
                  ? '<span class="muted">all (3-way deduped)</span>'
                  : r.isSubtotal
                    ? '<span class="muted">subtotal</span>'
                    : '<code>' + htmlEscape(r.domain) + '</code>',
              }),
              cell(r.flavor ?? '—', {
                rawHtml: r.flavor
                  ? '<span class="pill">' + htmlEscape(r.flavor) + '</span>'
                  : '<span class="muted">—</span>',
              }),
              cell(
                r.settledDataScope === 'settled'
                  ? 'yes'
                  : r.settledDataScope === 'mixed'
                    ? 'mixed'
                    : 'open-only',
                {
                  rawHtml:
                    r.settledDataScope === 'settled'
                      ? '<span class="badge state-pill" data-state="ok">yes</span>'
                      : r.settledDataScope === 'mixed'
                        ? '<span class="badge state-pill" data-state="warn" title="Settled on Ganchrow (gsLive/gsBuilder); open-only on Fantasy402">mixed</span>'
                        : '<span class="badge state-pill" data-state="muted">open-only</span>',
                },
              ),
              cell(fmtOptInt(r.tickets), { numeric: true, sortValue: r.tickets ?? -1 }),
              cell(fmtOptInt(r.legs), { numeric: true, sortValue: r.legs ?? -1 }),
              cell(fmtOptInt(r.wagers), { numeric: true, sortValue: r.wagers ?? -1 }),
              cell(fmtOptInt(r.players), { numeric: true, sortValue: r.players ?? -1 }),
              cell(fmtOptInt(r.flagged), { numeric: true, sortValue: r.flagged ?? -1 }),
              cell(r.flaggedCountMode, {
                rawHtml:
                  r.flaggedCountMode === 'unique'
                    ? '<span class="pill">unique</span>'
                    : '<span class="pill pill-warn">sum_upper_bound</span>',
              }),
              cell(fmtOptInt(r.issues), { numeric: true, sortValue: r.issues ?? -1 }),
              cell(r.legsPerTicket !== null ? r.legsPerTicket.toFixed(2) : '—', {
                numeric: true,
                sortValue: r.legsPerTicket ?? -1,
                ...(r.legsPerTicket === null && r.legsPerWager !== null
                  ? {
                      rawHtml:
                        '<span class="muted" title="Fantasy402 reports wagers rather than tickets">— (' +
                        r.legsPerWager.toFixed(2) +
                        '/wgr)</span>',
                    }
                  : {}),
              }),
              cell(r.flaggedRateBps !== null ? String(r.flaggedRateBps) : '—', {
                numeric: true,
                sortValue: r.flaggedRateBps ?? -1,
              }),
              cell(r.issuesPer1k !== null ? r.issuesPer1k.toFixed(1) : '—', {
                numeric: true,
                sortValue: r.issuesPer1k ?? -1,
              }),
            ],
          }));
          return [
            '<section id="domains"><h2>Separated audit domains</h2>',
            '<p class="section-desc">' +
              AUDIT_DOMAIN_LIST.map(
                (spec) =>
                  '<b>' +
                  htmlEscape(spec.emoji + ' ' + spec.label) +
                  '</b> (<code>' +
                  htmlEscape(spec.managerToolsHost) +
                  '</code>)',
              ).join(' · ') +
              ' — tracked as separate operating domains with independent origins, dossier folders and rollups, plus cross-domain overlap/linkage rollups.</p>',
            '<div class="cards">',
            ...cards,
            '</div>',
            '<h3 style="margin-top:18px">Platform rollup (Buckeye: Ganchrow vs Fantasy402)</h3>',
            '<p class="section-desc">Strict platform/domain/flavor and volume-unit separation. Unique player subtotals use inclusion–exclusion (<code>gsLive+gsBuilder overlap=' +
              rollup.overlap.gsLiveAndGsBuilder.toLocaleString('en-US') +
              '</code>' +
              (rollup.overlap.gsLiveAndGsBuilderFlagged !== null
                ? ', <code>flagged overlap=' +
                  rollup.overlap.gsLiveAndGsBuilderFlagged.toLocaleString('en-US') +
                  '</code>'
                : '') +
              ', <code>3-way=' +
              rollup.overlap.threeWayPlayers.toLocaleString('en-US') +
              '</code>). <code>legsPerTicket</code> is computed when all component domains report ticket and leg counts, and omitted for wager-only or mixed-unit totals.</p>',
            renderTable(
              'tbl-platform-rollup',
              [
                { label: 'Platform' },
                { label: 'Domain' },
                { label: 'Flavor' },
                { label: 'Settled Data' },
                { label: 'Tickets', numeric: true },
                { label: 'Legs', numeric: true },
                { label: 'Wagers', numeric: true },
                { label: 'Players', numeric: true },
                { label: 'Flagged', numeric: true },
                { label: 'Mode' },
                { label: 'Issues', numeric: true },
                { label: 'Legs/Ticket', numeric: true },
                { label: 'Flagged bps', numeric: true },
                { label: 'Issues/1k', numeric: true },
              ],
              rollupRows,
              { emptyText: 'No platform rollup rows.' },
            ),
            '<h3 id="data-completeness" style="margin-top:18px">Pipeline data completeness audit (score ' +
              dataCompleteness.scorePct +
              '% · ' +
              dataCompleteness.counts.critical +
              ' critical · ' +
              dataCompleteness.counts.warn +
              ' warn · ' +
              dataCompleteness.counts.ok +
              ' ok)</h3>',
            renderTable(
              'tbl-data-completeness',
              [
                { label: 'Status' },
                { label: 'Domain' },
                { label: 'Category' },
                { label: 'Check' },
                { label: 'Observed Metric' },
                { label: 'Pipeline Impact' },
                { label: 'Remediation' },
              ],
              dataCompleteness.checks.map((c) => {
                const state =
                  c.status === 'ok'
                    ? 'ok'
                    : c.status === 'critical'
                      ? 'danger'
                      : c.status === 'warn'
                        ? 'warn'
                        : 'muted';
                return {
                  attrs: { 'data-completeness-status': c.status },
                  cells: [
                    cell(c.status, {
                      rawHtml:
                        '<span class="badge state-pill" data-state="' +
                        state +
                        '">' +
                        htmlEscape(c.status) +
                        '</span>',
                    }),
                    cell(c.domain, { rawHtml: '<code>' + htmlEscape(c.domain) + '</code>' }),
                    cell(c.category, {
                      rawHtml: '<span class="pill">' + htmlEscape(c.category) + '</span>',
                    }),
                    cell(c.label),
                    cell(c.observed, { rawHtml: '<code>' + htmlEscape(c.observed) + '</code>' }),
                    cell(c.impact),
                    cell(c.remediation),
                  ],
                };
              }),
              { emptyText: 'No data completeness checks.' },
            ),
            '</section>',
          ];
        })()
      : []),

    ...(profilingReport
      ? (() => {
          const ps = profilingReport.summary;
          const fmtOptBps = (v: number | null): string =>
            v === null ? '—' : (v > 0 ? '+' : '') + num(v, 1) + ' bps';
          const fmtOptSec = (v: number | null): string => (v === null ? '—' : num(v, 1) + 's');

          const showcaseDims = new Set([
            'sport_period',
            'market_period',
            'period',
            'subSport_market_period',
            'profile',
          ]);
          const topSliceRows: TableRow[] = [...profilingReport.sliceRows]
            .filter((r) => showcaseDims.has(r.dimension) && r.legs >= 5)
            .sort(
              (a, b) =>
                Math.abs(b.playerNetUsd) - Math.abs(a.playerNetUsd) ||
                b.openRiskUsd - a.openRiskUsd ||
                b.legs - a.legs,
            )
            .slice(0, 120)
            .map((r) => ({
              attrs: { 'data-slice-dim': r.dimension.toLowerCase() },
              cells: [
                cell(r.dimension, { rawHtml: '<code>' + htmlEscape(r.dimension) + '</code>' }),
                cell(r.label || r.sliceKey, {
                  rawHtml: '<b>' + htmlEscape(r.label || r.sliceKey) + '</b>',
                }),
                cell(r.legs, { numeric: true }),
                cell(r.customers, { numeric: true }),
                cell(r.winRate !== null ? percent(r.winRate) : 'OPEN', {
                  numeric: true,
                  sortValue: r.winRate ?? -1,
                  className: r.winRate === null ? 'muted' : undefined,
                }),
                cell(money(r.settledRiskUsd), { numeric: true, sortValue: r.settledRiskUsd }),
                cell(r.openRiskUsd > 0 ? money(r.openRiskUsd) : '—', {
                  numeric: true,
                  sortValue: r.openRiskUsd,
                  className: r.openRiskUsd > 0 ? 'amber' : 'muted',
                }),
                profitCell(r.playerNetUsd),
                cell(fmtOptBps(r.slippageAvgBps), {
                  numeric: true,
                  sortValue: r.slippageAvgBps ?? -1e9,
                }),
                cell(fmtOptBps(r.evEdgeBps), {
                  numeric: true,
                  sortValue: r.evEdgeBps ?? -1e9,
                  className:
                    r.evEdgeBps !== null && r.evEdgeBps > 0
                      ? 'pos'
                      : r.evEdgeBps !== null && r.evEdgeBps < 0
                        ? 'neg'
                        : 'muted',
                }),
                cell(fmtOptBps(r.customerClvBpsAvg), {
                  numeric: true,
                  sortValue: r.customerClvBpsAvg ?? -1e9,
                }),
                cell(
                  r.p90AcceptSec !== null
                    ? fmtOptSec(r.medianAcceptSec) + ' / ' + fmtOptSec(r.p90AcceptSec)
                    : '—',
                  { numeric: true, sortValue: r.p90AcceptSec ?? -1 },
                ),
                cell(
                  r.topPlayers
                    .slice(0, 3)
                    .map((tp) => tp.playerId)
                    .join(', ') || '—',
                  {
                    rawHtml:
                      r.topPlayers
                        .slice(0, 3)
                        .map(
                          (tp) =>
                            ppmPlayerLink(tp.playerId) +
                            ' <span class="muted">(' +
                            tp.legs +
                            'L)</span>',
                        )
                        .join(', ') || '<span class="muted">—</span>',
                  },
                ),
              ],
            }));

          const topCanonicalRows: TableRow[] = [...profilingReport.playerProfiles]
            .sort(
              (a, b) =>
                b.domainCount - a.domainCount ||
                Math.abs(b.playerNetUsd) - Math.abs(a.playerNetUsd) ||
                b.openRiskUsd - a.openRiskUsd ||
                b.legs - a.legs,
            )
            .slice(0, 100)
            .map((p) => {
              const tierTag =
                p.domainCount > 1
                  ? 'multi'
                  : p.customerPatternsClvBps !== null || p.harvestClvBps !== null
                    ? 'clv'
                    : (p.gsLatency.p90AcceptSec ?? 0) >= 12 || p.gsLatency.overrun20sCount > 0
                      ? 'latency'
                      : 'single';
              const clvVal = p.customerPatternsClvBps ?? p.harvestClvBps;
              return {
                attrs: { 'data-prof-tag': tierTag },
                cells: [
                  cell(p.canonicalKey, {
                    rawHtml:
                      '<b>' +
                      ppmPlayerLink(p.playerId) +
                      '</b>' +
                      (p.playerIds.length > 1
                        ? ' <span class="pill" title="' +
                          htmlEscape(p.playerIds.join(', ')) +
                          '">' +
                          p.playerIds.length +
                          ' handles</span>'
                        : ''),
                  }),
                  cell(p.agents.join(', ') || '—'),
                  cell(p.domains.join(' + '), {
                    sortValue: p.domainCount,
                    rawHtml: p.domains
                      .map((dm) => '<span class="pill">' + htmlEscape(dm) + '</span>')
                      .join(' '),
                  }),
                  cell(p.legs, {
                    numeric: true,
                    rawHtml:
                      p.legs +
                      ' <span class="muted">(' +
                      p.gsLegs +
                      '/' +
                      p.ppmLegs +
                      '/' +
                      p.f402Legs +
                      ')</span>',
                  }),
                  profitCell(p.playerNetUsd),
                  cell(p.openRiskUsd > 0 ? money(p.openRiskUsd) : '—', {
                    numeric: true,
                    sortValue: p.openRiskUsd,
                  }),
                  cell([p.topSport, p.topPeriod, p.topMarket].filter(Boolean).join(' · ') || '—'),
                  cell(fmtOptBps(p.gsPrice.slippageAvgBps), {
                    numeric: true,
                    sortValue: p.gsPrice.slippageAvgBps ?? -1e9,
                  }),
                  cell(fmtOptBps(p.ppmPrice.evEdgeBps), {
                    numeric: true,
                    sortValue: p.ppmPrice.evEdgeBps ?? -1e9,
                  }),
                  cell(fmtOptBps(clvVal), {
                    numeric: true,
                    sortValue: clvVal ?? -1e9,
                    className:
                      clvVal !== null && clvVal > 0
                        ? 'pos'
                        : clvVal !== null && clvVal < 0
                          ? 'neg'
                          : 'muted',
                  }),
                  cell(
                    p.gsLatency.p90AcceptSec !== null
                      ? fmtOptSec(p.gsLatency.medianAcceptSec) +
                          ' / ' +
                          fmtOptSec(p.gsLatency.p90AcceptSec)
                      : '—',
                    { numeric: true, sortValue: p.gsLatency.p90AcceptSec ?? -1 },
                  ),
                ],
              };
            });

          return [
            '<section id="profiling"><h2>Cross-domain canonical profiling, period/market slices &amp; latency/value separation</h2>',
            '<p class="section-desc">Unified 19-dimension leg taxonomy across <b>gsLive</b> (pro-rata ticket stake reconciliation), <b>gsBuilder / PPM</b> (leg-level model EV &amp; correlation edge), and <b>Fantasy402</b> (open-only liability) with canonical handle-stem consolidation (merging <code>_0</code>/<code>_1</code>/<code>_2</code> sibling accounts).</p>',
            '<div class="cards">' +
              '<div class="card card-pos"><span class="card-label">Unified Profile Legs</span><b>' +
              ps.legs.toLocaleString('en-US') +
              '</b><span class="card-sub">gsLive ' +
              ps.gsLegs.toLocaleString('en-US') +
              ' · PPM ' +
              ps.ppmLegs.toLocaleString('en-US') +
              ' · F402 open ' +
              ps.f402Legs.toLocaleString('en-US') +
              '</span></div>' +
              '<div class="card card-watch"><span class="card-label">Canonical Players (Multi-Domain)</span><b>' +
              ps.canonicalPlayers.toLocaleString('en-US') +
              ' (' +
              ps.multiDomainPlayers.toLocaleString('en-US') +
              ')</b><span class="card-sub">' +
              ps.exactPlayers.toLocaleString('en-US') +
              ' exact handles consolidated</span></div>' +
              '<div class="card card-warn"><span class="card-label">gsLive Accept Latency (p50 / p90)</span><b>' +
              fmtOptSec(ps.latency.gsLive.medianAcceptSec) +
              ' / ' +
              fmtOptSec(ps.latency.gsLive.p90AcceptSec) +
              '</b><span class="card-sub">' +
              ps.latency.gsLive.overrun20sCount +
              ' stalls &gt;20s · ' +
              ps.latency.gsLive.delayBypassCount +
              ' &lt;delay bypasses</span></div>' +
              '<div class="card card-accent"><span class="card-label">Value &amp; CLV Separation</span><b>' +
              fmtOptBps(ps.price.gsBuilder.evEdgeBps) +
              ' PPM EV</b><span class="card-sub">gsLive slip ' +
              fmtOptBps(ps.price.gsLive.slippageAvgBps) +
              ' · R2 Cust CLV ' +
              ps.clvCoverage.profilesWithCustomerClv +
              ' stems</span></div>' +
              '</div>',
            '<div class="callout"><b>Analytical Integrity &amp; Metric Separation:</b> ' +
              '(1) <b>gsLive Price Slippage</b> (<code>opening/requested → accepted</code> decimal odds in bps) measures live acceptance movement and is <i>never</i> conflated with true closing-line CLV; ' +
              '(2) <b>gsBuilder / PPM EV</b> reflects bookmaker model expected-value edge and parlay correlation edge; ' +
              '(3) <b>Measured Customer CLV</b> comes strictly from R2 <code>customer-patterns</code> / <code>customer-profiles</code> (unmeasured <code>0</code> placeholders are treated as <code>null</code>); ' +
              '(4) <b>Fantasy402</b> live-ticker wagers remain <code>open_alloc</code> pending exposure and never fabricate settled win/loss counts.</div>',
            (() => {
              const spNet = profilingReport.sliceRows
                .filter((r) => r.dimension === 'sport_period' && r.settledLegs >= 10)
                .sort((a, b) => Math.abs(b.playerNetUsd) - Math.abs(a.playerNetUsd))
                .slice(0, 8)
                .map((r) => ({
                  label: r.label || r.sliceKey,
                  value: r.playerNetUsd,
                  display: moneySigned(r.playerNetUsd) + ' · ' + r.legs + 'L',
                  tone: r.playerNetUsd >= 0 ? 'pos' : 'neg',
                }));
              const mpNet = profilingReport.sliceRows
                .filter((r) => r.dimension === 'market_period' && r.settledLegs >= 10)
                .sort((a, b) => Math.abs(b.playerNetUsd) - Math.abs(a.playerNetUsd))
                .slice(0, 8)
                .map((r) => ({
                  label: r.label || r.sliceKey,
                  value: r.playerNetUsd,
                  display: moneySigned(r.playerNetUsd) + ' · ' + r.legs + 'L',
                  tone: r.playerNetUsd >= 0 ? 'pos' : 'neg',
                }));
              const spLat = profilingReport.sliceRows
                .filter(
                  (r) =>
                    r.dimension === 'sport_period' &&
                    r.latencyLegs >= 20 &&
                    r.p90AcceptSec !== null,
                )
                .sort((a, b) => (b.p90AcceptSec ?? 0) - (a.p90AcceptSec ?? 0))
                .slice(0, 8)
                .map((r) => ({
                  label: r.label || r.sliceKey,
                  value: r.p90AcceptSec ?? 0,
                  display:
                    fmtOptSec(r.p90AcceptSec) + ' p90 (' + fmtOptSec(r.medianAcceptSec) + ' p50)',
                  tone: (r.p90AcceptSec ?? 0) >= 12 ? 'warn' : 'accent',
                }));
              const spSlip = profilingReport.sliceRows
                .filter(
                  (r) =>
                    r.dimension === 'sport_period' &&
                    r.slippageLegs >= 20 &&
                    r.slippageAvgBps !== null,
                )
                .sort((a, b) => Math.abs(b.slippageAvgBps ?? 0) - Math.abs(a.slippageAvgBps ?? 0))
                .slice(0, 8)
                .map((r) => ({
                  label: r.label || r.sliceKey,
                  value: r.slippageAvgBps ?? 0,
                  display: fmtOptBps(r.slippageAvgBps) + ' (' + r.slippageLegs + 'L)',
                  tone: (r.slippageAvgBps ?? 0) >= 0 ? 'watch' : 'accent',
                }));
              return (
                '<div class="grid-2" style="margin-bottom:14px">' +
                renderHorizontalBarChart(
                  'Top Sport × Period by Bettor Net P&L',
                  spNet,
                  'No settled Sport × Period slices.',
                ) +
                renderHorizontalBarChart(
                  'Top Market × Period by Bettor Net P&L',
                  mpNet,
                  'No settled Market × Period slices.',
                ) +
                '</div>' +
                '<div class="grid-2" style="margin-bottom:14px">' +
                renderHorizontalBarChart(
                  'gsLive Accept Latency p90 by Sport × Period',
                  spLat,
                  'No latency slices.',
                ) +
                renderHorizontalBarChart(
                  'gsLive Opening→Accept Slippage by Sport × Period',
                  spSlip,
                  'No slippage slices.',
                ) +
                '</div>'
              );
            })(),
            '<h3>Period, market, profile &amp; latency slices</h3>',
            '<div class="toolbar">' +
              '<input type="search" class="search-input" data-search-for="tbl-profiling-slices" placeholder="Search 1Q, 1H, FULL_GAME, NBA, SPREAD, TOTAL, player…">' +
              '<div class="filter-group" data-filter-for="tbl-profiling-slices" data-filter-attr="data-slice-dim">' +
              '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
              '<button type="button" class="filter-btn" data-filter-val="sport_period">Sport × Period</button>' +
              '<button type="button" class="filter-btn" data-filter-val="market_period">Market × Period</button>' +
              '<button type="button" class="filter-btn" data-filter-val="period">Period</button>' +
              '<button type="button" class="filter-btn" data-filter-val="subsport_market_period">Sub × Mkt × Per</button>' +
              '<button type="button" class="filter-btn" data-filter-val="profile">Profile</button>' +
              '</div>' +
              '<button type="button" class="export-btn" data-export-for="tbl-profiling-slices" data-export-name="slice_breakdowns_filtered.csv">Export visible CSV</button>' +
              '<span class="row-count muted" data-count-for="tbl-profiling-slices">Showing ' +
              topSliceRows.length +
              ' of ' +
              topSliceRows.length +
              '</span></div>',
            renderTable(
              'tbl-profiling-slices',
              [
                { label: 'Dimension' },
                { label: 'Slice' },
                { label: 'Legs', numeric: true },
                { label: 'Players', numeric: true },
                { label: 'Win %', numeric: true },
                { label: 'Settled Risk', numeric: true },
                { label: 'Open Risk', numeric: true },
                { label: 'Player Net', numeric: true },
                { label: 'gsLive Slip', numeric: true },
                { label: 'PPM EV', numeric: true },
                { label: 'Cust CLV', numeric: true },
                { label: 'Accept p50/p90', numeric: true },
                { label: 'Top Players' },
              ],
              topSliceRows,
              { emptyText: 'No slice breakdowns generated.' },
            ),
            '<h3 style="margin-top:20px">Canonical sibling-consolidated player profiles</h3>',
            '<div class="toolbar">' +
              '<input type="search" class="search-input" data-search-for="tbl-profiling-players" placeholder="Search canonical stem, handle, agent, sport, period…">' +
              '<div class="filter-group" data-filter-for="tbl-profiling-players" data-filter-attr="data-prof-tag">' +
              '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
              '<button type="button" class="filter-btn" data-filter-val="multi">Multi-Domain</button>' +
              '<button type="button" class="filter-btn" data-filter-val="clv">Measured CLV</button>' +
              '<button type="button" class="filter-btn" data-filter-val="latency">Latency Outliers</button>' +
              '</div>' +
              '<button type="button" class="export-btn" data-export-for="tbl-profiling-players" data-export-name="player_profiles_filtered.csv">Export visible CSV</button>' +
              '<span class="row-count muted" data-count-for="tbl-profiling-players">Showing ' +
              topCanonicalRows.length +
              ' of ' +
              topCanonicalRows.length +
              '</span></div>',
            renderTable(
              'tbl-profiling-players',
              [
                { label: 'Canonical Stem' },
                { label: 'Agent(s)' },
                { label: 'Domains' },
                { label: 'Legs (gs/ppm/f402)', numeric: true },
                { label: 'Settled Net', numeric: true },
                { label: 'Open Risk', numeric: true },
                { label: 'Top Sport · Period · Market' },
                { label: 'gsLive Slip', numeric: true },
                { label: 'PPM EV', numeric: true },
                { label: 'R2 Cust CLV', numeric: true },
                { label: 'Accept p50/p90', numeric: true },
              ],
              topCanonicalRows,
              { emptyText: 'No canonical player profiles generated.' },
            ),
            '</section>',
          ];
        })()
      : []),

    '<section id="candidates"><h2>Winning-player candidates</h2>',
    '<p class="section-desc"><b>Cross-brand coverage:</b> every domain adapter is included and rendered with the shared <code>AUDIT_DOMAIN_BRANDING</code> brand map. gsLive and gsBuilder use settled ticket/leg statistical screens; Fantasy402 adds open-ticker routing/integrity flags only (no fabricated settled W/L).</p>',
    brandCardsHtml,
    '<h3 style="margin-top:18px">Cross-brand candidate screen</h3>',
    '<p class="section-desc">Unified candidates by channel / brand / domain. Sort by any column or filter by severity. The gsLive table below retains the full statistical detail.</p>',
    tableToolbar('tbl-brand-candidates', {
      placeholder: 'Search brand, channel, player, flag…',
      filters: ['All', 'High', 'Medium', 'Low', 'Watch'],
      filterAttr: 'data-severity',
      total: brandCandidateRows.length,
    }),
    renderTable(
      'tbl-brand-candidates',
      [
        { label: 'Brand' },
        { label: 'Channel' },
        { label: 'Player' },
        { label: 'Agent' },
        { label: 'Severity' },
        { label: 'Score', numeric: true },
        { label: 'Activity', numeric: true },
        { label: 'Exposure / P&L', numeric: true },
        { label: 'Flags' },
      ],
      brandCandidateRows,
      { emptyText: 'No cross-brand candidates generated.' },
    ),
    '<h3 style="margin-top:18px">gsLive statistical candidate detail</h3>',
    '<p class="section-desc">Profitable gsLive players exceeding conservative break-even Z-score / CUSUM thresholds with Benjamini–Hochberg FDR control. Click any column header to sort or player ID to open their dossier.</p>',
    tableToolbar('tbl-candidates', {
      placeholder: 'Search player, flag…',
      filters: ['All', 'High', 'Medium', 'Low'],
      filterAttr: 'data-severity',
      total: playerRows.length,
    }),
    renderTable(
      'tbl-candidates',
      [
        { label: 'Player' },
        { label: 'Tickets', numeric: true },
        { label: 'Wins', numeric: true },
        { label: 'Exp. wins', numeric: true },
        { label: 'Win Z', numeric: true },
        { label: 'Profit Z', numeric: true },
        { label: 'CUSUM', numeric: true },
        { label: 'Win Q', numeric: true },
        { label: 'Profit', numeric: true },
        { label: 'ROI', numeric: true },
        { label: 'Severity' },
        { label: 'Flags' },
      ],
      playerRows,
      { emptyText: 'No player candidates passed the current thresholds.' },
    ),
    '</section>',

    '<section id="forensics"><h2>Forensic outliers</h2>',
    renderForensicComparisonChart(playerForensics, dossierSet),
    '<div style="height:14px"></div>',
    tableToolbar('tbl-forensics', {
      placeholder: 'Search player…',
      filters: ['All', 'High', 'Medium', 'Low', 'Watch'],
      filterAttr: 'data-severity',
      total: forensicRows.length,
    }),
    renderTable(
      'tbl-forensics',
      [
        { label: 'Player' },
        { label: 'Severity' },
        { label: 'Tickets', numeric: true },
        { label: 'Profit', numeric: true },
        { label: 'Ex-top win', numeric: true },
        { label: 'Max win', numeric: true },
        { label: 'Top-win share', numeric: true },
        { label: 'Live share', numeric: true },
        { label: 'Parlay share', numeric: true },
        { label: 'Stake HHI', numeric: true },
        { label: 'Max streak', numeric: true },
        { label: 'Group peers', numeric: true },
        { label: 'Bot' },
      ],
      forensicRows,
      { emptyText: 'No forensic rows.' },
    ),
    '</section>',

    '<section id="linkage"><h2>Account linkage, syndicate rings &amp; shadow peers</h2>',
    '<p class="section-desc">Multi-signal graph combining <b>dedicated residential/office IPs</b> (≤5 accounts, excluding iCloud Private Relay &amp; carrier CGNAT ranges), <b>bookmaker agent + handle-stem families</b>, <b>shared user groups</b>, and <b>synchronized co-betting</b> (exact event/market/line within ≤180s) — surfacing unflagged limit-splitting shadow accounts alongside flagged winners.</p>',
    linkageSummary
      ? '<div class="cards">' +
        '<div class="card card-warn"><span class="card-label">Detected rings</span><b>' +
        linkageSummary.clusters +
        '</b><span class="card-sub">' +
        linkageSummary.highConfidenceEdges +
        ' high-conf of ' +
        linkageSummary.edges +
        ' edges</span></div>' +
        '<div class="card card-neg"><span class="card-label">Dedicated IP links</span><b>' +
        linkageSummary.dedicatedIpEdges +
        '</b><span class="card-sub">' +
        linkageSummary.relayIpEdges +
        ' relay/CGNAT overlaps isolated</span></div>' +
        '<div class="card card-pos"><span class="card-label">Shadow / beard peers</span><b>' +
        linkageSummary.profitableShadowPeers +
        ' / ' +
        linkageSummary.shadowPeers +
        '</b><span class="card-sub">Profitable shadow P&amp;L ' +
        htmlEscape(moneySigned(linkageSummary.shadowCombinedProfit)) +
        '</span></div>' +
        '<div class="card card-accent"><span class="card-label">Sync co-bet pairs</span><b>' +
        linkageSummary.syncCoBetEdges +
        '</b><span class="card-sub">Same event+market+line ≤180s</span></div>' +
        '<div class="card"><span class="card-label">Platform bot flags</span><b>' +
        linkageSummary.suspectedBotAccounts +
        '</b><span class="card-sub">isSuspectedBot=true accounts</span></div>' +
        '</div>'
      : '',
    linkageClusters.length
      ? renderLinkageNetworkSvg(linkageClusters, linkageEdges, playerById, shadowById, dossierSet) +
        renderClusterCards(linkageClusters, playerById, shadowById, dossierSet)
      : renderRingCards(accountLinkage, playerById, dossierSet),

    linkageEdgeRows.length
      ? '<h3 style="margin-top:22px">Pairwise linkage evidence (' +
        linkageEdgeRows.length +
        ' edges)</h3>' +
        '<div class="toolbar">' +
        '<input type="search" class="search-input" data-search-for="tbl-linkage-edges" placeholder="Search player, agent, IP, group, signal…">' +
        '<div class="filter-group" data-filter-for="tbl-linkage-edges" data-filter-attr="data-tier">' +
        '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
        '<button type="button" class="filter-btn" data-filter-val="high">High</button>' +
        '<button type="button" class="filter-btn" data-filter-val="medium">Medium</button>' +
        '<button type="button" class="filter-btn" data-filter-val="low">Low</button>' +
        '</div>' +
        '<button type="button" class="export-btn" data-export-for="tbl-linkage-edges" data-export-name="linkage_edges_filtered.csv">Export visible CSV</button>' +
        '<span class="row-count muted" data-count-for="tbl-linkage-edges">Showing ' +
        linkageEdgeRows.length +
        ' of ' +
        linkageEdgeRows.length +
        '</span></div>' +
        renderTable(
          'tbl-linkage-edges',
          [
            { label: 'Account A' },
            { label: 'Agent A' },
            { label: 'Account B' },
            { label: 'Agent B' },
            { label: 'Confidence', numeric: true },
            { label: 'Mechanism' },
            { label: 'Combined P&L', numeric: true },
            { label: 'Shared IP(s)' },
            { label: 'Group(s)' },
            { label: 'Sync co-bets', numeric: true },
            { label: 'Evidence signals' },
          ],
          linkageEdgeRows,
        )
      : '',

    shadowPeerRows.length
      ? '<h3 style="margin-top:22px">Unflagged shadow / limit-splitting peers &amp; suspected bots (' +
        shadowPeerRows.length +
        ')</h3>' +
        '<div class="toolbar">' +
        '<input type="search" class="search-input" data-search-for="tbl-shadow-peers" placeholder="Search shadow account, agent, linked winner, IP…">' +
        '<div class="filter-group" data-filter-for="tbl-shadow-peers" data-filter-attr="data-role">' +
        '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
        '<button type="button" class="filter-btn" data-filter-val="profitable_shadow">Profitable shadow</button>' +
        '<button type="button" class="filter-btn" data-filter-val="bridge_peer">Bridge peer</button>' +
        '<button type="button" class="filter-btn" data-filter-val="suspected_bot">Suspected bot</button>' +
        '</div>' +
        '<button type="button" class="export-btn" data-export-for="tbl-shadow-peers" data-export-name="linkage_shadow_peers_filtered.csv">Export visible CSV</button>' +
        '<span class="row-count muted" data-count-for="tbl-shadow-peers">Showing ' +
        shadowPeerRows.length +
        ' of ' +
        shadowPeerRows.length +
        '</span></div>' +
        renderTable(
          'tbl-shadow-peers',
          [
            { label: 'Account' },
            { label: 'Agent' },
            { label: 'Classification' },
            { label: 'Linked alert(s)' },
            { label: 'Tickets', numeric: true },
            { label: 'Profit', numeric: true },
            { label: 'ROI', numeric: true },
            { label: 'Win Z', numeric: true },
            { label: 'Why unflagged standalone' },
            { label: 'Dedicated IP(s)' },
            { label: 'Sync co-bets', numeric: true },
            { label: 'Signals' },
          ],
          shadowPeerRows,
        )
      : '',

    '<h3 style="margin-top:22px">All dossier candidate linkage profiles (' +
      linkageRows.length +
      ')</h3>',
    tableToolbar('tbl-linkage', {
      placeholder: 'Search candidate, agent, group, peer…',
      filters: ['All', 'Linked', 'Unlinked'],
      filterAttr: 'data-linked',
      total: linkageRows.length,
    }),
    renderTable(
      'tbl-linkage',
      [
        { label: 'Player' },
        { label: 'Agent' },
        { label: 'Severity' },
        { label: 'Link score', numeric: true },
        { label: 'Dedicated IP peers' },
        { label: 'Relay/NAT peers', numeric: true },
        { label: 'User group (size)' },
        { label: 'Flagged group peers' },
        { label: 'Sync co-bet peers' },
        { label: 'Bot' },
        { label: 'Flags' },
      ],
      linkageRows,
      { emptyText: 'No flagged linkage relationships.' },
    ),
    '</section>',

    '<section id="agents"><h2>Agent rollup</h2>',
    renderTable(
      'tbl-agents',
      [
        { label: 'Agent' },
        { label: 'Players', numeric: true },
        { label: 'Tickets', numeric: true },
        { label: 'Flagged', numeric: true },
        { label: 'Top flagged' },
        { label: 'Profit', numeric: true },
        { label: 'ROI', numeric: true },
        { label: 'Win Z', numeric: true },
        { label: 'Profit Z', numeric: true },
      ],
      agentRows,
      { emptyText: 'No agents have flagged players in this run.' },
    ),
    '</section>',

    '<section id="reconciliation"><h2>Report reconciliation &amp; root-cause diagnostics</h2>',
    reconSummary
      ? '<p class="section-desc">Ticket rollup vs. users-report snapshot: <b>' +
        reconSummary.mismatches +
        '</b> mismatching players of <b>' +
        reconSummary.players +
        '</b> (' +
        reconMatchPct +
        '% match). Profit diff: <b>' +
        htmlEscape(moneySigned(reconSummary.profitDiff)) +
        '</b> · Leg diff: <b>' +
        htmlEscape(reconSummary.legCountDiff) +
        '</b>.</p>'
      : '<p class="section-desc">No report reconciliation was run. Pass <code>--report-from</code>/<code>--report-to</code> or use a collector bundle.</p>',
    diagnosticCauseItems.length
      ? '<div class="grid-2">' +
        renderHorizontalBarChart('Mismatch Root Causes', diagnosticCauseItems) +
        renderHorizontalBarChart(
          'Deterministic Issues by Code',
          issueItems,
          'No deterministic issues found.',
        ) +
        '</div>'
      : '',
    reconciliationDiagnostics.length
      ? tableToolbar('tbl-diagnostics', {
          placeholder: 'Search player, agent, basis, cause…',
          total: diagnosticRows.length,
        }) +
        renderTable(
          'tbl-diagnostics',
          [
            { label: 'Player' },
            { label: 'Agent' },
            { label: 'Report legs', numeric: true },
            { label: 'Event legs', numeric: true },
            { label: 'Calc legs', numeric: true },
            { label: 'Log legs', numeric: true },
            { label: 'Result legs', numeric: true },
            { label: 'Profit diff', numeric: true },
            { label: 'Best basis' },
            { label: 'Cause hint' },
          ],
          diagnosticRows,
        )
      : '',
    reconciliationMismatchRows.length
      ? '<h3 style="margin-top:20px">Raw vs. report mismatch detail</h3>' +
        tableToolbar('tbl-recon-detail', {
          placeholder: 'Search player, agent, changed fields…',
          total: reconciliationMismatchRows.length,
        }) +
        renderTable(
          'tbl-recon-detail',
          [
            { label: 'Player' },
            { label: 'Agent' },
            { label: 'Raw profit', numeric: true },
            { label: 'Report profit', numeric: true },
            { label: 'Profit diff', numeric: true },
            { label: 'Raw legs', numeric: true },
            { label: 'Report legs', numeric: true },
            { label: 'Leg diff', numeric: true },
            { label: 'Changed fields' },
          ],
          reconciliationMismatchRows,
        )
      : '',
    '</section>',

    '<section id="replay"><h2>Chronological replay</h2>',
    '<p class="muted">' +
      (replaySummary
        ? 'Cutoffs ' +
          replaySummary.cutoffs +
          ' · alert instances ' +
          replaySummary.alertInstances +
          ' · observable ' +
          replaySummary.observableAlertInstances +
          ' · unique players ' +
          replaySummary.uniquePlayers +
          ' · average lift ' +
          htmlEscape(percent(replaySummary.averageLift)) +
          ' · average precision ' +
          htmlEscape(percent(replaySummary.averagePrecisionPositive)) +
          '.'
        : 'No replay cutoffs available for this time range.') +
      '</p>',
    renderTable(
      'tbl-replay',
      [
        { label: 'Cutoff' },
        { label: 'Lookback tickets', numeric: true },
        { label: 'Players', numeric: true },
        { label: 'Alerts', numeric: true },
        { label: 'Observable', numeric: true },
        { label: 'Future tickets', numeric: true },
        { label: 'Future profit', numeric: true },
        { label: 'Future ROI', numeric: true },
        { label: 'Baseline ROI', numeric: true },
        { label: 'Lift', numeric: true },
        { label: 'Precision +', numeric: true },
      ],
      replayRows,
      { emptyText: 'No replay cutoffs available for this time range.' },
    ),
    '</section>',

    '<section id="patterns"><h2>Behavioral &amp; linkage pattern intelligence</h2>',
    '<p class="section-desc">Integrates settled-ticket execution traits (<b>live-only</b>, <b>win streaks</b>, <b>flat staking</b>, <b>positive line movement</b>, <b>same-event stacking</b>, <b>sport/league/market concentration</b>) with our multi-signal <b>syndicate ring &amp; dedicated-IP linkage</b> graph. Separates <b>Alert Enrichment Lift</b> and <b>Flagged+Ring Cohort P&amp;L</b> from general recreational population hold.</p>',
    '<div class="cards">',
    '<div class="card card-accent"><span class="card-label">Patterns detected</span><b>' +
      patternCatalog.length +
      '</b><span class="card-sub">' +
      patternedPlayers +
      ' of ' +
      totalPatternPlayers +
      ' players match ≥1</span></div>',
    '<div class="card card-warn"><span class="card-label">Highest alert-lift signal</span><b style="font-size:17px">' +
      htmlEscape(topLiftPattern?.pattern ?? 'none') +
      '</b><span class="card-sub">' +
      (topLiftPattern
        ? num(topLiftPattern.alertLift, 1) +
          '× lift · ' +
          topLiftPattern.flaggedCount +
          ' flagged / ' +
          topLiftPattern.playerCount +
          ' total'
        : 'No multi-alert pattern') +
      '</span></div>',
    '<div class="card card-neg"><span class="card-label">Ring × pattern members</span><b>' +
      ringPatternMembers.length +
      '</b><span class="card-sub">Combined ring P&amp;L ' +
      htmlEscape(moneySigned(ringPatternProfit)) +
      '</span></div>',
    '<div class="card card-pos"><span class="card-label">Top sharp archetype</span><b style="font-size:16px">' +
      htmlEscape(topSharpArchetype?.archetype ?? 'none') +
      '</b><span class="card-sub">' +
      (topSharpArchetype
        ? topSharpArchetype.flaggedCount +
          ' flagged + ' +
          topSharpArchetype.shadowRingCount +
          ' shadow · ' +
          htmlEscape(moneySigned(topSharpArchetype.flaggedProfit))
        : 'No sharp archetype') +
      '</span></div>',
    '<div class="card"><span class="card-label">Best broad ROI (20+ players)</span><b style="font-size:17px">' +
      htmlEscape(bestBroadRoiPattern?.pattern ?? 'none') +
      '</b><span class="card-sub">' +
      (bestBroadRoiPattern
        ? (bestBroadRoiPattern.avgRoi > 0 ? '+' : '') +
          percent(bestBroadRoiPattern.avgRoi) +
          ' avg ROI · ' +
          bestBroadRoiPattern.playerCount +
          ' players'
        : 'No pattern with 20+ players') +
      '</span></div>',
    '</div>',
    '<div class="grid-2">' + patternLiftChart + archetypeProfitChart + '</div>',
    renderPatternFingerprintMatrix(playerPatterns, dossierSet),

    '<h3 style="margin-top:20px">Pattern catalog with alert-lift &amp; cohort P&amp;L (' +
      patternRows.length +
      ')</h3>',
    tableToolbar('tbl-patterns', {
      placeholder: 'Search pattern or category…',
      filters: [
        'All',
        'Linkage_Ring',
        'Sharp_Execution',
        'Concentration',
        'Velocity_Sizing',
        'Price_Variance',
      ],
      filterAttr: 'data-cat',
      total: patternRows.length,
      filterCounts: patternCategoryCounts,
      exportName: 'pattern-catalog-enriched.csv',
    }),
    renderTable(
      'tbl-patterns',
      [
        { label: 'Pattern' },
        { label: 'Domain' },
        { label: 'Players', numeric: true },
        { label: 'Pop. share', numeric: true },
        { label: 'Flagged', numeric: true },
        { label: 'Shadow ring', numeric: true },
        { label: 'Alert lift', numeric: true },
        { label: 'Flag rate', numeric: true },
        { label: 'Profitable %', numeric: true },
        { label: 'Flagged+Ring P&L', numeric: true },
        { label: 'Population P&L', numeric: true },
        { label: 'Pop. Avg ROI', numeric: true },
      ],
      patternRows,
      { emptyText: 'No patterns detected.' },
    ),

    archetypeRows.length
      ? '<h3 style="margin-top:22px">Behavioral &amp; syndicate archetypes (' +
        archetypeRows.length +
        ')</h3>' +
        renderTable(
          'tbl-pattern-archetypes',
          [
            { label: 'Archetype' },
            { label: 'Profile definition' },
            { label: 'Players', numeric: true },
            { label: 'Flagged', numeric: true },
            { label: 'Shadow ring', numeric: true },
            { label: 'Alert lift', numeric: true },
            { label: 'Flagged+Ring P&L', numeric: true },
            { label: 'Population P&L', numeric: true },
            { label: 'Pop. Avg ROI', numeric: true },
            { label: 'Key accounts' },
          ],
          archetypeRows,
        )
      : '',

    cooccurrenceRows.length
      ? '<h3 style="margin-top:22px">High-lift co-occurring pattern pairs (' +
        cooccurrenceRows.length +
        ')</h3>' +
        tableToolbar('tbl-pattern-pairs', {
          placeholder: 'Search pattern pair or account…',
          total: cooccurrenceRows.length,
          exportName: 'pattern-cooccurrence.csv',
        }) +
        renderTable(
          'tbl-pattern-pairs',
          [
            { label: 'Pattern combination' },
            { label: 'Co-players', numeric: true },
            { label: 'Flagged', numeric: true },
            { label: 'Ring members', numeric: true },
            { label: 'Alert lift', numeric: true },
            { label: 'Sharp/Ring %', numeric: true },
            { label: 'Flagged+Ring P&L', numeric: true },
            { label: 'Example accounts' },
          ],
          cooccurrenceRows,
        )
      : '',

    smallSamplePatterns.length
      ? '<p class="muted" style="margin-top:8px;font-size:12px">Small-sample patterns (&lt;20 players): ' +
        smallSamplePatterns.map((pattern) => '<code>' + htmlEscape(pattern) + '</code>').join(' ') +
        '. Treat population averages on small cohorts with care and cross-check the predictive holdout backtest below.</p>'
      : '',
    '</section>',

    microstructureReport
      ? (() => {
          const ms = microstructureReport.summary;
          const focusMicro = microstructureReport.players
            .filter(
              (p) =>
                p.severity !== 'none' ||
                p.ringClusterId !== '' ||
                p.sharpExecutionScore >= 55 ||
                p.collarStatus !== 'standard',
            )
            .slice(0, 60);
          const collarBadge = (st: string): string => {
            if (st === 'already_cut') {
              return (
                '<span class="badge badge-watch">' + htmlEscape(st.replaceAll('_', ' ')) + '</span>'
              );
            }
            const state =
              st === 'uncollared_sharp'
                ? 'danger'
                : st === 'collar_evasion_ring'
                  ? 'warn'
                  : st === 'collared_maxing'
                    ? 'info'
                    : 'muted';
            return (
              '<span class="badge state-pill" data-state="' +
              state +
              '">' +
              htmlEscape(st.replaceAll('_', ' ')) +
              '</span>'
            );
          };

          const collarGroupRows: TableRow[] = microstructureReport.collarGroups.map((g) => ({
            cells: [
              cell(g.groupId, {
                rawHtml: '<span class="pill pill-warn">' + htmlEscape(g.groupId) + '</span>',
              }),
              cell(g.platform, { rawHtml: '<code>' + htmlEscape(g.platform) + '</code>' }),
              cell(g.mechanism),
              cell(g.agentSummary),
              cell(g.accountCount + ' (' + g.flaggedCount + ' alert)', {
                numeric: true,
                sortValue: g.accountCount,
              }),
              cell(g.perAccountAvgLimit > 0 ? money(g.perAccountAvgLimit) : '—', {
                numeric: true,
                sortValue: g.perAccountAvgLimit,
              }),
              cell(g.syntheticEffectiveLimit > 0 ? money(g.syntheticEffectiveLimit) : '—', {
                numeric: true,
                sortValue: g.syntheticEffectiveLimit,
                className: g.syntheticEffectiveLimit >= 300 ? 'amber' : undefined,
              }),
              pctCell(g.avgMaxLimitShare, false),
              profitCell(g.gsliveProfit),
              cell(
                g.ppmProfit !== 0 || g.ppmEvSum !== 0
                  ? moneySigned(g.ppmProfit) + ' (EV ' + moneySigned(g.ppmEvSum) + ')'
                  : '—',
                { numeric: true, sortValue: g.ppmProfit },
              ),
              profitCell(g.combinedProfit),
              cell(g.targetFocus),
              cell(g.members, {
                rawHtml: g.members
                  .split(';')
                  .filter(Boolean)
                  .map((id) => ppmPlayerLink(id))
                  .join(', '),
              }),
            ],
          }));

          const microRows: TableRow[] = focusMicro.map((r) => ({
            attrs: { 'data-collar': r.collarStatus },
            cells: [
              cell(r.playerId, {
                rawHtml:
                  ppmPlayerLink(r.playerId) +
                  (r.ringClusterId
                    ? ' <span class="pill pill-warn">' + htmlEscape(r.ringClusterId) + '</span>'
                    : ''),
              }),
              cell(r.agent),
              cell(r.severity, { rawHtml: severityBadge(r.severity) }),
              cell(r.sharpExecutionScore + '%', {
                numeric: true,
                sortValue: r.sharpExecutionScore,
                rawHtml: miniBar(
                  r.sharpExecutionScore / 100,
                  r.sharpExecutionScore >= 70 ? 'warn' : 'accent',
                ),
              }),
              cell(r.collarStatus, { rawHtml: collarBadge(r.collarStatus) }),
              cell(
                money(r.avgOfferedLimit) +
                  (r.firstOfferedLimit !== r.lastOfferedLimit
                    ? ' (' + money(r.firstOfferedLimit) + '→' + money(r.lastOfferedLimit) + ')'
                    : ''),
                { numeric: true, sortValue: r.avgOfferedLimit },
              ),
              cell(percent(r.maxLimitShare), {
                numeric: true,
                sortValue: r.maxLimitShare,
                rawHtml: miniBar(r.maxLimitShare, r.maxLimitShare >= 0.5 ? 'warn' : 'accent'),
              }),
              pctCell(r.toWinSizingShare, false),
              pctCell(r.altLineShare, false),
              profitCell(r.gsliveProfit),
              cell(
                r.ppmLegs > 0
                  ? r.ppmLegs +
                      'L · ' +
                      moneySigned(r.ppmProfit) +
                      ' (EV ' +
                      moneySigned(r.ppmEvSum) +
                      ')'
                  : '—',
                { numeric: true, sortValue: r.ppmProfit },
              ),
              profitCell(r.combinedPlatformProfit),
              cell(r.recommendedAction, {
                rawHtml: '<code>' + htmlEscape(r.recommendedAction) + '</code>',
              }),
            ],
          }));

          const limitHammerChart = renderHorizontalBarChart(
            'Max-Limit Hit Rate (≥95% of Offered Collar) — Alerts & Ring Accounts',
            microstructureReport.players
              .filter(
                (p) => (p.severity !== 'none' || p.ringClusterId !== '') && p.maxLimitShare > 0,
              )
              .sort((a, b) => b.maxLimitShare - a.maxLimitShare || b.gsliveProfit - a.gsliveProfit)
              .slice(0, 12)
              .map((p) => ({
                label:
                  p.playerId +
                  (p.ringClusterId ? ' [' + p.ringClusterId + ']' : '') +
                  ' ($' +
                  round(p.avgOfferedLimit, 0) +
                  ' lim)',
                value: p.maxLimitShare * 100,
                display: percent(p.maxLimitShare) + ' · ' + moneySigned(p.gsliveProfit),
                tone: p.maxLimitShare >= 0.6 ? 'warn' : 'accent',
              })),
            'No limit-maxing candidates.',
          );

          const crossPlatformChart = renderHorizontalBarChart(
            'Unified Cross-Platform Exposure (gsLive + PPM Combined P&L)',
            [...microstructureReport.players]
              .filter((p) => p.severity !== 'none' || p.ringClusterId !== '' || p.ppmProfit > 300)
              .sort((a, b) => b.combinedPlatformProfit - a.combinedPlatformProfit)
              .slice(0, 12)
              .map((p) => ({
                label: p.playerId + (p.ppmLegs > 0 ? ' (gsLive+PPM)' : ' (gsLive)'),
                value: p.combinedPlatformProfit,
                display: moneySigned(p.combinedPlatformProfit),
                tone: p.combinedPlatformProfit >= 0 ? 'pos' : 'neg',
              })),
            'No cross-platform rows.',
          );

          return [
            '<section id="microstructure"><h2>Order execution microstructure, wager collars &amp; cross-platform fusion</h2>',
            '<p class="section-desc">Extracts per-leg bookmaker max-wager limits (<code>betDetails.lim</code>), derivative/alternate line flags (<code>betDetails.alt</code>), professional fractional-risk <b>to-win unit sizing</b>, and fuses <b>gsLive</b> in-play results with <b>PPM</b> pre-match/prop Expected Value (<code>EV</code>) to detect <b>multi-account collar circumvention</b> and uncollared sharp exposure.</p>',
            '<div class="cards">',
            '<div class="card card-neg"><span class="card-label">Uncollared sharps</span><b>' +
              ms.uncollaredSharps +
              '</b><span class="card-sub">Profitable sharp profile still at ≥$200 limit</span></div>',
            '<div class="card card-warn"><span class="card-label">Collar &amp; prop clusters</span><b>' +
              ms.collarEvasionRings +
              '</b><span class="card-sub">Multi-account collar splitting &amp; PPM prop sheets</span></div>',
            '<div class="card card-accent"><span class="card-label">Limit maxers (≥50%)</span><b>' +
              ms.limitMaxers +
              '</b><span class="card-sub">' +
              ms.alreadyCutAccounts +
              ' accounts show historical limit cuts</span></div>',
            '<div class="card"><span class="card-label">To-win unit sizers</span><b>' +
              ms.toWinSizers +
              '</b><span class="card-sub">' +
              ms.altLineSpecialists +
              ' alt-line specialists (≥35% alt)</span></div>',
            '<div class="card card-pos"><span class="card-label">Alert+Ring net exposure</span><b class="pos">' +
              htmlEscape(moneySigned(ms.topCombinedExposureProfit)) +
              '</b><span class="card-sub">' +
              ms.crossPlatformSharpOverlap +
              ' sharp accounts active on both gsLive &amp; PPM</span></div>',
            '</div>',
            '<div class="grid-2">' + limitHammerChart + crossPlatformChart + '</div>',
            collarGroupRows.length
              ? '<h3 style="margin-top:18px">Collar-circumvention rings &amp; cross-platform prop sheets (' +
                collarGroupRows.length +
                ')</h3>' +
                renderTable(
                  'tbl-collar-groups',
                  [
                    { label: 'Cluster' },
                    { label: 'Platform' },
                    { label: 'Mechanism' },
                    { label: 'Agent(s)' },
                    { label: 'Accounts', numeric: true },
                    { label: 'Per-acct collar', numeric: true },
                    { label: 'Synthetic limit', numeric: true },
                    { label: 'Max-lim %', numeric: true },
                    { label: 'gsLive P&L', numeric: true },
                    { label: 'PPM P&L (EV)', numeric: true },
                    { label: 'Combined P&L', numeric: true },
                    { label: 'Execution focus' },
                    { label: 'Members' },
                  ],
                  collarGroupRows,
                )
              : '',
            '<h3 style="margin-top:22px">Sharp execution microstructure &amp; trader collar leaderboard (' +
              microRows.length +
              ')</h3>',
            '<div class="toolbar">' +
              '<input type="search" class="search-input" data-search-for="tbl-microstructure" placeholder="Search player, agent, collar status, action…">' +
              '<div class="filter-group" data-filter-for="tbl-microstructure" data-filter-attr="data-collar">' +
              '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
              '<button type="button" class="filter-btn" data-filter-val="uncollared_sharp">Uncollared sharp</button>' +
              '<button type="button" class="filter-btn" data-filter-val="collar_evasion_ring">Collar evasion ring</button>' +
              '<button type="button" class="filter-btn" data-filter-val="collared_maxing">Collared maxing</button>' +
              '<button type="button" class="filter-btn" data-filter-val="already_cut">Already cut</button>' +
              '</div>' +
              '<button type="button" class="export-btn" data-export-for="tbl-microstructure" data-export-name="sharp-microstructure-leaderboard.csv">Export visible CSV</button>' +
              '<span class="row-count muted" data-count-for="tbl-microstructure">Showing ' +
              microRows.length +
              ' of ' +
              microRows.length +
              '</span></div>',
            renderTable(
              'tbl-microstructure',
              [
                { label: 'Player' },
                { label: 'Agent' },
                { label: 'Alert' },
                { label: 'Sharp score', numeric: true },
                { label: 'Collar status' },
                { label: 'Offered limit', numeric: true },
                { label: 'Max-lim %', numeric: true },
                { label: 'To-win %', numeric: true },
                { label: 'Alt-line %', numeric: true },
                { label: 'gsLive P&L', numeric: true },
                { label: 'PPM activity', numeric: true },
                { label: 'Combined P&L', numeric: true },
                { label: 'Recommended trader action' },
              ],
              microRows,
              { emptyText: 'No microstructure candidates.' },
            ),
            '</section>',
          ].join('\n');
        })()
      : '',

    betlogMetaReport
      ? ((): string => {
          const bSum = betlogMetaReport.summary;
          const throttleBadge = (status: ThrottleStatus): string => {
            if (status === 'unthrottled_sharp') {
              return '<span class="badge state-pill" data-state="danger" title="Flagged or ring winner still on default 5s live hold">unthrottled 5s sharp</span>';
            }
            if (status === 'bot_flagged') {
              return '<span class="badge state-pill" data-state="danger">isSuspectedBot</span>';
            }
            if (status === 'heavy_bot_delay') {
              return '<span class="badge state-pill" data-state="warn" title="Live delay ≥15s assigned on account/group">heavy delay (≥15s)</span>';
            }
            if (status === 'elevated_delay') {
              return '<span class="badge badge-watch" title="Live delay 7–14s">elevated (7–14s)</span>';
            }
            return '<span class="badge state-pill" data-state="muted">standard 5s</span>';
          };

          const focusBetlogPlayers = betlogMetaReport.players
            .filter(
              (p) =>
                p.severity !== 'none' ||
                p.ringClusterId !== '' ||
                p.profileSwitched ||
                p.delayIncreased ||
                p.maxDelaySec >= 10 ||
                p.primaryProfile.startsWith('PLAYER_') ||
                p.suppRejectedLegs >= 2 ||
                p.nonOmegaFeedLegs > 0 ||
                p.manualInterventionLegs > 0 ||
                p.systemPlayerStatus !== '',
            )
            .slice(0, 80);

          const betlogPlayerRows: TableRow[] = focusBetlogPlayers.map((r) => ({
            attrs: {
              'data-throttle': r.throttleStatus,
              'data-switched': r.profileSwitched ? 'switched' : 'static',
            },
            cells: [
              cell(r.playerId, {
                rawHtml:
                  ppmPlayerLink(r.playerId) +
                  (r.ringClusterId
                    ? ' <span class="pill pill-warn">' + htmlEscape(r.ringClusterId) + '</span>'
                    : '') +
                  (r.systemPlayerStatus
                    ? ' <span class="pill pill-warn" title="' +
                      (r.systemPlayerStatus.startsWith('local_bot:')
                        ? 'Local JZ automation-sign bot detector'
                        : 'Manager Tools systemPlayers designation') +
                      '">' +
                      htmlEscape(r.systemPlayerStatus) +
                      '</span>'
                    : ''),
              }),
              cell(r.agent),
              cell(r.severity, { rawHtml: severityBadge(r.severity) }),
              cell(r.primaryProfile, {
                rawHtml:
                  '<code>' +
                  htmlEscape(r.primaryProfile) +
                  '</code>' +
                  (r.profileSwitched
                    ? ' <span class="pill pill-warn" title="Switched mid-window: ' +
                      htmlEscape(r.allProfiles) +
                      '">SWITCHED (' +
                      r.profileCount +
                      ')</span>'
                    : r.primaryProfile.startsWith('PLAYER_')
                      ? ' <span class="pill">override</span>'
                      : ''),
              }),
              cell(r.throttleStatus, { rawHtml: throttleBadge(r.throttleStatus) }),
              cell(
                r.minDelaySec === r.maxDelaySec
                  ? r.maxDelaySec + 's'
                  : r.minDelaySec + 's → ' + r.maxDelaySec + 's',
                {
                  numeric: true,
                  sortValue: r.maxDelaySec,
                  className:
                    r.maxDelaySec >= 15 ? 'amber' : r.maxDelaySec >= 10 ? 'pos' : undefined,
                },
              ),
              cell(
                num(r.medianAcceptLatencySec, 2) + 's / ' + num(r.maxAcceptLatencySec, 1) + 's',
                {
                  numeric: true,
                  sortValue: r.maxAcceptLatencySec,
                },
              ),
              cell(
                r.suppTriggeredLegs > 0
                  ? r.suppTriggeredLegs +
                      ' (' +
                      percent(r.suppTriggerShare) +
                      (r.suppRejectedLegs > 0 ? ' · ' + r.suppRejectedLegs + ' rej' : '') +
                      ')'
                  : '—',
                {
                  numeric: true,
                  sortValue: r.suppTriggeredLegs,
                  className: r.suppRejectedLegs > 0 ? 'amber' : undefined,
                },
              ),
              pctCell(r.acceptAnyMovementShare, false),
              cell(
                [
                  r.correlatedSgpLegs > 0 ? 'SGP:' + r.correlatedSgpLegs : '',
                  r.marketSetLegs > 0 ? 'MS:' + r.marketSetLegs : '',
                  r.nonOmegaFeedLegs > 0 ? 'MAIN:' + r.nonOmegaFeedLegs : '',
                  r.manualInterventionLegs > 0 ? 'MAN:' + r.manualInterventionLegs : '',
                  r.regradeClawbackLegs > 0 ? 'REV:' + r.regradeClawbackLegs : '',
                  r.freeBetLegs > 0 ? 'FREE:' + r.freeBetLegs : '',
                ]
                  .filter(Boolean)
                  .join(' ') || '—',
                {
                  sortValue:
                    r.correlatedSgpLegs +
                    r.marketSetLegs +
                    r.nonOmegaFeedLegs * 5 +
                    r.manualInterventionLegs * 10 +
                    r.regradeClawbackLegs,
                },
              ),
              cell(r.tickets, { numeric: true }),
              profitCell(r.profit),
              pctCell(r.roi, true),
            ],
          }));

          const profileRows: TableRow[] = betlogMetaReport.profiles.slice(0, 45).map((p) => ({
            attrs: { 'data-pkind': p.profileKind },
            cells: [
              cell(p.profile, {
                rawHtml:
                  '<code>' +
                  htmlEscape(p.profile) +
                  '</code>' +
                  (p.profileKind === 'custom_player_override'
                    ? ' <span class="pill pill-warn">player override</span>'
                    : ''),
              }),
              cell(p.players, { numeric: true }),
              cell(p.flaggedPlayers, {
                numeric: true,
                className: p.flaggedPlayers > 0 ? 'neg' : 'muted',
              }),
              cell(p.ringPlayers, {
                numeric: true,
                className: p.ringPlayers > 0 ? 'amber' : 'muted',
              }),
              cell(p.tickets, { numeric: true }),
              cell(money(p.avgOfferedLimit) + ' / ' + money(p.maxOfferedLimit), {
                numeric: true,
                sortValue: p.avgOfferedLimit,
              }),
              cell(num(p.avgDelaySec, 1) + 's / ' + p.maxDelaySec + 's', {
                numeric: true,
                sortValue: p.maxDelaySec,
              }),
              pctCell(p.maxLimitShare, false),
              pctCell(p.suppTriggerShare, false),
              cell(money(p.risk), { numeric: true, sortValue: p.risk }),
              profitCell(p.playerProfit),
              pctCell(p.houseHold, true),
              cell(p.topWinningPlayer || '—', {
                rawHtml: p.topWinningPlayer
                  ? ppmPlayerLink(p.topWinningPlayer) +
                    ' <span class="muted">(' +
                    htmlEscape(moneySigned(p.topWinningProfit)) +
                    ')</span>'
                  : '<span class="muted">—</span>',
                sortValue: p.topWinningProfit,
              }),
            ],
          }));

          const sliceRows: TableRow[] = betlogMetaReport.specialSlices.map((s) => ({
            cells: [
              cell(s.category, {
                rawHtml: '<span class="pill">' + htmlEscape(s.category) + '</span>',
              }),
              cell(s.sliceKey, { rawHtml: '<code>' + htmlEscape(s.sliceKey) + '</code>' }),
              cell(s.legs, { numeric: true }),
              cell(s.tickets, { numeric: true }),
              cell(s.players, { numeric: true }),
              cell(s.flaggedPlayers, {
                numeric: true,
                className: s.flaggedPlayers > 0 ? 'amber' : 'muted',
              }),
              pctCell(s.winShare, false),
              cell(num(s.avgDelaySec, 1) + 's', { numeric: true, sortValue: s.avgDelaySec }),
              cell(money(s.avgOfferedLimit), { numeric: true, sortValue: s.avgOfferedLimit }),
              cell(money(s.risk), { numeric: true, sortValue: s.risk }),
              profitCell(s.playerProfit),
              pctCell(s.roi, true),
              cell(s.notes),
            ],
          }));

          const deepEventRows: TableRow[] = betlogMetaReport.deepEvents.slice(0, 200).map((ev) => ({
            attrs: { 'data-evkind': ev.eventKind.toLowerCase() },
            cells: [
              cell(ev.source, {
                rawHtml:
                  '<span class="pill' +
                  (ev.source !== 'betRowMeta' ? ' pill-warn' : '') +
                  '">' +
                  htmlEscape(ev.source) +
                  '</span>',
              }),
              cell(ev.timestampIso ? ev.timestampIso.replace('T', ' ').slice(0, 19) : '—', {
                sortValue: ev.timestampIso,
              }),
              cell(ev.eventKind, { rawHtml: '<code>' + htmlEscape(ev.eventKind) + '</code>' }),
              cell(ev.playerId || '—', {
                rawHtml: ev.playerId ? ppmPlayerLink(ev.playerId) : '<span class="muted">—</span>',
              }),
              cell(ev.agent || '—'),
              cell(ev.ticketId || ev.betId || '—', {
                rawHtml:
                  ev.ticketId || ev.betId
                    ? '<span class="copy-id" data-copy="' +
                      htmlEscape(ev.ticketId || ev.betId) +
                      '" title="Click to copy ID">' +
                      htmlEscape(ev.ticketId || ev.betId) +
                      '</span>'
                    : '<span class="muted">—</span>',
              }),
              cell(ev.eventId || '—', {
                rawHtml: ev.eventId
                  ? '<span class="copy-id" data-copy="' +
                    htmlEscape(ev.eventId) +
                    '" title="Click to copy event ID">' +
                    htmlEscape(ev.eventId) +
                    '</span>'
                  : '<span class="muted">—</span>',
              }),
              cell(ev.actor),
              cell(ev.detail),
            ],
          }));

          const profileBleedingChart = renderHorizontalBarChart(
            'Top Bleeding Risk Profile Templates (Player Net Profit vs House)',
            [...betlogMetaReport.profiles]
              .filter((p) => p.playerProfit > 0)
              .sort((a, b) => b.playerProfit - a.playerProfit)
              .slice(0, 12)
              .map((p) => ({
                label:
                  p.profile + ' (' + p.players + 'p · $' + round(p.avgOfferedLimit, 0) + ' lim)',
                value: p.playerProfit,
                display: moneySigned(p.playerProfit) + ' · ' + p.flaggedPlayers + ' flagged',
                tone: p.flaggedPlayers > 0 || p.ringPlayers > 0 ? 'neg' : 'warn',
              })),
            'No positive-player-profit risk profiles.',
          );

          const botDelayChart = renderHorizontalBarChart(
            'Elevated Live Bot-Delay Accounts (Max Configured Hold Delay Seconds)',
            [...betlogMetaReport.players]
              .filter((p) => p.maxDelaySec >= 10)
              .sort((a, b) => b.maxDelaySec - a.maxDelaySec || b.legs - a.legs)
              .slice(0, 12)
              .map((p) => ({
                label:
                  p.playerId +
                  (p.delayIncreased ? ' [' + p.minDelaySec + 's→' + p.maxDelaySec + 's]' : '') +
                  ' (' +
                  p.legs +
                  'L)',
                value: p.maxDelaySec,
                display: p.maxDelaySec + 's · ' + moneySigned(p.profit),
                tone: p.maxDelaySec >= 20 ? 'warn' : 'accent',
              })),
            'No accounts with live delay ≥10s.',
          );

          const focusJson = JSON.stringify(bSum.recommendedFocusPlayers);
          const manifestFromIso =
            (summary.analysisFrom?.slice(0, 10) ?? '2026-12-13') + 'T05:00:00Z';
          const manifestToIso = (summary.analysisTo?.slice(0, 10) ?? '2026-12-21') + 'T04:59:59Z';
          const deepPullCmd =
            'await window.gsliveCollectPlayerDeep({ partnerId: ' +
            htmlEscape(bSum.partnerId) +
            ', playerIds: ' +
            focusJson +
            ', days: 30, maxLogBets: 500 })';
          const fullPullCmd =
            'await window.gsliveCollect({ partnerId: ' +
            htmlEscape(bSum.partnerId) +
            ", from: '" +
            htmlEscape(manifestFromIso) +
            "', to: '" +
            htmlEscape(manifestToIso) +
            "', dateFilterBys: ['calcTime','logTime','eventStartTime','resultTime'], maxLogBets: 250, maxEventLogs: 80, focusPlayerIds: " +
            focusJson +
            ' })';
          const pullInManifest: PullInManifest = {
            bundles: bSum.bundlesLoaded,
            betLogs: bSum.betLogTicketsLoaded,
            activityLogs: bSum.activityLogRowsLoaded,
            fromIso: manifestFromIso,
            toIso: manifestToIso,
            targetedSnippet: deepPullCmd,
            fullSnippet: fullPullCmd,
          };

          return [
            '<section id="betlogs"><h2>Betlog metadata, live bot-delays, risk profiles &amp; deep pull-in</h2>',
            '<p class="section-desc">Audits deep per-leg betlog telemetry across all <b>' +
              bSum.rawLegsLoaded.toLocaleString('en-US') +
              '</b> raw legs: trader <b>risk profile templates</b> (<code>profile</code> <code>AGENT_*</code> vs <code>PLAYER_*</code> overrides &amp; mid-window switches), <b>live bot-delay throttles</b> (<code>delay</code> 5s–60s vs sub-second <code>acceptTime</code> latency), <b>supplemental danger-zone confirmations</b> (<code>supplementalConfirmation</code>), <b>correlated SGP matrices</b> (<code>betDetails.lg</code>), <b>market-set shades</b> (<code>betDetails.ms</code>), <b>feed routing</b> (<code>omega</code> vs <code>main</code>), and ingested Manager Tools <code>getBetLog</code> / <code>getEventLog</code> / <code>activityLog</code> / <code>systemPlayers</code> streams.</p>',
            '<div class="cards">',
            '<div class="card card-accent"><span class="card-label">Pull-In Coverage</span><b>' +
              bSum.rawLegsLoaded.toLocaleString('en-US') +
              ' legs</b><span class="card-sub">' +
              bSum.betFilesLoaded +
              ' bet files · ' +
              bSum.bundlesLoaded +
              ' bundles · ' +
              bSum.betLogTicketsLoaded +
              ' betLogs · ' +
              bSum.activityLogRowsLoaded +
              ' activity</span></div>',
            '<div class="card card-warn"><span class="card-label">Risk Profile Templates</span><b>' +
              bSum.distinctProfiles +
              '</b><span class="card-sub">' +
              bSum.customPlayerProfiles +
              ' PLAYER_* overrides · ' +
              bSum.profileSwitchPlayers +
              ' switched mid-window</span></div>',
            '<div class="card"><span class="card-label">Elevated Bot-Delays</span><b>' +
              bSum.elevatedBotDelayPlayers +
              '</b><span class="card-sub">delay ≥10s (' +
              bSum.heavyBotDelayPlayers +
              ' heavy ≥15s up to 60s)</span></div>',
            '<div class="card card-neg"><span class="card-label">Unthrottled 5s Sharps</span><b>' +
              bSum.unthrottledSharpWinners +
              '</b><span class="card-sub">Alert / ring winners still on 5s default hold</span></div>',
            '<div class="card"><span class="card-label">Danger-Zone Confirm</span><b>' +
              bSum.supplementalConfirmLegs.toLocaleString('en-US') +
              '</b><span class="card-sub">' +
              bSum.supplementalRejectedLegs +
              ' REJECTED danger-zone voids</span></div>',
            '<div class="card card-pos"><span class="card-label">SGP / MS / Main Feed</span><b>' +
              bSum.correlatedSgpLegs +
              ' / ' +
              bSum.marketSetLegs +
              ' / ' +
              bSum.nonOmegaFeedLegs +
              '</b><span class="card-sub">lg SGP · ms=1 · non-omega · ' +
              bSum.freeBetLegs +
              ' free-play</span></div>',
            '</div>',
            renderPullInManifestBox(pullInManifest),
            '<div class="callout"><b>Authenticated Deep Pull-In Manifest (<code>scripts/gslive-collect.browser.js</code> v2.0-deep):</b> ' +
              'Partner <code>' +
              htmlEscape(bSum.partnerId) +
              '</code> · flavor <code>' +
              htmlEscape(bSum.flavor) +
              '</code> · bases <code>' +
              htmlEscape(bSum.dateFilterBasesObserved) +
              '</code> · <code>reportsAreByRisk=' +
              String(bSum.reportsAreByRisk) +
              '</code> · <code>canViewLineHistory=' +
              String(bSum.canViewLineHistory) +
              '</code> · <code>roundUSOddsDown=' +
              String(bSum.roundUsOddsDown) +
              '</code>. Paste <code>scripts/gslive-collect.browser.js</code> in Manager Tools DevTools and click below to copy a pre-targeted deep pull:<br>' +
              '<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px">' +
              '<span class="copy-id" style="padding:4px 8px;background:var(--bg-alt);border:1px solid var(--border);border-radius:6px;font-size:11px" data-copy="' +
              htmlEscape(fullPullCmd) +
              '" title="Click to copy 4-basis full window deep pull command">📋 Copy 4-Basis Full Window + Logs Pull</span>' +
              '<span class="copy-id" style="padding:4px 8px;background:var(--bg-alt);border:1px solid var(--border);border-radius:6px;font-size:11px" data-copy="' +
              htmlEscape(deepPullCmd) +
              '" title="Click to copy targeted player deep pull command">📋 Copy Targeted Sharp/Ring Deep Pull (' +
              bSum.recommendedFocusPlayers.length +
              ' players)</span></div></div>',
            '<div class="grid-2">' + profileBleedingChart + botDelayChart + '</div>',
            ...(betlogMetaReport.traderActions.length > 0
              ? ((): string[] => {
                  const urgencyBadge = (u: 'immediate' | 'high' | 'review'): string =>
                    u === 'immediate'
                      ? '<span class="badge state-pill" data-state="danger">immediate</span>'
                      : u === 'high'
                        ? '<span class="badge state-pill" data-state="warn">high</span>'
                        : '<span class="badge badge-watch">review</span>';

                  const actionRows: TableRow[] = betlogMetaReport.traderActions.map((act) => ({
                    attrs: { 'data-urgency': act.urgency },
                    cells: [
                      cell('#' + act.priorityRank, {
                        numeric: true,
                        sortValue: act.priorityRank,
                        rawHtml: '<b>#' + act.priorityRank + '</b>',
                      }),
                      cell(act.urgency, { rawHtml: urgencyBadge(act.urgency) }),
                      cell(act.targetId, {
                        rawHtml:
                          act.targetType === 'syndicate_ring'
                            ? '<span class="pill pill-warn">' +
                              htmlEscape(act.targetId) +
                              '</span>' +
                              (act.linkedAccounts
                                ? '<div style="font-size:11px;margin-top:3px">' +
                                  act.linkedAccounts
                                    .split(';')
                                    .filter(Boolean)
                                    .map((id) => ppmPlayerLink(id))
                                    .join(', ') +
                                  '</div>'
                                : '')
                            : ppmPlayerLink(act.targetId) +
                              (act.linkedAccounts
                                ? ' <span class="muted" style="font-size:11px">↔ ' +
                                  act.linkedAccounts
                                    .split(';')
                                    .filter(Boolean)
                                    .slice(0, 3)
                                    .map((id) => ppmPlayerLink(id))
                                    .join(', ') +
                                  '</span>'
                                : ''),
                      }),
                      cell(act.agent),
                      cell(act.vulnerability, {
                        rawHtml: '<code>' + htmlEscape(act.vulnerability) + '</code>',
                      }),
                      cell(act.gsliveProfile + ' / ' + act.ppmProfile, {
                        rawHtml:
                          '<code>' +
                          htmlEscape(act.gsliveProfile) +
                          '</code> <span class="muted">/</span> <code>' +
                          htmlEscape(act.ppmProfile) +
                          '</code>',
                      }),
                      cell(money(act.currentCollar) + ' · ' + act.currentDelaySec + 's', {
                        numeric: true,
                        sortValue: act.currentCollar,
                      }),
                      profitCell(act.gsliveProfit),
                      cell(
                        act.ppmProfit !== 0 || act.ppmEvSum !== 0
                          ? moneySigned(act.ppmProfit) + ' (EV ' + moneySigned(act.ppmEvSum) + ')'
                          : '—',
                        { numeric: true, sortValue: act.ppmProfit },
                      ),
                      profitCell(act.combinedProfit),
                      cell(act.recommendedCollar + ' · ' + act.recommendedDelaySec, {
                        rawHtml:
                          '<b>' +
                          htmlEscape(act.recommendedCollar) +
                          '</b> <span class="muted">·</span> <b>' +
                          htmlEscape(act.recommendedDelaySec) +
                          '</b>',
                      }),
                      cell(act.recommendedActionSpec),
                    ],
                  }));

                  return [
                    '<h3 id="trader-actions" style="margin-top:22px">Prioritized trader collar, risk-profile &amp; live-hold remediation queue (' +
                      actionRows.length +
                      ' targets · ' +
                      bSum.immediateActionCount +
                      ' immediate)</h3>',
                    ...(dataCompleteness.traderActionsCoverage.mode === 'standalone_metadata_only'
                      ? [
                          '<div class="note-banner" data-trader-coverage="standalone" style="margin:8px 0 12px;padding:10px 12px;border:1px solid var(--warn);border-radius:8px;background:rgba(245,158,11,0.08);font-size:12px">' +
                            '<b>Standalone metadata coverage</b> — missing deep feeds: <code>' +
                            htmlEscape(
                              dataCompleteness.traderActionsCoverage.missingFeeds.join(', ') ||
                                'none',
                            ) +
                            '</code>. ' +
                            htmlEscape(dataCompleteness.traderActionsCoverage.note) +
                            '</div>',
                        ]
                      : []),
                    '<div class="toolbar">' +
                      '<input type="search" class="search-input" data-search-for="tbl-trader-actions" placeholder="Search ring, player, agent, profile, vulnerability, action spec…">' +
                      '<div class="filter-group" data-filter-for="tbl-trader-actions" data-filter-attr="data-urgency">' +
                      '<button type="button" class="filter-btn active" data-filter-val="all">All (' +
                      actionRows.length +
                      ')</button>' +
                      '<button type="button" class="filter-btn" data-filter-val="immediate">Immediate (' +
                      bSum.immediateActionCount +
                      ')</button>' +
                      '<button type="button" class="filter-btn" data-filter-val="high">High</button>' +
                      '<button type="button" class="filter-btn" data-filter-val="review">Review</button>' +
                      '</div>' +
                      '<button type="button" class="export-btn" data-export-for="tbl-trader-actions" data-export-name="trader-action-queue.csv">Export visible CSV</button>' +
                      '<span class="row-count muted" data-count-for="tbl-trader-actions">Showing ' +
                      actionRows.length +
                      ' of ' +
                      actionRows.length +
                      '</span></div>',
                    renderTable(
                      'tbl-trader-actions',
                      [
                        { label: 'Rank', numeric: true },
                        { label: 'Urgency' },
                        { label: 'Target / Ring' },
                        { label: 'Agent(s)' },
                        { label: 'Vulnerability' },
                        { label: 'gsLive / PPM Profile' },
                        { label: 'Cur Collar · Hold', numeric: true },
                        { label: 'gsLive P&L', numeric: true },
                        { label: 'PPM P&L (EV)', numeric: true },
                        { label: 'Combined P&L', numeric: true },
                        { label: 'Target Collar · Hold' },
                        { label: 'Concrete Trader Remediation Spec' },
                      ],
                      actionRows,
                      { emptyText: 'No actionable remediation items.' },
                    ),
                  ];
                })()
              : []),
            ...(betlogMetaReport.asymmetries.length > 0
              ? ((): string[] => {
                  const asymRows: TableRow[] = betlogMetaReport.asymmetries.map((a) => ({
                    attrs: { 'data-asym': a.asymmetryKind },
                    cells: [
                      cell(a.playerId, {
                        rawHtml:
                          ppmPlayerLink(a.playerId) +
                          (a.ringClusterId
                            ? ' <span class="pill pill-warn">' +
                              htmlEscape(a.ringClusterId) +
                              '</span>'
                            : ''),
                      }),
                      cell(a.agent),
                      cell(a.asymmetryKind, {
                        rawHtml:
                          '<span class="pill pill-warn">' + htmlEscape(a.asymmetryKind) + '</span>',
                      }),
                      cell(a.gsliveProfile + ' (' + a.gsliveMaxDelaySec + 's)', {
                        rawHtml:
                          '<code>' +
                          htmlEscape(a.gsliveProfile) +
                          '</code> <span class="muted">· ' +
                          a.gsliveMaxDelaySec +
                          's · ' +
                          htmlEscape(money(a.gsliveAvgCollar)) +
                          '</span> ' +
                          severityBadge(a.gsliveSeverity),
                      }),
                      profitCell(a.gsliveProfit),
                      cell(a.ppmProfile || '—', {
                        rawHtml:
                          '<code>' +
                          htmlEscape(a.ppmProfile || 'AGENT_*') +
                          '</code> <span class="muted">· ' +
                          a.ppmLegs +
                          'L (' +
                          a.ppmPositiveEvLegs +
                          ' +EV)</span> ' +
                          severityBadge(a.ppmSeverity),
                      }),
                      profitCell(a.ppmEvSum),
                      profitCell(a.ppmProfit),
                      profitCell(a.combinedProfit),
                      cell(a.remediationNote),
                    ],
                  }));

                  return [
                    '<h3 style="margin-top:22px">Cross-platform gsLive ↔ PPM risk-profile &amp; throttle asymmetries (' +
                      asymRows.length +
                      ')</h3>',
                    '<div class="toolbar">' +
                      '<input type="search" class="search-input" data-search-for="tbl-betlog-asymmetry" placeholder="Search player, agent, gsLive profile, PPM profile, note…">' +
                      '<div class="filter-group" data-filter-for="tbl-betlog-asymmetry" data-filter-attr="data-asym">' +
                      '<button type="button" class="filter-btn active" data-filter-val="all">All (' +
                      asymRows.length +
                      ')</button>' +
                      '<button type="button" class="filter-btn" data-filter-val="ppm_override_gslive_open">PPM override / gsLive open</button>' +
                      '<button type="button" class="filter-btn" data-filter-val="gslive_throttled_ppm_open">gsLive throttled / PPM open</button>' +
                      '<button type="button" class="filter-btn" data-filter-val="cross_platform_ring_member">Cross-platform ring</button>' +
                      '<button type="button" class="filter-btn" data-filter-val="dual_override_still_bleeding">Dual override bleeding</button>' +
                      '</div>' +
                      '<button type="button" class="export-btn" data-export-for="tbl-betlog-asymmetry" data-export-name="cross-platform-asymmetries.csv">Export visible CSV</button>' +
                      '<span class="row-count muted" data-count-for="tbl-betlog-asymmetry">Showing ' +
                      asymRows.length +
                      ' of ' +
                      asymRows.length +
                      '</span></div>',
                    renderTable(
                      'tbl-betlog-asymmetry',
                      [
                        { label: 'Player' },
                        { label: 'Agent' },
                        { label: 'Asymmetry' },
                        { label: 'gsLive Posture' },
                        { label: 'gsLive P&L', numeric: true },
                        { label: 'PPM Posture' },
                        { label: 'PPM EV', numeric: true },
                        { label: 'PPM P&L', numeric: true },
                        { label: 'Combined P&L', numeric: true },
                        { label: 'Diagnosis & Fix' },
                      ],
                      asymRows,
                      { emptyText: 'No cross-platform profile asymmetries.' },
                    ),
                  ];
                })()
              : []),
            '<h3 style="margin-top:20px">Trader risk profile templates (<code>AGENT_*</code> &amp; <code>PLAYER_*</code> overrides)</h3>',
            '<div class="toolbar">' +
              '<input type="search" class="search-input" data-search-for="tbl-betlog-profiles" placeholder="Search profile template, top winning player…">' +
              '<div class="filter-group" data-filter-for="tbl-betlog-profiles" data-filter-attr="data-pkind">' +
              '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
              '<button type="button" class="filter-btn" data-filter-val="agent_template">Agent templates</button>' +
              '<button type="button" class="filter-btn" data-filter-val="custom_player_override">PLAYER_* overrides</button>' +
              '</div>' +
              '<button type="button" class="export-btn" data-export-for="tbl-betlog-profiles" data-export-name="profile-templates-filtered.csv">Export visible CSV</button>' +
              '<span class="row-count muted" data-count-for="tbl-betlog-profiles">Showing ' +
              profileRows.length +
              ' of ' +
              profileRows.length +
              '</span></div>',
            renderTable(
              'tbl-betlog-profiles',
              [
                { label: 'Profile template' },
                { label: 'Players', numeric: true },
                { label: 'Flagged', numeric: true },
                { label: 'Ring', numeric: true },
                { label: 'Tickets', numeric: true },
                { label: 'Collar (avg / max)', numeric: true },
                { label: 'Hold delay (avg / max)', numeric: true },
                { label: 'Max-lim %', numeric: true },
                { label: 'Supp %', numeric: true },
                { label: 'Risk', numeric: true },
                { label: 'Player P&L', numeric: true },
                { label: 'House hold', numeric: true },
                { label: 'Top winner' },
              ],
              profileRows,
              { emptyText: 'No risk profile templates.' },
            ),
            '<h3 style="margin-top:22px">Player betlog metadata, live bot-delays &amp; acceptance latency (' +
              betlogPlayerRows.length +
              ')</h3>',
            '<div class="toolbar">' +
              '<input type="search" class="search-input" data-search-for="tbl-betlog-players" placeholder="Search player, agent, profile, ring, throttle status…">' +
              '<div class="filter-group" data-filter-for="tbl-betlog-players" data-filter-attr="data-throttle">' +
              '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
              '<button type="button" class="filter-btn" data-filter-val="unthrottled_sharp">Unthrottled 5s sharp</button>' +
              '<button type="button" class="filter-btn" data-filter-val="heavy_bot_delay">Heavy delay (≥15s)</button>' +
              '<button type="button" class="filter-btn" data-filter-val="elevated_delay">Elevated (7–14s)</button>' +
              '<button type="button" class="filter-btn" data-filter-val="bot_flagged">Bot flagged</button>' +
              '</div>' +
              '<button type="button" class="export-btn" data-export-for="tbl-betlog-players" data-export-name="player-betlog-meta-filtered.csv">Export visible CSV</button>' +
              '<span class="row-count muted" data-count-for="tbl-betlog-players">Showing ' +
              betlogPlayerRows.length +
              ' of ' +
              betlogPlayerRows.length +
              '</span></div>',
            renderTable(
              'tbl-betlog-players',
              [
                { label: 'Player' },
                { label: 'Agent' },
                { label: 'Alert' },
                { label: 'Risk profile' },
                { label: 'Throttle status' },
                { label: 'Cfg delay', numeric: true },
                { label: 'Accept lat (med / max)', numeric: true },
                { label: 'Supp confirm', numeric: true },
                { label: 'Accept=2 %', numeric: true },
                { label: 'Sub-structures' },
                { label: 'Tickets', numeric: true },
                { label: 'Profit', numeric: true },
                { label: 'ROI', numeric: true },
              ],
              betlogPlayerRows,
              { emptyText: 'No player betlog metadata rows.' },
            ),
            '<h3 style="margin-top:22px">Betlog execution policy, feed, hold-tier &amp; sub-structure slices</h3>',
            renderTable(
              'tbl-betlog-slices',
              [
                { label: 'Category' },
                { label: 'Slice' },
                { label: 'Legs', numeric: true },
                { label: 'Tickets', numeric: true },
                { label: 'Players', numeric: true },
                { label: 'Flagged', numeric: true },
                { label: 'Win %', numeric: true },
                { label: 'Avg delay', numeric: true },
                { label: 'Avg collar', numeric: true },
                { label: 'Risk', numeric: true },
                { label: 'Player P&L', numeric: true },
                { label: 'Player ROI', numeric: true },
                { label: 'Forensic note' },
              ],
              sliceRows,
              { emptyText: 'No betlog slices.' },
            ),
            '<h3 style="margin-top:22px">Deep betlog &amp; trader intervention event stream (' +
              deepEventRows.length +
              ' shown of ' +
              betlogMetaReport.deepEvents.length +
              ')</h3>',
            '<div class="toolbar">' +
              '<input type="search" class="search-input" data-search-for="tbl-betlog-events" placeholder="Search source, kind (TRADER_PROFILE_SWITCH, BOT_DELAY_ELEVATION…), player, detail…">' +
              '<button type="button" class="export-btn" data-export-for="tbl-betlog-events" data-export-name="betlog-deep-events-filtered.csv">Export visible CSV</button>' +
              '<span class="row-count muted" data-count-for="tbl-betlog-events">Showing ' +
              deepEventRows.length +
              ' of ' +
              deepEventRows.length +
              '</span></div>',
            renderTable(
              'tbl-betlog-events',
              [
                { label: 'Source' },
                { label: 'Timestamp' },
                { label: 'Event kind' },
                { label: 'Player' },
                { label: 'Agent' },
                { label: 'Ticket / Bet' },
                { label: 'Event ID' },
                { label: 'Actor' },
                { label: 'Detail' },
              ],
              deepEventRows,
              { emptyText: 'No deep log events.' },
            ),
            '</section>',
          ].join('\n');
        })()
      : '',

    '<section id="prediction"><h2>Predictive backtest</h2>',
    '<p class="muted">' +
      (predictionBacktestSummary
        ? 'Temporal holdout: ' +
          predictionBacktestSummary.trainCutoffs +
          ' train cutoffs / ' +
          predictionBacktestSummary.testCutoffs +
          ' test cutoffs · train instances ' +
          predictionBacktestSummary.trainInstances +
          ' · test instances ' +
          predictionBacktestSummary.testInstances +
          ' · AUC ' +
          num(predictionBacktestSummary.auc, 3) +
          ' · precision@0.5 ' +
          htmlEscape(percent(predictionBacktestSummary.precisionAtHalf)) +
          ' · recall@0.5 ' +
          htmlEscape(percent(predictionBacktestSummary.recallAtHalf)) +
          ' · Brier ' +
          num(predictionBacktestSummary.brier, 4) +
          '.'
        : 'No predictive backtest available.') +
      '</p>',
    renderTable(
      'tbl-model-weights',
      [
        { label: 'Pattern weight' },
        { label: 'Support', numeric: true },
        { label: 'Positives', numeric: true },
        { label: 'Positive rate', numeric: true },
        { label: 'Logit weight', numeric: true },
        { label: 'Avg future ROI', numeric: true },
      ],
      modelWeightRows,
      { emptyText: 'No observable replay alerts to fit a model.' },
    ),
    '</section>',

    '<section id="predictions"><h2>Player predictions</h2>',
    '<p class="muted">Predicted probability of a positive next-window ROI from the final pattern model. This is a triage forecast, not a guarantee; the temporal backtest above shows holdout reliability.</p>',
    renderTable(
      'tbl-predictions',
      [
        { label: 'Player' },
        { label: 'Severity' },
        { label: 'Predicted + next window', numeric: true },
        { label: 'Expected lift', numeric: true },
        { label: 'Tickets', numeric: true },
        { label: 'Profit', numeric: true },
        { label: 'ROI', numeric: true },
        { label: 'Top drivers' },
        { label: 'Patterns' },
      ],
      predictionRows,
      { emptyText: 'No predictions available.' },
    ),
    '</section>',

    '<section id="snapshot-predictions"><h2>Snapshot logistic predictions</h2>',
    '<p class="muted">' +
      (snapshotPredictionBacktestSummary
        ? 'Trained on replay snapshots with temporal holdout: ' +
          snapshotPredictionBacktestSummary.trainCutoffs +
          ' train cutoffs / ' +
          snapshotPredictionBacktestSummary.testCutoffs +
          ' test cutoffs · train instances ' +
          snapshotPredictionBacktestSummary.trainInstances +
          ' · test instances ' +
          snapshotPredictionBacktestSummary.testInstances +
          ' · AUC ' +
          num(snapshotPredictionBacktestSummary.auc, 3) +
          ' · precision@0.5 ' +
          htmlEscape(percent(snapshotPredictionBacktestSummary.precisionAtHalf)) +
          ' · recall@0.5 ' +
          htmlEscape(percent(snapshotPredictionBacktestSummary.recallAtHalf)) +
          ' · Brier ' +
          num(snapshotPredictionBacktestSummary.brier, 4) +
          '.'
        : 'No snapshot backtest available.') +
      '</p>',
    renderTable(
      'tbl-snapshot-weights',
      [
        { label: 'Feature' },
        { label: 'Mean', numeric: true },
        { label: 'Std', numeric: true },
        { label: 'Standardized weight', numeric: true },
      ],
      snapshotWeightRows,
      { emptyText: 'No logistic model weights available.' },
    ),
    renderTable(
      'tbl-snapshot-predictions',
      [
        { label: 'Player' },
        { label: 'Severity' },
        { label: 'Predicted + next window', numeric: true },
        { label: 'Expected lift', numeric: true },
        { label: 'Tickets', numeric: true },
        { label: 'Profit', numeric: true },
        { label: 'ROI', numeric: true },
        { label: 'Top drivers' },
        { label: 'Patterns' },
      ],
      snapshotPredictionRows,
      { emptyText: 'No snapshot predictions available.' },
    ),
    '</section>',

    '<section id="settlement"><h2>Settlement oracle</h2>',
    '<p class="muted">' +
      (settlementOracle
        ? settlementOracle.summary.covered +
          ' of ' +
          settlementOracle.summary.legs +
          ' settled legs independently reconstructed (' +
          htmlEscape(percent(settlementOracle.summary.coverageRate)) +
          ' coverage) · ' +
          settlementOracle.summary.matched +
          ' matched · ' +
          settlementOracle.summary.mismatches +
          ' mismatches · ' +
          settlementOracle.summary.pushes +
          ' pushes.'
        : 'No settlement oracle results.') +
      '</p>',
    renderTable(
      'tbl-settlement-markets',
      [
        { label: 'Market ID' },
        { label: 'Legs', numeric: true },
        { label: 'Covered', numeric: true },
        { label: 'Matched', numeric: true },
        { label: 'Mismatches', numeric: true },
        { label: 'Skipped', numeric: true },
      ],
      settlementMarketRows,
      { emptyText: 'No supported settlement markets covered.' },
    ),
    settlementMismatchRows.length
      ? renderTable(
          'tbl-settlement-mismatches',
          [
            { label: 'Player' },
            { label: 'Ticket' },
            { label: 'Sport' },
            { label: 'Market' },
            { label: 'Selection' },
            { label: 'Line', numeric: true },
            { label: 'Event result' },
            { label: 'Expected' },
            { label: 'Actual' },
          ],
          settlementMismatchRows,
        )
      : '',
    '</section>',

    '<section id="clv"><h2>CLV and price movement</h2>',
    clvReport && clvReport.summary.snapshots === 0
      ? '<p class="section-desc"><b>CLV unavailable:</b> no price snapshots / event logs were supplied' +
        (scov
          ? ' (priceSnapshots=' +
            scov.clv.priceSnapshots +
            ', eventLogs=' +
            scov.clv.eventLogs +
            '; zero coverage is not zero CLV)'
          : '') +
        '. Add <code>price-snapshots.json</code> or event logs to populate closing-line CLV. The table below is an opening-to-accepted price-movement proxy, not closing-line CLV.</p>'
      : '<p class="muted">' +
        (clvReport
          ? 'Price snapshots: ' +
            clvReport.summary.snapshots +
            ' · matched legs: ' +
            clvReport.summary.matchedLegs +
            ' / ' +
            clvReport.summary.legsConsidered +
            ' (' +
            htmlEscape(percent(clvReport.summary.coverageRate)) +
            ') · average CLV: ' +
            htmlEscape(percent(clvReport.summary.averageClv)) +
            ' · positive CLV rate: ' +
            htmlEscape(percent(clvReport.summary.positiveClvRate)) +
            ' · implied-probability fallback rows: ' +
            clvReport.summary.impliedFallbackRows +
            '.'
          : 'No CLV report.') +
        '</p>',
    '<p class="muted">Price-movement proxy uses opening odds fVal and accepted odds fVal_new. It is not a true closing-line CLV measurement for live bets.</p>',
    renderTable(
      'tbl-price-movement',
      [
        { label: 'Player' },
        { label: 'Legs', numeric: true },
        { label: 'Avg movement', numeric: true },
        { label: 'Median movement', numeric: true },
        { label: 'Positive move share', numeric: true },
        { label: 'Avg implied prob move', numeric: true },
        { label: 'Live share', numeric: true },
      ],
      priceMovementRows,
      { emptyText: 'No price-movement rows.' },
    ),
    '</section>',

    dictionarySection,
    '<section id="market-registry"><h2>Market registry</h2>',
    '<p class="muted">' +
      (marketRegistry
        ? marketRegistry.summary.totalTemplates +
          ' metadata templates · ' +
          marketRegistry.summary.observedMarkets +
          ' observed markets · ' +
          marketRegistry.summary.supportedObservedMarkets +
          ' with registered rules · ' +
          marketRegistry.summary.unsupportedObservedMarkets +
          ' needing external feeds · settlement coverage ' +
          htmlEscape(percent(marketRegistry.summary.coverageRate)) +
          '.'
        : 'No market registry data.') +
      '</p>',
    marketRegistry && marketRegistry.summary.observedUnsupportedMarketIds.length
      ? '<p class="muted">Observed markets without registered score-based rules: <code>' +
        htmlEscape(marketRegistry.summary.observedUnsupportedMarketIds.slice(0, 50).join(', ')) +
        '</code></p>'
      : '',
    renderTable(
      'tbl-market-registry',
      [
        { label: 'ID' },
        { label: 'Market' },
        { label: 'Behavior' },
        { label: 'Rule' },
        { label: 'Supported' },
        { label: 'Requires' },
        { label: 'Observed legs', numeric: true },
        { label: 'Covered legs', numeric: true },
        { label: 'Coverage', numeric: true },
        { label: 'Mismatches', numeric: true },
        { label: 'Pushes', numeric: true },
        { label: 'Skipped', numeric: true },
        { label: 'Top skip reasons' },
      ],
      registryRows,
      { emptyText: 'No observed markets in registry.' },
    ),
    '</section>',

    '<section id="pricing"><h2>Market pricing exceptions</h2>',
    renderTable(
      'tbl-markets',
      [
        { label: 'Sport' },
        { label: 'Category' },
        { label: 'Market' },
        { label: 'Period' },
        { label: 'Tickets', numeric: true },
        { label: 'Wins', numeric: true },
        { label: 'Exp. wins', numeric: true },
        { label: 'Win Z', numeric: true },
        { label: 'Profit Z', numeric: true },
        { label: 'Hold', numeric: true },
        { label: 'House P&L', numeric: true },
        { label: 'Severity' },
        { label: 'Flags' },
      ],
      marketRows,
      { emptyText: 'No market pricing exceptions passed the current thresholds.' },
    ),
    '</section>',

    ...(ppmReport
      ? [
          '<section id="gsbuilder"><span id="ppm"></span><h2>gsBuilder Domain (Props &amp; Parlays / PPM) &amp; +EV leakage' +
            (ppmReport.sharpPlayers.length > 0
              ? ' <a class="badge badge-watch" href="gsbuilder-dossiers/index.html" style="margin-left:auto;padding:4px 10px;font-size:12px">Open gsBuilder Sharp Dossiers Showcase (' +
                ppmReport.sharpPlayers.length +
                ') →</a> <a class="badge state-pill" data-state="warn" href="gsbuilder-dossiers/index.html#linkage" style="padding:4px 10px;font-size:12px">Co-Bet &amp; IP #linkage →</a>'
              : '') +
            '</h2>',
          '<p class="section-desc">gsBuilder Manager Tools (<code>' +
            AUDIT_DOMAINS.gsbuilder.managerToolsHost +
            '</code>) <code>dateFilterBy=calcTime</code> exports (' +
            ppmReport.summary.files +
            ' daily files): <b>' +
            ppmReport.summary.legs.toLocaleString('en-US') +
            '</b> legs · <b>' +
            ppmReport.summary.tickets.toLocaleString('en-US') +
            '</b> tickets · <b>' +
            ppmReport.summary.events.toLocaleString('en-US') +
            '</b> events · <b>' +
            ppmReport.summary.players.toLocaleString('en-US') +
            '</b> players (<b>' +
            ppmReport.summary.gsliveOverlapPlayers.toLocaleString('en-US') +
            '</b> shared with gsLive) · <b>' +
            ppmReport.summary.positiveEvLegs.toLocaleString('en-US') +
            '</b> positive-EV legs (<b>' +
            htmlEscape(moneySigned(ppmReport.summary.positiveEvSum)) +
            '</b> bookmaker-tagged player +EV) · <b>' +
            ppmReport.summary.sharpCandidates +
            '</b> sharp candidates · <b>' +
            ppmReport.summary.issues +
            '</b> gsBuilder issues.</p>',
          '<h3>All qualified gsBuilder sharp, +EV hunter &amp; cross-domain candidates (' +
            ppmReport.sharpPlayers.length +
            ' — 100% linked to individual gsBuilder dossiers)</h3>',
          renderPpmTriggerLegend(ppmReport.sharpPlayers),
          tableToolbar('tbl-ppm-players', {
            placeholder: 'Search player, agent, event ID, sport, market ID, kind, trigger…',
            filters: ['All', 'High', 'Medium', 'Low', 'Watch'],
            filterAttr: 'data-severity',
            total: ppmReport.sharpPlayers.length,
            exportName: 'ppm-qualified-players.csv',
          }),
          renderTable(
            'tbl-ppm-players',
            [
              { label: 'Player' },
              { label: 'Agent' },
              { label: 'Tier' },
              { label: 'PPM Triggers' },
              { label: 'Top Event ID' },
              { label: 'Top Sport' },
              { label: 'Top League' },
              { label: 'Market ID', numeric: true },
              { label: 'Market Kind' },
              { label: 'Top Market' },
              { label: 'Legs', numeric: true },
              { label: 'Wins', numeric: true },
              { label: 'PPM Profit', numeric: true },
              { label: 'Ex-top leg', numeric: true },
              { label: 'ROI', numeric: true },
              { label: 'Win Z', numeric: true },
              { label: 'Profit Z', numeric: true },
              { label: 'Book EV', numeric: true },
              { label: '+EV legs', numeric: true },
              { label: 'gsLive' },
              { label: 'Combined P&L', numeric: true },
            ],
            ppmReport.sharpPlayers.map((p) => ({
              attrs: { 'data-severity': p.severity },
              cells: [
                cell(p.playerId, { rawHtml: ppmPlayerLink(p.playerId) }),
                cell(p.agent),
                cell(p.severity, { rawHtml: severityBadge(p.severity) }),
                cell(p.qualificationChannels || '—', {
                  rawHtml: ppmTriggerPills(p.qualificationChannels),
                }),
                cell(p.topEventId || '—', {
                  rawHtml: p.topEventId
                    ? '<span class="copy-id" data-copy="' +
                      htmlEscape(p.topEventId) +
                      '" title="Click to copy event ID">' +
                      htmlEscape(p.topEventId) +
                      '</span>'
                    : '<span class="muted">—</span>',
                }),
                cell(p.topSport || '—'),
                cell(p.topLeague || '—'),
                cell(p.topMarketId, {
                  numeric: true,
                  sortValue: /^\d+$/.test(p.topMarketId) ? Number(p.topMarketId) : p.topMarketId,
                  rawHtml: '<code>' + htmlEscape(p.topMarketId) + '</code>',
                }),
                cell(p.topMarketKind, {
                  rawHtml: '<span class="pill">' + htmlEscape(p.topMarketKind) + '</span>',
                }),
                cell(p.topMarket),
                cell(p.legs, { numeric: true }),
                cell(p.wins, { numeric: true }),
                profitCell(p.profit),
                profitCell(p.profitExTopLeg),
                pctCell(p.roi, true),
                zCell(p.winZ),
                zCell(p.profitZ),
                profitCell(p.evSum),
                cell(p.positiveEvLegs, { numeric: true }),
                cell(p.gsliveSeverity, {
                  rawHtml:
                    p.gsliveSeverity === 'not_in_gslive'
                      ? '<span class="muted">ppm-only</span>'
                      : severityBadge(p.gsliveSeverity),
                }),
                profitCell(p.combinedProfit),
              ],
            })),
            { emptyText: 'No PPM sharp or overlapping candidates.' },
          ),
          '<h3 style="margin-top:20px">Top +EV leaking PPM markets (by Market ID &amp; Kind)</h3>',
          renderTable(
            'tbl-ppm-markets',
            [
              { label: 'Sport' },
              { label: 'League' },
              { label: 'Market ID', numeric: true },
              { label: 'Market Kind' },
              { label: 'Market' },
              { label: 'Legs', numeric: true },
              { label: '+EV legs', numeric: true },
              { label: '+EV share', numeric: true },
              { label: 'Risk', numeric: true },
              { label: 'Player P&L', numeric: true },
              { label: 'ROI', numeric: true },
              { label: 'Sum EV', numeric: true },
            ],
            ppmReport.markets
              .filter((m) => m.positiveEvLegs > 0)
              .slice(0, 25)
              .map((m) => ({
                cells: [
                  cell(m.sport),
                  cell(m.league),
                  cell(m.marketId, {
                    numeric: true,
                    sortValue: /^\d+$/.test(m.marketId) ? Number(m.marketId) : m.marketId,
                    rawHtml: '<code>' + htmlEscape(m.marketId) + '</code>',
                  }),
                  cell(m.marketKind, {
                    rawHtml: '<span class="pill">' + htmlEscape(m.marketKind) + '</span>',
                  }),
                  cell(m.market),
                  cell(m.legs, { numeric: true }),
                  cell(m.positiveEvLegs, { numeric: true }),
                  pctCell(m.positiveEvShare),
                  cell(money(m.risk), { numeric: true, sortValue: m.risk }),
                  profitCell(m.playerProfit),
                  pctCell(m.roi, true),
                  profitCell(m.evSum),
                ],
              })),
            { emptyText: 'No positive-EV PPM markets.' },
          ),
          '<h3 style="margin-top:20px">Top +EV leaking PPM events (by Event ID)</h3>',
          renderTable(
            'tbl-ppm-events',
            [
              { label: 'Event ID' },
              { label: 'Sport' },
              { label: 'League' },
              { label: 'Matchup' },
              { label: 'Top Market ID', numeric: true },
              { label: 'Market Kind' },
              { label: 'Top Market' },
              { label: 'Legs', numeric: true },
              { label: 'Players', numeric: true },
              { label: '+EV legs', numeric: true },
              { label: '+EV share', numeric: true },
              { label: 'Risk', numeric: true },
              { label: 'Player P&L', numeric: true },
              { label: 'Sum EV', numeric: true },
            ],
            ppmReport.events
              .filter((e) => e.positiveEvLegs > 0)
              .slice(0, 25)
              .map((e) => ({
                cells: [
                  cell(e.eventId, {
                    rawHtml:
                      '<span class="copy-id" data-copy="' +
                      htmlEscape(e.eventId) +
                      '" title="Click to copy event ID">' +
                      htmlEscape(e.eventId) +
                      '</span>',
                  }),
                  cell(e.sport || '—'),
                  cell(e.league || '—'),
                  cell(e.matchup),
                  cell(e.topMarketId, {
                    numeric: true,
                    sortValue: /^\d+$/.test(e.topMarketId) ? Number(e.topMarketId) : e.topMarketId,
                    rawHtml: '<code>' + htmlEscape(e.topMarketId) + '</code>',
                  }),
                  cell(e.topMarketKind, {
                    rawHtml: '<span class="pill">' + htmlEscape(e.topMarketKind) + '</span>',
                  }),
                  cell(e.topMarket),
                  cell(e.legs, { numeric: true }),
                  cell(e.players, { numeric: true }),
                  cell(e.positiveEvLegs, { numeric: true }),
                  pctCell(e.positiveEvShare),
                  cell(money(e.risk), { numeric: true, sortValue: e.risk }),
                  profitCell(e.playerProfit),
                  profitCell(e.evSum),
                ],
              })),
            { emptyText: 'No positive-EV PPM events.' },
          ),
          ...((ppmReport.coBetLinks ?? []).length > 0
            ? ((): string[] => {
                const links = (ppmReport.coBetLinks ?? []).slice(0, 80);
                const coRows: TableRow[] = links.map((r) => ({
                  attrs: {
                    'data-corole':
                      r.ipCrossRefStatus === 'dedicated_ip_match' ? 'dedicated_ip' : r.timingRole,
                  },
                  cells: [
                    cell(r.sharpPlayerId, {
                      rawHtml:
                        ppmPlayerLink(r.sharpPlayerId) + ' ' + severityBadge(r.sharpSeverity),
                    }),
                    cell(r.peerPlayerId, {
                      rawHtml:
                        ppmPlayerLink(r.peerPlayerId) +
                        (r.peerIsSharp
                          ? ' ' + severityBadge(r.peerSeverity)
                          : ' <span class="pill">peer</span>'),
                    }),
                    cell(r.sharpAgent + (r.sameAgent ? '' : ' / ' + (r.peerAgent || '—'))),
                    cell(r.confidenceScore + '%', {
                      numeric: true,
                      sortValue: r.confidenceScore,
                      rawHtml: miniBar(
                        r.confidenceScore / 100,
                        r.confidenceScore >= 60 ? 'warn' : 'accent',
                      ),
                    }),
                    cell(r.timingRole, {
                      rawHtml:
                        '<span class="pill' +
                        (r.timingRole === 'peer_before_leader' || r.timingRole === 'simultaneous'
                          ? ' pill-warn'
                          : '') +
                        '">' +
                        htmlEscape(r.timingRole) +
                        '</span>',
                    }),
                    cell(r.matchingPlays, { numeric: true }),
                    cell(r.syncWithin60s + ' / ' + r.syncWithin300s, {
                      numeric: true,
                      sortValue: r.syncWithin60s * 100 + r.syncWithin300s,
                    }),
                    cell(
                      r.medianDeltaSec !== null
                        ? (r.medianDeltaSec > 0 ? '+' : '') + r.medianDeltaSec + 's'
                        : '—',
                      { numeric: true, sortValue: r.medianDeltaSec ?? 999999 },
                    ),
                    cell(r.dedicatedSharedIps || r.relaySharedIps || r.ipCrossRefStatus, {
                      rawHtml: r.dedicatedSharedIps
                        ? '<span class="pill pill-warn" title="Dedicated non-NAT shared IP">DED</span> ' +
                          r.dedicatedSharedIps
                            .split(';')
                            .map(
                              (ip) =>
                                '<span class="copy-id" data-copy="' +
                                htmlEscape(ip) +
                                '"><code>' +
                                htmlEscape(ip) +
                                '</code></span>',
                            )
                            .join(' ')
                        : r.relaySharedIps
                          ? '<span class="pill">RELAY</span> <code>' +
                            htmlEscape(r.relaySharedIps) +
                            '</code>'
                          : '<span class="muted">' + htmlEscape(r.ipCrossRefStatus) + '</span>',
                    }),
                    profitCell(r.peerProfit),
                    cell(r.sampleMatches || r.signals),
                  ],
                }));
                return [
                  '<h3 style="margin-top:20px" id="ppm-cobets">PPM matching-play lead/lag &amp; cross-platform gsLive IP linkage (' +
                    (ppmReport.coBetLinks?.length ?? 0) +
                    ' pairs · ' +
                    (ppmReport.coBetSummary?.dedicatedIpMatches ?? 0) +
                    ' dedicated-IP matches)</h3>',
                  '<div class="toolbar">' +
                    '<input type="search" class="search-input" data-search-for="tbl-ppm-cobet-main" placeholder="Search sharp, peer, agent, shared IP, event, timing role…">' +
                    '<div class="filter-group" data-filter-for="tbl-ppm-cobet-main" data-filter-attr="data-corole">' +
                    '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
                    '<button type="button" class="filter-btn" data-filter-val="dedicated_ip">Dedicated IP</button>' +
                    '<button type="button" class="filter-btn" data-filter-val="peer_before_leader">Leader (before)</button>' +
                    '<button type="button" class="filter-btn" data-filter-val="peer_after_follower">Follower (after)</button>' +
                    '<button type="button" class="filter-btn" data-filter-val="simultaneous">Simultaneous</button>' +
                    '</div>' +
                    '<button type="button" class="export-btn" data-export-for="tbl-ppm-cobet-main" data-export-name="ppm-cobet-ip-links.csv">Export visible CSV</button>' +
                    '<span class="row-count muted" data-count-for="tbl-ppm-cobet-main">Showing ' +
                    coRows.length +
                    ' of ' +
                    coRows.length +
                    '</span></div>',
                  renderTable(
                    'tbl-ppm-cobet-main',
                    [
                      { label: 'PPM Sharp' },
                      { label: 'Linked Peer' },
                      { label: 'Agent(s)' },
                      { label: 'Confidence', numeric: true },
                      { label: 'Lead / Lag Role' },
                      { label: 'Matches', numeric: true },
                      { label: '≤60s / ≤5m', numeric: true },
                      { label: 'Med Δt', numeric: true },
                      { label: 'gsLive + PPM Shared IP' },
                      { label: 'Peer P&L', numeric: true },
                      { label: 'Sample Synced Plays' },
                    ],
                    coRows,
                    { emptyText: 'No PPM co-bet or shared-IP links.' },
                  ),
                ];
              })()
            : []),
          '<h3 style="margin-top:20px" id="ppm-issues">PPM issues, anomaly slices &amp; +EV / correlation checks</h3>',
          ppmReport.officialReport
            ? '<div class="callout"><b>Official PPM Manager Tools Snapshot (12/14–12/20):</b> ' +
              ppmReport.officialReport.playersCount.toLocaleString('en-US') +
              ' players · ' +
              ppmReport.officialReport.eventsCount.toLocaleString('en-US') +
              ' events · ' +
              ppmReport.officialReport.wagerCount.toLocaleString('en-US') +
              ' wagers · Bet <b>' +
              htmlEscape(money(ppmReport.officialReport.bet)) +
              '</b> · House Profit <b class="pos">' +
              htmlEscape(moneySigned(ppmReport.officialReport.houseProfit)) +
              '</b> (' +
              htmlEscape(percent(ppmReport.officialReport.holdPct)) +
              ' hold) · Open Bets: <b>' +
              ppmReport.officialReport.openBetWagers +
              '</b> wagers (' +
              htmlEscape(money(ppmReport.officialReport.openBetRisk)) +
              ' risk / ' +
              htmlEscape(money(ppmReport.officialReport.openBetToWin)) +
              ' to win · EV ' +
              htmlEscape(percent(ppmReport.officialReport.openBetEvPct)) +
              ' · Lifetime EV ' +
              htmlEscape(percent(ppmReport.officialReport.openBetLifetimeEvPct)) +
              '). Enriched 50-col legs: <b>' +
              (ppmReport.summary.enriched50ColLegs ?? 0).toLocaleString('en-US') +
              '</b> · Uncorrelated Odds legs: <b>' +
              (ppmReport.summary.uncorrelatedOddsLegs ?? 0).toLocaleString('en-US') +
              '</b> · Canceled: <b>' +
              (ppmReport.summary.canceledLegs ?? 0) +
              '</b> · Rejected: <b>' +
              (ppmReport.summary.rejectedLegs ?? 0) +
              '</b> · Reversed Credit: <b>' +
              (ppmReport.summary.reversedCreditLegs ?? 0) +
              '</b>.</div>'
            : '',
          '<div class="toolbar">' +
            '<input type="search" class="search-input" data-search-for="tbl-ppm-issues" placeholder="Search code, player, event ID, market ID, kind…">' +
            '<div class="filter-group" data-filter-for="tbl-ppm-issues" data-filter-attr="data-severity">' +
            '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
            '<button type="button" class="filter-btn" data-filter-val="high">High (' +
            ppmIssueHighCount +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="medium">Medium (' +
            ppmIssueMedCount +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="low">Low (' +
            ppmIssueLowCount +
            ')</button>' +
            '</div>' +
            '<button type="button" class="export-btn" data-export-for="tbl-ppm-issues" data-export-name="ppm-issues-filtered.csv">Export visible CSV</button>' +
            '<span class="row-count muted" data-count-for="tbl-ppm-issues">Showing ' +
            Math.min(ppmReport.issues.length, 500) +
            ' of ' +
            Math.min(ppmReport.issues.length, 500) +
            (ppmReport.issues.length > 500
              ? ' (' + ppmReport.issues.length + ' total in ppm_issues.csv)'
              : '') +
            '</span></div>',
          sortedPpmIssueCodes.length > 1
            ? '<div class="toolbar" style="margin-top:-4px"><div class="filter-group" data-filter-for="tbl-ppm-issues" data-filter-attr="data-code">' +
              '<button type="button" class="filter-btn active" data-filter-val="all">All codes</button>' +
              sortedPpmIssueCodes
                .map(
                  ([code, cnt]) =>
                    '<button type="button" class="filter-btn" data-filter-val="' +
                    htmlEscape(code.toLowerCase()) +
                    '">' +
                    htmlEscape(code) +
                    ' (' +
                    cnt +
                    ')</button>',
                )
                .join('') +
              '</div></div>'
            : '',
          renderTable(
            'tbl-ppm-issues',
            [
              { label: 'Severity' },
              { label: 'Code' },
              { label: 'Player' },
              { label: 'Ticket' },
              { label: 'Event ID' },
              { label: 'Sport' },
              { label: 'League' },
              { label: 'Market ID', numeric: true },
              { label: 'Market Kind' },
              { label: 'Market' },
              { label: 'Risk', numeric: true },
              { label: 'To Win', numeric: true },
              { label: 'Result', numeric: true },
              { label: 'EV', numeric: true },
              { label: 'Message' },
            ],
            ppmReport.issues.slice(0, 500).map((it) => ({
              attrs: { 'data-severity': it.severity, 'data-code': it.code },
              cells: [
                cell(it.severity, { rawHtml: severityBadge(it.severity) }),
                cell(it.code, { rawHtml: '<code>' + htmlEscape(it.code) + '</code>' }),
                cell(it.playerId, { rawHtml: ppmPlayerLink(it.playerId) }),
                cell(it.ticket || it.betGroup, {
                  rawHtml:
                    '<span class="copy-id" data-copy="' +
                    htmlEscape(it.ticket || it.betGroup) +
                    '" title="Click to copy ticket">' +
                    htmlEscape(it.ticket || it.betGroup) +
                    '</span>' +
                    (it.betGroup
                      ? ' <a href="' +
                        htmlEscape(mtGroupLink(it.betGroup)) +
                        '" target="_blank" rel="noopener" class="muted" style="font-size:11px" title="Open Bet Group in PPM Manager Tools">↗</a>'
                      : ''),
                }),
                cell(it.eventId || '—', {
                  rawHtml: it.eventId
                    ? '<span class="copy-id" data-copy="' +
                      htmlEscape(it.eventId) +
                      '" title="Click to copy event ID">' +
                      htmlEscape(it.eventId) +
                      '</span> <a href="' +
                      htmlEscape(mtEventLink(it.eventId)) +
                      '" target="_blank" rel="noopener" class="muted" style="font-size:11px" title="Open Event in PPM Manager Tools">↗</a>'
                    : '<span class="muted">—</span>',
                }),
                cell(it.sport || '—'),
                cell(it.league || '—'),
                cell(it.marketId, {
                  numeric: true,
                  sortValue: /^\d+$/.test(it.marketId) ? Number(it.marketId) : it.marketId,
                  rawHtml: '<code>' + htmlEscape(it.marketId) + '</code>',
                }),
                cell(it.marketKind, {
                  rawHtml: '<span class="pill">' + htmlEscape(it.marketKind) + '</span>',
                }),
                cell(it.market),
                cell(money(it.risk), { numeric: true, sortValue: it.risk }),
                cell(money(it.toWin), { numeric: true, sortValue: it.toWin }),
                profitCell(it.result),
                profitCell(it.ev),
                cell(it.message),
              ],
            })),
            { emptyText: 'No PPM issues.' },
          ),
          '</section>',
        ]
      : []),

    '<section id="issues"><h2>Deterministic audit issues &amp; incident triage</h2>',
    '<p class="section-desc">Rule-based data, timestamp, acceptance-latency, regrade, confirmation, manual-intervention, and payout checks across all ' +
      summary.tickets.toLocaleString('en-US') +
      ' gsLive tickets' +
      (ppmReport
        ? ' + ' + ppmReport.summary.legs.toLocaleString('en-US') + ' PPM prematch legs'
        : '') +
      '. Click any incident cluster or rule-code chip to filter the workbench.</p>',
    '<div class="cards">' +
      '<div class="card card-neg"><span class="card-label">gsLive Issues</span><b>' +
      issues.length.toLocaleString('en-US') +
      '</b><span class="card-sub">' +
      issueHighCount +
      ' high · ' +
      issueMedCount +
      ' med · ' +
      issueLowCount +
      ' low</span></div>' +
      '<div class="card card-accent"><span class="card-label">Scope</span><b>' +
      issueUniqueTickets.size.toLocaleString('en-US') +
      '</b><span class="card-sub">' +
      issueUniquePlayers.size +
      ' players · ' +
      issueUniqueEvents.size +
      ' events</span></div>' +
      '<div class="card card-warn"><span class="card-label">Stake Exposed</span><b>' +
      htmlEscape(money(issueTotalStakeExposed)) +
      '</b><span class="card-sub">' +
      htmlEscape(money(issueTotalReversedCredit)) +
      ' reversedCredit clawbacks</span></div>' +
      '<div class="card"><span class="card-label">Incident Clusters</span><b>' +
      allIncidentClusters.length +
      '</b><span class="card-sub">Multi-issue events (≥2 flags)' +
      (allIncidentClusters.length > incidentClusterRows.length
        ? ' · top ' + incidentClusterRows.length + ' shown'
        : '') +
      '</span></div>' +
      (ppmReport
        ? '<div class="card"><span class="card-label">gsBuilder (PPM) Issues</span><b style="color:var(--watch)">' +
          ppmReport.issues.length.toLocaleString('en-US') +
          '</b><span class="card-sub">' +
          ppmIssueHighCount +
          ' high · ' +
          ppmIssueMedCount +
          ' med · <a href="#ppm-issues">Jump to gsBuilder issues ↑</a></span></div>'
        : '') +
      '</div>',
    '<div class="callout"><b>Verified Manager Tools Audit Trail Signatures (<code>getBetLog</code> / <code>getEventLog</code>):</b> ' +
      'Confirmed directly from authenticated <code>plive.sportswidgets.pro</code> (gsLive) &amp; <code>ppm.sportswidgets.pro</code> (gsBuilder) logs: ' +
      '(1) <code>WIN_TO_LOSS_REGRADE</code> &amp; <code>PARTIAL_WIN_TO_LOSS_REGRADE</code> reflect <code>Bet paid +payout → Bet ungraded → Bet paid -stake</code>; ' +
      '(2) <code>reversedCredit == bet</code> (1,063 legs in gsLive, <code>state=bad-credit</code> in gsBuilder/PPM) reflects <code>Bet paid 0 → Bet paid -stake</code> (push/void regraded to loss); ' +
      '(3) <code>INVALID_PRICE_OR_PAYOUT</code> on <code>isWin=-2</code> reflects canceled/no-action tickets with zeroed final odds and <code>$0</code> result; ' +
      '(4) <code>ACCEPT_LATENCY_SPIKE</code> captures live acceptance-engine stalls exceeding configured <code>delay</code> by &gt;20s.</div>',
    issueItems.length
      ? '<div class="grid-2">' +
        renderHorizontalBarChart('gsLive Issues by Rule Code', issueItems) +
        (ppmReport && sortedPpmIssueCodes.length > 0
          ? renderHorizontalBarChart(
              'gsBuilder (PPM) Issues by Rule Code',
              sortedPpmIssueCodes.slice(0, 10).map(([code, cnt]) => ({
                label: code,
                value: cnt,
                display: String(cnt),
                tone:
                  code.includes('REGRADE') ||
                  code.includes('NONZERO') ||
                  code.includes('AFTER_GRADE')
                    ? 'neg'
                    : code.includes('POSITIVE_EV')
                      ? 'accent'
                      : 'warn',
              })),
            )
          : '') +
        '</div>'
      : '',
    incidentClusterRows.length
      ? '<h3 style="margin-top:16px">Multi-issue event incident clusters <span class="muted" style="font-weight:400;font-size:12px">(' +
        allIncidentClusters.length +
        ' events; click Filter ↓, Inspect, a rule-code chip, or a player filter to drill into the issue workbench)</span></h3>' +
        '<div class="toolbar">' +
        '<input type="search" class="search-input" data-search-for="tbl-issue-clusters" placeholder="Search event, sport, player, rule code…">' +
        '<div class="filter-group" data-filter-for="tbl-issue-clusters" data-filter-attr="data-cluster-has-high">' +
        '<button type="button" class="filter-btn active" data-filter-val="all">All severity</button>' +
        '<button type="button" class="filter-btn" data-filter-val="yes">Has high (' +
        clusterHighEventCount +
        ')</button>' +
        '<button type="button" class="filter-btn" data-filter-val="no">No high</button>' +
        '</div>' +
        '<div class="filter-group" data-filter-for="tbl-issue-clusters" data-filter-attr="data-cluster-size">' +
        '<button type="button" class="filter-btn active" data-filter-val="all">All sizes</button>' +
        '<button type="button" class="filter-btn" data-filter-val="major">5+ issues (' +
        clusterMajorEventCount +
        ')</button>' +
        '<button type="button" class="filter-btn" data-filter-val="minor">2–4 issues</button>' +
        '</div>' +
        '<button type="button" class="export-btn" data-export-for="tbl-issue-clusters" data-export-name="incident-clusters.csv">Export visible CSV</button>' +
        '<span class="row-count muted" data-count-for="tbl-issue-clusters">Showing ' +
        incidentClusterRows.length +
        ' of ' +
        allIncidentClusters.length +
        '</span>' +
        '</div>' +
        renderTable(
          'tbl-issue-clusters',
          [
            { label: 'Event ID' },
            { label: 'Sport' },
            { label: 'Issues', numeric: true },
            { label: 'High', numeric: true },
            { label: 'Tickets', numeric: true },
            { label: 'Players', numeric: true },
            { label: 'Top player' },
            { label: 'Stake exposed', numeric: true },
            { label: 'Reversed credit', numeric: true },
            { label: 'Rule codes' },
            { label: 'Action' },
          ],
          incidentClusterRows,
        )
      : '',
    '<h3 style="margin-top:20px">All deterministic issues</h3>',
    '<div class="ev-summary" data-issue-summary-for="tbl-issues"></div>',
    '<div class="toolbar">' +
      '<input type="search" class="search-input" data-search-for="tbl-issues" placeholder="Search code, player, ticket, event, sport, evidence…">' +
      '<span class="quick-filter-status" data-quick-status-for="tbl-issues"></span>' +
      '<div class="filter-group" data-filter-for="tbl-issues" data-filter-attr="data-severity">' +
      '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
      '<button type="button" class="filter-btn" data-filter-val="high">High (' +
      issueHighCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="medium">Medium (' +
      issueMedCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="low">Low (' +
      issueLowCount +
      ')</button>' +
      '</div>' +
      '<button type="button" class="export-btn" data-export-for="tbl-issues" data-export-name="audit-issues-filtered.csv">Export visible CSV</button>' +
      '<span class="row-count muted" data-count-for="tbl-issues">Showing ' +
      issueRows.length +
      ' of ' +
      issueRows.length +
      (issues.length > issueRows.length
        ? ' (' + issues.length + ' total in data_quality_issues.csv)'
        : '') +
      '</span></div>',
    sortedIssueCodes.length > 1
      ? '<div class="toolbar" style="margin-top:-4px"><div class="filter-group" data-filter-for="tbl-issues" data-filter-attr="data-code">' +
        '<button type="button" class="filter-btn active" data-filter-val="all">All codes</button>' +
        sortedIssueCodes
          .map(
            ([code, cnt]) =>
              '<button type="button" class="filter-btn" data-filter-val="' +
              htmlEscape(code.toLowerCase()) +
              '">' +
              htmlEscape(code) +
              ' (' +
              cnt +
              ')</button>',
          )
          .join('') +
        '</div></div>'
      : '',
    renderTable(
      'tbl-issues',
      [
        { label: 'Severity' },
        { label: 'Code' },
        { label: 'Player' },
        { label: 'Ticket' },
        { label: 'Event' },
        { label: 'Sport' },
        { label: 'Market ID', numeric: true },
        { label: 'Market Kind' },
        { label: 'Market' },
        { label: 'Message' },
        { label: 'Evidence' },
      ],
      issueRows,
      { emptyText: 'No deterministic issues found.' },
    ),
    '</section>',

    '<section><h2>Method</h2>',
    '<div class="footer-method">Win and profit Z-scores use the offered final decimal odds as the break-even null probability (<code>p = 1 / odds</code>). This is deliberately conservative: the offered price already contains bookmaker margin, so beating it is stronger evidence than beating a fair no-vig price. Benjamini–Hochberg q-values control false discovery across tested players and market segments. CUSUM ratios measure whether positive standardized residuals persist through time instead of arriving in one hot streak. These are triage signals, not proof of wrongdoing.</div>',
    '</section>',
  ]);
}
