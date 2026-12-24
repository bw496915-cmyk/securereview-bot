import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import { AUDIT_TOOL_DEFINITIONS } from '../audit/audit-tool-definitions.ts';
import { callAuditTool } from '../audit/audit-tools.ts';
import { routeBotMessage } from '../bot/audit-handlers.ts';
import { type AuditBotStore, loadAuditBotStore } from '../bot/store.ts';
import { isPlainRecord as isRecord } from '../core/coerce.ts';
import type { McpEnv } from './types.ts';

export const AUDIT_MCP_SERVER_INFO = {
  name: 'securereview-audit',
  version: '1.0.0',
} as const;

export const AUDIT_MCP_SERVER_INSTRUCTIONS = [
  'Read-only sportsbook & Telegram audit tools for @securereview_bot.',
  'Start with overview to check snapshot freshness and domain KPIs.',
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
  'manager_tools_contract for the verified static Manager Tools contract: channel map, signin/session schema, header seams (never echo x-gsid with GSID cookie), nested permission semantics, wager/bet ID lookup rules, API versioning, and bundle provenance;',
  'and telegram_command to run any read-only Telegram bot slash command through the real bot router.',
  'All tools are read-only. Never assume live feed timestamps without checking loadedAt/asOf freshness. Report channel names as LinePros Live and LinePros Props & SGP (gslive/gsbuilder are internal domain ids).',
].join(' ');

export interface AuditMcpServerOptions {
  outDir?: string;
  getStore?: () => AuditBotStore | Promise<AuditBotStore>;
  loadStore?: (outDir: string) => Promise<AuditBotStore>;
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

export function createAuditMcpRequestHandler(options: AuditMcpServerOptions = {}) {
  const outDir = options.outDir?.trim() || defaultAuditOutDir(options.env ?? process.env);
  const storeTtlMs = options.storeTtlMs ?? 15_000;
  const now = options.now ?? (() => Date.now());
  const env = options.env;

  let cachedStore: AuditBotStore | null = null;
  let cachedAt = 0;
  let inFlight: Promise<AuditBotStore> | null = null;

  const loader = options.loadStore ?? loadAuditBotStore;
  const resolveStore = async (): Promise<AuditBotStore> => {
    if (options.getStore) return options.getStore();
    if (cachedStore && now() - cachedAt < storeTtlMs) return cachedStore;
    if (inFlight) return inFlight;
    const p = loader(outDir).then(
      (store) => {
        cachedStore = store;
        cachedAt = now();
        inFlight = null;
        return store;
      },
      (err: unknown) => {
        inFlight = null;
        throw err;
      },
    );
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
          capabilities: { tools: { listChanged: false } },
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
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        if (!name)
          return errorResponse(id, -32602, 'Invalid params: tools/call requires params.name');
        const rawArgs = params.arguments;
        if (rawArgs !== undefined && !isRecord(rawArgs)) {
          return okResponse(id, toolTextResult('Tool arguments must be a JSON object.', true));
        }
        try {
          const store = await resolveStore();
          const result = await callAuditTool(name, rawArgs ?? {}, {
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
