import { type FSWatcher, watch } from 'node:fs';
import { join, resolve } from 'node:path';

import { getStaticAppLogoPng, getStaticFaviconIco } from '../src/audit/domain-art.ts';
import { loadOrCreateMiniAppApiKey } from '../src/bot/miniapp-api-key.ts';
import { createServerErrorResponse } from '../src/bot/server-error.ts';
import statusPage from '../src/bot/status-page.html';
import {
  type AuditBotStore,
  loadAuditBotStore,
  loadWatchlist,
  saveWatchlist,
} from '../src/bot/store.ts';
import {
  buildAllowedWebSocketOrigins,
  buildLocalSessionCookie,
  buildMiniAppManifest,
  createMiniAppFetchHandler,
  isAllowedWebSocketOrigin,
  type MiniAppWsClientData,
} from '../src/bot/webapp.ts';
import { DASHBOARD_COMPILED_CSS } from '../src/core/compiled-css.generated.ts';
import { replaceSetCookieHeader, upsertRequestCookieHeader } from '../src/core/cookie-jar.ts';
import {
  DEFAULT_DEV_SERVER_PORT,
  DEFAULT_MINIAPP_HOST,
  resolveConfiguredPort,
} from '../src/core/route-contracts.ts';
import { checkBrandingShowcaseDrift, writeBrandingArtifacts } from './build-branding-showcase.ts';
import { GENERATED_CSS_REL_PATH, renderCompiledCssModule } from './build-css.ts';

/**
 * Standalone Bun UI dev server (zero Telegram token, poller lock, or SSH tunnel).
 *
 * Run with:
 *   bun --hot scripts/dev-server.ts
 *
 * Features:
 * - Reuses one bound Bun.serve socket across --hot reloads (no EADDRINUSE).
 * - Watches src/bot/styles & src/audit/styles and rebuilds compiled-css.generated.ts only on diff.
 * - Watches scripts/build-branding-showcase.ts and rebuilds docs/architecture/branding-showcase.html only on diff.
 * - Injects live DASHBOARD_COMPILED_CSS into GET /reports/index.html so dashboard.css edits appear immediately.
 * - Exposes /__dev/events SSE and auto-reloads open HTML tabs when CSS/TS/showcase updates land.
 */

const PROJECT_ROOT = resolve(import.meta.dirname, '..');

function parsePortArg(): number {
  const flag = process.argv.find((arg) => arg.startsWith('--port='));
  const raw = flag ? flag.slice('--port='.length) : process.env.DEV_PORT;
  return resolveConfiguredPort(raw, DEFAULT_DEV_SERVER_PORT);
}

function getOutDir(): string {
  return process.env.AUDIT_OUT_DIR?.trim() || join(PROJECT_ROOT, 'reports', 'audit', 'latest');
}
function getWatchlistPath(): string {
  return process.env.BOT_WATCHLIST_PATH?.trim() || join(PROJECT_ROOT, 'data', 'bot-watchlist.json');
}
const API_KEY_PATH = join(PROJECT_ROOT, 'data', 'miniapp-api-key.txt');
const NO_WATCH = process.argv.includes('--no-watch');
const NO_RELOAD = process.argv.includes('--no-reload');

interface DevGlobals {
  __srDevServer?: Bun.Server<MiniAppWsClientData>;
  __srDevStore?: AuditBotStore;
  __srDevWatchlist?: string[];
  __srDevApiKey?: string;
  __srDevWatchers?: FSWatcher[];
  __srDevClients?: Set<ReadableStreamDefaultController<Uint8Array>>;
  __srDevVersion?: number;
  __srDevReloadTimer?: ReturnType<typeof setTimeout>;
  __srDevHandler?: (req: Request, server: Bun.Server<MiniAppWsClientData>) => Promise<Response>;
  __srDevSignalsInstalled?: boolean;
}

const g = globalThis as typeof globalThis & DevGlobals;
const encoder = new TextEncoder();

if (!g.__srDevClients) g.__srDevClients = new Set();
g.__srDevVersion = (g.__srDevVersion ?? 0) + 1;

function broadcastReload(reason: string): void {
  const clients = g.__srDevClients;
  if (!clients || clients.size === 0) return;
  const payload = encoder.encode(`data: ${JSON.stringify({ reason, v: g.__srDevVersion })}\n\n`);
  for (const controller of clients) {
    try {
      controller.enqueue(payload);
    } catch {
      clients.delete(controller);
    }
  }
}

