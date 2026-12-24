import { isPlainRecord as isRecord } from '../core/coerce.ts';
import {
  type McpAuthMethod,
  type McpEnv,
  McpError,
  type McpServerConnection,
  type McpServerStatusView,
  type McpTransport,
} from './types.ts';

interface BuiltinMcpDefinition {
  id: string;
  aliases?: readonly string[];
  label: string;
  description: string;
  defaultUrl: string;
  urlEnv: string;
  urlEnvs?: readonly string[];
  tokenEnvs: readonly string[];
  requiresToken: boolean;
  capabilities: readonly string[];
  docsUrl: string;
  kind?: 'bearer' | 'cf-access-or-bearer';
  /** For cf-access-or-bearer servers: HTTP header name -> candidate env var names. */
  headerEnvs?: Record<string, readonly string[]>;
}

export const BUILTIN_MCP_DEFINITIONS: readonly BuiltinMcpDefinition[] = [
  {
    id: 'deepwiki',
    label: 'DeepWiki',
    description: 'GitHub repository documentation and grounded codebase Q&A',
    defaultUrl: 'https://mcp.deepwiki.com/mcp',
    urlEnv: 'MCP_DEEPWIKI_URL',
    tokenEnvs: ['MCP_DEEPWIKI_TOKEN'],
    requiresToken: false,
    capabilities: ['repo-docs', 'repo-qa'],
    docsUrl: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp',
  },
  {
    id: 'github',
    label: 'GitHub',
    description: 'Issues, pull requests, repositories, code search and releases',
    defaultUrl: 'https://api.githubcopilot.com/mcp/',
    urlEnv: 'MCP_GITHUB_URL',
    tokenEnvs: ['MCP_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN'],
    requiresToken: true,
    capabilities: ['issues', 'pull-requests', 'repos', 'code-search'],
    docsUrl: 'https://github.com/github/github-mcp-server',
  },
  {
    id: 'cloudflare',
    aliases: ['cf', 'cf-api', 'cloudflare-api', 'cloudflare-mcp'],
    label: 'Cloudflare',
    description:
      'Official Cloudflare API MCP (Code Mode search/execute): Workers, D1, R2, KV, DNS, Access & Tunnels',
    defaultUrl: 'https://mcp.cloudflare.com/mcp',
    urlEnv: 'MCP_CLOUDFLARE_URL',
    tokenEnvs: ['MCP_CLOUDFLARE_TOKEN', 'CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN'],
    requiresToken: true,
    capabilities: ['workers', 'd1', 'r2', 'kv', 'dns', 'access', 'tunnels', 'code-mode'],
    docsUrl:
      'https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/',
  },
  {
    id: 'cloudflare-docs',
    aliases: ['cf-docs', 'docs'],
    label: 'Cloudflare Docs',
    description: 'Auth-free Cloudflare developer documentation search MCP',
    defaultUrl: 'https://docs.mcp.cloudflare.com/mcp',
    urlEnv: 'MCP_CLOUDFLARE_DOCS_URL',
    tokenEnvs: [],
    requiresToken: false,
    capabilities: ['docs'],
    docsUrl:
      'https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/',
  },
  {
    id: 'bookdeskops',
    aliases: [
      'sportsdesk',
      'sportsdeskmcp',
      'sportsdesk-mcp',
      'bookdeskops-mcp',
      'f402-mcp',
      'ops',
    ],
    label: 'BookDeskOps Ops MCP',
    description:
      'Custom R2 ops MCP (sportsdesk-ops-reports): f402 pending/wagers, gsLive tally, agent lookup, freshness SLA, patterns',
    defaultUrl: 'https://mcp.bookdeskops.com/mcp',
    urlEnv: 'MCP_BOOKDESKOPS_URL',
    urlEnvs: ['MCP_BOOKDESKOPS_URL', 'SPORTSDESK_MCP_URL', 'MCP_SPORTSDESK_URL'],
    tokenEnvs: [
      'MCP_BOOKDESKOPS_TOKEN',
      'BOOKDESKOPS_MCP_TOKEN',
      'SPORTSDESK_MCP_TOKEN',
      'MCP_SPORTSDESK_TOKEN',
    ],
    requiresToken: true,
    capabilities: [
      'r2',
      'f402-wagers',
      'f402-pending',
      'gslive-tally',
      'agents',
      'freshness',
      'ops-reports',
    ],
    docsUrl:
      'https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/',
    kind: 'cf-access-or-bearer',
    headerEnvs: {
      'CF-Access-Client-Id': [
        'BOOKDESKOPS_CF_ACCESS_CLIENT_ID',
        'SPORTSDESK_CF_ACCESS_CLIENT_ID',
        'CF_ACCESS_CLIENT_ID',
      ],
      'CF-Access-Client-Secret': [
        'BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET',
        'SPORTSDESK_CF_ACCESS_CLIENT_SECRET',
        'CF_ACCESS_CLIENT_SECRET',
      ],
    },
  },
  {
    id: 'bookdeskops-portal',
    aliases: ['portal', 'sportsdesk-portal', 'cf-portal', 'mcp-portal'],
    label: 'BookDeskOps MCP Portal',
    description:
      'Cloudflare MCP Portal aggregating BookDeskOps Desk MCP, MCP & search/graph servers (OAuth or Access service token)',
    defaultUrl: 'https://mcp-portal.bookdeskops.com/mcp',
    urlEnv: 'MCP_BOOKDESKOPS_PORTAL_URL',
    urlEnvs: ['MCP_BOOKDESKOPS_PORTAL_URL', 'SPORTSDESK_PORTAL_URL'],
    tokenEnvs: ['MCP_BOOKDESKOPS_PORTAL_TOKEN', 'SPORTSDESK_PORTAL_TOKEN', 'MCP_BOOKDESKOPS_TOKEN'],
    requiresToken: true,
    capabilities: ['mcp-portal', 'desk-mcp', 'search-graph', 'graph-search', 'code-mode'],
    docsUrl:
      'https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/mcp-portals/',
    kind: 'cf-access-or-bearer',
    headerEnvs: {
      'CF-Access-Client-Id': [
        'BOOKDESKOPS_CF_ACCESS_CLIENT_ID',
        'SPORTSDESK_CF_ACCESS_CLIENT_ID',
        'CF_ACCESS_CLIENT_ID',
      ],
      'CF-Access-Client-Secret': [
        'BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET',
        'SPORTSDESK_CF_ACCESS_CLIENT_SECRET',
        'CF_ACCESS_CLIENT_SECRET',
      ],
    },
  },
];

