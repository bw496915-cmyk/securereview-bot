import type { DataInventoryTotals, DirectoryInventoryRow } from '../audit/data-inventory.ts';
import type { ArtifactFreshness, SnapshotFreshness } from '../audit/freshness.ts';
import type { ManagerToolsChannelContract } from '../audit/manager-tools-contract.ts';
import type { PlatformRollupRow } from '../audit/platform-rollup.ts';
import type { SourceCoverageStatus } from '../audit/source-coverage.ts';
import type { ManagerToolsAuthStatus } from '../mcp/manager-tools-session.ts';
import type { McpServerStatusView } from '../mcp/types.ts';

interface DomEl {
  textContent: string | null;
  className: string;
  value?: string;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  appendChild(node: DomEl): void;
  replaceChildren(...nodes: DomEl[]): void;
}

interface DomInputEl extends DomEl {
  value: string;
}

interface DomLinkEl {
  rel: string;
  href: string;
  type: string;
  sizes: string;
}

interface DomHeadEl {
  appendChild(node: DomLinkEl): void;
}

interface DomDocument {
  readonly head?: DomHeadEl | null;
  readonly documentElement: { readonly dataset: Record<string, string | undefined> };
  getElementById(id: string): DomEl | null;
  querySelector(selector: string): DomEl | null;
  querySelectorAll(selector: string): Iterable<DomEl>;
  createElement(tag: 'link'): DomLinkEl;
  createElement(tag: string): DomEl;
}

declare const document: DomDocument;

declare const localStorage: {
  setItem(key: string, value: string): void;
};

declare const sessionStorage: {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

declare const window: {
  addEventListener(
    type: 'storage',
    listener: (ev: { key: string | null; newValue: string | null }) => void,
  ): void;
};

declare const location: {
  readonly protocol: string;
  readonly host: string;
  readonly search: string;
};

// Attach runtime-served brand icons & manifest dynamically so Bun's HTML bundler
// doesn't try to resolve runtime Bun.serve routes (/brand/icon.png, /favicon.ico) on disk.
if (document.head) {
  const links: ReadonlyArray<{ rel: string; href: string; type?: string; sizes?: string }> = [
    { rel: 'icon', href: '/brand/icon.png?size=64', type: 'image/png' },
    { rel: 'shortcut icon', href: '/favicon.ico' },
    { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '192x192' },
    { rel: 'manifest', href: '/manifest.webmanifest' },
  ];
  for (const spec of links) {
    const el = document.createElement('link');
    el.rel = spec.rel;
    el.href = spec.href;
    if (spec.type) el.type = spec.type;
    if (spec.sizes) el.sizes = spec.sizes;
    document.head.appendChild(el);
  }
}

const THEME_KEY = 'audit-theme';
const SESSION_API_KEY = 'sr-status-api-key';

const applyTheme = (mode: string): void => {
  const theme = mode === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#ffffff' : '#141820');
  for (const btn of document.querySelectorAll('[data-theme-toggle]')) {
    const isLight = theme === 'light';
    btn.setAttribute('aria-pressed', isLight ? 'true' : 'false');
    btn.textContent = isLight ? 'Dark' : 'Light';
  }
};
applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
for (const btn of document.querySelectorAll('[data-theme-toggle]')) {
  btn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage restrictions.
    }
  });
}
window.addEventListener('storage', (ev) => {
  if (ev.key === THEME_KEY && (ev.newValue === 'light' || ev.newValue === 'dark')) {
    applyTheme(ev.newValue);
  }
});

const badge = document.getElementById('ws-badge');
const logEl = document.getElementById('ws-log');
const envBadge = document.getElementById('env-badge');
const dataBadge = document.getElementById('data-badge');
const authNote = document.getElementById('auth-note');
const apiKeyInput = document.getElementById('api-key-input') as DomInputEl | null;
const saveKeyBtn = document.getElementById('save-key-btn');
const clearKeyBtn = document.getElementById('clear-key-btn');
const refreshBtn = document.getElementById('refresh-btn');

const rollupPills = document.getElementById('rollup-pills');
const rollupBody = document.getElementById('rollup-body');
const freshnessPills = document.getElementById('freshness-pills');
const freshnessBody = document.getElementById('freshness-body');
const domainPills = document.getElementById('domain-pills');
const domainBody = document.getElementById('domain-body');
const inventoryPills = document.getElementById('inventory-pills');
const inventoryBody = document.getElementById('inventory-body');
const mtPills = document.getElementById('mt-pills');
const mtBody = document.getElementById('mt-body');
const mcpPills = document.getElementById('mcp-pills');
const mcpBody = document.getElementById('mcp-body');
const mcpServerPills = document.getElementById('mcp-server-pills');
const mcpServerBody = document.getElementById('mcp-server-body');
const telemetryPills = document.getElementById('server-telemetry-pills');

if (envBadge) {
  envBadge.textContent = `mode: ${process.env.NODE_ENV ?? 'production'}`;
}