function scheduleReload(reason: string): void {
  if (g.__srDevReloadTimer) clearTimeout(g.__srDevReloadTimer);
  g.__srDevReloadTimer = setTimeout(() => {
    broadcastReload(reason);
  }, 80);
}

const LIVE_RELOAD_SNIPPET = `<script>(function(){if(window.__srDevEs)return;try{var es=window.__srDevEs=new EventSource('/__dev/events');es.onmessage=function(){location.reload();};}catch(e){}})();</script>`;

function injectLiveReload(html: string): string {
  if (NO_RELOAD) return html;
  const idx = html.lastIndexOf('</body>');
  if (idx === -1) return html + LIVE_RELOAD_SNIPPET;
  return html.slice(0, idx) + LIVE_RELOAD_SNIPPET + html.slice(idx);
}

function patchDashboardCssLive(html: string): string {
  const start = html.indexOf('<style>');
  const end = start === -1 ? -1 : html.indexOf('</style>', start);
  if (start === -1 || end === -1) return html;
  return html.slice(0, start + '<style>'.length) + DASHBOARD_COMPILED_CSS + html.slice(end);
}

async function ensureDevState(): Promise<{
  store: AuditBotStore;
  apiKey: string;
}> {
  if (!g.__srDevStore) {
    const outDir = getOutDir();
    console.log(`[dev-server] Loading local snapshot from ${outDir} ...`);
    g.__srDevStore = await loadAuditBotStore(outDir);
  }
  if (!g.__srDevWatchlist) {
    g.__srDevWatchlist = await loadWatchlist(getWatchlistPath()).catch(() => []);
  }
  if (g.__srDevApiKey === undefined) {
    const envKey = process.env.MINIAPP_API_KEY?.trim();
    if (envKey) {
      g.__srDevApiKey = envKey;
    } else {
      g.__srDevApiKey = await loadOrCreateMiniAppApiKey(API_KEY_PATH);
    }
  }
  return { store: g.__srDevStore, apiKey: g.__srDevApiKey };
}

async function rebuildCssIfChanged(): Promise<boolean> {
  const outPath = resolve(PROJECT_ROOT, GENERATED_CSS_REL_PATH);
  const expected = await renderCompiledCssModule(PROJECT_ROOT);
  const outFile = Bun.file(outPath);
  const current = (await outFile.exists()) ? await outFile.text() : '';
  if (current === expected) return false;
  await Bun.write(outPath, expected);
  console.log(
    `[dev-server] Rebuilt ${GENERATED_CSS_REL_PATH} (${expected.length.toLocaleString('en-US')} B)`,
  );
  return true;
}

async function rebuildShowcaseIfChanged(): Promise<boolean> {
  const drift = await checkBrandingShowcaseDrift(PROJECT_ROOT);
  if (drift.ok) return false;
  await writeBrandingArtifacts(PROJECT_ROOT);
  console.log(`[dev-server] Rebuilt branding artifacts (${drift.diverging.join(', ')})`);
  return true;
}

function closeWatchers(): void {
  for (const w of g.__srDevWatchers ?? []) {
    try {
      w.close();
    } catch {
      // Ignore already-closed watcher.
    }
  }
  g.__srDevWatchers = [];
}

function setupWatchers(): void {
  closeWatchers();
  if (NO_WATCH) return;

  const watchers: FSWatcher[] = [];
  let cssTimer: ReturnType<typeof setTimeout> | undefined;
  let showcaseTimer: ReturnType<typeof setTimeout> | undefined;

  const triggerCss = () => {
    if (cssTimer) clearTimeout(cssTimer);
    cssTimer = setTimeout(() => {
      rebuildCssIfChanged()
        .then((changed) => {
          if (changed) scheduleReload('css');
        })
        .catch((err) => {
          console.error(
            '[dev-server] CSS rebuild failed:',
            err instanceof Error ? err.message : err,
          );
        });
    }, 120);
  };

  const triggerShowcase = () => {
    if (showcaseTimer) clearTimeout(showcaseTimer);
    showcaseTimer = setTimeout(() => {
      rebuildShowcaseIfChanged()
        .then((changed) => {
          if (changed) scheduleReload('showcase');
        })
        .catch((err) => {
          console.error(
            '[dev-server] Showcase rebuild failed:',
            err instanceof Error ? err.message : err,
          );
        });
    }, 150);
  };

  for (const dir of ['src/bot/styles', 'src/audit/styles']) {
    try {
      watchers.push(
        watch(resolve(PROJECT_ROOT, dir), (_event, filename) => {
          if (!filename || filename.endsWith('.css')) triggerCss();
        }),
      );
    } catch {
      // Optional directory.
    }
  }

  try {
    watchers.push(
      watch(resolve(PROJECT_ROOT, 'scripts', 'build-branding-showcase.ts'), () => {
        triggerShowcase();
      }),
    );
  } catch {
    // Optional watcher.
  }

  g.__srDevWatchers = watchers;
}

