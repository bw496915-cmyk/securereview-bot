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
const inventoryPills = document.getElementById('inventory-pills');
const inventoryBody = document.getElementById('inventory-body');
const mtPills = document.getElementById('mt-pills');
const mtBody = document.getElementById('mt-body');
const mcpPills = document.getElementById('mcp-pills');
const mcpBody = document.getElementById('mcp-body');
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

interface RollupRow {
  platform: string;
  domain: string;
  flavor: string | null;
  isSubtotal: boolean;
  isGrandTotal: boolean;
  tickets: number | null;
  legs: number | null;
  wagers: number | null;
  players: number | null;
  flagged: number;
  flaggedCountMode: string;
  issues: number;
  legsPerTicket: number | null;
}

interface DomainsResponse {
  updatedAt?: string | null;
  platformRollup?: {
    rows?: RollupRow[];
    ganchrow?: { flaggedCountMode?: string };
  };
}

interface InventoryRow {
  id: string;
  label: string;
  kind: string;
  exists: boolean;
  fileCount: number;
  totalBytes: number;
  newestFile: string | null;
  ageSec: number | null;
  stale: boolean;
}

interface InventoryResponse {
  totals?: {
    directoriesPresent: number;
    directoriesTotal: number;
    fileCount: number;
    totalBytes: number;
    staleDirectories: number;
  };
  intake?: InventoryRow[];
  reports?: InventoryRow;
  freshness?: {
    coherent: boolean;
    maxSkewSec: number;
    thresholdSec: number;
  };
  warnings?: string[];
}

interface MtStatusEntry {
  domain: string;
  channel: string;
  host: string;
  status: string;
  authMode: string;
  partner: string | null;
  permissionCount: number | null;
  hasStoredSession: boolean;
}

interface MtStatusResponse {
  auth?: MtStatusEntry[];
  domains?: MtStatusEntry[];
  sessions?: MtStatusEntry[];
}

interface MtContractChannel {
  domain: string;
  channel: string;
  host: string;
  flavor: string;
  product: string;
}

interface MtContractResponse {
  contractVersion?: number;
  version?: number;
  channels?: MtContractChannel[];
}

interface ToolDef {
  name: string;
  description?: string;
}

interface ToolsResponse {
  tools?: ToolDef[];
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
  if (rollupPills) {
    rollupPills.replaceChildren(
      makePill(`${rows.length} rows`, 'info'),
      makePill(`flagged: ${mode}`, mode === 'unique' ? 'success' : 'muted'),
    );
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
      { label: 'Tickets', numeric: true },
      { label: 'Legs', numeric: true },
      { label: 'Wagers', numeric: true },
      { label: 'Players', numeric: true },
      { label: 'Flagged', numeric: true },
      { label: 'Issues', numeric: true },
      { label: 'Legs/Tkt', numeric: true },
    ],
    rows.map((r) => ({
      className: r.isGrandTotal ? 'is-total' : r.isSubtotal ? 'is-subtotal' : undefined,
      cells: [
        { text: r.platform },
        { text: r.domain },
        { text: r.flavor ?? '—' },
        { text: fmtInt(r.tickets), numeric: true },
        { text: fmtInt(r.legs), numeric: true },
        { text: fmtInt(r.wagers), numeric: true },
        { text: fmtInt(r.players), numeric: true },
        { text: fmtInt(r.flagged), numeric: true },
        { text: fmtInt(r.issues), numeric: true },
        { text: r.legsPerTicket === null ? '—' : r.legsPerTicket.toFixed(2), numeric: true },
      ],
    })),
  );
  rollupBody.replaceChildren(table);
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
  const fresh = res.data.freshness;
  const allRows: InventoryRow[] = [
    ...(res.data.intake ?? []),
    ...(res.data.reports ? [res.data.reports] : []),
  ];
  if (inventoryPills) {
    const pills: DomEl[] = [];
    if (fresh) {
      pills.push(
        makePill(
          fresh.coherent ? 'Freshness OK' : `Skew ${fresh.maxSkewSec}s`,
          fresh.coherent ? 'success' : 'warn',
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
          { text: !row.exists ? 'missing' : row.stale ? 'stale' : 'ok' },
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
  mtBody.replaceChildren(
    buildTable(
      [
        { label: 'Channel' },
        { label: 'Domain' },
        { label: 'Flavor' },
        { label: 'Host' },
        { label: 'Auth Status' },
        { label: 'Mode' },
        { label: 'Partner' },
        { label: 'Permissions', numeric: true },
      ],
      rows.map((r) => ({
        cells: [
          { text: r.channel },
          { text: r.domain },
          { text: r.flavor },
          { text: r.host },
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
      })),
    ),
  );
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

interface ConnectionsResponse {
  pendingRequests?: number;
  pendingWebSockets?: number;
  auditSubscribers?: number;
  development?: boolean;
  serverUrl?: string | null;
}

interface TelemetrySnapshot {
  pendingRequests: number | null;
  pendingWebSockets: number | null;
  auditSubscribers: number | null;
  development: boolean | null;
  serverUrl: string | null;
}

const liveTelemetry: TelemetrySnapshot = {
  pendingRequests: null,
  pendingWebSockets: null,
  auditSubscribers: null,
  development: null,
  serverUrl: null,
};

function renderServerTelemetry(patch?: Partial<TelemetrySnapshot>): void {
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
  const [domainsRes, invRes, mtStatusRes, mtContractRes, toolsRes, connRes] = await Promise.all([
    fetchApiJson<DomainsResponse>('/api/domains'),
    fetchApiJson<InventoryResponse>('/api/data-inventory'),
    fetchApiJson<MtStatusResponse>('/api/manager-tools?action=status'),
    fetchApiJson<MtContractResponse>('/api/manager-tools/contract?topic=channels'),
    fetchApiJson<ToolsResponse>('/api/tools'),
    fetchApiJson<ConnectionsResponse>('/api/connections'),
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
    renderRollup(domainsRes),
    renderInventory(invRes),
    renderManagerTools(mtStatusRes, mtContractRes),
    renderTools(toolsRes),
  ];
  const anyUnauth = unauthFlags.some(Boolean);
  const allOk = domainsRes.ok && invRes.ok && mtStatusRes.ok && mtContractRes.ok && toolsRes.ok;

  if (dataBadge) {
    if (allOk) {
      dataBadge.textContent = 'Panels Live';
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
