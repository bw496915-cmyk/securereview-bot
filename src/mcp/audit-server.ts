import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import { AUDIT_TOOL_DEFINITIONS } from '../audit/audit-tool-definitions.ts';
import {
  CUSTOMER_AUDIT_SUMMARY_FILENAME,
  LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME,
} from '../audit/customer-audit.ts';
import type { ManagerToolsContractTopic } from '../audit/manager-tools-contract.ts';
import type { AuditBotStore } from '../bot/store.ts';
import { isPlainRecord as isRecord } from '../core/coerce.ts';
import { validateAuditToolCall } from '../tools/validate-call.ts';
import { loadWinnersFromOutDir, queryWinners } from '../tools/winners.ts';
import type { McpEnv } from './types.ts';

export const AUDIT_MCP_SERVER_INFO = {
  name: 'securereview-audit',
  version: '1.0.0',
} as const;

export const AUDIT_MCP_SERVER_INSTRUCTIONS = [
  'Read-only sportsbook & Telegram audit tools for @securereview_bot.',
  'Start with overview to check snapshot freshness, domain KPIs, platformRollup, and dataCompleteness (traderActionsCoverage).',
  'Use customer_base and winners for customer-base triage and winner/hold audits;',
  'channel_domain for per-domain and per-channel breakdowns (writer/qualification/profile channels);',
  'wager_issues for past_posting, sharp_copy, ip_match, slow_feed and system_error findings (with code explanations);',
  'ip_lookup for shared-IP cross-referencing (separating dedicated IPs from relay/CGNAT);',
  'connection_health for bridge, settlement oracle, reconciliation and Cloudflare infrastructure health;',
  'slice_analytics for 19-dimension cross-domain leg/slice breakdowns (period, market, latency, CLV/EV bps);',
  'player_profile for canonical cross-domain & sibling-handle 360 profiles with latency and value separation (single playerId, batch playerIds up to 50, or ranked leaderboard mode when omitted);',
  'audit_policy for policy presets, custom tier/sample thresholds, and customer tier-change simulation;',
  'lookalikes (required domain gslive|gsbuilder) for domain-separated sharp lookalikes, pattern variants, ring exclusion, and attributions;',
  'manager_tools_session for LinePros Manager Tools (LinePros Live plive/plive.sportswidgets.pro, LinePros Props & SGP ppm/ppm.sportswidgets.pro): status, check (checkSession), probe, live_meta, permissions (nested path evaluation), registry, profiles, apply_plan;',
  'manager_tools_contract for the verified static Manager Tools contract: channel map, signin/session schema, header seams (never echo x-gsid with GSID cookie), nested permission semantics + 32 feature gates, 39-route permission matrix, 21-component inventory, wager/bet ID lookup rules with batch classification, player/risk signal semantics (fVal/fVal_new, ev/evRisk, marketStyleId, behavior, isSuspectedBot, ipAddress, delay, ticker, platform-rollup), customer management & SLE semantics (usersList profile fields, profile kinds, playerRatings, groupSle flags, eventCoefficients/rfc6902), lp_data_service wire contract (Socket.IO events, 18 room templates, LpTopicEnvelope/RFC6902 cache policy, gsLiveCfg keys), API versioning, and bundle provenance;',
  'data_inventory for intake directory counts/sizes, latest report snapshot freshness/skew, Buckeye platform rollup (settledDataScope, legs, deduplicated flagged overlap), 8-check dataCompleteness audit (traderActionsCoverage), and safe Manager Tools session readiness (no secrets);',
  'and telegram_command to run any read-only Telegram bot slash command through the real bot router.',
  'MCP resources also expose the contract as JSON under linepros-manager-tools://{contract,channels,session,headers,permissions,routes,components,id-lookup,player-signals,customer-management,lp-data-service,versioning,inventory,provenance}.',
  'All tools are read-only. Tools carrying networkAccess:"live-opt-in" (connection_health live=true, manager_tools_session check|probe|live_meta) perform explicit live network I/O; every other call reads local snapshot files. AUDIT_TOOLS_LIVE_NETWORK=off rejects those live invocations while cached/local reads keep working. Never assume live feed timestamps without checking loadedAt/asOf freshness. Report channel names as LinePros Live and LinePros Props & SGP (gslive/gsbuilder are internal domain ids).',
].join(' ');