function firstEnv(env: McpEnv, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function isValidHttpUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function stringList(value: unknown, fallback: readonly string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) result.push(item.trim());
  }
  return result.length > 0 ? result : [...fallback];
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') result[key] = item;
  }
  return result;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

function resolveBuiltin(definition: BuiltinMcpDefinition, env: McpEnv): McpServerConnection {
  const urlEnvCandidates = definition.urlEnvs ?? [definition.urlEnv];
  let resolvedUrlEnv = definition.urlEnv;
  let url = definition.defaultUrl;
  for (const candidate of urlEnvCandidates) {
    const val = env[candidate]?.trim();
    if (val) {
      url = val;
      resolvedUrlEnv = candidate;
      break;
    }
  }
  const token = firstEnv(env, definition.tokenEnvs);
  const headers: Record<string, string> = {};
  const allTokenEnvs =
    definition.kind === 'cf-access-or-bearer'
      ? [
          ...new Set([
            ...definition.tokenEnvs,
            ...Object.values(definition.headerEnvs ?? {}).flat(),
          ]),
        ]
      : definition.tokenEnvs;

  if (definition.kind === 'cf-access-or-bearer' && !token) {
    const missingGroups: string[] = [];
    let anyHeaderValue = false;
    for (const [headerName, envNames] of Object.entries(definition.headerEnvs ?? {})) {
      const val = firstEnv(env, envNames);
      if (val) {
        headers[headerName] = val;
        anyHeaderValue = true;
      } else {
        missingGroups.push(envNames.join(' / '));
      }
    }
    const base = {
      id: definition.id,
      ...(definition.aliases?.length ? { aliases: definition.aliases } : {}),
      label: definition.label,
      description: definition.description,
      transport: 'http' as const,
      url,
      headers: {} as Record<string, string>,
      authMethod: 'cf-access' as const,
      requiresToken: true,
      tokenEnvs: allTokenEnvs,
      capabilities: definition.capabilities,
      docsUrl: definition.docsUrl,
      source: 'builtin' as const,
    };
    if (!isValidHttpUrl(url)) {
      return {
        ...base,
        status: 'misconfigured',
        statusDetail: 'Invalid URL in ' + resolvedUrlEnv,
      };
    }
    if (missingGroups.length === 0 && anyHeaderValue) {
      return { ...base, headers, status: 'ready' };
    }
    if (anyHeaderValue) {
      return {
        ...base,
        status: 'misconfigured',
        statusDetail:
          'Incomplete Cloudflare Access service token — set env for header(s): ' +
          missingGroups.join(', '),
      };
    }
    return {
      ...base,
      status: 'needs_token',
      statusDetail:
        'Set CF Access service token env (' +
        Object.values(definition.headerEnvs ?? {})
          .map((names) => names[0])
          .join(' + ') +
        ') or ' +
        definition.tokenEnvs.join(' / '),
    };
  }

  if (token) headers.Authorization = 'Bearer ' + token;
  const base = {
    id: definition.id,
    ...(definition.aliases?.length ? { aliases: definition.aliases } : {}),
    label: definition.label,
    description: definition.description,
    transport: 'http' as const,
    url,
    headers,
    authMethod:
      definition.kind === 'cf-access-or-bearer'
        ? ('bearer' as const)
        : definition.requiresToken
          ? ('bearer' as const)
          : ('none' as const),
    requiresToken: definition.requiresToken,
    tokenEnvs: allTokenEnvs,
    capabilities: definition.capabilities,
    docsUrl: definition.docsUrl,
    source: 'builtin' as const,
  };
  if (!isValidHttpUrl(url)) {
    return {
      ...base,
      status: 'misconfigured',
      statusDetail: 'Invalid URL in ' + resolvedUrlEnv,
    };
  }
  if (definition.requiresToken && !token) {
    return {
      ...base,
      status: 'needs_token',
      statusDetail: 'Set one of: ' + definition.tokenEnvs.join(', '),
    };
  }
  return { ...base, status: 'ready' };
}