const devPort = parsePortArg();
const { apiKey } = await ensureDevState();

const appFetch = createMiniAppFetchHandler({
  port: devPort,
  hostname: '127.0.0.1',
  apiKey,
  getStore: () => g.__srDevStore!,
  getWatchlist: () => g.__srDevWatchlist ?? [],
  getWsClientCount: () => g.__srDevServer?.pendingWebSockets ?? 0,
  getPendingRequests: () => g.__srDevServer?.pendingRequests ?? 0,
  getPendingWebSockets: () => g.__srDevServer?.pendingWebSockets ?? 0,
  getAuditSubscriberCount: () => g.__srDevServer?.subscriberCount('audit') ?? 0,
  getServerDevelopment: () => g.__srDevServer?.development ?? true,
  getServerUrl: () => g.__srDevServer?.url.origin ?? null,
  addWatch: async (id) => {
    g.__srDevWatchlist = await saveWatchlist(getWatchlistPath(), [
      ...(g.__srDevWatchlist ?? []),
      id,
    ]);
    return g.__srDevWatchlist;
  },
  removeWatch: async (id) => {
    const upper = id.trim().toUpperCase();
    g.__srDevWatchlist = await saveWatchlist(
      getWatchlistPath(),
      (g.__srDevWatchlist ?? []).filter((x) => x !== upper),
    );
    return g.__srDevWatchlist;
  },
  runAuditAndReload: async () => {
    g.__srDevStore = await loadAuditBotStore(getOutDir());
    broadcastReload('audit');
  },
});

function patchDevCsp(headers: Headers): void {
  const csp = headers.get('content-security-policy');
  if (!csp || NO_RELOAD) return;
  const directives = csp
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
  const ensureToken = (name: string, token: string) => {
    const idx = directives.findIndex((d) => d === name || d.startsWith(name + ' '));
    if (idx === -1) {
      directives.push(token === "'self'" ? `${name} 'self'` : `${name} 'self' ${token}`);
    } else if (!directives[idx]!.includes(token)) {
      directives[idx] = `${directives[idx]} ${token}`;
    }
  };
  ensureToken('connect-src', "'self'");
  ensureToken('script-src', "'unsafe-inline'");
  headers.set('content-security-policy', directives.join('; '));
}

const BRANDING_SHOWCASE_PATH = resolve(
  PROJECT_ROOT,
  'docs',
  'architecture',
  'branding-showcase.html',
);
const MODULE_MAP_PATH = resolve(PROJECT_ROOT, 'docs', 'architecture', 'module-map.html');
const STATIC_HTML_DOC_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

function makeStaticBrandResponse(asset: {
  bytes: Uint8Array;
  contentType: string;
  etag: string;
}): Response {
  return new Response(new Uint8Array(asset.bytes), {
    headers: {
      'content-type': asset.contentType,
      'cache-control': 'public, max-age=86400, stale-while-revalidate=604800',
      etag: asset.etag,
      'x-content-type-options': 'nosniff',
    },
  });
}

function makeStaticHtmlFileResponse(filePath: string): Response {
  return new Response(Bun.file(filePath), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-security-policy': STATIC_HTML_DOC_CSP,
    },
  });
}

