import { timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { normalize, resolve } from 'node:path';
import { brotliCompressSync } from 'node:zlib';

import type { Serve } from 'bun';

import { AUDIT_TOOL_DEFINITIONS } from '../audit/audit-tool-definitions.ts';
import {
  AuditToolInputError,
  callAuditTool,
  queryAuditPolicy,
  queryLookalikes,
  queryPlayerProfile,
  querySliceAnalytics,
} from '../audit/audit-tools.ts';
import { createCachedAuditZipResponder } from '../audit/bun-native.ts';
import { buildDataCompletenessAudit } from '../audit/data-completeness.ts';
import {
  getStaticAppLogoPng,
  getStaticFaviconIco,
  matchesIfNoneMatch,
  renderAppIconImage,
  renderDomainBadgeImage,
} from '../audit/domain-art.ts';
import { allBrandMapFields } from '../audit/domain-ratings.ts';
import {
  APP_BRAND_VIEW,
  AUDIT_DOMAIN_BRANDING,
  AUDIT_DOMAIN_LIST,
  AUDIT_DOMAIN_TABS,
  getDomainAdapter,
  managerToolsBetHistoryUrl,
  normalizeAuditDomain,
} from '../audit/domains.ts';
import {
  buildFantasy402ManualSummary,
  getFantasy402PitfallsForRemediations,
  getFantasy402RemediationForRules,
} from '../audit/fantasy402-manual.ts';
import { isFantasy402LivePaused } from '../audit/fantasy402.ts';
import {
  computeSnapshotFreshness,
  detectPerDomainSnapshotSkew,
  type DomainSnapshotSkewInput,
  type DomainSnapshotSkewReport,
} from '../audit/freshness.ts';
import { buildGroundingAccounting } from '../audit/grounding.ts';
import { safeFileName, sanitizeDisplaySourcePath } from '../audit/html.ts';
import { buildPlatformRollup } from '../audit/platform-rollup.ts';
import { resolveAuditPolicy, tierForScore } from '../audit/policy.ts';
import { baseStemOf } from '../audit/profiling-data.ts';
import { normalizeSourceCoverageReport } from '../audit/source-coverage.ts';
import { WINNER_DIMENSION_LABELS } from '../audit/winner-breakdowns.ts';
import { sha256Hex } from '../core/artifact-provenance.ts';
import { escapeHtmlBasic, toFiniteNumber as numVal } from '../core/coerce.ts';
import {
  createSafeCookie,
  readUniqueCookieHeader,
  readUniqueRequestCookie,
  replaceSetCookieHeader,
  upsertRequestCookieHeader,
} from '../core/cookie-jar.ts';
import type { CronJobLedgerEntry } from '../core/cron-scheduler.ts';
import { resolvePpmDirEnv } from '../core/env-aliases.ts';
import { buildCorsHeaders, headersToRecord } from '../core/http-headers.ts';
import {
  buildLoopbackOrigin,
  DEFAULT_MINIAPP_HOST,
  DEFAULT_MINIAPP_PORT,
  parseDomainBadgePath,
  resolveConfiguredPort,
  ROUTE_PATTERNS,
} from '../core/route-contracts.ts';
import {
  createEmptyTelemetrySnapshot,
  getRuntimeTelemetrySnapshot,
} from '../core/runtime-telemetry.ts';
import {
  buildServerAddress,
  classifyHostnameNetworkScope,
  classifyIpAddress,
  isLoopbackHostname,
  isLoopbackIpAddress,
  normalizeAllowedOrigin,
  resolveBunServePort,
} from '../core/server-address.ts';
import { parseHttpProtocol, resolveHttpTransportProtocol } from '../core/url-protocol.ts';
export { resolveBunServePort };
import {
  askDeepWiki,
  callBookdeskOpsTool,
  callMcpTool,
  extractMcpText,
  isValidRepoName,
  listMcpTools,
  listPortalServers,
  probeMcpServer,
  searchCloudflareDocs,
  searchPortalTools,
  togglePortalServer,
} from '../mcp/client.ts';
import {
  defaultConnectionAuditReportPath,
  runCloudflareConnectionAudit,
} from '../mcp/cloudflare-audit.ts';
import { findMcpServer, mcpCatalog, mcpStatusView, resolveMcpServers } from '../mcp/registry.ts';
import type { McpEnv } from '../mcp/types.ts';
import {
  allowedWebMcpTools,
  isWebMcpToolAllowed,
  WEB_MCP_CALL_ALLOWLIST_ENV,
} from '../mcp/web-allowlist.ts';
import { isLiveNetworkAllowed } from '../tools/live-network-policy.ts';
import {
  createApiGuard,
  encodeApiKeyBytes,
  extractHeaderApiKey,
  hasInvalidRouteParamChars,
  parseTrustedProxyHeader,
  type TrustedProxyHeader,
  verifyApiKey,
} from './api-guard.ts';
import { routeBotMessage } from './audit-handlers.ts';
import {
  brandImageResponse,
  parseOptionalQueryNumber,
  resolveBrandRequestFormat,
} from './brand-routes.ts';
import { buildAuditExportBundle } from './export-bundle.ts';
import { buildMiniAppHtml } from './miniapp-html.ts';
import { buildCustomerFlagBreakdown } from './player-explainer.ts';
import {
  isSafeRelativeReportPath,
  isWithinBaseDir,
  mimeOf,
  parseSingleByteRange,
  REPORT_CACHE_MAX_BYTES,
} from './report-files.ts';
import { createServerErrorResponse } from './server-error.ts';
import statusPage from './status-page.html';
import {
  applyConnectionAuditReport,
  type AuditBotStore,
  type CsvRecord,
  hasStoreProfilingLegs,
} from './store.ts';

interface ReportAssetCacheEntry {
  mtimeMs: number;
  size: number;
  raw: Uint8Array;
  etag: string;
  gzip?: Uint8Array;
  brotli?: Uint8Array;
}
const reportAssetCache = new Map<string, ReportAssetCacheEntry>();

/**
 * Friendly 503 report-shell page shown when the dashboard index exists as a route
 * but no audit snapshot has been materialized in reports/audit/latest yet.
 */
function renderMissingReportSnapshotHtml(input: {
  readonly outDir: string;
  readonly updatedAt: string | null;
}): string {
  const cwd = process.cwd().replaceAll('\\', '/');
  const rawOutDir = input.outDir.replaceAll('\\', '/');
  const displayDir = rawOutDir.startsWith(cwd + '/') ? rawOutDir.slice(cwd.length + 1) : rawOutDir;
  const outDir = escapeHtmlBasic(displayDir);
  const updatedAt = escapeHtmlBasic(input.updatedAt ?? '—');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="dark light" />
<meta name="robots" content="noindex" />
<title>Report snapshot missing · Securereview Audit Bot</title>
<style>
  :root { color-scheme: dark; --bg:#060b14; --card:#0f172a; --line:#1e293b; --text:#e8f0fb; --muted:#94a3b8; --accent:#38bdf8; --warn:#fbbf24; --warn-bg:#422006; --warn-line:#b45309; --ok:#34d399; --ok-bg:#052e1f; --ok-line:#166534; }
  @media (prefers-color-scheme: light) { :root { color-scheme: light; --bg:#f1f5f9; --card:#fff; --line:#dbe3ee; --text:#0f172a; --muted:#55657b; --accent:#0369a1; --warn:#92400e; --warn-bg:#fef3c7; --warn-line:#f59e0b; --ok:#166534; --ok-bg:#dcfce7; --ok-line:#22c55e; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:28px 16px; background:radial-gradient(900px 420px at 50% -10%, #0ea5e91f, transparent 60%), var(--bg); color:var(--text); font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif; line-height:1.5; }
  main { width:min(680px,100%); background:var(--card); border:1px solid var(--line); border-radius:18px; padding:28px; box-shadow:0 24px 70px #00000038; }
  .brand { display:flex; align-items:center; gap:12px; margin-bottom:18px; }
  .brand img { width:40px; height:40px; border-radius:10px; border:1px solid var(--line); }
  .brand span { font-size:13px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; color:var(--muted); }
  h1 { margin:0 0 8px; font-size:24px; letter-spacing:-.02em; }
  p { margin:0 0 16px; color:var(--muted); font-size:14px; }
  .badges { display:flex; flex-wrap:wrap; gap:8px; margin:0 0 18px; }
  .badge { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--line); border-radius:999px; padding:4px 10px; font-size:12px; font-weight:650; }
  .badge.ok { color:var(--ok); background:var(--ok-bg); border-color:var(--ok-line); }
  .badge.warn { color:var(--warn); background:var(--warn-bg); border-color:var(--warn-line); }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:10px; margin:0 0 18px; }
  .kv { border:1px solid var(--line); border-radius:10px; padding:10px 12px; background:color-mix(in srgb, var(--card) 88%, var(--accent) 12%); }
  .kv small { display:block; color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.04em; margin-bottom:3px; }
  .kv b { font-size:13px; font-weight:650; overflow-wrap:anywhere; }
  pre { margin:0 0 18px; padding:13px 14px; border-radius:10px; border:1px solid var(--line); background:#020617; color:#dbeafe; overflow-x:auto; font-size:12.5px; line-height:1.55; }
  @media (prefers-color-scheme: light) { pre { background:#0f172a; color:#e2e8f0; } }
  code { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; }
  .actions { display:flex; flex-wrap:wrap; gap:8px; }
  a.btn { display:inline-flex; align-items:center; justify-content:center; padding:8px 13px; border-radius:9px; border:1px solid var(--line); color:var(--text); text-decoration:none; font-size:13px; font-weight:650; }
  a.btn:hover { border-color:var(--accent); color:var(--accent); }
  a.btn.primary { background:var(--accent); border-color:var(--accent); color:#04111f; }
  footer { margin-top:18px; color:var(--muted); font-size:11.5px; }
</style>
</head>
<body>
<main data-report-status="missing">
  <div class="brand"><img src="/brand/icon.png?size=64" alt="" /><span>SecureBot · Audit Reports</span></div>
  <h1>Report snapshot not generated yet</h1>
  <p>The Mini App endpoints are online, but no materialized audit snapshot was found in the report directory. The dashboard will appear here after the audit pipeline runs.</p>
  <div class="badges">
    <span class="badge ok">● Mini App online</span>
    <span class="badge warn">▲ Snapshot missing</span>
  </div>
  <div class="grid">
    <div class="kv"><small>Report directory</small><b><code>${outDir}</code></b></div>
    <div class="kv"><small>Last snapshot update</small><b>${updatedAt}</b></div>
  </div>
  <p>Generate the snapshot from raw exports:</p>
  <pre><code>bun run audit -- --data-dir &lt;path-to-exports&gt; --out-dir reports/audit/latest
bun run audit:refresh</code></pre>
  <div class="actions">
    <a class="btn primary" href="/reports/index.html">Check again</a>
    <a class="btn" href="/status">Live status console</a>
    <a class="btn" href="/brand/showcase">Branding showcase</a>
    <a class="btn" href="/api/health">API health</a>
  </div>
  <footer>HTTP 503 · report snapshot missing · refresh in ~30s after the pipeline completes</footer>
</main>
</body>
</html>`;
}

export function verifyTelegramInitData(initData: string, botToken: string): boolean {
  if (!initData || !botToken) return false;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return false;
  params.delete('hash');
  const checkString = [...params.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secretKey = new Bun.CryptoHasher('sha256', 'WebAppData').update(botToken).digest();
  const computed = new Bun.CryptoHasher('sha256', secretKey).update(checkString).digest('hex');
  if (computed.length !== hash.length) return false;
  return timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(hash, 'hex'));
}

function optNumVal(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function filterCanonicalProfiles(
  rows: readonly CsvRecord[],
  mode: string,
  domain = '',
): CsvRecord[] {
  const m = mode.toLowerCase();
  const dom = domain.toLowerCase();
  const filtered = rows.filter((r) => {
    if (dom && !(r.domains ?? '').toLowerCase().split(';').includes(dom)) return false;
    if (m === 'multi') return numVal(r.domainCount) > 1;
    if (m === 'clv') {
      return optNumVal(r.customerPatternsClvBps) !== null || optNumVal(r.harvestClvBps) !== null;
    }
    if (m === 'ev') return optNumVal(r.ppmEvEdgeBps) !== null;
    if (m === 'latency') return optNumVal(r.gsLatencyP90Sec) !== null;
    if (m === 'slippage') return optNumVal(r.gsSlippageAvgBps) !== null;
    return true;
  });
  return [...filtered].sort((a, b) => {
    if (m === 'multi') {
      return (
        numVal(b.domainCount) - numVal(a.domainCount) ||
        Math.abs(numVal(b.playerNetUsd)) - Math.abs(numVal(a.playerNetUsd)) ||
        numVal(b.legs) - numVal(a.legs)
      );
    }
    if (m === 'clv') {
      const av = optNumVal(a.customerPatternsClvBps) ?? optNumVal(a.harvestClvBps) ?? -1e9;
      const bv = optNumVal(b.customerPatternsClvBps) ?? optNumVal(b.harvestClvBps) ?? -1e9;
      return bv - av || numVal(b.legs) - numVal(a.legs);
    }
    if (m === 'ev') {
      return (
        (optNumVal(b.ppmEvEdgeBps) ?? -1e9) - (optNumVal(a.ppmEvEdgeBps) ?? -1e9) ||
        numVal(b.ppmLegs) - numVal(a.ppmLegs)
      );
    }
    if (m === 'latency') {
      return (
        (optNumVal(b.gsLatencyP90Sec) ?? -1e9) - (optNumVal(a.gsLatencyP90Sec) ?? -1e9) ||
        numVal(b.gsLegs) - numVal(a.gsLegs)
      );
    }
    if (m === 'slippage') {
      return (
        (optNumVal(b.gsSlippageAvgBps) ?? -1e9) - (optNumVal(a.gsSlippageAvgBps) ?? -1e9) ||
        numVal(b.gsLegs) - numVal(a.gsLegs)
      );
    }
    return (
      numVal(b.playerNetUsd) - numVal(a.playerNetUsd) ||
      numVal(b.openRiskUsd) - numVal(a.openRiskUsd) ||
      numVal(b.legs) - numVal(a.legs)
    );
  });
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      'cache-control': 'no-store',
    },
  });
}

/**
 * Maps a thrown route error to a safe HTTP response. Validation errors
 * (`AuditToolInputError`) keep their client-facing message; every other error
 * is logged server-side and never reflected to the caller.
 */
function errorResponse(error: unknown, status: 500 | 502): Response {
  if (status === 500 && error instanceof AuditToolInputError) {
    return json({ error: error.message }, 400);
  }
  console.error(
    '[miniapp-http] request failed:',
    error instanceof Error ? error.message : String(error),
  );
  return json(
    { error: status === 502 ? 'Upstream request failed' : 'Internal Server Error' },
    status,
  );
}

/**
 * Strict enum query-param parsing for HTTP handlers. Unlike the permissive filters
 * used for free-text fields, an unknown enum value must be rejected with 400 so a
 * typo never silently returns a differently-filtered dataset.
 */
function parseQueryEnum<T extends string>(
  url: URL,
  name: string,
  allowed: readonly T[],
  fallback: T,
  options: { caseInsensitive?: boolean } = {},
): { ok: true; value: T } | { ok: false; error: string } {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === '') return { ok: true, value: fallback };
  const trimmed = raw.trim();
  if (options.caseInsensitive === false) {
    if ((allowed as readonly string[]).includes(trimmed)) return { ok: true, value: trimmed as T };
  } else {
    const lower = trimmed.toLowerCase();
    const match = allowed.find((item) => item.toLowerCase() === lower);
    if (match !== undefined) return { ok: true, value: match };
  }
  return { ok: false, error: `"${name}" must be one of: ${allowed.join(', ')}` };
}

function queryEnumError(error: string): Response {
  return json({ error }, 400);
}

/** Builds the per-domain snapshot coherence report shared by `/api/summary` and `/api/health`. */
function buildDomainSkewReport(store: AuditBotStore): DomainSnapshotSkewReport {
  const s = store.runSummary;
  const p = store.ppmSummary;
  const gsLiveTs =
    typeof s.generatedAt === 'string' ? s.generatedAt : (store.snapshotUpdatedAt ?? null);
  const gsBuilderTs = typeof p.generatedAt === 'string' ? p.generatedAt : gsLiveTs;
  const f402Ts =
    typeof store.fantasy402Summary?.asOf === 'string' ? store.fantasy402Summary.asOf : null;
  const customerTs =
    typeof store.customerAuditSummary?.generatedAt === 'string'
      ? store.customerAuditSummary.generatedAt
      : null;
  const gsLiveSource =
    typeof s.dataDir === 'string' && s.dataDir.trim()
      ? sanitizeDisplaySourcePath(s.dataDir)
      : 'gsLive batch';
  const ppmDirRaw =
    typeof s.ppmDir === 'string' && s.ppmDir.trim()
      ? s.ppmDir
      : resolvePpmDirEnv(process.env).dir || 'data/ppm';
  const gsBuilderSource = sanitizeDisplaySourcePath(ppmDirRaw);
  const f402Source =
    typeof store.fantasy402Summary?.source === 'string' && store.fantasy402Summary.source.trim()
      ? store.fantasy402Summary.source.trim()
      : 'Fantasy402 live bridge';
  const customerSource =
    'customer-patterns/latest.json + wagers-by-state/latest.json + fantasy402 live';
  const domainSnapshots: DomainSnapshotSkewInput[] = [
    { domain: 'gslive', capturedAt: gsLiveTs, source: gsLiveSource },
    { domain: 'gsbuilder', capturedAt: gsBuilderTs, source: gsBuilderSource },
    { domain: 'fantasy402', capturedAt: f402Ts, source: f402Source },
    { domain: 'customeraudit', capturedAt: customerTs, source: customerSource },
  ].filter((row) => typeof row.capturedAt === 'string' && row.capturedAt.trim() !== '');
  return detectPerDomainSnapshotSkew(domainSnapshots, {
    expectedDomains: ['gslive', 'gsbuilder', 'fantasy402', 'customeraudit'],
    thresholdSec: 1800,
  });
}

/** Strict bounded-integer query parsing: empty means default, anything non-integer/out-of-range is 400. */
function parseQueryInt(
  url: URL,
  name: string,
  fallback: number,
  bounds: { min: number; max: number },
): { ok: true; value: number } | { ok: false; error: string } {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === '') return { ok: true, value: fallback };
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return { ok: false, error: `"${name}" must be an integer` };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < bounds.min || value > bounds.max) {
    return {
      ok: false,
      error: `"${name}" must be an integer between ${bounds.min} and ${bounds.max}`,
    };
  }
  return { ok: true, value };
}

/** Strict boolean query parsing: empty means default; accepts true, false, 1, or 0. */
function parseQueryBool(
  url: URL,
  name: string,
  fallback: boolean,
): { ok: true; value: boolean } | { ok: false; error: string } {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === '') return { ok: true, value: fallback };
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return { ok: true, value: true };
  if (lower === 'false' || lower === '0') return { ok: true, value: false };
  return { ok: false, error: `"${name}" must be a boolean (true, false, 1, or 0)` };
}

/** Strict `domain` filter: `all` (or empty) means no filter; aliases normalize to the canonical id. */
function parseQueryDomain(
  url: URL,
  name: string,
): { ok: true; value: '' | 'gslive' | 'gsbuilder' | 'fantasy402' } | { ok: false; error: string } {
  const raw = (url.searchParams.get(name) ?? '').trim().toLowerCase();
  if (!raw || raw === 'all') return { ok: true, value: '' };
  const normalized = normalizeAuditDomain(raw);
  if (!normalized) {
    return {
      ok: false,
      error: `"${name}" must be one of: all, gslive, gsbuilder, fantasy402`,
    };
  }
  return { ok: true, value: normalized };
}

const CUSTOMER_TIER_FILTERS = [
  'active',
  'all',
  'flagged',
  'high',
  'medium',
  'watch',
  'none',
] as const;
const WINNER_SORT_FILTERS = ['risk', 'net', 'winrate', 'hold', 'count'] as const;
const PROFILING_MODES = ['all', 'top', 'multi', 'clv', 'ev', 'latency', 'slippage'] as const;
const FANTASY402_PROFILE_CHANNELS = [
  'all',
  'flagged',
  'overlap',
  'high',
  'medium',
  'watch',
] as const;
const CUSTOMER_PROFILE_CHANNELS = [
  'all',
  'high',
  'medium',
  'watch',
  'alerts',
  'f402only',
  'cross',
  'sharp',
  'everything',
] as const;
const CANONICAL_PROFILE_CHANNELS = PROFILING_MODES;
const MCP_BOOKDESK_OPS = [
  'freshness',
  'gslive',
  'pending',
  'agents',
  'wagers',
  'search',
  'patterns',
  'describe',
  'r2',
] as const;
const MCP_PORTAL_OPS = ['list', 'tools'] as const;
const WINNER_DIMENSIONS = Object.keys(WINNER_DIMENSION_LABELS);

const LOCAL_SESSION_COOKIE = 'miniapp_session';
const LOCAL_SESSION_MAX_AGE_SEC = 43200;

/**
 * Builds the loopback-only `miniapp_session` cookie using typed `Bun.Cookie` (`CookieInit`).
 * Intentionally omits `domain` (host-only) and `secure` (served only on loopback HTTP with
 * `!viaProxy`). Pass `value = ''` and `maxAge = 0` to clear with identical attributes.
 * Always construct fresh — never mutate `.domain` after construction (Bun 1.5 serializes
 * literal `Domain=null` / `Domain=undefined`); construction with `null` is fine.
 */
export function buildLocalSessionCookie(
  value: string,
  maxAge = LOCAL_SESSION_MAX_AGE_SEC,
): Bun.Cookie {
  return createSafeCookie({
    name: LOCAL_SESSION_COOKIE,
    value,
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    maxAge,
  });
}

interface MiniAppRouteParams {
  id?: string;
}

export function buildMiniAppManifest(): Record<string, unknown> {
  const domainBrands = AUDIT_DOMAIN_LIST.map((spec) => ({
    spec,
    brand: AUDIT_DOMAIN_BRANDING[spec.id],
  }));
  return {
    id: '/',
    name: APP_BRAND_VIEW.name,
    short_name: APP_BRAND_VIEW.shortName,
    description:
      'Independent cross-domain sportsbook integrity, pricing, settlement & forensic audit Mini App across ' +
      domainBrands.map(({ brand }) => brand.label).join(', '),
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: APP_BRAND_VIEW.theme.background,
    theme_color: APP_BRAND_VIEW.theme.background,
    categories: ['finance', 'security', 'utilities'],
    icons: [
      {
        src: '/brand/icon.png?size=192',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any maskable',
      },
      {
        src: '/brand/icon.png?size=512',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any maskable',
      },
    ],
    shortcuts: domainBrands.map(({ spec, brand }) => ({
      name: brand.label,
      short_name: brand.shortLabel,
      description: brand.tagline,
      url: '/?domain=' + encodeURIComponent(spec.id),
      icons: [
        {
          src: brand.assets.badgePath + '?size=96',
          sizes: '96x96',
          type: 'image/png',
        },
      ],
    })),
  };
}

let moduleMapHtmlCache: {
  size: number;
  mtimeMs: number;
  bytes: Uint8Array;
  contentType: string;
  etag: string;
} | null = null;

const BRANDING_SHOWCASE_PATH = resolve(
  import.meta.dirname,
  '..',
  '..',
  'docs',
  'architecture',
  'branding-showcase.html',
);
const BRANDING_MANIFEST_PATH = resolve(
  import.meta.dirname,
  '..',
  '..',
  'docs',
  'architecture',
  'branding-manifest.json',
);
const BRANDING_SNAPSHOT_PATH = resolve(
  import.meta.dirname,
  '..',
  '..',
  'docs',
  'architecture',
  'branding-snapshot.png',
);
// Fixed in-range ZIP DOS timestamp (1980-01-01T00:00:00Z); see domain-art
// archive builder for the matching artifact-pipeline constant.
const BRANDING_ZIP_ENTRY_MTIME_MS = Date.UTC(1980, 0, 1);
const MODULE_MAP_PATH = resolve(
  import.meta.dirname,
  '..',
  '..',
  'docs',
  'architecture',
  'module-map.html',
);
const STATIC_HTML_DOC_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

interface CachedBrandingDocument {
  readonly size: number;
  readonly mtimeMs: number;
  readonly bytes: Uint8Array;
  readonly gzip?: Uint8Array;
  readonly etag: string;
  readonly lastModified: string;
}

const brandingDocumentCache = new Map<string, CachedBrandingDocument>();

interface BrandingDocumentOptions {
  readonly contentType: string;
  readonly cacheControl: string;
  readonly etagPrefix: string;
  readonly compress?: boolean;
  readonly range?: boolean;
  readonly csp?: string;
  readonly missingMessage?: string;
}

/**
 * RFC 7233 If-Range: honor Range only for a matching strong ETag or an exact
 * Last-Modified HTTP-date. Weak validators never authorize a partial response.
 */
function ifRangeAllowsPartial(ifRange: string, etag: string, lastModified: string): boolean {
  const value = ifRange.trim();
  if (!value) return false;
  if (value.startsWith('W/') || value.startsWith('"')) {
    return !value.startsWith('W/') && value === etag;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) && date === Date.parse(lastModified);
}

/**
 * Cached static document responder for generated branding artifacts. It keeps
 * native Range/Last-Modified behavior for the live Bun routes while adding
 * gzip-cached text responses and content-addressed ETag/304 validation.
 */
async function serveBrandingDocument(
  req: Request,
  filePath: string,
  options: BrandingDocumentOptions,
): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const docFile = Bun.file(filePath);
  const info = await docFile.stat().catch(() => null);
  if (!info?.isFile()) {
    return json({ error: options.missingMessage ?? 'Not found' }, 404);
  }
  const mtimeMs = Math.trunc(info.mtimeMs);
  let cached = brandingDocumentCache.get(filePath);
  if (!cached || cached.size !== info.size || cached.mtimeMs !== mtimeMs) {
    const bytes = await docFile.bytes();
    cached = {
      size: info.size,
      mtimeMs,
      bytes,
      gzip: options.compress ? new Uint8Array(Bun.gzipSync(bytes)) : undefined,
      etag: `"${options.etagPrefix}-${new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 24)}"`,
      lastModified: new Date(mtimeMs).toUTCString(),
    };
    brandingDocumentCache.set(filePath, cached);
  }
  const headers: Record<string, string> = {
    'content-type': options.contentType,
    'cache-control': options.cacheControl,
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    etag: cached.etag,
    'last-modified': cached.lastModified,
    ...(options.compress ? { vary: 'Accept-Encoding' } : {}),
    ...(options.csp ? { 'content-security-policy': options.csp } : {}),
  };
  const ifNoneMatch = req.headers.get('if-none-match');
  const ifModifiedSince = req.headers.get('if-modified-since');
  const notModified =
    ifNoneMatch !== null
      ? matchesIfNoneMatch(ifNoneMatch, cached.etag)
      : ifModifiedSince !== null &&
        Number.isFinite(Date.parse(ifModifiedSince)) &&
        Date.parse(ifModifiedSince) >= Math.floor(mtimeMs / 1000) * 1000;
  if (notModified) {
    return new Response(null, { status: 304, headers });
  }
  const rangeHeader = options.range ? req.headers.get('range') : null;
  const ifRange = req.headers.get('if-range');
  if (
    rangeHeader &&
    (ifRange === null || ifRangeAllowsPartial(ifRange, cached.etag, cached.lastModified))
  ) {
    const parsedRange = parseSingleByteRange(rangeHeader, cached.bytes.byteLength);
    if (parsedRange === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'content-range': `bytes */${cached.bytes.byteLength}` },
      });
    }
    const slice = cached.bytes.subarray(parsedRange.start, parsedRange.end + 1);
    return new Response(req.method === 'HEAD' ? null : new Uint8Array(slice), {
      status: 206,
      headers: {
        ...headers,
        'content-range': `bytes ${parsedRange.start}-${parsedRange.end}/${cached.bytes.byteLength}`,
        'content-length': String(slice.byteLength),
      },
    });
  }
  const acceptEncoding = (req.headers.get('accept-encoding') ?? '').toLowerCase();
  const useGzip = Boolean(cached.gzip) && /\bgzip\b/u.test(acceptEncoding);
  const body = useGzip ? cached.gzip! : cached.bytes;
  return new Response(req.method === 'HEAD' ? null : new Uint8Array(body), {
    status: 200,
    headers: {
      ...headers,
      ...(useGzip ? { 'content-encoding': 'gzip' } : {}),
      'content-length': String(body.byteLength),
    },
  });
}

/** Lenient percent-decoder matching Bun's uri_component.rs behavior without throwing URIError. */
function safeDecodeUriComponent(raw: string): string {
  if (!raw.includes('%')) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw.replace(/%[0-9a-fA-F]{2}/g, (match) => {
      try {
        return decodeURIComponent(match);
      } catch {
        return '\uFFFD';
      }
    });
  }
}

export function readRequestCookie(header: string | null, name: string): string {
  return readUniqueCookieHeader(header, name);
}

/** True only for addresses on the machine itself (used for local browser auth bootstrap). */
export function isLoopbackAddress(address: string | undefined | null): boolean {
  return isLoopbackIpAddress(address);
}

/** Normalizes Bun.serve idleTimeout: 0 disables, maximum 255 seconds. */
export function normalizeBunServeIdleTimeout(seconds?: number, fallback = 30): number {
  if (seconds === undefined || !Number.isFinite(seconds)) return fallback;
  return Math.min(255, Math.max(0, Math.trunc(seconds)));
}

export interface MiniAppWsClientData {
  connectedAt: number;
  remoteIp: string;
}

/**
 * Contextually types Bun.serve options with the WebSocket data shape while preserving
 * literal route paths for Bun's route inference. This mirrors Bun's current
 * `Serve.Options<YourType>` export-default typing pattern without the removed
 * `Bun.serve<YourType>` generic.
 *
 * Port-sharing note (Bun 1.5, #50545): `development: false` no longer implies
 * `reusePort: true`. This server intentionally leaves `reusePort` unset and relies
 * on the single-instance poller lock for port ownership. If multiple processes
 * ever need to share MINIAPP_PORT, set `reusePort: true` explicitly per listener
 * and revisit the single-instance/rate-limit assumptions first.
 */
export function defineMiniAppServeOptions<const RoutePath extends string>(
  options: Serve.Options<MiniAppWsClientData, RoutePath>,
): Serve.Options<MiniAppWsClientData, RoutePath> {
  return options;
}

/**
 * Precomputes the static set of allowed WebSocket origins from environment config once at startup
 * (empty values, wildcard `*`, `'null'`, and malformed URLs are ignored).
 */
export function buildAllowedWebSocketOrigins(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReadonlySet<string> {
  const allowed = new Set<string>();
  for (const raw of [
    env.MINIAPP_ALLOWED_ORIGIN,
    env.MINIAPP_PUBLIC_URL,
    env.TELEGRAM_MINIAPP_URL,
  ]) {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== 'null') allowed.add(parsed.origin);
    } catch {
      // Ignore malformed env origin values.
    }
  }
  return allowed;
}

/**
 * Resolves an explicitly configured HTTP CORS origin. There is no wildcard
 * default: empty, `*`, `null`, and malformed values return null (same-origin
 * only). The Mini App and its Telegram WebApp host are same-origin.
 */
export function resolveConfiguredCorsOrigin(raw: string | undefined): string | null {
  return normalizeAllowedOrigin(raw);
}

/**
 * Validates the WebSocket `Origin` header before `server.upgrade()` to block CSWSH.
 * Pass a precomputed `allowedOrigins` set from `buildAllowedWebSocketOrigins()` for zero
 * per-request `Set` allocation while still matching dynamic `new URL(req.url).origin`.
 * Non-browser clients without an `Origin` header are allowed (still gated by auth guard).
 */
export function isAllowedWebSocketOrigin(
  req: Request,
  allowedOrEnv?: ReadonlySet<string> | Readonly<Record<string, string | undefined>>,
): boolean {
  const rawOrigin = req.headers.get('origin')?.trim();
  if (!rawOrigin) return true;
  if (rawOrigin.toLowerCase() === 'null') return false;
  let normalizedOrigin: string;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.origin === 'null') return false;
    normalizedOrigin = parsed.origin;
  } catch {
    return false;
  }
  const allowed = isReadonlyOriginSet(allowedOrEnv)
    ? allowedOrEnv
    : buildAllowedWebSocketOrigins(allowedOrEnv);
  return allowed.has(normalizedOrigin) || normalizedOrigin === new URL(req.url).origin;
}

function isReadonlyOriginSet(
  value: ReadonlySet<string> | Readonly<Record<string, string | undefined>> | undefined,
): value is ReadonlySet<string> {
  return value instanceof Set;
}

/** Loads optional TLS credentials from MINIAPP_TLS_CERT / MINIAPP_TLS_KEY (+ optional CA / passphrase). */
export function resolveMiniAppTlsFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Bun.TLSOptions | undefined {
  const certPath = env.MINIAPP_TLS_CERT?.trim();
  const keyPath = env.MINIAPP_TLS_KEY?.trim();
  if (!certPath || !keyPath) return undefined;
  const caPath = env.MINIAPP_TLS_CA?.trim();
  const passphrase = env.MINIAPP_TLS_PASSPHRASE;
  return {
    cert: Bun.file(certPath),
    key: Bun.file(keyPath),
    ...(caPath ? { ca: Bun.file(caPath) } : {}),
    ...(passphrase ? { passphrase } : {}),
  };
}

export interface MiniAppServerOptions {
  getStore: () => AuditBotStore;
  getWatchlist: () => string[];
  addWatch: (id: string) => Promise<string[]>;
  removeWatch: (id: string) => Promise<string[]>;
  runAuditAndReload: () => Promise<void>;
  refreshFantasy402?: () => Promise<boolean>;
  refreshCustomerAudit?: () => Promise<boolean>;
  /** Explicit Mini App API key; falls back to MINIAPP_API_KEY env when undefined. */
  apiKey?: string;
  /**
   * Explicit opt-out from API-key auth when no key is configured (tests and
   * embedded local use only). Without this, guarded routes fail closed (503).
   */
  allowUnauthenticated?: boolean;
  /** Optional IP rate-limiting configuration (monotonic window, runs before auth). */
  rateLimit?: {
    maxRequests?: number;
    windowMs?: number;
    maxTrackedIps?: number;
  };
  /** Only enable when bound to loopback behind Cloudflare Tunnel / Caddy / nginx. */
  trustProxyHeader?: TrustedProxyHeader;
  mcpEnv?: McpEnv;
  mcpFetch?: typeof fetch;
  mcpTimeoutMs?: number;
  port?: number;
  hostname?: string;
  /** Bun.serve idle timeout in seconds (0 disables, maximum 255). */
  idleTimeout?: number;
  /** Unix domain socket path. Overrides port/hostname when set. */
  unix?: string;
  /** TLS certificate/key options; required for http3 and used with http2. */
  tls?: Serve.Options<MiniAppWsClientData>['tls'];
  /** Opt into Bun.serve experimental HTTP/2 (HTTP/1.1 remains available for WebSockets). */
  http2?: boolean;
  /** Opt into Bun.serve experimental HTTP/3 over QUIC (requires tls and a TCP/UDP port). */
  http3?: boolean;
  getWsClientCount?: () => number;
  getPendingRequests?: () => number;
  getPendingWebSockets?: () => number;
  getAuditSubscriberCount?: () => number;
  getServerDevelopment?: () => boolean;
  getServerUrl?: () => string | null;
  getCronStatus?: () => CronJobLedgerEntry[];
}

export type MiniAppFetchHandlerOptions = Omit<MiniAppServerOptions, 'port' | 'hostname'> & {
  port?: number;
  hostname?: string;
};

function envFlagEnabled(name: string): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

function createMiniAppRuntime(options: MiniAppFetchHandlerOptions) {
  const appHtml = buildMiniAppHtml();
  const http2Enabled = options.http2 ?? envFlagEnabled('MINIAPP_HTTP2');
  const serveAuditZip = createCachedAuditZipResponder();
  const configuredCorsOrigin = resolveConfiguredCorsOrigin(process.env.MINIAPP_ALLOWED_ORIGIN);
  const corsHeaders: Record<string, string> = headersToRecord(
    buildCorsHeaders({
      allowedOrigin: configuredCorsOrigin,
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowHeaders: ['content-type', 'x-api-key', 'authorization'],
      maxAgeSec: 86400,
    }),
  );
  const apiKey =
    options.apiKey !== undefined
      ? options.apiKey.trim()
      : process.env.MINIAPP_API_KEY?.trim() || '';
  const expectedKeyBytes = encodeApiKeyBytes(apiKey);
  const allowUnauthenticated = options.allowUnauthenticated === true;
  const hasConfiguredKey = expectedKeyBytes.byteLength > 0;

  const extractMiniAppKey = (req: Request | Bun.BunRequest): string | null => {
    const headerKey = extractHeaderApiKey(req);
    if (headerKey) return headerKey;
    const requestUrl = new URL(req.url);
    const queryKey = requestUrl.searchParams.get('api_key')?.trim();
    if (queryKey) return queryKey;
    return readUniqueRequestCookie(req, LOCAL_SESSION_COOKIE) || null;
  };

  type RouteHandler = (req: Request, url: URL) => Response | Promise<Response>;

  const handleMcpBookdeskOps: RouteHandler = async (_req, url) => {
    const opResult = parseQueryEnum(url, 'op', MCP_BOOKDESK_OPS, 'freshness');
    if (!opResult.ok) return queryEnumError(opResult.error);
    const op = opResult.value;
    const q = (url.searchParams.get('q') ?? '').trim();
    const limitResult = parseQueryInt(url, 'limit', 20, { min: 1, max: 100 });
    if (!limitResult.ok) return queryEnumError(limitResult.error);
    const limit = limitResult.value;
    const toolSpec: Record<
      (typeof MCP_BOOKDESK_OPS)[number],
      { tool: string; args: Record<string, unknown> }
    > = {
      freshness: { tool: 'ops_freshness_summary', args: {} },
      gslive: { tool: 'gslive_tally_summary', args: { includeCells: true } },
      pending: {
        tool: 'f402_pending_summary',
        args: { limit, ...(q ? { sport: q.toUpperCase() } : {}) },
      },
      agents: { tool: 'agent_lookup', args: { limit, ...(q ? { query: q } : {}) } },
      wagers: { tool: 'wager_query', args: { limit, ...(q ? { customerId: q } : {}) } },
      search: { tool: 'wager_search', args: { limit, ...(q ? { customerId: q } : {}) } },
      patterns: {
        tool: 'customer_pattern_search',
        args: { limit, ...(q ? { query: q } : {}) },
      },
      describe: { tool: 'wager_describe', args: {} },
      r2: { tool: 'r2_list_reports', args: { limit, ...(q ? { prefix: q } : {}) } },
    };
    const spec = toolSpec[op];
    try {
      const data = await callBookdeskOpsTool(spec.tool, spec.args, {
        env: options.mcpEnv,
        fetch: options.mcpFetch,
        timeoutMs: options.mcpTimeoutMs ?? 15_000,
      });
      return json({ ok: true, op, tool: spec.tool, data });
    } catch (error) {
      return errorResponse(error, 502);
    }
  };

  const exactGetRoutes: Record<string, RouteHandler> = {
    '/api/connections': (_req, _url) => {
      const store = options.getStore();
      const port = resolveConfiguredPort(
        options.port ?? process.env.MINIAPP_PORT,
        DEFAULT_MINIAPP_PORT,
      );
      const hostname = options.hostname ?? process.env.MINIAPP_HOST?.trim() ?? DEFAULT_MINIAPP_HOST;
      const serverUrl = options.getServerUrl?.() ?? null;
      const protocol = parseHttpProtocol(serverUrl) ?? (options.tls ? 'https' : 'http');
      const loopbackOnly = isLoopbackHostname(hostname);
      const boundScope = classifyHostnameNetworkScope(hostname);
      const lanUrls: string[] = [];
      const overlayUrls: string[] = [];
      const publicInterfaceUrls: string[] = [];
      if (!loopbackOnly) {
        for (const addresses of Object.values(networkInterfaces())) {
          for (const address of addresses ?? []) {
            if (address.internal) continue;
            const classified = classifyIpAddress(address.address);
            if (!classified) continue;
            const origin = buildServerAddress({
              protocol,
              hostname: classified.canonical,
              port,
            }).origin;
            if (classified.scope === 'lan_private') {
              lanUrls.push(origin);
            } else if (classified.scope === 'cgnat') {
              overlayUrls.push(origin);
            } else if (classified.scope === 'public') {
              publicInterfaceUrls.push(origin);
            }
            // Deliberately exclude link_local (APIPA 169.254/16, fe80::/10), cloud_metadata,
            // unspecified, multicast, benchmarking, and reserved interfaces from reachability URLs.
          }
        }
      }
      return json({
        ok: true,
        hostname,
        boundScope,
        port,
        localUrl: buildLoopbackOrigin(port, { protocol }),
        lanUrls: [...new Set(lanUrls)].sort(),
        overlayUrls: [...new Set(overlayUrls)].sort(),
        publicInterfaceUrls: [...new Set(publicInterfaceUrls)].sort(),
        publicUrl:
          process.env.MINIAPP_PUBLIC_URL?.trim() || process.env.TELEGRAM_MINIAPP_URL?.trim() || '',
        websocketPath: '/ws',
        websocketClients: options.getWsClientCount?.() ?? 0,
        pendingRequests: options.getPendingRequests?.() ?? 0,
        pendingWebSockets: options.getPendingWebSockets?.() ?? 0,
        auditSubscribers: options.getAuditSubscriberCount?.() ?? 0,
        development: options.getServerDevelopment?.() ?? false,
        serverUrl,
        http2: http2Enabled,
        apiKeyRequired: Boolean(apiKey),
        corsOrigin: configuredCorsOrigin,
        loadedAt: store.loadedAt,
        serverTime: new Date().toISOString(),
      });
    },
    '/api/health': (_req, _url) => {
      const store = options.getStore();
      const domainSkew = buildDomainSkewReport(store);
      const outDir =
        typeof store.runSummary.outDir === 'string' && store.runSummary.outDir.trim()
          ? store.runSummary.outDir
          : store.outDir;
      const freshness = computeSnapshotFreshness(outDir);
      const normalizedCoverage = normalizeSourceCoverageReport(store.runSummary.sourceCoverage);
      const sourceCoverage =
        store.runSummary.sourceCoverage && typeof store.runSummary.sourceCoverage === 'object'
          ? store.runSummary.sourceCoverage
          : null;
      // Fail closed: artifact mtime coherence must never certify dataStatus as fresh.
      const dataStatus: 'fresh' | 'missing' | 'stale' = normalizedCoverage?.status ?? 'missing';
      const groundingAccounting = buildGroundingAccounting({
        runSummary: store.runSummary,
        sourceCoverage: normalizedCoverage,
      });
      return json({
        ok: true,
        loadedAt: store.loadedAt,
        updatedAt: store.snapshotUpdatedAt,
        ppmDossiers: store.ppmSharps.length,
        stale: dataStatus !== 'fresh',
        dataStatus,
        // Artifact mtime coherence must not mask stale source records.
        coherent: domainSkew.coherent && freshness.coherent && dataStatus === 'fresh',
        artifactCoherent: freshness.coherent,
        artifactCoherence: freshness,
        sourceCoverage,
        groundingAccounting,
        domainSkew,
        freshness,
      });
    },
    '/api/telemetry': (_req, _url) => {
      const store = options.getStore();
      const mem = process.memoryUsage();
      return json({
        ok: true,
        serverTime: new Date().toISOString(),
        diagnostics: getRuntimeTelemetrySnapshot() ?? createEmptyTelemetrySnapshot(),
        crons: options.getCronStatus?.() ?? [],
        stageTimingsMs: store.runSummary.stageTimingsMs ?? null,
        totalDurationMs: store.runSummary.totalDurationMs ?? null,
        memory: {
          rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
          heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
        },
      });
    },
    '/api/export-bundle': async (_req, _url) => {
      const store = options.getStore();
      const bundle = await buildAuditExportBundle(store);
      return new Response(new Uint8Array(bundle.bytes), {
        headers: {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="audit-evidence-bundle.zip"',
          'cache-control': 'no-store',
          'x-export-files': String(bundle.included.length),
        },
      });
    },
    '/api/domains': (_req, _url) => {
      const store = options.getStore();
      return json({
        updatedAt: store.snapshotUpdatedAt,
        loadedAt: store.loadedAt,
        tabs: AUDIT_DOMAIN_TABS,
        brand: APP_BRAND_VIEW,
        platformRollup: buildPlatformRollup(store.runSummary),
        dataCompleteness: buildDataCompletenessAudit({
          runSummary: store.runSummary,
          ppmSummary: store.ppmSummary,
          betlogSummary: store.betlogSummary,
          fantasy402Summary: store.fantasy402Summary,
          crossDomainSummary: store.crossDomainSummary,
          customerAuditSummary: store.customerAuditSummary,
          profilingSummary: store.profilingSummary,
        }),
        domains: AUDIT_DOMAIN_LIST.map((spec) => {
          const adapter = getDomainAdapter(spec.id);
          const brand = AUDIT_DOMAIN_BRANDING[spec.id];
          return {
            id: spec.id,
            emoji: spec.emoji,
            label: spec.label,
            shortLabel: spec.shortLabel,
            longLabel: spec.longLabel,
            description: spec.description,
            channelLabel: spec.channelLabel,
            platform: spec.platform ?? null,
            platformFlavor: spec.platformFlavor ?? null,
            upstreamProduct: spec.upstreamProduct ?? null,
            managerToolsHost: brand.managerToolsHost,
            managerToolsOrigin: brand.managerToolsOrigin,
            managerToolsUrl: brand.managerToolsUrl,
            bundlePrefix: brand.bundlePrefix,
            legacyBundlePrefixes: brand.legacyBundlePrefixes,
            dossierDir: brand.dossierDir,
            aliases: spec.aliases,
            views: brand.views,
            chipLabel: brand.chipLabel,
            branding: brand,
            brand,
            theme: brand.theme,
            assets: brand.assets,
            links: brand.links,
            iconSvg: brand.assets.iconSvg,
            tagline: brand.tagline,
            wordmark: brand.assets.wordmark,
            dossierIndexPath: brand.dossierIndexPath,
            metrics: brand.metrics,
            rollupKeys: brand.rollupKeys,
            bot: adapter?.bot,
            stats: store.domainsSummary[spec.id],
          };
        }),
      });
    },
    '/api/brand-coverage': async (_req, _url) => {
      const store = options.getStore();
      const file = Bun.file(resolve(store.outDir, 'brand_coverage.json'));
      if (await file.exists()) {
        const parsed = (await file.json().catch(() => null)) as Record<string, unknown> | null;
        if (parsed && typeof parsed === 'object') {
          return json({ ...parsed, brandMap: allBrandMapFields() });
        }
        return new Response(file, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      }
      return json({
        brandMap: allBrandMapFields(),
        brands: [],
        note: 'Brand coverage not generated yet — run an audit first.',
      });
    },
    '/api/policy': (_req, url) => {
      const store = options.getStore();
      try {
        const profile = (url.searchParams.get('profile') ?? '').trim() || undefined;
        const simulateResult = parseQueryBool(url, 'simulate', true);
        if (!simulateResult.ok) return queryEnumError(simulateResult.error);
        const simulate = simulateResult.value;
        return json({
          updatedAt: store.snapshotUpdatedAt,
          ...queryAuditPolicy(store, { profile, simulate }),
        });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    '/api/mcp': async (_req, url) => {
      const store = options.getStore();
      const probeResult = parseQueryBool(url, 'probe', false);
      if (!probeResult.ok) return queryEnumError(probeResult.error);
      const shouldProbe = probeResult.value;
      if (!shouldProbe) {
        return json({
          updatedAt: store.snapshotUpdatedAt,
          servers: mcpCatalog(options.mcpEnv).servers,
        });
      }
      const resolved = resolveMcpServers(options.mcpEnv);
      const probes = await Promise.all(
        resolved.map((srv) =>
          probeMcpServer(srv, {
            env: options.mcpEnv,
            fetch: options.mcpFetch,
            timeoutMs: options.mcpTimeoutMs ?? 8000,
          }),
        ),
      );
      return json({
        updatedAt: store.snapshotUpdatedAt,
        probed: true,
        servers: resolved.map((srv, idx) => ({
          ...mcpStatusView(srv),
          probe: probes[idx],
        })),
      });
    },
    '/api/mcp/tools': async (_req, url) => {
      const serverId = (url.searchParams.get('server') ?? '').trim();
      if (!serverId) return json({ error: 'Provide server query parameter' }, 400);
      const server = findMcpServer(serverId, options.mcpEnv);
      if (!server) return json({ error: 'Unknown MCP server: ' + serverId }, 404);
      try {
        const result = await listMcpTools(server, {
          env: options.mcpEnv,
          fetch: options.mcpFetch,
          timeoutMs: options.mcpTimeoutMs ?? 12_000,
        });
        return json({ ok: true, ...result });
      } catch (error) {
        return errorResponse(error, 502);
      }
    },
    '/api/mcp/portal': async (_req, url) => {
      const opResult = parseQueryEnum(url, 'op', MCP_PORTAL_OPS, 'list');
      if (!opResult.ok) return queryEnumError(opResult.error);
      const op = opResult.value;
      try {
        if (op === 'tools') {
          const data = await searchPortalTools(undefined, {
            env: options.mcpEnv,
            fetch: options.mcpFetch,
            timeoutMs: options.mcpTimeoutMs ?? 15_000,
          });
          return json({ ok: true, op, data });
        }
        const res = await listPortalServers({
          env: options.mcpEnv,
          fetch: options.mcpFetch,
          timeoutMs: options.mcpTimeoutMs ?? 15_000,
        });
        return json({ ok: true, op: 'list', ...res });
      } catch (error) {
        return errorResponse(error, 502);
      }
    },
    '/api/tools': (_req, _url) => {
      return json({ tools: AUDIT_TOOL_DEFINITIONS });
    },
    '/api/summary': async (_req, _url) => {
      const store = options.getStore();
      const s = store.runSummary;
      const p = store.ppmSummary;
      const so = store.settlementSummary;
      const dedicatedIpLinks = store.ppmCoBetLinks.filter(
        (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
      ).length;
      const domainSkew = buildDomainSkewReport(store);
      let brandCoverage: unknown = store.customerAuditSummary?.byDomain ?? null;
      try {
        const brandFile = Bun.file(resolve(store.outDir, 'brand_coverage.json'));
        const parsed = (await brandFile.exists())
          ? ((await brandFile.json()) as { brands?: unknown } | null)
          : null;
        if (parsed) brandCoverage = parsed.brands ?? brandCoverage;
      } catch {
        // Keep summary available even if brand artifacts are mid-write.
      }
      const artifactCoherence = computeSnapshotFreshness(
        typeof s.outDir === 'string' && s.outDir.trim() ? s.outDir : store.outDir,
      );
      const normalizedCoverage = normalizeSourceCoverageReport(s.sourceCoverage);
      const groundingAccounting = buildGroundingAccounting({
        runSummary: s,
        sourceCoverage: normalizedCoverage,
      });
      return json({
        domainSkew,
        brandMap: allBrandMapFields(),
        brandCoverage,
        loadedAt: store.loadedAt,
        updatedAt: store.snapshotUpdatedAt,
        artifactCoherence,
        freshness: artifactCoherence,
        sourceCoverage:
          s.sourceCoverage && typeof s.sourceCoverage === 'object' ? s.sourceCoverage : null,
        groundingAccounting,
        gsTickets: numVal(s.tickets),
        gsPlayers: numVal(s.scoredPlayers),
        gsAlerts: numVal(s.playerAlerts),
        gsDossiers: numVal(s.dossierCount),
        gsIssues: numVal(s.deterministicIssues),
        gsBuilderLegs: numVal(p.legs),
        gsBuilderTickets: numVal(p.tickets),
        gsBuilderPlayers: numVal(p.players),
        gsBuilderDossiers: store.ppmSharps.length,
        gsBuilderPosEvLegs: numVal(p.positiveEvLegs),
        gsBuilderIssues: numVal(p.issues),
        ppmLegs: numVal(p.legs),
        ppmTickets: numVal(p.tickets),
        ppmPlayers: numVal(p.players),
        ppmDossiers: store.ppmSharps.length,
        ppmPosEvLegs: numVal(p.positiveEvLegs),
        ppmIssues: numVal(p.issues),
        chainsCount: store.ppmCoBetChains.length,
        coBetLinks: store.ppmCoBetLinks.length,
        coBetPlays: store.ppmCoBetEvidence.length,
        dedicatedIpLinks,
        settlementCoverage: numVal(so.coverageRate),
        settlementMismatches: numVal(so.mismatches),
        traderActionCount: store.traderActions.length,
        immediateActionCount: store.traderActions.filter(
          (a) => (a.urgency ?? '').toLowerCase() === 'immediate',
        ).length,
        asymmetryCount: store.asymmetries.length,
        watchlist: options.getWatchlist(),
        topChains: store.ppmCoBetChains.slice(0, 5),
        topGsAlerts: store.playerAlerts.slice(0, 8),
        topPpmSharps: store.ppmSharps.slice(0, 8),
        topGsBuilderSharps: store.ppmSharps.slice(0, 8),
        topTraderActions: store.traderActions.slice(0, 8),
        domains: store.domainsSummary,
        fantasy402: {
          summary: store.fantasy402Summary,
          topFlags: store.crossDomainSummary?.topFlags ?? [],
          topPlayers: store.crossDomainSummary?.topPlayers ?? [],
        },
        crossDomain: store.crossDomainSummary,
        profilingSummary: store.profilingSummary ?? null,
      });
    },
    '/api/fantasy402': (_req, url) => {
      const store = options.getStore();
      const viewResult = parseQueryEnum(
        url,
        'view',
        ['overview', 'players', 'wagers'] as const,
        'overview',
      );
      if (!viewResult.ok) return queryEnumError(viewResult.error);
      const view = viewResult.value;
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const writer = (url.searchParams.get('writer') ?? '').trim().toLowerCase();
      const filterResult = parseQueryEnum(
        url,
        'filter',
        ['all', 'flagged', 'overlap', 'high'] as const,
        'all',
      );
      if (!filterResult.ok) return queryEnumError(filterResult.error);
      const filter = filterResult.value;
      const matchText = (r: Record<string, string>): boolean =>
        !q || Object.values(r).join(' ').toLowerCase().includes(q);

      const players = store.fantasy402Players.filter((p) => {
        if (!matchText(p)) return false;
        if (filter === 'flagged') return numVal(p.flagsCount) > 0;
        if (filter === 'overlap') return p.inGsLive === 'true' || p.inGsBuilder === 'true';
        if (filter === 'high')
          return p.crossDomainSeverity === 'high' || p.crossDomainSeverity === 'medium';
        return true;
      });
      const wagers = store.fantasy402Wagers.filter((w) => {
        if (!matchText(w)) return false;
        if (writer && w.writer !== writer) return false;
        if (filter === 'flagged') {
          return (
            numVal(store.fantasy402PlayerById.get((w.playerId ?? '').toUpperCase())?.flagsCount) > 0
          );
        }
        if (filter === 'overlap') {
          const k = (w.playerId ?? '').toUpperCase();
          return store.gsPlayerById.has(k) || store.ppmPlayerById.has(k);
        }
        return true;
      });
      const flags = store.fantasy402Flags.filter(matchText);
      const remediations = getFantasy402RemediationForRules([
        ...flags.map((f) => f.rule ?? ''),
        ...(numVal(store.fantasy402Summary.crossWriterWagers) > 0
          ? ['cross_domain_unthrottled']
          : []),
      ]);
      const pitfalls = getFantasy402PitfallsForRemediations(remediations);

      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.fantasy402Summary,
        crossDomain: store.crossDomainSummary,
        manualReference: buildFantasy402ManualSummary(),
        remediations,
        pitfalls,
        view,
        counts: { players: players.length, wagers: wagers.length, flags: flags.length },
        players: view === 'wagers' ? [] : players.slice(0, 120),
        wagers: view === 'players' ? [] : wagers.slice(0, 120),
        flags:
          view === 'players' || view === 'wagers'
            ? store.fantasy402Flags.slice(0, 40)
            : flags.slice(0, 100),
      });
    },
    '/api/winners': (_req, url) => {
      const store = options.getStore();
      const dimensionResult = parseQueryEnum(url, 'dimension', WINNER_DIMENSIONS, 'subSport');
      if (!dimensionResult.ok) return queryEnumError(dimensionResult.error);
      const dimension = dimensionResult.value;
      const domainResult = parseQueryDomain(url, 'domain');
      if (!domainResult.ok) return queryEnumError(domainResult.error);
      const domain = domainResult.value;
      const ch = (url.searchParams.get('channel') ?? '').trim().toLowerCase();
      const bt = (url.searchParams.get('betType') ?? '').trim().toLowerCase();
      const sub = (url.searchParams.get('subSport') ?? '').trim().toLowerCase();
      const mkt = (url.searchParams.get('marketId') ?? '').trim().toLowerCase();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const sortResult = parseQueryEnum(url, 'sort', WINNER_SORT_FILTERS, 'risk');
      if (!sortResult.ok) return queryEnumError(sortResult.error);
      const sort = sortResult.value;
      const limitResult = parseQueryInt(url, 'limit', 60, { min: 1, max: 500 });
      if (!limitResult.ok) return queryEnumError(limitResult.error);
      const limit = limitResult.value;
      const numV = (v: unknown): number => {
        const n = Number(v ?? 0);
        return Number.isFinite(n) ? n : 0;
      };
      const riskOf = (r: CsvRecord): number =>
        r.metricScope === 'settled' ? numV(r.riskUsd) : numV(r.openRiskUsd);

      let rows = store.winnerBreakdownRows.filter((r) => {
        if (dimension && r.dimension !== dimension) return false;
        if (domain && r.domain !== domain) return false;
        if (ch && (r.channel ?? '').toLowerCase() !== ch) return false;
        if (bt && (r.betType ?? '').toLowerCase() !== bt) return false;
        if (sub && (r.subSport ?? '').toLowerCase() !== sub) return false;
        if (mkt && (r.marketId ?? '').toLowerCase() !== mkt) return false;
        if (q) {
          const hay = [r.sliceKey, r.marketLabel, r.channel, r.betType, r.subSport, r.marketId]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      if (sort === 'winrate') {
        rows = rows.filter((r) => r.metricScope !== 'settled' || numV(r.count) >= 20);
        rows = [...rows].sort((a, b) => numV(b.winRate) - numV(a.winRate) || riskOf(b) - riskOf(a));
      } else if (sort === 'net') {
        rows = [...rows].sort((a, b) => numV(b.playerNetUsd) - numV(a.playerNetUsd));
      } else if (sort === 'hold') {
        rows = [...rows].sort((a, b) => numV(b.bookHoldPct) - numV(a.bookHoldPct));
      } else if (sort === 'count') {
        rows = [...rows].sort((a, b) => numV(b.count) - numV(a.count));
      } else {
        rows = [...rows].sort((a, b) => riskOf(b) - riskOf(a));
      }
      return json({
        updatedAt: store.snapshotUpdatedAt,
        dimension,
        domain: domain || null,
        totalMatched: rows.length,
        summary: store.winnerBreakdownSummary,
        rows: rows.slice(0, limit),
      });
    },
    '/api/slices': (_req, url) => {
      const store = options.getStore();
      const dimension =
        (url.searchParams.get('dimension') ?? 'sport_period').trim() || 'sport_period';
      const rawDomain = (
        url.searchParams.get('scopeDomain') ??
        url.searchParams.get('domain') ??
        'all'
      )
        .trim()
        .toLowerCase();
      const scopeDomain =
        !rawDomain || ['all', 'both', 'combined', 'unified'].includes(rawDomain)
          ? ('all' as const)
          : normalizeAuditDomain(rawDomain);
      if (!scopeDomain) {
        return queryEnumError('"scopeDomain" must be one of: all, gslive, gsbuilder, fantasy402');
      }
      const sortBy =
        (url.searchParams.get('sortBy') ?? url.searchParams.get('sort') ?? 'netUsd').trim() ||
        'netUsd';
      const sortOrderResult = parseQueryEnum(url, 'sortOrder', ['asc', 'desc'] as const, 'desc');
      if (!sortOrderResult.ok) return queryEnumError(sortOrderResult.error);
      const sortOrder = sortOrderResult.value;
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const minCountResult = parseQueryInt(url, 'minCount', 5, { min: 1, max: 10_000 });
      if (!minCountResult.ok) return queryEnumError(minCountResult.error);
      const minCount = minCountResult.value;
      const limitResult = parseQueryInt(url, 'limit', 40, { min: 1, max: 5000 });
      if (!limitResult.ok) return queryEnumError(limitResult.error);
      const limit = limitResult.value;
      const offsetResult = parseQueryInt(url, 'offset', 0, { min: 0, max: 10_000_000 });
      if (!offsetResult.ok) return queryEnumError(offsetResult.error);
      const offset = offsetResult.value;
      const playerId = (
        url.searchParams.get('playerId') ??
        url.searchParams.get('player') ??
        ''
      ).trim();
      const includeSiblingsResult = parseQueryBool(url, 'includeSiblings', true);
      if (!includeSiblingsResult.ok) return queryEnumError(includeSiblingsResult.error);
      const includeSiblings = includeSiblingsResult.value;
      const toolInput: Record<string, unknown> = {
        dimension,
        scopeDomain,
        sortBy,
        sortOrder,
        minCount,
        limit: q ? 5000 : limit,
        offset: q ? 0 : offset,
        includeSiblings,
      };
      for (const field of [
        'agent',
        'sport',
        'subSport',
        'period',
        'market',
        'marketKind',
        'marketId',
        'betType',
        'profile',
      ] as const) {
        const val = (url.searchParams.get(field) ?? '').trim();
        if (val) toolInput[field] = val;
      }
      if (playerId) toolInput.playerId = playerId;
      try {
        const res = querySliceAnalytics(store, toolInput);
        const rawRows = Array.isArray(res.rows) ? (res.rows as Array<Record<string, unknown>>) : [];
        const filteredRows = q
          ? rawRows.filter((r) => JSON.stringify(r).toLowerCase().includes(q))
          : rawRows;
        return json({
          updatedAt: store.snapshotUpdatedAt,
          ...res,
          totalMatched: filteredRows.length,
          offset,
          limit,
          rows: q ? filteredRows.slice(offset, offset + limit) : filteredRows,
        });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    '/api/manager-tools': async (_req, url) => {
      const store = options.getStore();
      const action = (url.searchParams.get('action') ?? 'status').trim().toLowerCase();
      const domain = (url.searchParams.get('domain') ?? 'all').trim().toLowerCase();
      const permissionKey = (url.searchParams.get('permissionKey') ?? '').trim();
      const permissionKeys = (url.searchParams.get('permissionKeys') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const limitResult = parseQueryInt(url, 'limit', 25, { min: 1, max: 200 });
      if (!limitResult.ok) return queryEnumError(limitResult.error);
      const limit = limitResult.value;
      const isPrune = action === 'prune';
      const rawDryRun = url.searchParams.get('dryRun')?.trim().toLowerCase();
      if (isPrune && (rawDryRun === 'false' || rawDryRun === '0')) {
        return json(
          {
            error:
              'Destructive session pruning is not allowed on GET; use dryRun=true or run `bun run mt:prune`.',
          },
          405,
        );
      }
      try {
        const result = await callAuditTool(
          'manager_tools_session',
          {
            action,
            domain,
            limit,
            ...(isPrune ? { dryRun: true } : {}),
            ...(permissionKey ? { permissionKey } : {}),
            ...(permissionKeys.length ? { permissionKeys } : {}),
          },
          { store, mcpEnv: options.mcpEnv, fetch: options.mcpFetch, routeBot: routeBotMessage },
        );
        return json({ updatedAt: store.snapshotUpdatedAt, ...(result as Record<string, unknown>) });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    '/api/manager-tools/contract': async (_req, url) => {
      const store = options.getStore();
      const topic = (url.searchParams.get('topic') ?? 'all').trim().toLowerCase();
      const domain = (url.searchParams.get('domain') ?? 'all').trim().toLowerCase();
      const permissionKey = (url.searchParams.get('permissionKey') ?? '').trim();
      const permissionKeys = (url.searchParams.get('permissionKeys') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const wagerId = (url.searchParams.get('wagerId') ?? '').trim();
      const wagerIds = (url.searchParams.get('wagerIds') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        const result = await callAuditTool(
          'manager_tools_contract',
          {
            topic,
            domain,
            ...(permissionKey ? { permissionKey } : {}),
            ...(permissionKeys.length ? { permissionKeys } : {}),
            ...(wagerId ? { wagerId } : {}),
            ...(wagerIds.length ? { wagerIds } : {}),
          },
          { store, mcpEnv: options.mcpEnv, fetch: options.mcpFetch, routeBot: routeBotMessage },
        );
        return json({ updatedAt: store.snapshotUpdatedAt, ...(result as Record<string, unknown>) });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    '/api/data-inventory': async (_req, url) => {
      const store = options.getStore();
      const staleParam = url.searchParams.get('staleAfterHours')?.trim();
      const includeRollupParam = url.searchParams.get('includeRollup')?.trim();
      const includeSessionsParam = url.searchParams.get('includeSessions')?.trim();
      const toolInput: Record<string, unknown> = {};
      if (staleParam) toolInput.staleAfterHours = Number(staleParam);
      if (includeRollupParam) toolInput.includeRollup = includeRollupParam;
      if (includeSessionsParam) toolInput.includeSessions = includeSessionsParam;
      try {
        const result = await callAuditTool('data_inventory', toolInput, {
          store,
          mcpEnv: options.mcpEnv,
          fetch: options.mcpFetch,
          routeBot: routeBotMessage,
        });
        return json({ updatedAt: store.snapshotUpdatedAt, ...(result as Record<string, unknown>) });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    '/api/lookalikes': (_req, url) => {
      const store = options.getStore();
      const rawDomain = (url.searchParams.get('domain') ?? '').trim().toLowerCase();
      const domain = rawDomain ? normalizeAuditDomain(rawDomain) : null;
      if (domain !== 'gslive' && domain !== 'gsbuilder') {
        return queryEnumError(
          '"domain" is required and must be "gslive" or "gsbuilder" (cohorts never mix).',
        );
      }
      const anchor = (url.searchParams.get('anchor') ?? '').trim();
      const anchorPlayerId = (url.searchParams.get('anchorPlayerId') ?? anchor).trim();
      const focusPlayerId = (url.searchParams.get('playerId') ?? anchor).trim();
      const unflaggedResult = parseQueryBool(url, 'unflaggedOnly', domain === 'gslive');
      if (!unflaggedResult.ok) return queryEnumError(unflaggedResult.error);
      const unflaggedOnly = unflaggedResult.value;
      const minTicketsResult = parseQueryInt(url, 'minTickets', 10, { min: 0, max: 100_000 });
      if (!minTicketsResult.ok) return queryEnumError(minTicketsResult.error);
      const minTickets = minTicketsResult.value;
      const limitResult = parseQueryInt(url, 'limit', 25, { min: 1, max: 500 });
      if (!limitResult.ok) return queryEnumError(limitResult.error);
      const limit = limitResult.value;
      const sortBy = (url.searchParams.get('sortBy') ?? '').trim();
      try {
        const result = queryLookalikes(store, {
          domain,
          ...(anchorPlayerId ? { anchorPlayerId } : {}),
          ...(focusPlayerId ? { playerId: focusPlayerId } : {}),
          unflaggedOnly,
          minTickets,
          limit,
          ...(sortBy ? { sortBy } : {}),
        });
        const matches = Array.isArray(result.matches) ? result.matches : [];
        return json({
          updatedAt: store.snapshotUpdatedAt,
          ...result,
          anchor: result.explanation ?? null,
          rows: matches,
        });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    '/api/profiling': (_req, url) => {
      const store = options.getStore();
      const idsRaw = (url.searchParams.get('ids') ?? '').trim();
      if (idsRaw) {
        try {
          const ids = idsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const res = queryPlayerProfile(store, { playerIds: ids });
          return json({ updatedAt: store.snapshotUpdatedAt, ...res });
        } catch (error) {
          return errorResponse(error, 500);
        }
      }
      const modeResult = parseQueryEnum(url, 'mode', PROFILING_MODES, 'all');
      if (!modeResult.ok) return queryEnumError(modeResult.error);
      const mode = modeResult.value;
      const rawDom = (url.searchParams.get('domain') ?? '').trim().toLowerCase();
      let normDom = '';
      if (rawDom) {
        const resolvedDomain = rawDom === 'all' ? 'all' : normalizeAuditDomain(rawDom);
        if (!resolvedDomain) {
          return queryEnumError('"domain" must be one of: all, gslive, gsbuilder, fantasy402');
        }
        normDom = resolvedDomain;
      }
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const limitResult = parseQueryInt(url, 'limit', 120, { min: 1, max: 5000 });
      if (!limitResult.ok) return queryEnumError(limitResult.error);
      const limit = limitResult.value;
      const offsetResult = parseQueryInt(url, 'offset', 0, { min: 0, max: 10_000_000 });
      if (!offsetResult.ok) return queryEnumError(offsetResult.error);
      const offset = offsetResult.value;
      let rows = filterCanonicalProfiles(
        store.playerProfiles ?? [],
        mode,
        normDom === 'all' ? '' : normDom,
      );
      if (q) {
        rows = rows.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q));
      }
      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.profilingSummary ?? null,
        mode,
        domain: normDom || null,
        totalMatched: rows.length,
        offset,
        limit,
        rows: rows.slice(offset, offset + limit),
      });
    },
    '/api/customers': (_req, url) => {
      const store = options.getStore();
      const rule = (url.searchParams.get('rule') ?? '').trim().toLowerCase();
      const agent = (url.searchParams.get('agent') ?? '').trim().toLowerCase();
      const tierResult = parseQueryEnum(
        url,
        'tier',
        CUSTOMER_TIER_FILTERS,
        rule || agent ? 'all' : 'active',
      );
      if (!tierResult.ok) return queryEnumError(tierResult.error);
      const tier = tierResult.value;
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const policyRaw = (
        url.searchParams.get('policyProfile') ??
        url.searchParams.get('policy') ??
        ''
      ).trim();
      const limitResult = parseQueryInt(url, 'limit', 200, { min: 1, max: 5000 });
      if (!limitResult.ok) return queryEnumError(limitResult.error);
      const limit = limitResult.value;
      const offsetResult = parseQueryInt(url, 'offset', 0, { min: 0, max: 10_000_000 });
      if (!offsetResult.ok) return queryEnumError(offsetResult.error);
      const offset = offsetResult.value;
      let policy = null;
      try {
        if (policyRaw) policy = resolveAuditPolicy(policyRaw);
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
      const effTier = (r: CsvRecord): string =>
        policy ? tierForScore(Number(r.auditScore ?? 0), policy.tierCutoffs) : (r.tier ?? 'none');
      const rows = store.customerAuditRows.filter((r) => {
        const t = effTier(r);
        if (tier === 'active' && t === 'none') return false;
        if (tier === 'flagged' && !['high', 'medium', 'watch'].includes(t)) return false;
        if (['high', 'medium', 'watch', 'none'].includes(tier) && t !== tier) return false;
        if (rule && !(r.rules ?? '').split(';').includes(rule)) return false;
        if (
          agent &&
          (r.agent ?? '').toLowerCase() !== agent &&
          (r.masterAgent ?? '').toLowerCase() !== agent
        ) {
          return false;
        }
        if (q && !Object.values(r).join(' ').toLowerCase().includes(q)) return false;
        return true;
      });
      const reclassifiedCount = policy
        ? store.customerAuditRows.filter((r) => effTier(r) !== (r.tier ?? 'none')).length
        : 0;
      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.customerAuditSummary,
        ...(policy
          ? {
              policy: { profile: policy.id, tierCutoffs: policy.tierCutoffs },
              reclassifiedCount,
            }
          : {}),
        totalMatched: rows.length,
        offset,
        limit,
        rows: rows
          .slice(offset, offset + limit)
          .map((r) => (policy ? { ...r, baselineTier: r.tier, policyTier: effTier(r) } : r)),
      });
    },
    '/api/cross-domain': (_req, url) => {
      const store = options.getStore();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const connections = q
        ? store.crossDomainConnections.filter((r) =>
            Object.values(r).join(' ').toLowerCase().includes(q),
          )
        : store.crossDomainConnections;
      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.crossDomainSummary,
        connectionsTotal: connections.length,
        connections: connections.slice(0, 150),
        infra: store.connectionAudit,
      });
    },
    '/api/actions': (_req, url) => {
      const store = options.getStore();
      const urgencyResult = parseQueryEnum(
        url,
        'urgency',
        ['all', 'immediate', 'high', 'review'] as const,
        'all',
      );
      if (!urgencyResult.ok) return queryEnumError(urgencyResult.error);
      const urgency = urgencyResult.value;
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = store.traderActions.filter((a) => {
        if (urgency !== 'all' && (a.urgency ?? '').toLowerCase() !== urgency) return false;
        if (q && !Object.values(a).join(' ').toLowerCase().includes(q)) return false;
        return true;
      });
      return json({ total: rows.length, rows });
    },
    '/api/asymmetry': (_req, url) => {
      const store = options.getStore();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = q
        ? store.asymmetries.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q))
        : store.asymmetries;
      return json({ total: rows.length, rows: rows.slice(0, 150) });
    },
    '/api/betlogs': (_req, _url) => {
      const store = options.getStore();
      return json({
        summary: store.betlogSummary,
        profiles: store.profileTemplates.slice(0, 50),
        slices: store.betlogSlices,
        deepEvents: store.betlogDeepEvents.slice(0, 80),
      });
    },
    '/api/micro': (_req, _url) => {
      const store = options.getStore();
      return json({
        players: store.playerMicrostructure.slice(0, 100),
        collarGroups: store.collarGroups,
      });
    },
    '/api/chains': (_req, _url) => {
      const store = options.getStore();
      return json({
        ppmChains: store.ppmCoBetChains,
        gsClusters: store.linkageClusters,
      });
    },
    '/api/cobet': (_req, url) => {
      const store = options.getStore();
      const fltResult = parseQueryEnum(
        url,
        'filter',
        ['all', 'before', 'after', 'sync', 'ded_ip', 'sameprice'] as const,
        'all',
      );
      if (!fltResult.ok) return queryEnumError(fltResult.error);
      const flt = fltResult.value;
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = store.ppmCoBetLinks.filter((r) => {
        if (flt === 'before' && r.timingRole !== 'peer_before_leader') return false;
        if (flt === 'after' && r.timingRole !== 'peer_after_follower') return false;
        if (flt === 'sync' && numVal(r.syncWithin60s) < 2) return false;
        if (flt === 'ded_ip' && r.ipCrossRefStatus !== 'dedicated_ip_match') return false;
        if (flt === 'sameprice' && r.mechanism !== 'same_price_collar_split') return false;
        if (q) {
          const hay = [
            r.sharpPlayerId,
            r.peerPlayerId,
            r.sharpAgent,
            r.peerAgent,
            r.dedicatedSharedIps,
            r.relaySharedIps,
            r.sampleMatches,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      return json({ total: rows.length, rows: rows.slice(0, 120) });
    },
    '/api/plays': (_req, url) => {
      const store = options.getStore();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = store.ppmCoBetEvidence.filter((p) => {
        if (!q) return true;
        const hay = [
          p.leaderId,
          p.followerId,
          p.eventId,
          p.marketId,
          p.market,
          p.eventDetails,
          p.sharedIp,
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
      return json({ total: rows.length, rows: rows.slice(0, 150) });
    },
    '/api/profiles': (_req, url) => {
      const store = options.getStore();
      const rawSource = (url.searchParams.get('source') ?? '').trim().toLowerCase() || 'ppm';
      const domain = normalizeAuditDomain(rawSource);
      const source = domain ?? rawSource;
      if (
        !domain &&
        !['customers', 'customer-audit', 'canonical', 'profiling', 'watchlist'].includes(source)
      ) {
        return queryEnumError(
          '"source" must be one of: gslive, gsbuilder, fantasy402, customers, canonical, watchlist',
        );
      }
      let channel = (url.searchParams.get('channel') ?? 'all').trim().toLowerCase() || 'all';
      if (source === 'fantasy402') {
        const channelResult = parseQueryEnum(url, 'channel', FANTASY402_PROFILE_CHANNELS, 'all');
        if (!channelResult.ok) return queryEnumError(channelResult.error);
        channel = channelResult.value;
      } else if (source === 'customers' || source === 'customer-audit') {
        const channelResult = parseQueryEnum(url, 'channel', CUSTOMER_PROFILE_CHANNELS, 'all');
        if (!channelResult.ok) return queryEnumError(channelResult.error);
        channel = channelResult.value;
      } else if (source === 'canonical' || source === 'profiling') {
        const channelResult = parseQueryEnum(url, 'channel', CANONICAL_PROFILE_CHANNELS, 'all');
        if (!channelResult.ok) return queryEnumError(channelResult.error);
        channel = channelResult.value;
      }
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      let rows: CsvRecord[];
      if (source === 'gslive') {
        rows = store.playerScores.filter((p) => (p.severity ?? 'none') !== 'none');
      } else if (source === 'fantasy402') {
        rows = store.fantasy402Players.filter((p) => {
          if (channel === 'flagged') return numVal(p.flagsCount) > 0;
          if (channel === 'overlap') return p.inGsLive === 'true' || p.inGsBuilder === 'true';
          if (['high', 'medium', 'watch'].includes(channel)) {
            return (p.crossDomainSeverity ?? 'none') === channel;
          }
          return true;
        });
      } else if (source === 'customers' || source === 'customer-audit') {
        rows = store.customerAuditRows
          .filter((r) => {
            if (channel === 'everything') return true;
            if (channel === 'all') return (r.tier ?? 'none') !== 'none';
            if (['high', 'medium', 'watch'].includes(channel)) return r.tier === channel;
            if (channel === 'alerts') return (r.rules ?? '').includes('book_alert_clean_elsewhere');
            if (channel === 'f402only') return (r.rules ?? '').includes('f402_alert_only_unlinked');
            if (channel === 'cross') return (r.rules ?? '').includes('cross_domain_flagged');
            if (channel === 'sharp') return (r.rules ?? '').includes('closing_line_sharp');
            return (r.tier ?? 'none') !== 'none';
          })
          .map((r) => ({
            ...r,
            playerId: r.customerId ?? '',
            severity: r.tier ?? 'none',
          }));
      } else if (source === 'canonical' || source === 'profiling') {
        rows = filterCanonicalProfiles(store.playerProfiles ?? [], channel).map((r) => ({
          ...r,
          severity:
            numVal(r.domainCount) > 1
              ? 'watch'
              : numVal(r.playerNetUsd) >= 1000
                ? 'high'
                : numVal(r.playerNetUsd) >= 250
                  ? 'medium'
                  : 'none',
          profit: r.playerNetUsd ?? '0',
        }));
      } else if (source === 'watchlist') {
        const watched = options.getWatchlist();
        rows = watched.map((id) => {
          const ppm = store.ppmPlayerById.get(id);
          const gs = store.gsPlayerById.get(id);
          return (
            ppm ??
            gs ?? {
              playerId: id,
              agent: '—',
              severity: 'watch',
              profit: '0',
              roi: '0',
              tickets: '0',
              winZ: '0',
              profitZ: '0',
            }
          );
        });
      } else {
        rows = store.ppmSharps.filter((p) => {
          if (
            channel !== 'all' &&
            !(p.qualificationChannels ?? '').toLowerCase().includes(channel)
          ) {
            return false;
          }
          return true;
        });
      }
      if (q) {
        rows = rows.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q));
      }
      return json({ total: rows.length, rows: rows.slice(0, 120) });
    },
    '/api/ip': (_req, url) => {
      const store = options.getStore();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const ppmDedicated = store.ppmCoBetLinks.filter(
        (r) =>
          r.ipCrossRefStatus === 'dedicated_ip_match' &&
          (!q || Object.values(r).join(' ').toLowerCase().includes(q)),
      );
      const ppmRelay = store.ppmCoBetLinks.filter(
        (r) =>
          r.ipCrossRefStatus === 'relay_ip_match' &&
          (!q || Object.values(r).join(' ').toLowerCase().includes(q)),
      );
      const gsDedicated = store.linkageEdges.filter(
        (e) =>
          (e.dedicatedIps ?? '').trim() !== '' &&
          (!q || Object.values(e).join(' ').toLowerCase().includes(q)),
      );
      return json({ ppmDedicated, ppmRelay, gsDedicated });
    },
    '/api/ev': (_req, _url) => {
      const store = options.getStore();
      return json({
        markets: store.ppmMarkets.filter((m) => numVal(m.positiveEvLegs) > 0).slice(0, 25),
        events: store.ppmEvents.filter((e) => numVal(e.positiveEvLegs) > 0).slice(0, 25),
        pricingExceptions: store.pricingExceptions,
      });
    },
    '/api/issues': (_req, url) => {
      const store = options.getStore();
      const source = (url.searchParams.get('source') ?? '').trim().toLowerCase() || 'gslive';
      const domain = normalizeAuditDomain(source);
      if (source !== 'all' && !domain) {
        return queryEnumError(
          '"source" must be one of: all, gslive, gsbuilder, fantasy402 (aliases ppm, f402 accepted)',
        );
      }
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const base =
        source === 'all'
          ? [...store.issues, ...store.ppmIssues, ...store.fantasy402Flags]
          : domain === 'gsbuilder' || source === 'ppm'
            ? store.ppmIssues
            : domain === 'fantasy402'
              ? store.fantasy402Flags
              : store.issues;
      const rows = q
        ? base.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q))
        : base;
      return json({ source: domain ?? source, total: rows.length, rows: rows.slice(0, 100) });
    },
    '/api/search': (_req, url) => {
      const store = options.getStore();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      if (!q) return json({ players: [], ipMatches: [], events: [] });
      const seen = new Set<string>();
      const players: Array<{ playerId: string; agent: string; severity: string; profit: number }> =
        [];
      for (const p of store.ppmPlayers) {
        if (
          (p.playerId ?? '').toLowerCase().includes(q) ||
          (p.agent ?? '').toLowerCase().includes(q)
        ) {
          const id = p.playerId!;
          if (!seen.has(id.toUpperCase())) {
            seen.add(id.toUpperCase());
            players.push({
              playerId: id,
              agent: p.agent ?? '',
              severity: p.severity ?? 'none',
              profit: numVal(p.profit),
            });
          }
        }
        if (players.length >= 20) break;
      }
      if (players.length < 25) {
        for (const p of store.fantasy402Players) {
          if (
            (p.playerId ?? '').toLowerCase().includes(q) ||
            (p.agent ?? '').toLowerCase().includes(q)
          ) {
            const id = p.playerId!;
            if (!seen.has(id.toUpperCase())) {
              seen.add(id.toUpperCase());
              players.push({
                playerId: id,
                agent: p.agent ?? '',
                severity: numVal(p.flagsCount) > 0 ? 'watch' : 'none',
                profit: 0,
              });
            }
          }
          if (players.length >= 25) break;
        }
      }
      if (players.length < 25) {
        for (const p of store.playerScores) {
          if (
            (p.playerId ?? '').toLowerCase().includes(q) ||
            (p.agent ?? '').toLowerCase().includes(q)
          ) {
            const id = p.playerId!;
            if (!seen.has(id.toUpperCase())) {
              seen.add(id.toUpperCase());
              players.push({
                playerId: id,
                agent: p.agent ?? '',
                severity: p.severity ?? 'none',
                profit: numVal(p.profit),
              });
            }
          }
          if (players.length >= 25) break;
        }
      }
      const ipMatches: Array<{ ip: string; a: string; b: string }> = [];
      for (const r of store.ppmCoBetLinks) {
        const ips = [r.dedicatedSharedIps, r.relaySharedIps].filter(Boolean).join(';');
        if (ips.toLowerCase().includes(q)) {
          ipMatches.push({ ip: ips, a: r.sharpPlayerId ?? '', b: r.peerPlayerId ?? '' });
        }
      }
      for (const e of store.linkageEdges) {
        const ips = [e.dedicatedIps, e.relayIps].filter(Boolean).join(';');
        if (ips.toLowerCase().includes(q)) {
          ipMatches.push({ ip: ips, a: e.playerA ?? '', b: e.playerB ?? '' });
        }
      }
      const events = store.ppmEvents
        .filter(
          (e) =>
            (e.eventId ?? '').toLowerCase().includes(q) ||
            (e.matchup ?? '').toLowerCase().includes(q),
        )
        .slice(0, 12);
      return json({ players, ipMatches: ipMatches.slice(0, 15), events });
    },
    '/api/watchlist': (_req, _url) => {
      return json({ watchlist: options.getWatchlist() });
    },
    '/reports/latest.zip': (req, _url) => {
      const store = options.getStore();
      return serveAuditZip(req, store.outDir);
    },
    '/api/mcp/f402': handleMcpBookdeskOps,
    '/api/mcp/sportsdesk': handleMcpBookdeskOps,
  };

  const exactPostRoutes: Record<string, RouteHandler> = {
    '/api/mcp/call': async (req, _url) => {
      const body = (await req.json().catch(() => ({}))) as {
        server?: unknown;
        tool?: unknown;
        arguments?: unknown;
      };
      const serverId = typeof body.server === 'string' ? body.server.trim() : '';
      const toolName = typeof body.tool === 'string' ? body.tool.trim() : '';
      if (!serverId || !toolName) {
        return json({ error: 'Provide server and tool' }, 400);
      }
      const rawArgs = body.arguments;
      if (
        rawArgs !== undefined &&
        (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs))
      ) {
        return json({ error: 'arguments must be a JSON object' }, 400);
      }
      const server = findMcpServer(serverId, options.mcpEnv);
      if (!server) return json({ error: 'Unknown MCP server: ' + serverId }, 404);
      if (!isWebMcpToolAllowed(server.id, toolName, options.mcpEnv)) {
        const allowed = allowedWebMcpTools(server.id, options.mcpEnv);
        return json(
          {
            error:
              `Tool "${toolName}" is not on the read-only Mini App allowlist for server "${server.id}". ` +
              (allowed.length > 0
                ? `Allowed tools: ${allowed.join(', ')}. `
                : 'No tools are allowlisted for this server. ') +
              `Add exact server:tool pairs to ${WEB_MCP_CALL_ALLOWLIST_ENV} to extend the policy.`,
            server: server.id,
            allowed,
          },
          403,
        );
      }
      try {
        const result = await callMcpTool(
          server,
          toolName,
          (rawArgs as Record<string, unknown> | undefined) ?? {},
          {
            env: options.mcpEnv,
            fetch: options.mcpFetch,
            timeoutMs: options.mcpTimeoutMs ?? 15_000,
          },
        );
        const text = extractMcpText(result);
        let data: unknown = result.structuredContent;
        if (data === undefined && text) {
          try {
            data = JSON.parse(text) as unknown;
          } catch {
            data = text;
          }
        }
        return json({
          ok: !result.isError,
          server: server.id,
          tool: toolName,
          isError: Boolean(result.isError),
          data,
          text,
        });
      } catch (error) {
        return errorResponse(error, 502);
      }
    },
    '/api/mcp/docs': async (req, _url) => {
      const body = (await req.json().catch(() => ({}))) as { query?: unknown };
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query) return json({ error: 'Provide a search query' }, 400);
      if (query.length > 500) return json({ error: 'Query too long (max 500 chars)' }, 400);
      try {
        const chunks = await searchCloudflareDocs(query, {
          env: options.mcpEnv,
          fetch: options.mcpFetch,
          timeoutMs: options.mcpTimeoutMs ?? 12_000,
        });
        return json({ ok: true, query, chunks });
      } catch (error) {
        return errorResponse(error, 502);
      }
    },
    '/api/mcp/portal/toggle': async (req, _url) => {
      const body = (await req.json().catch(() => ({}))) as {
        serverId?: unknown;
        action?: unknown;
      };
      const serverId = typeof body.serverId === 'string' ? body.serverId.trim() : '';
      let action: 'toggle' | 'untoggle';
      if (body.action === undefined || body.action === null) {
        action = 'toggle';
      } else if (typeof body.action === 'string') {
        const normalizedAction = body.action.trim().toLowerCase();
        if (normalizedAction === '') {
          action = 'toggle';
        } else if (normalizedAction === 'toggle' || normalizedAction === 'untoggle') {
          action = normalizedAction;
        } else {
          return json({ error: '"action" must be "toggle" or "untoggle"' }, 400);
        }
      } else {
        return json({ error: '"action" must be "toggle" or "untoggle"' }, 400);
      }
      if (!serverId) return json({ error: 'Provide serverId' }, 400);
      try {
        const data = await togglePortalServer(serverId, action, {
          env: options.mcpEnv,
          fetch: options.mcpFetch,
          timeoutMs: options.mcpTimeoutMs ?? 15_000,
        });
        return json({ ok: true, serverId, action, data });
      } catch (error) {
        return errorResponse(error, 502);
      }
    },
    '/api/mcp/audit': async (_req, _url) => {
      const store = options.getStore();
      try {
        const report = await runCloudflareConnectionAudit({
          env: options.mcpEnv,
          fetch: options.mcpFetch,
          timeoutMs: options.mcpTimeoutMs ?? 8000,
        });
        applyConnectionAuditReport(store, report);
        await Bun.write(
          defaultConnectionAuditReportPath(store.outDir),
          JSON.stringify(report, null, 2) + '\n',
        ).catch(() => {});
        return json({ ok: true, report });
      } catch (error) {
        return errorResponse(error, 502);
      }
    },
    '/api/mcp/ask': async (req, _url) => {
      const store = options.getStore();
      const body = (await req.json().catch(() => ({}))) as {
        repo?: unknown;
        question?: unknown;
      };
      const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!isValidRepoName(repo)) {
        return json({ error: 'Provide repo as owner/name' }, 400);
      }
      if (!question) {
        return json({ error: 'Provide a question' }, 400);
      }
      if (question.length > 2000) {
        return json({ error: 'Question is too long (max 2000 characters)' }, 400);
      }
      try {
        const answer = await askDeepWiki(repo, question, {
          env: options.mcpEnv,
          fetch: options.mcpFetch,
          timeoutMs: options.mcpTimeoutMs,
        });
        return json({ ok: true, repo, question, answer, updatedAt: store.snapshotUpdatedAt });
      } catch (error) {
        return errorResponse(error, 502);
      }
    },
    '/api/tools/call': async (req, _url) => {
      const store = options.getStore();
      const body = (await req.json().catch(() => ({}))) as {
        name?: unknown;
        arguments?: unknown;
      };
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) return json({ error: 'Provide tool name' }, 400);
      const rawArgs = body.arguments;
      if (
        rawArgs !== undefined &&
        (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs))
      ) {
        return json({ error: 'arguments must be a JSON object' }, 400);
      }
      try {
        const result = await callAuditTool(
          name,
          (rawArgs as Record<string, unknown> | undefined) ?? {},
          {
            store,
            mcpEnv: options.mcpEnv,
            fetch: options.mcpFetch,
            routeBot: routeBotMessage,
          },
        );
        return json({ ok: true, tool: name, result, loadedAt: store.loadedAt });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    '/api/watchlist': async (req, _url) => {
      const body = (await req.json().catch(() => ({}))) as { id?: string };
      if (!body.id?.trim()) return json({ error: 'Missing id' }, 400);
      const watchlist = await options.addWatch(body.id.trim());
      return json({ watchlist });
    },
    '/api/runaudit': async (_req, _url) => {
      await options.runAuditAndReload();
      return json({ ok: true, loadedAt: options.getStore().loadedAt });
    },
    '/api/fantasy402/refresh': async (_req, _url) => {
      if (!isLiveNetworkAllowed(process.env) || isFantasy402LivePaused(process.env)) {
        return json(
          {
            ok: false,
            paused: true,
            refreshed: false,
            error:
              '[PAUSED] Fantasy402 live refresh is paused. Set AUDIT_TOOLS_LIVE_NETWORK=1 and FANTASY402_ALLOW_LIVE=1 to re-enable.',
            summary: options.getStore().fantasy402Summary,
          },
          503,
        );
      }
      if (options.refreshFantasy402) {
        await options.refreshFantasy402();
      }
      return json({
        ok: true,
        refreshed: Boolean(options.refreshFantasy402),
        summary: options.getStore().fantasy402Summary,
      });
    },
    '/api/customers/refresh': async (_req, _url) => {
      if (!isLiveNetworkAllowed(process.env) || isFantasy402LivePaused(process.env)) {
        return json(
          {
            ok: false,
            paused: true,
            refreshed: false,
            error:
              '[PAUSED] Customer audit R2 refresh is paused. Set AUDIT_TOOLS_LIVE_NETWORK=1 and FANTASY402_ALLOW_LIVE=1 to re-enable.',
            summary: options.getStore().customerAuditSummary,
          },
          503,
        );
      }
      if (options.refreshCustomerAudit) {
        await options.refreshCustomerAudit();
      }
      return json({
        ok: true,
        refreshed: Boolean(options.refreshCustomerAudit),
        summary: options.getStore().customerAuditSummary,
      });
    },
  };

  let brandShowcaseZipCache: {
    readonly fingerprint: string;
    readonly etag: string;
    readonly bytes: Uint8Array;
    readonly lastModified: string;
  } | null = null;

  const handlers = {
    handleHealth: (): Response => {
      return new Response('OK', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    },
    handleReady: (): Response => {
      return new Response('Ready', {
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-ready': '1' },
      });
    },
    handleAppPage: (): Response => {
      return new Response(appHtml, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    },
    handleLogoPng: (req: Request): Response => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      return brandImageResponse(
        req,
        getStaticAppLogoPng(),
        'public, max-age=86400, stale-while-revalidate=604800',
      );
    },
    handleFaviconIco: (req: Request): Response => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      return brandImageResponse(
        req,
        getStaticFaviconIco(),
        'public, max-age=86400, stale-while-revalidate=604800',
      );
    },
    handleManifest: (): Response => {
      return new Response(JSON.stringify(buildMiniAppManifest()), {
        headers: {
          'content-type': 'application/manifest+json; charset=utf-8',
          'cache-control': 'public, max-age=300',
          'x-content-type-options': 'nosniff',
        },
      });
    },
    handleBrandIcon: async (req: Request, url: URL): Promise<Response> => {
      const iconMatch = /^\/brand\/icon(?:\.(png|webp|jpe?g))?$/i.exec(url.pathname);
      if (!iconMatch) return json({ error: 'Invalid brand icon path' }, 404);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      const ext = (iconMatch[1] ?? '').toLowerCase();
      const format = resolveBrandRequestFormat(url, ext);
      if (!format) return json({ error: 'Invalid brand format' }, 400);
      const icon = await renderAppIconImage({
        format,
        size: parseOptionalQueryNumber(url.searchParams.get('size')),
      });
      return brandImageResponse(req, icon);
    },
    handleBrandShowcase: (req: Request): Promise<Response> =>
      serveBrandingDocument(req, BRANDING_SHOWCASE_PATH, {
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'public, max-age=300',
        etagPrefix: 'brand-showcase',
        compress: true,
        range: true,
        csp: STATIC_HTML_DOC_CSP,
        missingMessage: 'Branding showcase missing — run bun run brand:map to generate it',
      }),
    handleBrandShowcaseManifest: (req: Request): Promise<Response> =>
      serveBrandingDocument(req, BRANDING_MANIFEST_PATH, {
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'public, max-age=300',
        etagPrefix: 'brand-manifest',
        compress: true,
        missingMessage: 'Branding manifest missing — run bun run brand:map to generate it',
      }),
    handleBrandShowcaseSnapshot: (req: Request): Promise<Response> =>
      serveBrandingDocument(req, BRANDING_SNAPSHOT_PATH, {
        contentType: 'image/png',
        cacheControl: 'public, max-age=300',
        etagPrefix: 'brand-snapshot',
        range: true,
        missingMessage: 'Branding snapshot missing — run bun run brand:map to generate it',
      }),
    handleBrandShowcaseZip: async (req: Request): Promise<Response> => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      const paths = {
        html: BRANDING_SHOWCASE_PATH,
        snapshot: BRANDING_SNAPSHOT_PATH,
        manifest: BRANDING_MANIFEST_PATH,
      } as const;
      const files = {
        html: Bun.file(paths.html),
        snapshot: Bun.file(paths.snapshot),
        manifest: Bun.file(paths.manifest),
      } as const;
      const info = await Promise.allKeyed({
        html: files.html.stat().catch(() => null),
        snapshot: files.snapshot.stat().catch(() => null),
        manifest: files.manifest.stat().catch(() => null),
      });
      if (!info.html?.isFile() || !info.snapshot?.isFile() || !info.manifest?.isFile()) {
        return json(
          { error: 'Branding bundle missing — run bun run brand:map to generate it' },
          404,
        );
      }
      const bytes = await Promise.allKeyed({
        html: files.html.bytes(),
        snapshot: files.snapshot.bytes(),
        manifest: files.manifest.bytes(),
      });
      const fingerprint = new Bun.CryptoHasher('sha256')
        .update(bytes.html)
        .update(bytes.snapshot)
        .update(bytes.manifest)
        .digest('hex');
      let cached = brandShowcaseZipCache;
      if (!cached || cached.fingerprint !== fingerprint) {
        const zipEntry = (name: string, data: Uint8Array): File =>
          new File([new Uint8Array(data)], name, {
            lastModified: BRANDING_ZIP_ENTRY_MTIME_MS,
          });
        const archive = new Bun.Archive(
          {
            'branding-showcase.html': zipEntry('branding-showcase.html', bytes.html),
            'branding-snapshot.png': zipEntry('branding-snapshot.png', bytes.snapshot),
            'branding-manifest.json': zipEntry('branding-manifest.json', bytes.manifest),
          },
          { format: 'zip' },
        );
        const zipBytes = new Uint8Array(await archive.bytes());
        cached = {
          fingerprint,
          etag: `"brand-showcase-zip-${new Bun.CryptoHasher('sha256').update(zipBytes).digest('hex').slice(0, 24)}"`,
          bytes: zipBytes,
          lastModified: new Date(
            Math.max(info.html.mtimeMs, info.snapshot.mtimeMs, info.manifest.mtimeMs),
          ).toUTCString(),
        };
        brandShowcaseZipCache = cached;
      }
      const headers = {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="securebot-branding-audit.zip"',
        'cache-control': 'public, max-age=300',
        'x-content-type-options': 'nosniff',
        etag: cached.etag,
        'last-modified': cached.lastModified,
      };
      if (matchesIfNoneMatch(req.headers.get('if-none-match'), cached.etag)) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(req.method === 'HEAD' ? null : new Uint8Array(cached.bytes), {
        status: 200,
        headers: { ...headers, 'content-length': String(cached.bytes.byteLength) },
      });
    },
    handleArchitectureModuleMap: async (req: Request): Promise<Response> => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      const moduleMapPath = MODULE_MAP_PATH;
      const moduleMapFile = Bun.file(moduleMapPath);
      const moduleMapStat = await moduleMapFile.stat().catch(() => null);
      if (!moduleMapStat?.isFile()) {
        return json({ error: 'Module map missing — run bun run map:modules to generate it' }, 404);
      }
      if (
        !moduleMapHtmlCache ||
        moduleMapHtmlCache.size !== moduleMapStat.size ||
        moduleMapHtmlCache.mtimeMs !== moduleMapStat.mtimeMs
      ) {
        const bytes = await moduleMapFile.bytes();
        moduleMapHtmlCache = {
          size: moduleMapStat.size,
          mtimeMs: moduleMapStat.mtimeMs,
          bytes,
          contentType: 'text/html; charset=utf-8',
          etag: `"module-map-${sha256Hex(bytes).slice(0, 24)}"`,
        };
      }
      const baseHeaders = {
        'x-content-type-options': 'nosniff',
        'cache-control': 'public, max-age=300',
        etag: moduleMapHtmlCache.etag,
      };
      if (matchesIfNoneMatch(req.headers.get('if-none-match'), moduleMapHtmlCache.etag)) {
        return new Response(null, { status: 304, headers: baseHeaders });
      }
      return new Response(req.method === 'HEAD' ? null : new Uint8Array(moduleMapHtmlCache.bytes), {
        status: 200,
        headers: {
          ...baseHeaders,
          'content-type': moduleMapHtmlCache.contentType,
          'content-security-policy': STATIC_HTML_DOC_CSP,
        },
      });
    },
    handleBrandDomain: async (req: Request, url: URL): Promise<Response> => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      const parsed = parseDomainBadgePath(req.url);
      if (!parsed) {
        return new Response('Invalid domain badge path', { status: 400 });
      }
      const canonicalId = normalizeAuditDomain(parsed.domain) ?? parsed.domain;
      const format = resolveBrandRequestFormat(url, parsed.ext ?? '');
      if (!format) return json({ error: 'Invalid brand format' }, 400);
      // renderDomainBadgeImage memoizes encoded bytes per domain/format/size. HEAD
      // reuses those bytes for validators; brandImageResponse suppresses the body.
      const rendered = await renderDomainBadgeImage(canonicalId, {
        format,
        size: parseOptionalQueryNumber(url.searchParams.get('size')),
      });
      if (!rendered) return json({ error: 'Unknown brand domain' }, 404);
      return brandImageResponse(req, rendered);
    },
    handleApiProfileById: (_req: Request, url: URL, routeParams?: MiniAppRouteParams): Response => {
      const store = options.getStore();
      const pathname = url.pathname;
      const rawId = (
        routeParams?.id ?? safeDecodeUriComponent(pathname.slice('/api/profile/'.length))
      ).trim();
      if (!rawId) return json({ error: 'Missing player ID' }, 400);
      if (hasInvalidRouteParamChars(rawId)) return json({ error: 'Invalid player ID' }, 400);
      const siblingsResult = parseQueryBool(url, 'siblings', true);
      if (!siblingsResult.ok) return queryEnumError(siblingsResult.error);
      const includeSiblingsResult = parseQueryBool(url, 'includeSiblings', true);
      if (!includeSiblingsResult.ok) return queryEnumError(includeSiblingsResult.error);
      const hasSiblings = (url.searchParams.get('siblings') ?? '').trim() !== '';
      const includeSiblings = hasSiblings ? siblingsResult.value : includeSiblingsResult.value;
      try {
        const result = queryPlayerProfile(store, { playerId: rawId, includeSiblings });
        if (!result.found) return json({ error: 'Player profile not found' }, 404);
        return json({ updatedAt: store.snapshotUpdatedAt, ...result });
      } catch (error) {
        return errorResponse(error, 500);
      }
    },
    handleApiPlayerById: (_req: Request, url: URL, routeParams?: MiniAppRouteParams): Response => {
      const store = options.getStore();
      const pathname = url.pathname;
      const rawId =
        routeParams?.id ?? safeDecodeUriComponent(pathname.slice('/api/player/'.length));
      if (hasInvalidRouteParamChars(rawId)) return json({ error: 'Invalid player ID' }, 400);
      const key = rawId.trim().toUpperCase();
      const canonicalKey = baseStemOf(key) || key;
      const gs = store.gsPlayerById.get(key) ?? null;
      const ppm = store.ppmPlayerById.get(key) ?? null;
      const f402 = store.fantasy402PlayerById.get(key) ?? null;
      const customerAudit = store.customerAuditById.get(key) ?? null;
      const canonicalProfile =
        store.playerProfileById?.get(key) ?? store.playerProfileById?.get(canonicalKey) ?? null;
      const crossDomainProfile = hasStoreProfilingLegs(store)
        ? (queryPlayerProfile(store, { playerId: key, includeSiblings: true }).crossDomainProfile ??
          null)
        : null;
      if (
        !gs &&
        !ppm &&
        !f402 &&
        !customerAudit &&
        !canonicalProfile &&
        !(crossDomainProfile && (crossDomainProfile as { found?: boolean }).found)
      ) {
        return json({ error: 'Player not found' }, 404);
      }
      const playerId =
        ppm?.playerId ||
        gs?.playerId ||
        f402?.playerId ||
        customerAudit?.customerId ||
        canonicalProfile?.playerId ||
        rawId;
      const agent =
        ppm?.agent ||
        gs?.agent ||
        f402?.agent ||
        customerAudit?.agent ||
        (canonicalProfile?.agents ?? '').split(';').find(Boolean) ||
        '—';
      const coBetLinks = store.ppmCoBetLinks
        .filter(
          (r) => r.sharpPlayerId?.toUpperCase() === key || r.peerPlayerId?.toUpperCase() === key,
        )
        .map((r) => {
          if (r.sharpPlayerId?.toUpperCase() === key) return r;
          const flippedRole =
            r.timingRole === 'peer_before_leader'
              ? 'peer_after_follower'
              : r.timingRole === 'peer_after_follower'
                ? 'peer_before_leader'
                : r.timingRole;
          return {
            ...r,
            sharpPlayerId: r.peerPlayerId,
            peerPlayerId: r.sharpPlayerId,
            peerBeforeCount: r.peerAfterCount,
            peerAfterCount: r.peerBeforeCount,
            medianDeltaSec: r.medianDeltaSec ? String(-Number(r.medianDeltaSec)) : '',
            timingRole: flippedRole,
          };
        });
      const coBetPlays = store.ppmCoBetEvidence.filter(
        (p) => p.leaderId?.toUpperCase() === key || p.followerId?.toUpperCase() === key,
      );
      const breakdown = buildCustomerFlagBreakdown(store, playerId);
      return json({
        playerId,
        agent,
        combinedProfit: numVal(gs?.profit) + numVal(ppm?.profit),
        whyFlagged: {
          isFlagged: breakdown.isFlagged,
          headline: breakdown.headline,
          reasons: breakdown.reasons,
          gsFlagLabels: breakdown.gsFlagLabels,
          ppmChannelLabels: breakdown.ppmChannelLabels,
          patternHighlights: breakdown.patternHighlights,
        },
        gslive: gs,
        gsbuilder: ppm,
        ppm,
        fantasy402: f402,
        customerAudit,
        canonicalProfile,
        crossDomainProfile,
        fantasy402Wagers: (store.fantasy402WagersByPlayer.get(key) ?? []).slice(0, 30),
        fantasy402Flags: store.fantasy402Flags
          .filter((r) => (';' + (r.playerIds ?? '') + ';').includes(';' + key + ';'))
          .slice(0, 20),
        domainsActive: breakdown.activeDomains,
        managerToolsUrls: Object.fromEntries(
          AUDIT_DOMAIN_LIST.map((spec) => [
            spec.id,
            managerToolsBetHistoryUrl(spec.id, { partnerUserId: playerId }),
          ]),
        ),
        statistics: store.gsStatById?.get(key) ?? null,
        forensic: store.gsForensicById.get(key) ?? null,
        pattern: store.gsPatternById.get(key) ?? null,
        prediction: store.gsPredById.get(key) ?? null,
        diagnostic: store.gsDiagById.get(key) ?? null,
        microstructure: store.gsMicroById?.get(key) ?? null,
        betlog: store.gsBetlogById?.get(key) ?? null,
        linkage: store.gsLinkageById?.get(key) ?? null,
        ringCluster: breakdown.ringCluster,
        collarGroup: breakdown.collarGroup,
        traderAction: breakdown.traderAction,
        asymmetry: breakdown.asymmetry,
        gsEdges: breakdown.gsEdges,
        ppmLegs: (store.ppmLegsByPlayer.get(key) ?? []).slice(0, 200),
        ppmBuckets: store.ppmBucketsByPlayer.get(key) ?? [],
        gsEvidence: (store.gsEvidenceByPlayer.get(key) ?? []).slice(0, 100),
        coBetLinks,
        coBetPlays: coBetPlays.slice(0, 60),
        gsDossierUrl: store.hasGsDossier(playerId)
          ? '/reports/dossiers/' + encodeURIComponent(safeFileName(playerId) + '.html')
          : null,
        gsBuilderDossierUrl: store.hasPpmDossier(playerId)
          ? '/reports/gsbuilder-dossiers/' + encodeURIComponent(safeFileName(playerId) + '.html')
          : null,
        // Deprecated alias kept for older clients; points at the single canonical gsBuilder dossier path.
        ppmDossierUrl: store.hasPpmDossier(playerId)
          ? '/reports/gsbuilder-dossiers/' + encodeURIComponent(safeFileName(playerId) + '.html')
          : null,
      });
    },
    handleApiWatchlistDelete: async (
      _req: Request,
      url: URL,
      routeParams?: MiniAppRouteParams,
    ): Promise<Response> => {
      const pathname = url.pathname;
      const id =
        routeParams?.id ?? safeDecodeUriComponent(pathname.slice('/api/watchlist/'.length));
      if (hasInvalidRouteParamChars(id)) return json({ error: 'Invalid watchlist ID' }, 400);
      const watchlist = await options.removeWatch(id);
      return json({ watchlist });
    },
    handleReportsFile: async (req: Request, url: URL): Promise<Response> => {
      const store = options.getStore();
      const pathname = url.pathname;
      const isDashboardIndex =
        pathname === '/reports/' ||
        pathname === '/reports/index.html' ||
        pathname === '/reports/audit/latest/index.html';
      const rawRel =
        pathname === '/reports/'
          ? 'index.html'
          : safeDecodeUriComponent(pathname.slice('/reports/'.length));
      if (!isSafeRelativeReportPath(rawRel)) {
        return new Response('Not found', { status: 404 });
      }
      const baseDir = resolve(store.outDir);
      const directTarget = resolve(baseDir, normalize(rawRel));
      if (!isWithinBaseDir(baseDir, directTarget)) {
        return new Response('Not found', { status: 404 });
      }
      const file = Bun.file(directTarget);
      const st = await file.stat().catch(() => null);
      if (!st?.isFile()) {
        if (isDashboardIndex && (req.method === 'GET' || req.method === 'HEAD')) {
          const html = renderMissingReportSnapshotHtml({
            outDir: baseDir,
            updatedAt: store.snapshotUpdatedAt,
          });
          return new Response(req.method === 'HEAD' ? null : html, {
            status: 503,
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
              'x-report-status': 'missing',
              'retry-after': '30',
              'content-security-policy':
                "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
            },
          });
        }
        return new Response('Not found', { status: 404 });
      }
      const target = directTarget;
      const mime = mimeOf(target) || file.type || 'application/octet-stream';
      const rangeHeader = req.headers.get('range');

      // Stream byte ranges directly from disk using inclusive HTTP Range -> exclusive Bun.file().slice(start, end + 1)
      if (rangeHeader && st.size > 0) {
        const parsedRange = parseSingleByteRange(rangeHeader, st.size);
        if (parsedRange === 'invalid') {
          return new Response(null, {
            status: 416,
            headers: { 'content-range': `bytes */${st.size}`, 'accept-ranges': 'bytes' },
          });
        }
        const { start, end } = parsedRange;
        return new Response(req.method === 'HEAD' ? null : file.slice(start, end + 1), {
          status: 206,
          headers: {
            'content-type': mime,
            'content-range': `bytes ${start}-${end}/${st.size}`,
            'content-length': String(end - start + 1),
            'accept-ranges': 'bytes',
            'cache-control': 'no-cache',
          },
        });
      }

      // Stream large files directly from disk via Bun.file() instead of buffering in memory
      if (st.size >= REPORT_CACHE_MAX_BYTES) {
        const weakEtag = `W/"audit-${st.size}-${Math.trunc(st.mtimeMs)}"`;
        const streamHeaders = {
          'content-type': mime,
          'content-length': String(st.size),
          'accept-ranges': 'bytes',
          'cache-control': 'no-cache',
          etag: weakEtag,
        };
        if (matchesIfNoneMatch(req.headers.get('if-none-match'), weakEtag)) {
          return new Response(null, { status: 304, headers: streamHeaders });
        }
        return new Response(req.method === 'HEAD' ? null : file, { headers: streamHeaders });
      }

      const compressible =
        mime.startsWith('text/') || mime.includes('json') || mime.includes('javascript');
      let entry = reportAssetCache.get(target);
      if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
        const raw = await file.bytes();
        const etag = '"audit-' + Bun.hash.wyhash(raw).toString(16) + '"';
        entry = { mtimeMs: st.mtimeMs, size: st.size, raw, etag };
        if (compressible && raw.byteLength >= 1024) {
          entry.gzip = new Uint8Array(Bun.gzipSync(raw));
          entry.brotli = new Uint8Array(brotliCompressSync(raw));
        }
        if (reportAssetCache.size >= 24) {
          const oldest = reportAssetCache.keys().next().value;
          if (oldest) reportAssetCache.delete(oldest);
        }
        reportAssetCache.set(target, entry);
      }
      const baseHeaders = {
        'content-type': mime,
        'accept-ranges': 'bytes',
        'cache-control': 'no-cache',
        etag: entry.etag,
        vary: 'Accept-Encoding',
      };
      if (matchesIfNoneMatch(req.headers.get('if-none-match'), entry.etag)) {
        return new Response(null, { status: 304, headers: baseHeaders });
      }
      if (req.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { ...baseHeaders, 'content-length': String(entry.raw.byteLength) },
        });
      }
      const acceptEncoding = (req.headers.get('accept-encoding') ?? '').toLowerCase();
      if (entry.brotli && /\bbr\b/.test(acceptEncoding)) {
        return new Response(new Uint8Array(entry.brotli), {
          headers: { ...baseHeaders, 'content-encoding': 'br' },
        });
      }
      if (entry.gzip && acceptEncoding.includes('gzip')) {
        return new Response(new Uint8Array(entry.gzip), {
          headers: { ...baseHeaders, 'content-encoding': 'gzip' },
        });
      }
      return new Response(new Uint8Array(entry.raw), { headers: baseHeaders });
    },
  };

  const notFoundResponse = (): Response =>
    Response.json({ error: 'Not Found' }, { status: 404, headers: corsHeaders });

  const methodNotAllowedResponse = (allow: string): Response =>
    Response.json(
      { error: 'Method Not Allowed' },
      { status: 405, headers: { allow, ...corsHeaders } },
    );

  const withHead = (req: Request, res: Response): Response =>
    req.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;

  /**
   * Fallback router used by the dev server / `createMiniAppFetchHandler`.
   * Exact paths use O(1) map lookups; parameterised paths use Bun's global URLPattern
   * (the same matcher family as `route-contracts.ts`), and method mismatches return
   * 405 + Allow instead of falling through to a misleading 404.
   */
  const inner = async (req: Request, routeParams?: MiniAppRouteParams): Promise<Response> => {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const method = req.method;
    const isReadMethod = method === 'GET' || method === 'HEAD';
    const notAllowed = (allow: string): Response => methodNotAllowedResponse(allow);
    const staticRead = async (handler: () => Response | Promise<Response>): Promise<Response> => {
      if (!isReadMethod) return notAllowed('GET, HEAD, OPTIONS');
      return withHead(req, await handler());
    };

    if (pathname === '/' || pathname === '/app' || pathname === '/index.html') {
      return staticRead(() => handlers.handleAppPage());
    }
    if (pathname === '/health') return staticRead(() => handlers.handleHealth());
    if (pathname === '/ready') return staticRead(() => handlers.handleReady());
    if (
      pathname === '/logo.png' ||
      pathname === '/brand/logo.png' ||
      pathname === '/apple-touch-icon.png'
    ) {
      return handlers.handleLogoPng(req);
    }
    if (pathname === '/favicon.ico') return handlers.handleFaviconIco(req);
    if (pathname === '/brand/showcase') return handlers.handleBrandShowcase(req);
    if (pathname === '/brand/showcase.json') return handlers.handleBrandShowcaseManifest(req);
    if (pathname === '/brand/showcase.png') return handlers.handleBrandShowcaseSnapshot(req);
    if (pathname === '/brand/showcase.zip') return handlers.handleBrandShowcaseZip(req);
    if (pathname === '/architecture/module-map') {
      return handlers.handleArchitectureModuleMap(req);
    }
    if (pathname === '/manifest.webmanifest') return staticRead(() => handlers.handleManifest());
    if (/^\/brand\/icon(?:\.(png|webp|jpe?g))?$/i.test(pathname)) {
      return handlers.handleBrandIcon(req, url);
    }
    if (pathname.startsWith('/brand/domains/')) {
      return handlers.handleBrandDomain(req, url);
    }

    const hasGet = Object.hasOwn(exactGetRoutes, pathname);
    const hasPost = Object.hasOwn(exactPostRoutes, pathname);
    if (hasGet || hasPost) {
      if (isReadMethod && hasGet) return withHead(req, await exactGetRoutes[pathname]!(req, url));
      if (method === 'POST' && hasPost) return exactPostRoutes[pathname]!(req, url);
      const allow = [hasGet ? 'GET, HEAD' : '', hasPost ? 'POST' : '', 'OPTIONS']
        .filter(Boolean)
        .join(', ');
      return notAllowed(allow);
    }

    const profileMatch = ROUTE_PATTERNS.apiProfile.exec(url);
    if (profileMatch) {
      if (!isReadMethod) return notAllowed('GET, HEAD, OPTIONS');
      const id = routeParams?.id ?? safeDecodeUriComponent(profileMatch.pathname.groups.id ?? '');
      return withHead(req, handlers.handleApiProfileById(req, url, { id }));
    }
    const playerMatch = ROUTE_PATTERNS.apiPlayer.exec(url);
    if (playerMatch) {
      if (!isReadMethod) return notAllowed('GET, HEAD, OPTIONS');
      const id = routeParams?.id ?? safeDecodeUriComponent(playerMatch.pathname.groups.id ?? '');
      return withHead(req, handlers.handleApiPlayerById(req, url, { id }));
    }
    const watchlistMatch = ROUTE_PATTERNS.apiWatchlistItem.exec(url);
    if (watchlistMatch) {
      if (method !== 'DELETE') return notAllowed('DELETE, OPTIONS');
      const id = routeParams?.id ?? safeDecodeUriComponent(watchlistMatch.pathname.groups.id ?? '');
      return handlers.handleApiWatchlistDelete(req, url, { id });
    }
    if (pathname === '/reports/') {
      if (!isReadMethod) return notAllowed('GET, HEAD, OPTIONS');
      return withHead(req, await handlers.handleReportsFile(req, url));
    }
    if (pathname.startsWith('/reports/') && ROUTE_PATTERNS.reportFile.test(url)) {
      if (!isReadMethod) return notAllowed('GET, HEAD, OPTIONS');
      return withHead(req, await handlers.handleReportsFile(req, url));
    }

    return notFoundResponse();
  };

  const dispatch = async (req: Request, routeParams?: MiniAppRouteParams): Promise<Response> => {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    const requestUrl = new URL(req.url);
    if (requestUrl.pathname.startsWith('/api/') || requestUrl.pathname.startsWith('/reports/')) {
      if (!hasConfiguredKey) {
        if (!allowUnauthenticated) {
          return Response.json(
            { error: 'Mini App API key not configured' },
            { status: 503, headers: { 'cache-control': 'no-store', ...corsHeaders } },
          );
        }
      } else if (!verifyApiKey(extractMiniAppKey(req), expectedKeyBytes)) {
        return Response.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
      }
    }
    const response = await inner(req, routeParams);
    for (const [key, value] of Object.entries(corsHeaders)) response.headers.set(key, value);
    return response;
  };

  return {
    appHtml,
    corsHeaders,
    apiKey,
    expectedKeyBytes,
    extractMiniAppKey,
    exactGetRoutes,
    exactPostRoutes,
    handlers,
    inner,
    dispatch,
  };
}

export function createMiniAppFetchHandler(options: MiniAppFetchHandlerOptions) {
  const runtime = createMiniAppRuntime(options);
  return (req: Request): Promise<Response> => runtime.dispatch(req);
}

export function broadcastMiniAppEvent(
  server: Pick<Bun.Server<unknown>, 'publish'> | null | undefined,
  event: Record<string, unknown>,
): boolean {
  if (!server || typeof server.publish !== 'function') return false;
  server.publish('audit', JSON.stringify({ ...event, serverTime: new Date().toISOString() }));
  return true;
}

export function startMiniAppServer(options: MiniAppServerOptions) {
  let wsClients = 0;
  const port = resolveBunServePort(options.port);
  const hostname =
    options.hostname?.trim() || process.env.MINIAPP_HOST?.trim() || DEFAULT_MINIAPP_HOST;
  const idleTimeout = normalizeBunServeIdleTimeout(options.idleTimeout, 30);
  const apiKey =
    options.apiKey !== undefined
      ? options.apiKey.trim()
      : process.env.MINIAPP_API_KEY?.trim() || '';
  const allowUnauthenticated = options.allowUnauthenticated === true;
  const http2Enabled = options.http2 ?? envFlagEnabled('MINIAPP_HTTP2');
  const http3Enabled = options.http3 ?? envFlagEnabled('MINIAPP_HTTP3');
  const tlsConfig = options.tls ?? resolveMiniAppTlsFromEnv();
  resolveHttpTransportProtocol({
    tls: Boolean(tlsConfig),
    http2: http2Enabled,
    http3: http3Enabled,
    unix: options.unix,
  });
  let broadcastEvent: (payload: Record<string, unknown>) => void = () => {};
  let serverRef: Bun.Server<MiniAppWsClientData> | null = null;
  let reloadStaticRoutes: () => void = () => {};
  const runtimeOptions: MiniAppFetchHandlerOptions = {
    ...options,
    port,
    hostname,
    idleTimeout,
    http2: http2Enabled,
    http3: http3Enabled,
    getWsClientCount: () => serverRef?.pendingWebSockets ?? wsClients,
    getPendingRequests: () => serverRef?.pendingRequests ?? 0,
    getPendingWebSockets: () => serverRef?.pendingWebSockets ?? wsClients,
    getAuditSubscriberCount: () => serverRef?.subscriberCount('audit') ?? 0,
    getServerDevelopment: () => serverRef?.development ?? false,
    getServerUrl: () => serverRef?.url.origin ?? null,
    runAuditAndReload: async () => {
      await options.runAuditAndReload();
      reportAssetCache.clear();
      reloadStaticRoutes();
      broadcastEvent({ type: 'audit_reloaded', loadedAt: options.getStore().loadedAt });
    },
    ...(options.refreshFantasy402
      ? {
          refreshFantasy402: async () => {
            const ok = await options.refreshFantasy402!();
            broadcastEvent({
              type: 'fantasy402_refreshed',
              ok,
              loadedAt: options.getStore().loadedAt,
            });
            return ok;
          },
        }
      : {}),
    ...(options.refreshCustomerAudit
      ? {
          refreshCustomerAudit: async () => {
            const ok = await options.refreshCustomerAudit!();
            broadcastEvent({
              type: 'customer_audit_refreshed',
              ok,
              loadedAt: options.getStore().loadedAt,
            });
            return ok;
          },
        }
      : {}),
  };
  const runtime = createMiniAppRuntime(runtimeOptions);
  const {
    appHtml,
    corsHeaders,
    expectedKeyBytes,
    extractMiniAppKey,
    exactGetRoutes,
    exactPostRoutes,
    handlers,
    dispatch,
  } = runtime;
  const maxRequestsEnv = Number(process.env.MINIAPP_RATE_LIMIT_MAX);
  const windowMsEnv = Number(process.env.MINIAPP_RATE_LIMIT_WINDOW_MS);
  const maxTrackedEnv = Number(process.env.MINIAPP_RATE_LIMIT_MAX_IPS);
  const guard = createApiGuard<MiniAppWsClientData>({
    apiKey,
    allowUnauthenticated,
    maxRequests:
      options.rateLimit?.maxRequests ??
      (Number.isFinite(maxRequestsEnv) && maxRequestsEnv > 0 ? maxRequestsEnv : 240),
    windowMs:
      options.rateLimit?.windowMs ??
      (Number.isFinite(windowMsEnv) && windowMsEnv > 0 ? windowMsEnv : 60_000),
    maxTrackedIps:
      options.rateLimit?.maxTrackedIps ??
      (Number.isFinite(maxTrackedEnv) && maxTrackedEnv > 0 ? maxTrackedEnv : 10_000),
    trustProxyHeader:
      options.trustProxyHeader ?? parseTrustedProxyHeader(process.env.MINIAPP_TRUST_PROXY_HEADER),
    corsHeaders,
    extractApiKey: extractMiniAppKey,
  });
  const preflight = guard.createPreflightResponse();
  const methodNotAllowed = (allow: string) =>
    new Response(null, { status: 405, headers: { allow, ...corsHeaders } });
  const applyCors = (res: Response): Response => {
    for (const [key, value] of Object.entries(corsHeaders)) res.headers.set(key, value);
    return res;
  };
  const directGetOnly = (
    handler: (req: Request, url: URL) => Response | Promise<Response>,
    opts?: { timeoutSec?: number },
  ) => ({
    GET: guard.withApiGuard((req, srv) => {
      if (opts?.timeoutSec !== undefined) srv.timeout(req, opts.timeoutSec);
      return handler(req, new URL(req.url));
    }),
    OPTIONS: preflight,
    POST: methodNotAllowed('GET, HEAD, OPTIONS'),
    PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
    PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
    DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
  });
  const directPostOnly = (
    handler: (req: Request, url: URL) => Response | Promise<Response>,
    opts?: { timeoutSec?: number },
  ) => ({
    POST: guard.withApiGuard((req, srv) => {
      if (opts?.timeoutSec !== undefined) srv.timeout(req, opts.timeoutSec);
      return handler(req, new URL(req.url));
    }),
    OPTIONS: preflight,
    GET: methodNotAllowed('POST, OPTIONS'),
    HEAD: methodNotAllowed('POST, OPTIONS'),
    PUT: methodNotAllowed('POST, OPTIONS'),
    PATCH: methodNotAllowed('POST, OPTIONS'),
    DELETE: methodNotAllowed('POST, OPTIONS'),
  });
  const makePublicGetHead = (
    handler: (req: Request, url: URL) => Response | Promise<Response>,
  ) => ({
    GET: async (req: Request) => applyCors(await handler(req, new URL(req.url))),
    HEAD: async (req: Request) => applyCors(await handler(req, new URL(req.url))),
    OPTIONS: preflight,
    POST: methodNotAllowed('GET, HEAD, OPTIONS'),
    PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
    PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
    DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
  });
  const makeStaticHtmlFileResponse = (filePath: string) =>
    new Response(Bun.file(filePath), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=300',
        'x-content-type-options': 'nosniff',
        'content-security-policy': STATIC_HTML_DOC_CSP,
        ...corsHeaders,
      },
    });
  const makeStaticHtmlFileRoute = (filePath: string) => ({
    GET: makeStaticHtmlFileResponse(filePath),
    HEAD: makeStaticHtmlFileResponse(filePath),
    OPTIONS: preflight,
    POST: methodNotAllowed('GET, HEAD, OPTIONS'),
    PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
    PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
    DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
  });
  const guardedReportsGet = guard.withApiGuard<'/reports/*'>((req) =>
    handlers.handleReportsFile(req, new URL(req.url)),
  );
  const guardedReportsGetHead = {
    GET: guardedReportsGet,
    HEAD: guardedReportsGet,
    OPTIONS: preflight,
    POST: methodNotAllowed('GET, HEAD, OPTIONS'),
    PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
    PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
    DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
  };
  const makeStaticHtmlResponse = () =>
    new Response(appHtml, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        ...corsHeaders,
      },
    });
  const isLocalLoopbackRequest = (req: Request, srv: Bun.Server<MiniAppWsClientData>): boolean => {
    const clientAddress = srv.requestIP(req)?.address;
    const hostHeader = (req.headers.get('host') ?? '').trim().toLowerCase();
    const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(hostHeader);
    const viaProxy = Boolean(
      req.headers.get('x-forwarded-for') ||
      req.headers.get('x-forwarded-host') ||
      req.headers.get('x-forwarded-proto') ||
      req.headers.get('forwarded') ||
      req.headers.get('cf-connecting-ip') ||
      req.headers.get('true-client-ip') ||
      req.headers.get('x-real-ip'),
    );
    return isLoopbackAddress(clientAddress) && isLocalHost && !viaProxy;
  };

  const withLocalSessionCookie = (res: Response): Response => {
    const headers = new Headers(res.headers);
    replaceSetCookieHeader(headers, buildLocalSessionCookie(apiKey));
    return new Response(res.body, { status: res.status, headers });
  };

  const withLocalSessionRequest = (req: Request): Bun.BunRequest<'/reports/*'> => {
    const headers = new Headers(req.headers);
    headers.set(
      'cookie',
      upsertRequestCookieHeader(req.headers.get('cookie'), buildLocalSessionCookie(apiKey)),
    );
    return new Request(req.url, { method: req.method, headers }) as Bun.BunRequest<'/reports/*'>;
  };

  const serveAppPage = (req: Request, srv: Bun.Server<MiniAppWsClientData>): Response => {
    const res = applyCors(handlers.handleAppPage());
    if (expectedKeyBytes.byteLength > 0 && isLocalLoopbackRequest(req, srv)) {
      const existing = readUniqueRequestCookie(req, LOCAL_SESSION_COOKIE);
      if (!verifyApiKey(existing, expectedKeyBytes)) {
        const headers = new Headers(res.headers);
        replaceSetCookieHeader(headers, buildLocalSessionCookie(apiKey));
        return new Response(res.body, { status: res.status, headers });
      }
    }
    return res;
  };

  const serveReportPage = async (
    req: Bun.BunRequest<'/reports/*'>,
    srv: Bun.Server<MiniAppWsClientData>,
  ): Promise<Response> => {
    const local = isLocalLoopbackRequest(req, srv);
    const accept = (req.headers.get('accept') ?? '').toLowerCase();
    const isHtmlNavigation =
      accept.includes('text/html') ||
      (req.headers.get('sec-fetch-mode') ?? '').toLowerCase() === 'navigate';
    if (expectedKeyBytes.byteLength > 0 && local && isHtmlNavigation) {
      const supplied = extractMiniAppKey(req);
      if (!verifyApiKey(supplied, expectedKeyBytes)) {
        const res = await guardedReportsGet(withLocalSessionRequest(req), srv);
        return withLocalSessionCookie(res);
      }
      const res = await guardedReportsGet(req, srv);
      return res.headers.has('set-cookie') ? res : withLocalSessionCookie(res);
    }
    return guardedReportsGet(req, srv);
  };

  const makeStaticBrandResponse = (asset: {
    bytes: Uint8Array;
    contentType: string;
    etag: string;
  }) =>
    new Response(new Uint8Array(asset.bytes), {
      headers: {
        'content-type': asset.contentType,
        'cache-control': 'public, max-age=86400, stale-while-revalidate=604800',
        etag: asset.etag,
        'x-content-type-options': 'nosniff',
        ...corsHeaders,
      },
    });
  const makeStaticGetHeadRoute = (res: Response) => ({
    GET: res,
    OPTIONS: preflight,
    POST: methodNotAllowed('GET, HEAD, OPTIONS'),
    PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
    PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
    DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
  });
  const makeStaticAppPageRoute = () =>
    apiKey
      ? {
          GET: serveAppPage,
          OPTIONS: preflight,
          POST: methodNotAllowed('GET, HEAD, OPTIONS'),
          PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
          PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
          DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
        }
      : makeStaticGetHeadRoute(makeStaticHtmlResponse());
  const staticLogoPng = getStaticAppLogoPng();
  const staticFaviconIco = getStaticFaviconIco();
  const brandIconRoute = makePublicGetHead(handlers.handleBrandIcon);
  const allowedWsOrigins = buildAllowedWebSocketOrigins();

  const buildRoutes = () => ({
    // Zero-allocation public static routes buffered in memory at startup
    // (refreshed via server.reload({ routes }) after audit runs)
    '/': makeStaticAppPageRoute(),
    '/app': makeStaticAppPageRoute(),
    '/index.html': makeStaticAppPageRoute(),
    '/health': makeStaticGetHeadRoute(
      new Response('OK', {
        headers: { 'content-type': 'text/plain; charset=utf-8', ...corsHeaders },
      }),
    ),
    '/ready': makeStaticGetHeadRoute(
      new Response('Ready', {
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'x-ready': '1',
          ...corsHeaders,
        },
      }),
    ),
    '/manifest.webmanifest': makeStaticGetHeadRoute(
      new Response(JSON.stringify(buildMiniAppManifest()), {
        headers: {
          'content-type': 'application/manifest+json; charset=utf-8',
          'cache-control': 'public, max-age=300',
          'x-content-type-options': 'nosniff',
          ...corsHeaders,
        },
      }),
    ),
    '/logo.png': makeStaticGetHeadRoute(makeStaticBrandResponse(staticLogoPng)),
    '/brand/logo.png': makeStaticGetHeadRoute(makeStaticBrandResponse(staticLogoPng)),
    '/apple-touch-icon.png': makeStaticGetHeadRoute(makeStaticBrandResponse(staticLogoPng)),
    '/favicon.ico': makeStaticGetHeadRoute(makeStaticBrandResponse(staticFaviconIco)),

    // Guarded WebSocket upgrade route declared directly in Bun.serve routes
    '/ws': (req: Request, srv: Bun.Server<MiniAppWsClientData>) => {
      if (!isAllowedWebSocketOrigin(req, allowedWsOrigins)) {
        return Response.json({ error: 'Forbidden origin' }, { status: 403, headers: corsHeaders });
      }
      const denied = guard.checkRequest(req, srv);
      if (denied) return denied;
      const remoteIp = srv.requestIP(req)?.address ?? 'unknown';
      if (
        srv.upgrade(req, {
          data: { connectedAt: Date.now(), remoteIp },
        })
      ) {
        return undefined;
      }
      return new Response('WebSocket upgrade failed', { status: 400, headers: corsHeaders });
    },

    // Public brand icons, native Bun file routes for static HTML docs & SIMD-decoded :domain badge route
    '/brand/icon': brandIconRoute,
    '/brand/icon.png': brandIconRoute,
    '/brand/icon.webp': brandIconRoute,
    '/brand/icon.jpg': brandIconRoute,
    '/brand/icon.jpeg': brandIconRoute,
    '/brand/showcase': makePublicGetHead(handlers.handleBrandShowcase),
    '/brand/showcase.json': makePublicGetHead(handlers.handleBrandShowcaseManifest),
    '/brand/showcase.png': makePublicGetHead(handlers.handleBrandShowcaseSnapshot),
    '/brand/showcase.zip': makePublicGetHead(handlers.handleBrandShowcaseZip),
    '/architecture/module-map': makeStaticHtmlFileRoute(MODULE_MAP_PATH),
    '/brand/domains/:domain': makePublicGetHead(handlers.handleBrandDomain),

    // Direct O(1) native Bun.serve routes (no double-dispatch through inner())
    '/status': statusPage,
    '/api/connections': directGetOnly(exactGetRoutes['/api/connections']!),
    '/api/health': directGetOnly(exactGetRoutes['/api/health']!),
    '/api/telemetry': directGetOnly(exactGetRoutes['/api/telemetry']!),
    '/api/export-bundle': directGetOnly(exactGetRoutes['/api/export-bundle']!, { timeoutSec: 0 }),
    '/api/domains': directGetOnly(exactGetRoutes['/api/domains']!),
    '/api/brand-coverage': directGetOnly(exactGetRoutes['/api/brand-coverage']!),
    '/api/policy': directGetOnly(exactGetRoutes['/api/policy']!),
    '/api/tools': directGetOnly(exactGetRoutes['/api/tools']!),
    '/api/tools/call': directPostOnly(exactPostRoutes['/api/tools/call']!),
    '/api/summary': directGetOnly(exactGetRoutes['/api/summary']!),
    '/api/fantasy402': directGetOnly(exactGetRoutes['/api/fantasy402']!),
    '/api/winners': directGetOnly(exactGetRoutes['/api/winners']!),
    '/api/slices': directGetOnly(exactGetRoutes['/api/slices']!),
    '/api/data-inventory': directGetOnly(exactGetRoutes['/api/data-inventory']!),
    '/api/manager-tools': directGetOnly(exactGetRoutes['/api/manager-tools']!),
    '/api/manager-tools/contract': directGetOnly(exactGetRoutes['/api/manager-tools/contract']!),
    '/api/lookalikes': directGetOnly(exactGetRoutes['/api/lookalikes']!),
    '/api/profiling': directGetOnly(exactGetRoutes['/api/profiling']!),
    '/api/customers': directGetOnly(exactGetRoutes['/api/customers']!),
    '/api/cross-domain': directGetOnly(exactGetRoutes['/api/cross-domain']!),
    '/api/actions': directGetOnly(exactGetRoutes['/api/actions']!),
    '/api/asymmetry': directGetOnly(exactGetRoutes['/api/asymmetry']!),
    '/api/betlogs': directGetOnly(exactGetRoutes['/api/betlogs']!),
    '/api/micro': directGetOnly(exactGetRoutes['/api/micro']!),
    '/api/chains': directGetOnly(exactGetRoutes['/api/chains']!),
    '/api/cobet': directGetOnly(exactGetRoutes['/api/cobet']!),
    '/api/plays': directGetOnly(exactGetRoutes['/api/plays']!),
    '/api/profiles': directGetOnly(exactGetRoutes['/api/profiles']!),
    '/api/ip': directGetOnly(exactGetRoutes['/api/ip']!),
    '/api/ev': directGetOnly(exactGetRoutes['/api/ev']!),
    '/api/issues': directGetOnly(exactGetRoutes['/api/issues']!),
    '/api/search': directGetOnly(exactGetRoutes['/api/search']!),

    // MCP routes (note: f402/sportsdesk are GET per handler contract & client UI)
    '/api/mcp': directGetOnly(exactGetRoutes['/api/mcp']!),
    '/api/mcp/tools': directGetOnly(exactGetRoutes['/api/mcp/tools']!),
    '/api/mcp/portal': directGetOnly(exactGetRoutes['/api/mcp/portal']!),
    '/api/mcp/f402': directGetOnly(exactGetRoutes['/api/mcp/f402']!),
    '/api/mcp/sportsdesk': directGetOnly(exactGetRoutes['/api/mcp/sportsdesk']!),
    '/api/mcp/call': directPostOnly(exactPostRoutes['/api/mcp/call']!),
    '/api/mcp/docs': directPostOnly(exactPostRoutes['/api/mcp/docs']!),
    '/api/mcp/portal/toggle': directPostOnly(exactPostRoutes['/api/mcp/portal/toggle']!),
    '/api/mcp/audit': directPostOnly(exactPostRoutes['/api/mcp/audit']!),
    '/api/mcp/ask': directPostOnly(exactPostRoutes['/api/mcp/ask']!),

    // Parameterized routes using Bun's native SIMD uri_component.rs decoder + typed guard
    '/api/profile/:id': {
      GET: guard.withApiGuard<'/api/profile/:id'>((req) =>
        handlers.handleApiProfileById(req, new URL(req.url), { id: req.params.id }),
      ),
      OPTIONS: preflight,
      POST: methodNotAllowed('GET, HEAD, OPTIONS'),
      PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
      PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
      DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
    },
    '/api/player/:id': {
      GET: guard.withApiGuard<'/api/player/:id'>((req) =>
        handlers.handleApiPlayerById(req, new URL(req.url), { id: req.params.id }),
      ),
      OPTIONS: preflight,
      POST: methodNotAllowed('GET, HEAD, OPTIONS'),
      PUT: methodNotAllowed('GET, HEAD, OPTIONS'),
      PATCH: methodNotAllowed('GET, HEAD, OPTIONS'),
      DELETE: methodNotAllowed('GET, HEAD, OPTIONS'),
    },
    '/api/watchlist': {
      GET: guard.withApiGuard((req) => exactGetRoutes['/api/watchlist']!(req, new URL(req.url))),
      POST: guard.withApiGuard((req) => exactPostRoutes['/api/watchlist']!(req, new URL(req.url))),
      OPTIONS: preflight,
      PUT: methodNotAllowed('GET, POST, OPTIONS'),
      PATCH: methodNotAllowed('GET, POST, OPTIONS'),
      DELETE: methodNotAllowed('GET, POST, OPTIONS'),
    },
    '/api/watchlist/:id': {
      DELETE: guard.withApiGuard<'/api/watchlist/:id'>((req) =>
        handlers.handleApiWatchlistDelete(req, new URL(req.url), { id: req.params.id }),
      ),
      OPTIONS: preflight,
      GET: methodNotAllowed('DELETE, OPTIONS'),
      HEAD: methodNotAllowed('DELETE, OPTIONS'),
      POST: methodNotAllowed('DELETE, OPTIONS'),
      PUT: methodNotAllowed('DELETE, OPTIONS'),
      PATCH: methodNotAllowed('DELETE, OPTIONS'),
    },

    // Action & refresh POST routes (disable idle timeout for long-running refreshes)
    '/api/runaudit': directPostOnly(exactPostRoutes['/api/runaudit']!, { timeoutSec: 0 }),
    '/api/fantasy402/refresh': directPostOnly(exactPostRoutes['/api/fantasy402/refresh']!, {
      timeoutSec: 0,
    }),
    '/api/customers/refresh': directPostOnly(exactPostRoutes['/api/customers/refresh']!, {
      timeoutSec: 0,
    }),

    // Intentional exact override over /reports/* wildcard: streams cached Bun.Archive zip bundle
    '/reports/latest.zip': directGetOnly(exactGetRoutes['/reports/latest.zip']!, { timeoutSec: 0 }),
    // Guarded wildcard static reports (kept guarded instead of { dir } on Windows for auth + dotfile safety)
    '/reports/*': {
      ...guardedReportsGetHead,
      GET: serveReportPage,
      HEAD: serveReportPage,
    },

    // Single wildcard fallback: Bun resolves every specific/parameterised route above
    // first, so unmatched methods (405), HEAD, unknown APIs and unknown paths all flow
    // through the same URLPattern + auth dispatch instead of forgetting Allow headers.
    '/*': (req: Request) => dispatch(req),
  });

  const websocketConfig: Bun.WebSocketHandler<MiniAppWsClientData> = {
    data: {} as MiniAppWsClientData,
    idleTimeout: 120,
    perMessageDeflate: true,
    sendPings: true,
    maxPayloadLength: 64 * 1024,
    backpressureLimit: 256 * 1024,
    closeOnBackpressureLimit: false,
    open(ws) {
      wsClients += 1;
      ws.subscribe('audit');
      const status = ws.send(
        JSON.stringify({
          type: 'connected',
          channel: 'audit',
          subscriptions: [...ws.subscriptions],
          clients: serverRef?.pendingWebSockets ?? wsClients,
          auditSubscribers: serverRef?.subscriberCount('audit') ?? 0,
          connectedAt: ws.data?.connectedAt ?? null,
          development: serverRef?.development ?? false,
          serverUrl: serverRef?.url.origin ?? null,
          serverTime: new Date().toISOString(),
        }),
      );
      if (status === -1) ws.pause();
    },
    message(ws, message) {
      const reply = (body: Record<string, unknown>): void => {
        const status = ws.send(JSON.stringify(body));
        if (status === -1) ws.pause();
      };
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(message));
      } catch {
        reply({ type: 'error', error: 'invalid_json' });
        return;
      }
      const payload =
        parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      const type = typeof payload.type === 'string' ? payload.type : '';
      if (type === 'ping') {
        reply({ type: 'pong', serverTime: new Date().toISOString() });
        return;
      }
      if (type === 'status') {
        reply({
          type: 'status',
          clients: serverRef?.pendingWebSockets ?? wsClients,
          auditSubscribers: serverRef?.subscriberCount('audit') ?? 0,
          pendingRequests: serverRef?.pendingRequests ?? 0,
          connectedAt: ws.data?.connectedAt ?? null,
          development: serverRef?.development ?? false,
          serverUrl: serverRef?.url.origin ?? null,
          subscriptions: [...ws.subscriptions],
          serverTime: new Date().toISOString(),
        });
        return;
      }
      if (
        (type === 'subscribe' || type === 'unsubscribe') &&
        typeof payload.channel === 'string' &&
        /^[a-z0-9_-]{1,32}$/i.test(payload.channel)
      ) {
        if (type === 'subscribe') ws.subscribe(payload.channel);
        else ws.unsubscribe(payload.channel);
        reply({
          type: type + 'd',
          channel: payload.channel,
          subscriptions: [...ws.subscriptions],
        });
        return;
      }
      if (type === 'unsubscribe_all') {
        const removed = [...ws.subscriptions];
        for (const topic of removed) ws.unsubscribe(topic);
        reply({
          type: 'unsubscribed_all',
          removed,
          subscriptions: [...ws.subscriptions],
        });
        return;
      }
      reply({ type: 'error', error: 'unknown_message' });
    },
    drain(ws) {
      // Resume incoming frames once TCP write buffer drains (Bun 1.5 WebSocket backpressure)
      ws.resume();
    },
    error(error, ws) {
      // Bun 1.5 WebSocket error callback: resume if paused and log socket-scoped context.
      const subs = ws ? [...ws.subscriptions].join(',') || 'none' : 'none';
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(
        `[miniapp-ws] socket error (subs=${subs}, ip=${ws?.data?.remoteIp ?? 'unknown'}): ${msg}`,
      );
      ws?.resume();
    },
    close(ws) {
      for (const topic of ws.subscriptions) ws.unsubscribe(topic);
      wsClients = Math.max(0, wsClients - 1);
    },
  };

  const httpServer = Bun.serve(
    defineMiniAppServeOptions({
      ...(options.unix
        ? { unix: options.unix }
        : {
            port,
            hostname,
            ...(tlsConfig ? { tls: tlsConfig } : {}),
            ...(http2Enabled ? { http2: true } : {}),
            ...(http3Enabled ? { http3: true } : {}),
          }),
      idleTimeout,
      routes: buildRoutes(),
      fetch(req) {
        if (req.method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: corsHeaders });
        }
        return Response.json({ error: 'Not Found' }, { status: 404, headers: corsHeaders });
      },
      error(error) {
        return createServerErrorResponse(error, {
          logLabel: 'miniapp-http',
          development: false,
          extraHeaders: corsHeaders,
        });
      },
      websocket: websocketConfig,
    }),
  );
  serverRef = httpServer;
  runtimeOptions.port = httpServer.port;
  reloadStaticRoutes = () => {
    httpServer.reload({ routes: buildRoutes(), websocket: websocketConfig });
  };
  broadcastEvent = (payload) => {
    broadcastMiniAppEvent(httpServer, payload);
  };
  return httpServer;
}