function normalizeCustomServer(id: string, raw: unknown, env: McpEnv): McpServerConnection {
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id)) {
    throw new Error('Invalid MCP server id: ' + id);
  }
  if (!isRecord(raw)) {
    throw new Error('Invalid MCP server config for ' + id);
  }
  const rawTransport =
    raw.transport === undefined
      ? typeof raw.command === 'string'
        ? 'stdio'
        : 'http'
      : raw.transport;
  if (rawTransport !== 'http' && rawTransport !== 'stdio') {
    const transportLabel = typeof rawTransport === 'string' ? rawTransport : typeof rawTransport;
    throw new Error('Unsupported MCP transport for ' + id + ': ' + transportLabel);
  }
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id;
  const description = typeof raw.description === 'string' ? raw.description : '';
  const capabilities = stringList(raw.capabilities, ['custom']);
  const docsUrl =
    typeof raw.docsUrl === 'string' && raw.docsUrl.trim() ? raw.docsUrl.trim() : undefined;
  const base = {
    id,
    label,
    description,
    capabilities,
    docsUrl,
    source: 'custom' as const,
  };

  if (rawTransport === 'stdio') {
    const command = typeof raw.command === 'string' ? raw.command.trim() : '';
    const args = stringList(raw.args);
    const serverEnv = stringRecord(raw.env);
    if (!command) {
      return {
        ...base,
        transport: 'stdio',
        headers: {},
        command: '',
        args,
        env: serverEnv,
        status: 'misconfigured',
        statusDetail: 'Missing stdio command',
        requiresToken: false,
        tokenEnvs: [],
      };
    }
    return {
      ...base,
      transport: 'stdio',
      headers: {},
      command,
      args,
      env: serverEnv,
      status: 'ready',
      requiresToken: false,
      tokenEnvs: [],
    };
  }

  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const headers = stringRecord(raw.headers);
  const tokenEnv =
    typeof raw.tokenEnv === 'string' && raw.tokenEnv.trim() ? raw.tokenEnv.trim() : undefined;
  const literalToken = typeof raw.token === 'string' && raw.token.trim() ? raw.token.trim() : '';
  const envToken = tokenEnv ? env[tokenEnv]?.trim() : undefined;
  const token = literalToken || envToken || '';
  if (token && !hasHeader(headers, 'authorization')) {
    headers.Authorization = 'Bearer ' + token;
  }
  const headerEnvs: Record<string, string> = {};
  const missingHeaderEnvs: string[] = [];
  const rawHeaderEnvs = isRecord(raw.headerEnvs) ? raw.headerEnvs : {};
  for (const [headerName, envNameRaw] of Object.entries(rawHeaderEnvs)) {
    if (typeof envNameRaw !== 'string' || !envNameRaw.trim()) continue;
    const envName = envNameRaw.trim();
    headerEnvs[headerName] = envName;
    const val = env[envName]?.trim();
    if (val && !hasHeader(headers, headerName)) headers[headerName] = val;
    else if (!val && !hasHeader(headers, headerName)) missingHeaderEnvs.push(envName);
  }
  const hasHeaderEnvAuth = Object.keys(headerEnvs).length > 0 && missingHeaderEnvs.length === 0;
  const hasAuthorizationHeader = hasHeader(headers, 'authorization');
  const hasCfAccessHeaders = Object.keys(headerEnvs).some(
    (key) => key.toLowerCase() === 'cf-access-client-id',
  );
  const tokenEnvs = tokenEnv ? [tokenEnv] : [];
  const requiresToken = Boolean(tokenEnv) || Object.keys(headerEnvs).length > 0;
  const authMethod = hasCfAccessHeaders
    ? ('cf-access' as const)
    : token || tokenEnv || hasAuthorizationHeader || hasHeaderEnvAuth
      ? ('bearer' as const)
      : ('none' as const);
  const connectionBase = {
    ...base,
    transport: 'http' as const,
    url,
    headers,
    authMethod,
    ...(Object.keys(headerEnvs).length > 0 ? { headerEnvs } : {}),
    requiresToken,
    tokenEnvs,
  };
  if (!isValidHttpUrl(url)) {
    return {
      ...connectionBase,
      status: 'misconfigured',
      statusDetail: 'Missing or invalid url',
    };
  }
  if (missingHeaderEnvs.length > 0) {
    return {
      ...connectionBase,
      status: 'needs_token',
      statusDetail: 'Set header env vars: ' + missingHeaderEnvs.join(', '),
    };
  }
  if (requiresToken && !token && !hasHeaderEnvAuth && !hasAuthorizationHeader) {
    return {
      ...connectionBase,
      status: 'needs_token',
      statusDetail: 'Set ' + tokenEnv,
    };
  }
  return { ...connectionBase, status: 'ready' };
}