function readInitialApiKey(): string {
  try {
    const params = new URLSearchParams(location.search);
    const fromQuery = params.get('api_key')?.trim() ?? '';
    if (fromQuery) {
      try {
        sessionStorage.setItem(SESSION_API_KEY, fromQuery);
      } catch {
        // Ignore session storage errors.
      }
      return fromQuery;
    }
  } catch {
    // Ignore URL parse errors.
  }
  try {
    return sessionStorage.getItem(SESSION_API_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

let activeApiKey = readInitialApiKey();
if (apiKeyInput && activeApiKey) {
  apiKeyInput.value = activeApiKey;
}

function makeEl(tag: string, text?: string, className?: string): DomEl {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makePill(text: string, state: 'success' | 'warn' | 'danger' | 'info' | 'muted'): DomEl {
  const el = makeEl('span', text, 'pill');
  el.setAttribute('data-state', state);
  return el;
}

function setNotice(container: DomEl | null, text: string): void {
  if (!container) return;
  container.className = 'notice';
  container.replaceChildren(makeEl('span', text));
}

function fmtInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US');
}

function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fmtAge(ageSec: number | null | undefined): string {
  if (ageSec === null || ageSec === undefined || !Number.isFinite(ageSec)) return '—';
  if (ageSec < 60) return `${ageSec}s`;
  if (ageSec < 3600) return `${Math.round(ageSec / 60)}m`;
  if (ageSec < 86400) return `${(ageSec / 3600).toFixed(1)}h`;
  return `${(ageSec / 86400).toFixed(1)}d`;
}

type FetchOutcome<T> =
  { ok: true; data: T } | { ok: false; unauthorized: boolean; status: number; message: string };

async function fetchApiJson<T>(path: string): Promise<FetchOutcome<T>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (activeApiKey) headers['x-api-key'] = activeApiKey;
  try {
    const res = await fetch(path, {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        unauthorized: true,
        status: res.status,
        message: 'API key required — paste key above or append ?api_key=... to view live panels.',
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        unauthorized: false,
        status: res.status,
        message: `Request failed (HTTP ${res.status})`,
      };
    }
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      unauthorized: false,
      status: 0,
      message: 'Network error fetching live panel.',
    };
  }
}

type RollupRow = Omit<
  PlatformRollupRow,
  'settledData' | 'settledDataScope' | 'legsPerWager' | 'flaggedRateBps' | 'issuesPer1k'
> &
  Partial<Pick<PlatformRollupRow, 'settledDataScope' | 'legsPerWager' | 'flaggedRateBps'>>;

interface DomainCatalogEntry {
  id: string;
  label: string;
  channelLabel?: string;
  platform?: string | null;
  platformFlavor?: string | null;
  upstreamProduct?: string | null;
  managerToolsHost?: string;
  managerToolsOrigin?: string;
  managerToolsUrl?: string;
  dossierIndexPath?: string;
  views?: unknown[];
  metrics?: unknown[];
  stats?: { upstreamProduct?: string; [key: string]: unknown };
}

interface DomainsResponse {
  updatedAt?: string | null;
  tabs?: string[];
  domains?: DomainCatalogEntry[];
  platformRollup?: {
    rows?: RollupRow[];
    ganchrow?: { flaggedCountMode?: string };
    grandTotal?: { flaggedCountMode?: string };
  };
  dataCompleteness?: {
    scorePct: number;
    counts: { critical: number; warn: number; ok: number; total: number };
  };
}

type InventoryRow = Pick<
  DirectoryInventoryRow,
  | 'id'
  | 'label'
  | 'kind'
  | 'exists'
  | 'fileCount'
  | 'totalBytes'
  | 'newestFile'
  | 'ageSec'
  | 'stale'
>;

type InventoryFreshness = Pick<SnapshotFreshness, 'coherent' | 'maxSkewSec' | 'thresholdSec'> &
  Partial<Pick<SnapshotFreshness, 'batchUpdatedAt' | 'batchAgeSec'>> & {
    artifacts?: Array<
      Pick<ArtifactFreshness, 'file' | 'present'> &
        Partial<Omit<ArtifactFreshness, 'file' | 'present'>>
    >;
  };

interface InventoryResponse {
  totals?: DataInventoryTotals;
  intake?: InventoryRow[];
  reports?: InventoryRow;
  freshness?: InventoryFreshness;
  artifactCoherence?: InventoryFreshness;
  sourceCoverage?: {
    status?: string;
    feeds?: Array<{ id?: string; status?: string }>;
  } | null;
  warnings?: string[];
}

interface HealthResponse {
  ok?: boolean;
  loadedAt?: string | null;
  updatedAt?: string | null;
  stale?: boolean;
  dataStatus?: SourceCoverageStatus;
  freshness?: InventoryFreshness;
}

type MtStatusEntry = Pick<
  ManagerToolsAuthStatus,
  | 'domain'
  | 'channel'
  | 'host'
  | 'status'
  | 'authMode'
  | 'partner'
  | 'permissionCount'
  | 'hasStoredSession'
>;

interface MtStatusResponse {
  auth?: MtStatusEntry[];
  domains?: MtStatusEntry[];
  sessions?: MtStatusEntry[];
}

type MtContractChannel = Pick<
  ManagerToolsChannelContract,
  'domain' | 'channel' | 'host' | 'flavor' | 'product'
> &
  Partial<
    Pick<
      ManagerToolsChannelContract,
      | 'origin'
      | 'managerToolsUrl'
      | 'signinPath'
      | 'aliases'
      | 'brandThemeRule'
      | 'supportsSystemPlayers'
    >
  >;

interface MtContractResponse {
  contractVersion?: number;
  version?: number;
  asOf?: string;
  channels?: MtContractChannel[];
  session?: { fields?: unknown[] };
  headers?: Record<string, unknown>;
  permissions?: { keys?: string[]; featureGates?: unknown[] };
  routes?: { count?: number; menuEntries?: unknown[] };
  components?: { count?: number; moduleCount?: number; logicContracts?: unknown[] };
  inventory?: {
    apiEndpoints?: unknown[];
    ajaxActions?: unknown[];
    staticCounts?: Record<string, unknown>;
  };
  playerSignals?: { signals?: unknown[] };
  customerManagement?: {
    entries?: unknown[];
    liveEvents?: { readOnlyActions?: unknown[]; mutatingActions?: unknown[] };
    [key: string]: unknown;
  };
  lpDataService?: {
    roomContracts?: Record<string, unknown>;
    socketClientEvents?: string[];
    gsLiveCfg?: { constants?: string[] };
  };
  versioning?: { layers?: unknown[] };
  provenance?: {
    asOf?: string;
    latestRevision?: { entry?: string; bytes?: number; sha256?: string };
  };
}

interface ToolDef {
  name: string;
  description?: string;
}

interface ToolsResponse {
  tools?: ToolDef[];
}

type McpServerSummary = Pick<McpServerStatusView, 'id' | 'label'> &
  Partial<
    Pick<
      McpServerStatusView,
      | 'description'
      | 'transport'
      | 'endpoint'
      | 'ready'
      | 'status'
      | 'authMethod'
      | 'requiresToken'
      | 'tokenEnvs'
    >
  >;

interface McpServersResponse {
  updatedAt?: string | null;
  servers?: McpServerSummary[];
}

function buildTable(
  headers: ReadonlyArray<{ label: string; numeric?: boolean }>,
  rows: ReadonlyArray<{
    className?: string;
    cells: ReadonlyArray<{ text: string; numeric?: boolean }>;
  }>,
): DomEl {
  const wrap = makeEl('div', undefined, 'table-wrap');
  const table = makeEl('table');
  const thead = makeEl('thead');
  const headRow = makeEl('tr');
  for (const h of headers) {
    headRow.appendChild(makeEl('th', h.label, h.numeric ? 'num' : undefined));
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = makeEl('tbody');
  for (const r of rows) {
    const tr = makeEl('tr', undefined, r.className);
    for (const c of r.cells) {
      tr.appendChild(makeEl('td', c.text, c.numeric ? 'num' : undefined));
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

function renderDomains(res: FetchOutcome<DomainsResponse>): boolean {
  if (!res.ok) {
    if (domainPills) {
      domainPills.replaceChildren(
        makePill(
          res.unauthorized ? 'Auth required' : `HTTP ${res.status}`,
          res.unauthorized ? 'warn' : 'danger',
        ),
      );
    }
    setNotice(domainBody, res.message);
    return res.unauthorized;
  }
  const domains = res.data.domains ?? [];
  const platforms = new Set<string>();
  for (const d of domains) {
    if (d.platform) platforms.add(d.platform);
  }
  if (domainPills) {
    const pills: DomEl[] = [
      makePill(`${domains.length} domains`, domains.length > 0 ? 'success' : 'warn'),
    ];
    if (platforms.size > 0) pills.push(makePill(`${platforms.size} platforms`, 'info'));
    if (res.data.tabs?.length) pills.push(makePill(`${res.data.tabs.length} tabs`, 'muted'));
    domainPills.replaceChildren(...pills);
  }
  if (!domainBody) return false;
  if (domains.length === 0) {
    setNotice(domainBody, 'No domain catalog entries returned.');
    return false;
  }
  domainBody.className = '';
  domainBody.replaceChildren(
    buildTable(
      [
        { label: 'Domain' },
        { label: 'Label' },
        { label: 'Channel' },
        { label: 'Platform' },
        { label: 'Flavor' },
        { label: 'Manager Tools Host' },
        { label: 'Upstream Product' },
        { label: 'Views', numeric: true },
        { label: 'Metrics', numeric: true },
        { label: 'Dossier' },
      ],
      domains.map((d) => ({
        cells: [
          { text: d.id },
          { text: d.label },
          { text: d.channelLabel ?? '—' },
          { text: d.platform ?? '—' },
          { text: d.platformFlavor ?? '—' },
          { text: d.managerToolsHost ?? d.managerToolsOrigin ?? '—' },
          { text: d.upstreamProduct ?? d.stats?.upstreamProduct ?? '—' },
          { text: fmtInt(Array.isArray(d.views) ? d.views.length : null), numeric: true },
          { text: fmtInt(Array.isArray(d.metrics) ? d.metrics.length : null), numeric: true },
          { text: d.dossierIndexPath ?? '—' },
        ],
      })),
    ),
  );
  return false;
}

function renderRollup(res: FetchOutcome<DomainsResponse>): boolean {
  if (!res.ok) {
    if (rollupPills) {
      rollupPills.replaceChildren(
        makePill(
          res.unauthorized ? 'Auth required' : `HTTP ${res.status}`,
          res.unauthorized ? 'warn' : 'danger',
        ),
      );
    }
    setNotice(rollupBody, res.message);
    return res.unauthorized;
  }
  const rows = res.data.platformRollup?.rows ?? [];
  const mode = res.data.platformRollup?.ganchrow?.flaggedCountMode ?? 'unknown';
  const grandMode = res.data.platformRollup?.grandTotal?.flaggedCountMode ?? 'unknown';
  const completeness = res.data.dataCompleteness;
  if (rollupPills) {
    const pills: DomEl[] = [
      makePill(`${rows.length} rows`, 'info'),
      makePill(`ganchrow: ${mode}`, mode === 'unique' ? 'success' : 'muted'),
      makePill(`all: ${grandMode}`, grandMode === 'unique' ? 'success' : 'muted'),
    ];
    if (completeness) {
      const tone =
        completeness.counts.critical > 0
          ? 'danger'
          : completeness.counts.warn > 0
            ? 'warn'
            : 'success';
      pills.push(makePill(`completeness: ${completeness.scorePct}%`, tone));
    }
    rollupPills.replaceChildren(...pills);
  }
  if (!rollupBody) return false;
  if (rows.length === 0) {
    setNotice(rollupBody, 'No platform rollup rows in current snapshot.');
    return false;
  }
  rollupBody.className = '';
  const table = buildTable(
    [
      { label: 'Platform' },
      { label: 'Domain' },
      { label: 'Flavor' },
      { label: 'Settled' },
      { label: 'Tickets', numeric: true },
      { label: 'Legs', numeric: true },
      { label: 'Wagers', numeric: true },
      { label: 'Players', numeric: true },
      { label: 'Flagged', numeric: true },
      { label: 'Flag bps', numeric: true },
      { label: 'Issues', numeric: true },
      { label: 'Legs/Tkt', numeric: true },
    ],
    rows.map((r) => ({
      className: r.isGrandTotal ? 'is-total' : r.isSubtotal ? 'is-subtotal' : undefined,
      cells: [
        { text: r.platform },
        {
          text: r.isGrandTotal ? 'all (3-way deduped)' : r.isSubtotal ? 'subtotal' : r.domain,
        },
        { text: r.flavor ?? '—' },
        {
          text:
            r.settledDataScope === 'settled'
              ? 'yes'
              : r.settledDataScope === 'mixed'
                ? 'mixed'
                : r.settledDataScope === 'open_only'
                  ? 'open-only'
                  : '—',
        },
        { text: fmtInt(r.tickets), numeric: true },
        { text: fmtInt(r.legs), numeric: true },
        { text: fmtInt(r.wagers), numeric: true },
        { text: fmtInt(r.players), numeric: true },
        { text: fmtInt(r.flagged), numeric: true },
        {
          text:
            r.flaggedRateBps === null || r.flaggedRateBps === undefined
              ? '—'
              : String(r.flaggedRateBps),
          numeric: true,
        },
        { text: fmtInt(r.issues), numeric: true },
        {
          text:
            r.legsPerTicket !== null
              ? r.legsPerTicket.toFixed(2)
              : r.legsPerWager !== null && r.legsPerWager !== undefined
                ? `— (${r.legsPerWager.toFixed(2)}/wgr)`
                : '—',
          numeric: true,
        },
      ],
    })),
  );
  rollupBody.replaceChildren(table);
  return false;
}

function renderFreshness(res: FetchOutcome<HealthResponse>): boolean {
  if (!res.ok) {
    if (freshnessPills) {
      freshnessPills.replaceChildren(
        makePill(
          res.unauthorized ? 'Auth required' : `HTTP ${res.status}`,
          res.unauthorized ? 'warn' : 'danger',
        ),
      );
    }
    setNotice(freshnessBody, res.message);
    return res.unauthorized;
  }
  const health = res.data;
  const freshness = health.freshness;
  const status: SourceCoverageStatus = health.dataStatus ?? (health.stale ? 'stale' : 'fresh');
  const artifacts = freshness?.artifacts ?? [];
  const presentCount = artifacts.filter((a) => a.present).length;
  const missingFiles = artifacts.filter((a) => !a.present).map((a) => a.file);

  if (freshnessPills) {
    const pills: DomEl[] = [
      makePill(
        status === 'fresh'
          ? 'Snapshot Fresh'
          : status === 'stale'
            ? 'Snapshot Stale'
            : 'Snapshot Missing',
        status === 'fresh' ? 'success' : 'warn',
      ),
    ];
    if (artifacts.length > 0) {
      pills.push(
        makePill(
          `${presentCount}/${artifacts.length} artifacts`,
          status === 'fresh' ? 'info' : 'muted',
        ),
      );
    }
    if (typeof freshness?.batchAgeSec === 'number') {
      pills.push(makePill(`age ${fmtAge(freshness.batchAgeSec)}`, 'muted'));
    }
    freshnessPills.replaceChildren(...pills);
  }
  if (!freshnessBody) return false;
  freshnessBody.className = 'notice';
  if (status === 'fresh') {
    freshnessBody.setAttribute('data-state', 'success');
    freshnessBody.replaceChildren(
      makeEl(
        'span',
        `Report snapshot is fresh (updated ${health.updatedAt ?? freshness?.batchUpdatedAt ?? '—'}, ${presentCount}/${artifacts.length || 0} tracked artifacts present).`,
      ),
    );
    return false;
  }
  freshnessBody.setAttribute('data-state', 'warn');
  const summary =
    status === 'missing'
      ? 'Report snapshot is missing — no materialized audit data is available yet.'
      : `Report snapshot is stale${typeof freshness?.batchAgeSec === 'number' ? ` (age ${fmtAge(freshness.batchAgeSec)})` : ''} — re-run the audit refresh.`;
  const detail =
    missingFiles.length > 0
      ? ` Missing: ${missingFiles.join(', ')}.`
      : ' Run the audit pipeline with raw exports, then refresh.';
  const box = makeEl('div');
  box.appendChild(makeEl('div', summary + detail));
  const artifactRows = artifacts.map((a) => ({
    cells: [
      { text: a.file },
      { text: a.present ? 'present' : 'missing' },
      { text: a.updatedAt ?? '—' },
      { text: fmtAge(a.ageSec), numeric: true },
      {
        text:
          a.skewVsBatchSec === null || a.skewVsBatchSec === undefined
            ? '—'
            : `${a.skewVsBatchSec}s`,
        numeric: true,
      },
    ],
  }));
  if (artifactRows.length > 0) {
    box.appendChild(
      buildTable(
        [
          { label: 'Tracked Artifact' },
          { label: 'State' },
          { label: 'Updated' },
          { label: 'Age', numeric: true },
          { label: 'Skew', numeric: true },
        ],
        artifactRows,
      ),
    );
  }
  const actions = makeEl('div', undefined, 'notice-actions');
  const statusLink = makeEl('a', 'Report status page', 'btn');
  statusLink.setAttribute('href', '/reports/index.html');
  const healthLink = makeEl('a', 'API health JSON', 'btn');
  healthLink.setAttribute('href', '/api/health');
  actions.appendChild(statusLink);
  actions.appendChild(healthLink);
  box.appendChild(actions);
  freshnessBody.replaceChildren(box);
  return false;
}

function renderInventory(res: FetchOutcome<InventoryResponse>): boolean {
  if (!res.ok) {
    if (inventoryPills) {
      inventoryPills.replaceChildren(
        makePill(
          res.unauthorized ? 'Auth required' : `HTTP ${res.status}`,
          res.unauthorized ? 'warn' : 'danger',
        ),
      );
    }
    setNotice(inventoryBody, res.message);
    return res.unauthorized;
  }
  const totals = res.data.totals;
  // `freshness`/`artifactCoherence` are rebuild-mtime checks only. Source coverage is the
  // authority for data freshness; never label artifact coherence as "Freshness OK".
  const fresh = res.data.artifactCoherence ?? res.data.freshness;
  const coverage = res.data.sourceCoverage ?? null;
  const coverageStatus = coverage?.status ?? 'not computed';
  const coverageFeeds = Array.isArray(coverage?.feeds) ? coverage.feeds : [];
  const feedByDirectory: Record<string, string> = {
    gslive: 'gsLive.bets',
    ppm: 'gsBuilder.bets',
    fantasy402: 'fantasy402.live',
  };
  const directoryStatus = (row: InventoryRow): string => {
    const feedId = feedByDirectory[row.id];
    if (feedId) {
      const feed = coverageFeeds.find((f) => f.id === feedId);
      if (feed?.status) return feed.status;
    }
    return !row.exists ? 'missing' : 'listed';
  };
  const allRows: InventoryRow[] = [
    ...(res.data.intake ?? []),
    ...(res.data.reports ? [res.data.reports] : []),
  ];
  if (inventoryPills) {
    const pills: DomEl[] = [];
    pills.push(
      makePill(
        'Source coverage: ' + coverageStatus,
        coverageStatus === 'fresh' ? 'success' : coverageStatus === 'stale' ? 'warn' : 'danger',
      ),
    );
    if (fresh) {
      const missing = !fresh.coherent && !fresh.batchUpdatedAt;
      pills.push(
        makePill(
          fresh.coherent
            ? 'Artifacts rebuilt coherently'
            : missing
              ? 'Snapshot Missing'
              : `Artifact rebuild skew ${fresh.maxSkewSec}s`,
          fresh.coherent ? 'info' : 'warn',
        ),
      );
    }
    if (totals) {
      pills.push(makePill(`${fmtInt(totals.fileCount)} files`, 'info'));
      pills.push(makePill(fmtBytes(totals.totalBytes), 'muted'));
    }
    inventoryPills.replaceChildren(...pills);
  }
  if (!inventoryBody) return false;
  if (allRows.length === 0) {
    setNotice(inventoryBody, 'No inventory directories returned.');
    return false;
  }
  inventoryBody.className = '';
  const nodes: DomEl[] = [
    buildTable(
      [
        { label: 'Directory' },
        { label: 'Kind' },
        { label: 'Status' },
        { label: 'Files', numeric: true },
        { label: 'Size', numeric: true },
        { label: 'Newest File' },
        { label: 'Age', numeric: true },
      ],
      allRows.map((row) => ({
        cells: [
          { text: row.label },
          { text: row.kind },
          { text: directoryStatus(row) },
          { text: fmtInt(row.fileCount), numeric: true },
          { text: fmtBytes(row.totalBytes), numeric: true },
          { text: row.newestFile ?? '—' },
          { text: fmtAge(row.ageSec), numeric: true },
        ],
      })),
    ),
  ];
  const warnings = res.data.warnings ?? [];
  if (warnings.length > 0) {
    const ul = makeEl('ul', undefined, 'warn-list');
    for (const w of warnings) {
      ul.appendChild(makeEl('li', w));
    }
    nodes.push(ul);
  }
  inventoryBody.replaceChildren(...nodes);
  return false;
}

function renderManagerTools(
  statusRes: FetchOutcome<MtStatusResponse>,
  contractRes: FetchOutcome<MtContractResponse>,
): boolean {
  if (!statusRes.ok && !contractRes.ok) {
    const unauth = statusRes.unauthorized || contractRes.unauthorized;
    if (mtPills) {
      mtPills.replaceChildren(
        makePill(unauth ? 'Auth required' : 'Unavailable', unauth ? 'warn' : 'danger'),
      );
    }
    setNotice(mtBody, statusRes.message);
    return unauth;
  }
  const contractVersion = contractRes.ok
    ? (contractRes.data.contractVersion ?? contractRes.data.version ?? null)
    : null;
  const contractChannels = contractRes.ok ? (contractRes.data.channels ?? []) : [];
  const statusEntries = statusRes.ok
    ? (statusRes.data.auth ?? statusRes.data.domains ?? statusRes.data.sessions ?? [])
    : [];
  const statusByDomain = new Map<string, MtStatusEntry>();
  for (const s of statusEntries) statusByDomain.set(s.domain, s);

  if (mtPills) {
    const pills: DomEl[] = [];
    if (contractVersion !== null) pills.push(makePill(`contract v${contractVersion}`, 'info'));
    if (contractChannels.length > 0) {
      pills.push(makePill(`${contractChannels.length} channels`, 'info'));
    }
    if (contractRes.ok) {
      const routeCount = contractRes.data.routes?.count;
      if (typeof routeCount === 'number') pills.push(makePill(`${routeCount} routes`, 'muted'));
      const componentCount = contractRes.data.components?.count;
      if (typeof componentCount === 'number') {
        pills.push(makePill(`${componentCount} components`, 'muted'));
      }
      const gateCount = contractRes.data.permissions?.featureGates?.length;
      if (typeof gateCount === 'number') {
        pills.push(makePill(`${gateCount} feature gates`, 'muted'));
      }
      const roomCount = Object.keys(contractRes.data.lpDataService?.roomContracts ?? {}).length;
      if (roomCount > 0) pills.push(makePill(`${roomCount} LP rooms`, 'muted'));
    }
    const readyCount = statusEntries.filter((s) => s.status === 'ready').length;
    if (statusEntries.length > 0) {
      pills.push(
        makePill(
          `${readyCount}/${statusEntries.length} ready`,
          readyCount === statusEntries.length ? 'success' : 'warn',
        ),
      );
    }
    mtPills.replaceChildren(...pills);
  }
  if (!mtBody) return false;
  const rows: Array<{
    domain: string;
    channel: string;
    flavor: string;
    host: string;
    status: MtStatusEntry | undefined;
  }> =
    contractChannels.length > 0
      ? contractChannels.map((c) => ({
          domain: c.domain,
          channel: c.channel,
          flavor: c.flavor,
          host: c.host,
          status: statusByDomain.get(c.domain),
        }))
      : statusEntries.map((s) => ({
          domain: s.domain,
          channel: s.channel,
          flavor: s.domain === 'gslive' ? 'live' : 'prematch',
          host: s.host,
          status: s,
        }));

  if (rows.length === 0) {
    setNotice(mtBody, 'No Manager Tools channel metadata returned.');
    return false;
  }
  mtBody.className = '';
  const nodes: DomEl[] = [
    buildTable(
      [
        { label: 'Channel' },
        { label: 'Domain' },
        { label: 'Flavor' },
        { label: 'Host' },
        { label: 'Product' },
        { label: 'Manager Tools URL' },
        { label: 'Auth Status' },
        { label: 'Mode' },
        { label: 'Partner' },
        { label: 'Permissions', numeric: true },
      ],
      rows.map((r) => {
        const channelMeta = contractChannels.find((c) => c.domain === r.domain);
        return {
          cells: [
            { text: r.channel },
            { text: r.domain },
            { text: r.flavor },
            { text: r.host },
            { text: channelMeta?.product ?? '—' },
            { text: channelMeta?.managerToolsUrl ?? '—' },
            { text: r.status?.status ?? '—' },
            { text: r.status?.authMode ?? '—' },
            { text: r.status?.partner ?? '—' },
            {
              text:
                r.status?.permissionCount === null || r.status?.permissionCount === undefined
                  ? '—'
                  : fmtInt(r.status.permissionCount),
              numeric: true,
            },
          ],
        };
      }),
    ),
  ];
  if (contractRes.ok) {
    const c = contractRes.data;
    const coverageRows: Array<{
      area: string;
      coverage: string;
    }> = [
      {
        area: 'Channels',
        coverage: `${contractChannels.length} (${contractChannels.map((x) => x.domain).join(', ') || '—'})`,
      },
      {
        area: 'Session',
        coverage: `${fmtInt(c.session?.fields?.length ?? null)} fields`,
      },
      {
        area: 'Permissions',
        coverage: `${fmtInt(c.permissions?.keys?.length ?? null)} keys · ${fmtInt(c.permissions?.featureGates?.length ?? null)} feature gates`,
      },
      {
        area: 'Routes',
        coverage: `${fmtInt(c.routes?.count ?? c.routes?.menuEntries?.length ?? null)} menu routes`,
      },
      {
        area: 'Components',
        coverage: `${fmtInt(c.components?.count ?? null)} components · ${fmtInt(c.components?.moduleCount ?? null)} modules`,
      },
      {
        area: 'Inventory',
        coverage: `${fmtInt(c.inventory?.apiEndpoints?.length ?? null)} API endpoints · ${fmtInt(c.inventory?.ajaxActions?.length ?? null)} ajax actions`,
      },
      {
        area: 'Player signals',
        coverage: `${fmtInt(c.playerSignals?.signals?.length ?? null)} signal contracts`,
      },
      {
        area: 'Customer management',
        coverage: `${fmtInt(c.customerManagement?.entries?.length ?? null)} entries · liveEvents ${fmtInt(c.customerManagement?.liveEvents?.readOnlyActions?.length ?? null)} read / ${fmtInt(c.customerManagement?.liveEvents?.mutatingActions?.length ?? null)} mutate actions`,
      },
      {
        area: 'LP data-service',
        coverage: `${fmtInt(Object.keys(c.lpDataService?.roomContracts ?? {}).length)} room templates · ${fmtInt(c.lpDataService?.socketClientEvents?.length ?? null)} client emits`,
      },
      {
        area: 'Versioning',
        coverage: `${fmtInt(c.versioning?.layers?.length ?? null)} API layers`,
      },
      {
        area: 'Provenance',
        coverage: `asOf ${c.provenance?.asOf ?? c.asOf ?? '—'} · entry ${c.provenance?.latestRevision?.entry ?? '—'}`,
      },
    ];
    const coverageTitle = makeEl('p', 'Contract coverage (verified static repo contract)', 'hint');
    coverageTitle.setAttribute('style', 'margin:14px 0 6px');
    nodes.push(
      coverageTitle,
      buildTable(
        [{ label: 'Contract Area' }, { label: 'Coverage' }],
        coverageRows.map((r) => ({ cells: [{ text: r.area }, { text: r.coverage }] })),
      ),
    );
  }
  mtBody.replaceChildren(...nodes);
  return false;
}

function renderTools(res: FetchOutcome<ToolsResponse>): boolean {
  if (!res.ok) {
    if (mcpPills) {
      mcpPills.replaceChildren(
        makePill(
          res.unauthorized ? 'Auth required' : `HTTP ${res.status}`,
          res.unauthorized ? 'warn' : 'danger',
        ),
      );
    }
    setNotice(mcpBody, res.message);
    return res.unauthorized;
  }
  const tools = res.data.tools ?? [];
  if (mcpPills) {
    mcpPills.replaceChildren(makePill(`${tools.length} tools`, 'success'));
  }
  if (!mcpBody) return false;
  if (tools.length === 0) {
    setNotice(mcpBody, 'No MCP tools registered.');
    return false;
  }
  mcpBody.className = 'tool-grid';
  const cards = tools.map((tool) => {
    const item = makeEl('div', undefined, 'tool-item');
    item.appendChild(makeEl('div', tool.name, 'tool-name'));
    const rawDesc = tool.description ?? '';
    const shortDesc = rawDesc.length > 150 ? `${rawDesc.slice(0, 147)}…` : rawDesc;
    item.appendChild(makeEl('p', shortDesc, 'tool-desc'));
    return item;
  });
  mcpBody.replaceChildren(...cards);
  return false;
}

function renderMcpServers(res: FetchOutcome<McpServersResponse>): boolean {
  if (!res.ok) {
    if (mcpServerPills) {
      mcpServerPills.replaceChildren(
        makePill(
          res.unauthorized ? 'Auth required' : `HTTP ${res.status}`,
          res.unauthorized ? 'warn' : 'danger',
        ),
      );
    }
    setNotice(mcpServerBody, res.message);
    return res.unauthorized;
  }
  const servers = res.data.servers ?? [];
  const ready = servers.filter((s) => s.ready === true).length;
  if (mcpServerPills) {
    mcpServerPills.replaceChildren(
      makePill(
        `${ready}/${servers.length} ready`,
        servers.length > 0 && ready === servers.length ? 'success' : 'warn',
      ),
    );
  }
  if (!mcpServerBody) return false;
  if (servers.length === 0) {
    setNotice(mcpServerBody, 'No MCP servers configured.');
    return false;
  }
  mcpServerBody.className = '';
  const rows = [...servers]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((s) => ({
      cells: [
        { text: s.label },
        { text: s.id },
        { text: s.status ?? (s.ready ? 'ready' : 'unavailable') },
        { text: s.transport ?? '—' },
        { text: s.authMethod ?? (s.requiresToken ? 'token' : '—') },
        { text: s.endpoint ?? '—' },
      ],
    }));
  const table = buildTable(
    [
      { label: 'Server' },
      { label: 'ID' },
      { label: 'Status' },
      { label: 'Transport' },
      { label: 'Auth' },
      { label: 'Endpoint' },
    ],
    rows,
  );
  const updatedAt = res.data.updatedAt;
  if (updatedAt) {
    const note = makeEl('p', `Catalog updated ${updatedAt}`, 'hint');
    mcpServerBody.replaceChildren(table, note);
  } else {
    mcpServerBody.replaceChildren(table);
  }
  return false;
}

interface LiveConnectionsTelemetry {
  pendingRequests: number | null;
  pendingWebSockets: number | null;
  auditSubscribers: number | null;
  development: boolean | null;
  serverUrl: string | null;
}

type ConnectionsResponse = {
  [K in keyof LiveConnectionsTelemetry]?:
    Exclude<LiveConnectionsTelemetry[K], null> | (K extends 'serverUrl' ? null : never);
};

const liveTelemetry: LiveConnectionsTelemetry = {
  pendingRequests: null,
  pendingWebSockets: null,
  auditSubscribers: null,
  development: null,
  serverUrl: null,
};

function renderServerTelemetry(patch?: Partial<LiveConnectionsTelemetry>): void {
  if (patch) {
    if (patch.pendingRequests !== undefined) liveTelemetry.pendingRequests = patch.pendingRequests;
    if (patch.pendingWebSockets !== undefined) {
      liveTelemetry.pendingWebSockets = patch.pendingWebSockets;
    }
    if (patch.auditSubscribers !== undefined) {
      liveTelemetry.auditSubscribers = patch.auditSubscribers;
    }
    if (patch.development !== undefined) liveTelemetry.development = patch.development;
    if (patch.serverUrl !== undefined) liveTelemetry.serverUrl = patch.serverUrl;
  }
  if (!telemetryPills) return;
  const pills = [
    makePill(`Pending HTTP: ${fmtInt(liveTelemetry.pendingRequests)}`, 'info'),
    makePill(
      `WS Clients: ${fmtInt(liveTelemetry.pendingWebSockets)}`,
      (liveTelemetry.pendingWebSockets ?? 0) > 0 ? 'success' : 'muted',
    ),
    makePill(
      `Audit Subs: ${fmtInt(liveTelemetry.auditSubscribers)}`,
      (liveTelemetry.auditSubscribers ?? 0) > 0 ? 'success' : 'muted',
    ),
  ];
  if (typeof liveTelemetry.development === 'boolean') {
    pills.push(
      makePill(
        liveTelemetry.development ? 'mode: dev' : 'mode: prod',
        liveTelemetry.development ? 'info' : 'muted',
      ),
    );
  }
  telemetryPills.replaceChildren(...pills);
}

async function refreshPanels(): Promise<void> {
  if (dataBadge) {
    dataBadge.textContent = 'Refreshing…';
    dataBadge.setAttribute('data-state', 'info');
  }
  const [
    domainsRes,
    invRes,
    mtStatusRes,
    mtContractRes,
    toolsRes,
    mcpServersRes,
    connRes,
    healthRes,
  ] = await Promise.all([
    fetchApiJson<DomainsResponse>('/api/domains'),
    fetchApiJson<InventoryResponse>('/api/data-inventory'),
    fetchApiJson<MtStatusResponse>('/api/manager-tools?action=status'),
    fetchApiJson<MtContractResponse>('/api/manager-tools/contract?topic=all'),
    fetchApiJson<ToolsResponse>('/api/tools'),
    fetchApiJson<McpServersResponse>('/api/mcp'),
    fetchApiJson<ConnectionsResponse>('/api/connections'),
    fetchApiJson<HealthResponse>('/api/health'),
  ]);

  if (connRes.ok) {
    renderServerTelemetry({
      pendingRequests: connRes.data.pendingRequests ?? null,
      pendingWebSockets: connRes.data.pendingWebSockets ?? null,
      auditSubscribers: connRes.data.auditSubscribers ?? null,
      development: typeof connRes.data.development === 'boolean' ? connRes.data.development : null,
      serverUrl: connRes.data.serverUrl ?? null,
    });
  }

  const unauthFlags = [
    renderFreshness(healthRes),
    renderDomains(domainsRes),
    renderRollup(domainsRes),
    renderInventory(invRes),
    renderManagerTools(mtStatusRes, mtContractRes),
    renderTools(toolsRes),
    renderMcpServers(mcpServersRes),
  ];
  const anyUnauth = unauthFlags.some(Boolean);
  const allOk =
    healthRes.ok &&
    domainsRes.ok &&
    invRes.ok &&
    mtStatusRes.ok &&
    mtContractRes.ok &&
    toolsRes.ok &&
    mcpServersRes.ok;
  const snapshotStatus = healthRes.ok
    ? (healthRes.data.dataStatus ?? (healthRes.data.stale ? 'stale' : 'fresh'))
    : null;

  if (dataBadge) {
    if (!healthRes.ok) {
      if (anyUnauth) {
        dataBadge.textContent = 'API Key Needed';
        dataBadge.setAttribute('data-state', 'warn');
      } else {
        dataBadge.textContent = 'Snapshot Status Unavailable';
        dataBadge.setAttribute('data-state', 'warn');
      }
    } else if (snapshotStatus === 'missing') {
      dataBadge.textContent = 'Snapshot Missing';
      dataBadge.setAttribute('data-state', 'warn');
    } else if (snapshotStatus === 'stale') {
      dataBadge.textContent = 'Snapshot Stale';
      dataBadge.setAttribute('data-state', 'warn');
    } else if (allOk) {
      dataBadge.textContent = 'Fresh · Panels Live';
      dataBadge.setAttribute('data-state', 'success');
    } else if (anyUnauth) {
      dataBadge.textContent = 'API Key Needed';
      dataBadge.setAttribute('data-state', 'warn');
    } else {
      dataBadge.textContent = 'Partial Data';
      dataBadge.setAttribute('data-state', 'warn');
    }
  }
  if (authNote) {
    authNote.textContent = anyUnauth
      ? 'Unauthorized (401/403). Paste your X-API-Key above (kept in sessionStorage only).'
      : activeApiKey
        ? 'Using session-only X-API-Key header.'
        : 'Authenticated via same-origin session (or no API key required).';
  }
}

if (saveKeyBtn) {
  saveKeyBtn.addEventListener('click', () => {
    activeApiKey = apiKeyInput?.value.trim() ?? '';
    try {
      if (activeApiKey) sessionStorage.setItem(SESSION_API_KEY, activeApiKey);
      else sessionStorage.removeItem(SESSION_API_KEY);
    } catch {
      // Ignore storage restrictions.
    }
    void refreshPanels();
  });
}

if (clearKeyBtn) {
  clearKeyBtn.addEventListener('click', () => {
    activeApiKey = '';
    if (apiKeyInput) apiKeyInput.value = '';
    try {
      sessionStorage.removeItem(SESSION_API_KEY);
    } catch {
      // Ignore storage restrictions.
    }
    void refreshPanels();
  });
}

if (refreshBtn) {
  refreshBtn.addEventListener('click', () => {
    void refreshPanels();
  });
}

void refreshPanels();

const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsUrl = `${proto}//${location.host}/ws${location.search}`;
const events: string[] = [];
let retryDelayMs = 1000;

function appendLog(line: string): void {
  events.push(line);
  if (logEl) logEl.textContent = events.slice(-12).join('\n');
}

function connectWs(): void {
  const ws = new WebSocket(wsUrl);
  ws.addEventListener('open', () => {
    retryDelayMs = 1000;
    if (badge) {
      badge.textContent = 'WebSocket Online';
      badge.setAttribute('data-state', 'success');
    }
    appendLog(`[open] connected to ${wsUrl}`);
    ws.send(JSON.stringify({ type: 'status' }));
  });
  ws.addEventListener('message', (ev) => {
    const raw = String(ev.data);
    appendLog(`[msg] ${raw}`);
    try {
      const msg = JSON.parse(raw) as {
        type?: string;
        clients?: number;
        auditSubscribers?: number;
        pendingRequests?: number;
        development?: boolean;
        serverUrl?: string | null;
      };
      if (msg.type === 'connected' || msg.type === 'status') {
        renderServerTelemetry({
          ...(typeof msg.clients === 'number' ? { pendingWebSockets: msg.clients } : {}),
          ...(typeof msg.auditSubscribers === 'number'
            ? { auditSubscribers: msg.auditSubscribers }
            : {}),
          ...(typeof msg.pendingRequests === 'number'
            ? { pendingRequests: msg.pendingRequests }
            : {}),
          ...(typeof msg.development === 'boolean' ? { development: msg.development } : {}),
          ...(msg.serverUrl !== undefined ? { serverUrl: msg.serverUrl } : {}),
        });
      }
    } catch {
      // Non-JSON WS frame; keep raw log only.
    }
  });
  ws.addEventListener('close', () => {
    const waitSec = Math.round(retryDelayMs / 1000);
    if (badge) {
      badge.textContent = `Reconnecting (${waitSec}s)…`;
      badge.setAttribute('data-state', 'warn');
    }
    appendLog(`[close] disconnected; reconnecting in ${waitSec}s`);
    setTimeout(connectWs, retryDelayMs);
    retryDelayMs = Math.min(15_000, retryDelayMs * 2);
  });
}

connectWs();