function buildDevRoutes() {
  const staticLogoPng = getStaticAppLogoPng();
  const staticFaviconIco = getStaticFaviconIco();
  const allowedWsOrigins = buildAllowedWebSocketOrigins();
  const methodNotAllowed = (allow: string) =>
    new Response(null, { status: 405, headers: { allow } });
  const makeStaticGetHeadRoute = (res: Response) => ({
    GET: res,
    OPTIONS: new Response(null, { status: 204 }),
    POST: methodNotAllowed('GET, HEAD, OPTIONS'),
    PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
    PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
    DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
  });
  return {
    '/status': statusPage,
    '/health': makeStaticGetHeadRoute(
      new Response('OK', {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
    ),
    '/ready': makeStaticGetHeadRoute(
      new Response('Ready', {
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-ready': '1' },
      }),
    ),
    '/manifest.webmanifest': makeStaticGetHeadRoute(
      new Response(JSON.stringify(buildMiniAppManifest()), {
        headers: {
          'content-type': 'application/manifest+json; charset=utf-8',
          'cache-control': 'public, max-age=300',
          'x-content-type-options': 'nosniff',
        },
      }),
    ),
    '/logo.png': makeStaticGetHeadRoute(makeStaticBrandResponse(staticLogoPng)),
    '/brand/logo.png': makeStaticGetHeadRoute(makeStaticBrandResponse(staticLogoPng)),
    '/apple-touch-icon.png': makeStaticGetHeadRoute(makeStaticBrandResponse(staticLogoPng)),
    '/favicon.ico': makeStaticGetHeadRoute(makeStaticBrandResponse(staticFaviconIco)),
    '/brand/showcase': NO_RELOAD
      ? makeStaticGetHeadRoute(makeStaticHtmlFileResponse(BRANDING_SHOWCASE_PATH))
      : (req: Request, server: Bun.Server<MiniAppWsClientData>) => g.__srDevHandler!(req, server),
    '/architecture/module-map': NO_RELOAD
      ? makeStaticGetHeadRoute(makeStaticHtmlFileResponse(MODULE_MAP_PATH))
      : (req: Request, server: Bun.Server<MiniAppWsClientData>) => g.__srDevHandler!(req, server),
    '/ws': (req: Request, server: Bun.Server<MiniAppWsClientData>) => {
      if (!isAllowedWebSocketOrigin(req, allowedWsOrigins)) {
        return new Response('Forbidden origin', { status: 403 });
      }
      const remoteIp = server.requestIP(req)?.address ?? '127.0.0.1';
      if (server.upgrade(req, { data: { connectedAt: Date.now(), remoteIp } })) {
        return undefined;
      }
      return new Response('WebSocket upgrade failed', { status: 400 });
    },
    '/__dev/events': (req: Request, server: Bun.Server<MiniAppWsClientData>) => {
      server.timeout(req, 0);
      let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          ctrl = controller;
          g.__srDevClients!.add(controller);
          controller.enqueue(encoder.encode(`: connected v=${g.__srDevVersion}\n\n`));
        },
        cancel() {
          if (ctrl) g.__srDevClients!.delete(ctrl);
        },
      });
      return new Response(stream, {
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        },
      });
    },
  };
}

const devWebsocket: Bun.WebSocketHandler<MiniAppWsClientData> = {
  data: {} as MiniAppWsClientData,
  idleTimeout: 120,
  perMessageDeflate: true,
  sendPings: true,
  open(ws) {
    ws.subscribe('audit');
    ws.send(
      JSON.stringify({
        type: 'connected',
        channel: 'audit',
        subscriptions: [...ws.subscriptions],
        clients: g.__srDevServer?.pendingWebSockets ?? 1,
        auditSubscribers: g.__srDevServer?.subscriberCount('audit') ?? 1,
        connectedAt: ws.data?.connectedAt ?? null,
        serverTime: new Date().toISOString(),
      }),
    );
  },
  message(ws, message) {
    try {
      const parsed = JSON.parse(String(message)) as { type?: string };
      if (parsed.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', serverTime: new Date().toISOString() }));
      } else if (parsed.type === 'status') {
        ws.send(
          JSON.stringify({
            type: 'status',
            clients: g.__srDevServer?.pendingWebSockets ?? 1,
            auditSubscribers: g.__srDevServer?.subscriberCount('audit') ?? 1,
            pendingRequests: g.__srDevServer?.pendingRequests ?? 0,
            connectedAt: ws.data?.connectedAt ?? null,
            development: g.__srDevServer?.development ?? true,
            serverUrl: g.__srDevServer?.url.origin ?? null,
            subscriptions: [...ws.subscriptions],
            serverTime: new Date().toISOString(),
          }),
        );
      }
    } catch {
      // Ignore malformed dev ping.
    }
  },
};