export function parseCustomMcpServers(raw: string | undefined, env: McpEnv): McpServerConnection[] {
  const text = raw?.trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('MCP_SERVERS is not valid JSON');
  }
  const entries: Array<[string, unknown]> = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!isRecord(item) || typeof item.id !== 'string') {
        throw new Error('Each MCP_SERVERS entry needs a string id');
      }
      entries.push([item.id, item]);
    }
  } else if (isRecord(parsed)) {
    for (const [id, item] of Object.entries(parsed)) {
      entries.push([id, item]);
    }
  } else {
    throw new Error('MCP_SERVERS must be a JSON array or object');
  }
  const seen = new Set<string>();
  return entries.map(([rawId, item]) => {
    const id = rawId.trim().toLowerCase();
    if (seen.has(id)) throw new Error('Duplicate MCP server id: ' + id);
    seen.add(id);
    return normalizeCustomServer(id, item, env);
  });
}

export function resolveMcpServers(env?: McpEnv): McpServerConnection[] {
  const source = env ?? process.env;
  const servers = BUILTIN_MCP_DEFINITIONS.map((definition) => resolveBuiltin(definition, source));
  let custom: McpServerConnection[];
  try {
    custom = parseCustomMcpServers(source.MCP_SERVERS, source);
  } catch (error) {
    servers.push({
      id: 'mcp-servers-config',
      label: 'MCP_SERVERS config',
      description: 'Custom MCP_SERVERS environment configuration',
      transport: 'http',
      headers: {},
      status: 'misconfigured',
      statusDetail: error instanceof Error ? error.message : String(error),
      requiresToken: false,
      tokenEnvs: [],
      capabilities: [],
      source: 'custom',
    });
    return servers;
  }
  const builtinIds = new Set(servers.map((server) => server.id));
  for (const server of custom) {
    if (builtinIds.has(server.id)) {
      servers.push({
        ...server,
        headers: {},
        status: 'misconfigured',
        statusDetail: 'Duplicate built-in server id: ' + server.id,
      });
    } else {
      servers.push(server);
    }
  }
  return servers;
}