const RESOURCE_TOPICS: readonly {
  uri: string;
  name: string;
  description: string;
  topic: ManagerToolsContractTopic;
}[] = [
  {
    uri: 'linepros-manager-tools://contract',
    name: 'LinePros Manager Tools full contract',
    description: 'Verified Manager Tools contract report (all topics, JSON).',
    topic: 'all',
  },
  {
    uri: 'linepros-manager-tools://channels',
    name: 'LinePros Manager Tools channels',
    description: 'Canonical channel labels, hosts, flavors, aliases and theme rule.',
    topic: 'channels',
  },
  {
    uri: 'linepros-manager-tools://session',
    name: 'LinePros Manager Tools session schema',
    description: 'Signin/checkSession response fields, envelope and local persistence rules.',
    topic: 'session',
  },
  {
    uri: 'linepros-manager-tools://headers',
    name: 'LinePros Manager Tools header seams',
    description: 'Frontend axios vs host requestor vs MCP header/cookie rules.',
    topic: 'headers',
  },
  {
    uri: 'linepros-manager-tools://permissions',
    name: 'LinePros Manager Tools permissions',
    description: 'Nested permission traversal, 41 known keys and feature gate presets.',
    topic: 'permissions',
  },
  {
    uri: 'linepros-manager-tools://routes',
    name: 'LinePros Manager Tools route matrix',
    description: '39 menu routes with permission keys and bundle expressions.',
    topic: 'routes',
  },
  {
    uri: 'linepros-manager-tools://components',
    name: 'LinePros Manager Tools component inventory',
    description: '21 html-importer components with modules, endpoints and actions.',
    topic: 'components',
  },
  {
    uri: 'linepros-manager-tools://id-lookup',
    name: 'LinePros Manager Tools ID lookup rules',
    description: 'Find Player (beta) ID length/INT32 rules and bulk grading parser.',
    topic: 'id_lookup',
  },
  {
    uri: 'linepros-manager-tools://player-signals',
    name: 'LinePros Manager Tools player signal semantics',
    description:
      'Verified fVal/fVal_new, ev/evRisk, marketStyleId, behavior, isSuspectedBot/ipAddress, delay, ticker and platform-rollup semantics.',
    topic: 'player_signals',
  },
  {
    uri: 'linepros-manager-tools://customer-management',
    name: 'LinePros Manager Tools customer management & SLE',
    description:
      'Verified usersList profile fields, profile kinds, manual groupId playerRatings, groupSle SLE fields, eventCoefficients room and rfc6902 patches.',
    topic: 'customer_management',
  },
  {
    uri: 'linepros-manager-tools://lp-data-service',
    name: 'LinePros Manager Tools LP data-service protocol',
    description:
      'LpDataService Socket.IO events, 18 room templates, binary LpTopicEnvelope, cache/RFC6902 patch policy and gsLiveCfg key map.',
    topic: 'lp_data_service',
  },
  {
    uri: 'linepros-manager-tools://versioning',
    name: 'LinePros Manager Tools API versioning',
    description: 'v3 auth-only endpoints, module-versioned paths, unversioned CRUD, ajax.php.',
    topic: 'versioning',
  },
  {
    uri: 'linepros-manager-tools://inventory',
    name: 'LinePros Manager Tools static inventory',
    description: 'Static counts, API endpoints and curated ajax.php action list.',
    topic: 'inventory',
  },
  {
    uri: 'linepros-manager-tools://provenance',
    name: 'LinePros Manager Tools bundle provenance',
    description: 'Latest entry hash/chunks, static counts and audit workspace artifacts.',
    topic: 'provenance',
  },
];