const devHandler = async (
  req: Request,
  _server: Bun.Server<MiniAppWsClientData>,
): Promise<Response> => {
  const url = new URL(req.url);

  const wantsHtml =
    req.method === 'GET' &&
    (url.pathname === '/' ||
      url.pathname.endsWith('/') ||
      url.pathname.endsWith('.html') ||
      url.pathname === '/brand/showcase' ||
      url.pathname === '/architecture/module-map');
  const accept = (req.headers.get('accept') ?? '').toLowerCase();
  const isReportHtmlNavigation =
    req.method === 'GET' &&
    url.pathname.startsWith('/reports/') &&
    (url.pathname.endsWith('.html') ||
      accept.includes('text/html') ||
      (req.headers.get('sec-fetch-mode') ?? '').toLowerCase() === 'navigate');
  // Dev server is a loopback-only UI surface. Mirror the production loopback local
  // session bootstrap for API/report requests so direct /status panel fetches work
  // without pasting the persisted API key, while proxied requests stay unauthenticated.
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(
    (req.headers.get('host') ?? '').trim().toLowerCase(),
  );
  const viaProxy = Boolean(
    req.headers.get('x-forwarded-for') ||
    req.headers.get('forwarded') ||
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-real-ip'),
  );
  const isLocalDevRequest = localHost && !viaProxy;
  let upstreamReq = req;
  if ((isReportHtmlNavigation || isLocalDevRequest) && apiKey) {
    const reqHeaders = new Headers(upstreamReq.headers);
    reqHeaders.set(
      'cookie',
      upsertRequestCookieHeader(reqHeaders.get('cookie'), buildLocalSessionCookie(apiKey)),
    );
    upstreamReq = new Request(req.url, { method: req.method, headers: reqHeaders });
  }
  if (wantsHtml && upstreamReq.headers.has('accept-encoding')) {
    const reqHeaders = new Headers(upstreamReq.headers);
    reqHeaders.delete('accept-encoding');
    upstreamReq = new Request(req.url, { method: req.method, headers: reqHeaders });
  }
  const res = await appFetch(upstreamReq);
  const contentType = res.headers.get('content-type') ?? '';
  if (req.method !== 'GET' || !contentType.includes('text/html') || res.status !== 200) {
    return res;
  }

  let html = await res.text();
  if (
    url.pathname === '/reports/index.html' ||
    url.pathname === '/reports/audit/latest/index.html'
  ) {
    html = patchDashboardCssLive(html);
  }
  html = injectLiveReload(html);

  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.delete('accept-ranges');
  headers.delete('etag');
  headers.set('cache-control', 'no-store');
  if (isReportHtmlNavigation && apiKey) {
    replaceSetCookieHeader(headers, buildLocalSessionCookie(apiKey));
  }
  patchDevCsp(headers);
  return new Response(html, { status: res.status, headers });
};

function devServerError(error: unknown): Response {
  return createServerErrorResponse(error, {
    logLabel: 'dev-server',
    development: true,
  });
}

g.__srDevHandler = (req, server) => devHandler(req, server);
setupWatchers();

if (!g.__srDevServer) {
  g.__srDevServer = Bun.serve({
    port: devPort,
    hostname: DEFAULT_MINIAPP_HOST,
    development: true,
    idleTimeout: 30,
    routes: buildDevRoutes(),
    fetch(req, server) {
      return g.__srDevHandler!(req, server);
    },
    error: devServerError,
    websocket: devWebsocket,
  });
  console.log(
    `[dev-server] Bun UI dev server ready at ${g.__srDevServer.url.origin} (no Telegram bot/tunnel/lock)`,
  );
  console.log(
    `[dev-server] Surfaces: /  |  /health  |  /ready  |  /status  |  /architecture/module-map  |  /brand/showcase  |  /reports/index.html (live dashboard.css)`,
  );
} else {
  g.__srDevServer.reload({
    routes: buildDevRoutes(),
    fetch(req, server) {
      return g.__srDevHandler!(req, server);
    },
    error: devServerError,
    websocket: devWebsocket,
  });
  console.log(`[dev-server] Hot-reloaded routes, handlers & ws (v${g.__srDevVersion})`);
  scheduleReload('hmr');
}

if (!g.__srDevSignalsInstalled) {
  g.__srDevSignalsInstalled = true;
  const shutdownDevServer = (): void => {
    if (g.__srDevReloadTimer) {
      clearTimeout(g.__srDevReloadTimer);
      g.__srDevReloadTimer = undefined;
    }
    closeWatchers();
    void g.__srDevServer?.stop(true);
    process.exit(0);
  };
  process.once('SIGINT', shutdownDevServer);
  process.once('SIGTERM', shutdownDevServer);
}