export function findMcpServer(id: string, env?: McpEnv): McpServerConnection | undefined {
  const normalized = id.trim().toLowerCase();
  if (!normalized) return undefined;

  const servers = resolveMcpServers(env);
  let aliasMatch: McpServerConnection | undefined;

  for (const server of servers) {
    if (server.id.toLowerCase() === normalized) return server;
    if (!aliasMatch && server.aliases?.some((alias) => alias.toLowerCase() === normalized)) {
      aliasMatch = server;
    }
  }

  return aliasMatch;
}

export function requireMcpServer(id: string, env?: McpEnv): McpServerConnection {
  const server = findMcpServer(id, env);
  if (!server) {
    throw new McpError(`MCP server "${id}" is not configured`, 'config_error');
  }
  return server;
}

export function endpointOf(server: McpServerConnection): string {
  if (server.transport === 'stdio') {
    const parts: string[] = [];
    if (server.command) parts.push(server.command);
    if (server.args?.length) parts.push(...server.args);
    return parts.join(' ').trim();
  }
  return server.url ?? '';
}

function resolveAuthMethod(server: McpServerConnection): McpAuthMethod {
  if (server.authMethod) return server.authMethod;

  let hasCfClientId = false;
  let hasCfClientSecret = false;
  let hasAuthorization = false;

  for (const key in server.headers) {
    const lower = key.toLowerCase();
    if (lower === 'cf-access-client-id') hasCfClientId = true;
    else if (lower === 'cf-access-client-secret') hasCfClientSecret = true;
    else if (lower === 'authorization') hasAuthorization = true;
  }

  if (hasCfClientId && hasCfClientSecret) return 'cf-access';
  if (hasAuthorization) return 'bearer';
  return 'none';
}

function sanitizeEndpoint(endpoint: string, transport: McpTransport): string {
  if (transport !== 'http' || !endpoint) return endpoint;
  try {
    const url = new URL(endpoint);
    if (url.username || url.password) {
      url.username = '';
      url.password = '';
    }
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return endpoint;
  }
}

export function mcpStatusView(server: McpServerConnection): McpServerStatusView {
  return {
    id: server.id,
    ...(server.aliases?.length ? { aliases: server.aliases } : {}),
    label: server.label,
    description: server.description,
    transport: server.transport,
    endpoint: sanitizeEndpoint(endpointOf(server), server.transport),
    ready: server.status === 'ready',
    status: server.status,
    ...(server.statusDetail ? { statusDetail: server.statusDetail } : {}),
    authMethod: resolveAuthMethod(server),
    requiresToken: server.requiresToken,
    tokenEnvs: server.tokenEnvs,
    capabilities: server.capabilities,
    ...(server.docsUrl ? { docsUrl: server.docsUrl } : {}),
    source: server.source,
  };
}

export function mcpCatalog(env?: McpEnv): { servers: McpServerStatusView[] } {
  return { servers: resolveMcpServers(env).map(mcpStatusView) };
}
