import type { McpEnv } from './types.ts';

/**
 * Read-only tool allowlist for the browser-facing `POST /api/mcp/call` route.
 *
 * The route is reachable with the Mini App API key (and that key is embedded in
 * Telegram web_app URLs), so it must never forward to write-capable tools by
 * default:
 *  - `github` / `cloudflare` are intentionally absent (issue/PR writes, Workers
 *    admin, and Cloudflare Code Mode `execute` are not read-only);
 *  - `bookdeskops-portal` only exposes `portal_list_servers` — its toggle and
 *    Code Mode `execute` tools mutate/execute and stay on the dedicated guarded
 *    endpoints;
 *  - custom (`MCP_SERVERS`) servers are denied unless an operator explicitly
 *    opts a tool in through `MINIAPP_MCP_CALL_ALLOWLIST`.
 *
 * Extend the policy without code changes:
 *   MINIAPP_MCP_CALL_ALLOWLIST=server:tool,server:tool
 * (exact `server:tool` pairs only; there is no wildcard).
 */
export const WEB_MCP_CALL_ALLOWLIST_ENV = 'MINIAPP_MCP_CALL_ALLOWLIST';

export const WEB_MCP_READONLY_TOOL_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  deepwiki: ['ask_wiki_question', 'read_wiki_contents', 'read_wiki_structure'],
  'cloudflare-docs': ['search_cloudflare_documentation', 'migrate_pages_to_workers_guide'],
  bookdeskops: [
    'agent_lookup',
    'customer_pattern_search',
    'f402_pending_summary',
    'gslive_tally_summary',
    'ops_freshness_summary',
    'r2_feed_freshness',
    'r2_get_json_report',
    'r2_head_object',
    'r2_list_reports',
    'wager_describe',
    'wager_query',
    'wager_search',
  ],
  'bookdeskops-portal': ['portal_list_servers'],
};

/** Parses `server:tool,server:tool` into a lookup map; malformed entries are ignored. */
export function parseMcpCallAllowlist(
  raw: string | undefined,
): ReadonlyMap<string, ReadonlySet<string>> {
  const parsed = new Map<string, Set<string>>();
  if (!raw) return parsed;
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    const separator = trimmed.indexOf(':');
    if (separator <= 0 || separator === trimmed.length - 1) continue;
    const server = trimmed.slice(0, separator).trim();
    const tool = trimmed.slice(separator + 1).trim();
    // Wildcards are deliberately unsupported: each entry opts in one exact tool.
    if (!server || !tool || server === '*' || tool === '*') continue;
    const tools = parsed.get(server) ?? new Set<string>();
    tools.add(tool);
    parsed.set(server, tools);
  }
  return parsed;
}

export function allowedWebMcpTools(serverId: string, env: McpEnv = process.env): readonly string[] {
  const defaults = WEB_MCP_READONLY_TOOL_ALLOWLIST[serverId] ?? [];
  const extra = parseMcpCallAllowlist(env[WEB_MCP_CALL_ALLOWLIST_ENV]).get(serverId);
  return [...new Set([...defaults, ...(extra ?? [])])];
}

export function isWebMcpToolAllowed(
  serverId: string,
  toolName: string,
  env: McpEnv = process.env,
): boolean {
  return allowedWebMcpTools(serverId, env).includes(toolName);
}