export const AUDIT_MCP_RESOURCES = RESOURCE_TOPICS.map(({ uri, name, description }) => ({
  uri,
  name,
  description,
  mimeType: 'application/json',
}));

const RESOURCE_TOPIC_BY_URI: ReadonlyMap<string, ManagerToolsContractTopic> = new Map(
  RESOURCE_TOPICS.map((r) => [r.uri, r.topic]),
);

export interface AuditMcpServerOptions {
  outDir?: string;
  getStore?: () => AuditBotStore | Promise<AuditBotStore>;
  loadStore?: (outDir: string) => Promise<AuditBotStore>;
  fingerprintStore?: (outDir: string) => Promise<string | null>;
  storeTtlMs?: number;
  env?: McpEnv;
  fetch?: typeof fetch;
  input?: Readable;
  output?: Writable;
  now?: () => number;
}

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export function defaultAuditOutDir(env: McpEnv = process.env): string {
  return (
    env.AUDIT_OUT_DIR?.trim() || join(import.meta.dir, '..', '..', 'reports', 'audit', 'latest')
  );
}

function errorResponse(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function okResponse(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function toolTextResult(
  text: string,
  isError: boolean,
  structured?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    content: [{ type: 'text', text }],
    ...(structured ? { structuredContent: structured } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

const STORE_FINGERPRINT_FILES = [
  'run_summary.json',
  CUSTOMER_AUDIT_SUMMARY_FILENAME,
  LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME,
  'ppm_summary.json',
  'fantasy402_summary.json',
  'winner_breakdowns_summary.json',
  'profiling_summary.json',
  'profiling_legs.json',
  'customer-profiles-harvest.json',
  'customer_profiles_harvest.json',
  'cloudflare_connection_audit.json',
] as const;

export async function defaultStoreFingerprint(outDir: string): Promise<string | null> {
  const parts = await Promise.all(
    STORE_FINGERPRINT_FILES.map(async (name) => {
      try {
        const st = await Bun.file(join(outDir, name)).stat();
        return `${name}:${st.mtimeMs}:${st.size}`;
      } catch {
        return null;
      }
    }),
  );
  const present = parts.filter((part): part is string => part !== null);
  return present.length > 0 ? present.join('|') : null;
}

export function createAuditMcpRequestHandler(options: AuditMcpServerOptions = {}) {
  const outDir = options.outDir?.trim() || defaultAuditOutDir(options.env ?? process.env);
  const storeTtlMs = options.storeTtlMs ?? 15_000;
  const now = options.now ?? (() => Date.now());
  const env = options.env;

  let cachedStore: AuditBotStore | null = null;
  let cachedAt = 0;
  let cachedFingerprint: string | null = null;
  let inFlight: Promise<AuditBotStore> | null = null;

  const loader =
    options.loadStore ??
    (async (dir: string) => {
      const { loadAuditBotStore } = await import('../bot/store.ts');
      return loadAuditBotStore(dir);
    });
  const getFingerprint =
    options.fingerprintStore ?? (options.loadStore ? null : defaultStoreFingerprint);

  const resolveStore = async (): Promise<AuditBotStore> => {
    if (options.getStore) return options.getStore();
    if (cachedStore && now() - cachedAt < storeTtlMs) return cachedStore;
    if (inFlight) return inFlight;
    const p = (async () => {
      const nextFp = getFingerprint ? await getFingerprint(outDir) : null;
      if (
        cachedStore &&
        getFingerprint &&
        nextFp !== null &&
        cachedFingerprint !== null &&
        nextFp === cachedFingerprint
      ) {
        cachedAt = now();
        return cachedStore;
      }
      const store = await loader(outDir);
      const prevStore = cachedStore;
      cachedStore = store;
      cachedAt = now();
      cachedFingerprint = nextFp;
      if (prevStore && typeof Bun.gc === 'function') {
        Bun.gc(false);
      }
      return store;
    })().finally(() => {
      inFlight = null;
    });
    inFlight = p;
    return p;
  };

  const handleSingle = async (raw: unknown): Promise<Record<string, unknown> | null> => {
    if (!isRecord(raw)) return errorResponse(null, -32600, 'Invalid Request');
    const msg = raw as JsonRpcMessage;
    const hasId = msg.id !== undefined && msg.id !== null;
    const id = msg.id;
    const method = typeof msg.method === 'string' ? msg.method : '';
    if (!method) {
      return hasId ? errorResponse(id, -32600, 'Missing method') : null;
    }
    if (method.startsWith('notifications/')) return null;
    if (!hasId) return null;

    const params = isRecord(msg.params) ? msg.params : {};

    switch (method) {
      case 'initialize': {
        const clientProtocol =
          typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
        return okResponse(id, {
          protocolVersion: clientProtocol,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
          },
          serverInfo: AUDIT_MCP_SERVER_INFO,
          instructions: AUDIT_MCP_SERVER_INSTRUCTIONS,
        });
      }
      case 'ping':
        return okResponse(id, {});
      case 'server/discover':
        // Advertise legacy initialize fallback to 2026-07-28 probers that ignore protocol config.
        return errorResponse(id, -32601, 'Method not found: server/discover');
      case 'tools/list':
        return okResponse(id, { tools: AUDIT_TOOL_DEFINITIONS });
      case 'resources/list':
        return okResponse(id, { resources: AUDIT_MCP_RESOURCES });
      case 'resources/read': {
        const uri = typeof params.uri === 'string' ? params.uri : '';
        const topic = RESOURCE_TOPIC_BY_URI.get(uri);
        if (!topic) {
          return errorResponse(id, -32602, `Unknown resource: ${uri || '(missing uri)'}`);
        }
        const { buildManagerToolsContractReport } =
          await import('../audit/manager-tools-contract.ts');
        const report = buildManagerToolsContractReport({ topic });
        return okResponse(id, {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(report, null, 2),
            },
          ],
        });
      }
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        if (!name)
          return errorResponse(id, -32602, 'Invalid params: tools/call requires params.name');
        const rawArgs = params.arguments;
        if (rawArgs !== undefined && !isRecord(rawArgs)) {
          return okResponse(id, toolTextResult('Tool arguments must be a JSON object.', true));
        }
        try {
          const toolArgs = rawArgs ?? {};
          // Fast paths: cold single-domain tools skip loading the full 64-file AuditBotStore
          // and importing the audit-tools monolith, sharing validateAuditToolCall with callAuditTool.
          if (!options.getStore && !options.loadStore && !cachedStore) {
            if (name === 'winners') {
              const input = validateAuditToolCall(name, toolArgs, env);
              const slice = await loadWinnersFromOutDir(outDir);
              const result = queryWinners(slice, input);
              return okResponse(id, toolTextResult(JSON.stringify(result, null, 2), false, result));
            }
            if (name === 'customer_base') {
              const input = validateAuditToolCall(name, toolArgs, env);
              const { loadAndQueryCustomerBase } = await import('../tools/customer-base.ts');
              const result = await loadAndQueryCustomerBase(outDir, input, { now });
              return okResponse(id, toolTextResult(JSON.stringify(result, null, 2), false, result));
            }
            if (name === 'audit_policy') {
              const input = validateAuditToolCall(name, toolArgs, env);
              const { loadAndQueryAuditPolicy } = await import('../tools/audit-policy.ts');
              const result = await loadAndQueryAuditPolicy(outDir, input);
              return okResponse(id, toolTextResult(JSON.stringify(result, null, 2), false, result));
            }
            if (name === 'manager_tools_contract') {
              const input = validateAuditToolCall(name, toolArgs, env);
              const { queryManagerToolsContract } =
                await import('../tools/manager-tools-contract.ts');
              const result = await queryManagerToolsContract(input, { mcpEnv: env });
              return okResponse(id, toolTextResult(JSON.stringify(result, null, 2), false, result));
            }
            if (name === 'data_inventory') {
              const input = validateAuditToolCall(name, toolArgs, env);
              const { loadDataInventoryStoreSlice, queryDataInventory } =
                await import('../tools/data-inventory.ts');
              const slice = await loadDataInventoryStoreSlice(outDir);
              const result = await queryDataInventory(slice, input, { mcpEnv: env });
              return okResponse(
                id,
                toolTextResult(
                  JSON.stringify(result, null, 2),
                  false,
                  result as unknown as Record<string, unknown>,
                ),
              );
            }
            if (name === 'overview') {
              const input = validateAuditToolCall(name, toolArgs, env);
              const { loadAndQueryOverview } = await import('../tools/overview.ts');
              const result = await loadAndQueryOverview(outDir, input, { now });
              return okResponse(id, toolTextResult(JSON.stringify(result, null, 2), false, result));
            }
            if (name === 'ip_lookup') {
              const input = validateAuditToolCall(name, toolArgs, env);
              const { loadAndQueryIpLookup } = await import('../tools/network-tools.ts');
              const result = await loadAndQueryIpLookup(outDir, input);
              return okResponse(id, toolTextResult(JSON.stringify(result, null, 2), false, result));
            }
          }
          const [store, { callAuditTool }, { routeBotMessage }] = await Promise.all([
            resolveStore(),
            import('../audit/audit-tools.ts'),
            import('../bot/audit-handlers.ts'),
          ]);
          const result = await callAuditTool(name, toolArgs, {
            store,
            mcpEnv: env,
            fetch: options.fetch,
            routeBot: routeBotMessage,
          });
          const structured = isRecord(result) ? result : undefined;
          return okResponse(id, toolTextResult(JSON.stringify(result, null, 2), false, structured));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return okResponse(id, toolTextResult(message, true));
        }
      }
      default:
        return errorResponse(id, -32601, `Method not found: ${method}`);
    }
  };

  return {
    handleMessage: handleSingle,
    handleLine: async (
      line: string,
    ): Promise<Record<string, unknown> | Record<string, unknown>[] | null> => {
      const trimmed = line.trim();
      if (!trimmed) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed) as unknown;
      } catch {
        return errorResponse(null, -32700, 'Parse error');
      }
      if (Array.isArray(parsed)) {
        const responses: Record<string, unknown>[] = [];
        for (const item of parsed) {
          const r = await handleSingle(item);
          if (r) responses.push(r);
        }
        return responses.length ? responses : null;
      }
      return handleSingle(parsed);
    },
    resolveStore,
  };
}

export interface RunningAuditMcpServer {
  close: () => void;
  done: Promise<void>;
  handler: ReturnType<typeof createAuditMcpRequestHandler>;
}

/**
 * Run an MCP JSON-RPC 2.0 server over newline-delimited stdio.
 * Never writes non-JSON lines to the output stream (stdout stays protocol-clean).
 */
export function startAuditMcpStdioServer(
  options: AuditMcpServerOptions = {},
): RunningAuditMcpServer {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const handler = createAuditMcpRequestHandler(options);

  const writeJson = (payload: unknown): void => {
    output.write(JSON.stringify(payload) + '\n');
  };

  const rl = createInterface({ input, crlfDelay: Infinity });
  let chain: Promise<void> = Promise.resolve();

  rl.on('line', (line: string) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      try {
        const result = await handler.handleLine(line);
        if (result) writeJson(result);
      } catch {
        // Keep serving subsequent protocol lines even if one write or parse step fails.
      }
    });
  });

  const done = new Promise<void>((resolve) => {
    rl.once('close', () => {
      void chain.then(() => resolve());
    });
  });

  return {
    handler,
    done,
    close: () => {
      rl.close();
    },
  };
}
