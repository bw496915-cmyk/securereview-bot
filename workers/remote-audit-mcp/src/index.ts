export const WORKER_MCP_SERVER_INFO = {
  name: 'securereview-remote-mcp',
  version: '1.0.0',
} as const;

export const WORKER_MCP_MAX_BODY_BYTES = 64 * 1024;
export const WORKER_MCP_MAX_BATCH_SIZE = 20;

export interface SnapshotR2ObjectBody {
  text(): Promise<string>;
}

export interface SnapshotR2ListedObject {
  key: string;
  size: number;
  uploaded: Date;
}

export interface SnapshotR2Bucket {
  get(key: string): Promise<SnapshotR2ObjectBody | null>;
  list(options?: { prefix?: string; limit?: number }): Promise<{
    objects: SnapshotR2ListedObject[];
    truncated: boolean;
  }>;
}

/**
 * Narrow structural binding shape compatible with Cloudflare `wrangler types` output.
 * Run `wrangler types` in `workers/remote-audit-mcp/` before deploying.
 */
export interface RemoteAuditWorkerEnv {
  SNAPSHOT_BUCKET: SnapshotR2Bucket;
  /** Set via `wrangler secret put REMOTE_MCP_BEARER_TOKEN` (comma-separated for rotation). */
  REMOTE_MCP_BEARER_TOKEN?: string;
  SNAPSHOT_PREFIX?: string;
  REQUIRE_CF_ACCESS?: string;
  ALLOWED_ORIGIN?: string;
}

export interface WorkerToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    title: string;
    readOnlyHint: true;
    destructiveHint: false;
    idempotentHint: true;
    openWorldHint: false;
  };
}

export const WORKER_TOOL_DEFINITIONS: readonly WorkerToolDefinition[] = [
  {
    name: 'remote_overview',
    description:
      'Return sanitized aggregate SecureBot overview KPIs (domain units kept separate; zero raw customer records).',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: {
      title: 'Remote sanitized overview',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'remote_freshness',
    description:
      'Return sourceCoverage freshness authority, sourceWindowShortfalls, artifactCoherence, and scoring.suppressedRules from the latest sanitized snapshot.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: {
      title: 'Remote freshness authority',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'remote_data_inventory',
    description:
      'Return sanitized aggregate intake/report metadata counts and freshness status (zero PII or secrets).',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: {
      title: 'Remote data inventory',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'remote_contract_summary',
    description: 'Return static Manager Tools contract summary from the sanitized snapshot.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: {
      title: 'Remote contract summary',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'remote_list_snapshots',
    description: 'List sanitized snapshot object keys, sizes, and upload timestamps in R2.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
      },
    },
    annotations: {
      title: 'List sanitized R2 snapshots',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const RESOURCE_FILES: readonly {
  uri: string;
  name: string;
  description: string;
  fileName: string;
}[] = [
  {
    uri: 'securereview://sanitized/overview',
    name: 'Sanitized aggregate overview',
    description: 'Aggregate domain KPIs with zero raw customer rows.',
    fileName: 'overview.json',
  },
  {
    uri: 'securereview://sanitized/freshness',
    name: 'Sanitized freshness authority',
    description: 'sourceCoverage, sourceWindowShortfalls, and scoring.suppressedRules.',
    fileName: 'freshness.json',
  },
  {
    uri: 'securereview://sanitized/data-inventory',
    name: 'Sanitized data inventory',
    description: 'Aggregate snapshot counts and readiness metadata.',
    fileName: 'data_inventory.json',
  },
  {
    uri: 'securereview://sanitized/contract-summary',
    name: 'Sanitized contract summary',
    description: 'Static Manager Tools contract summary.',
    fileName: 'contract_summary.json',
  },
];

const TOOL_FILE_MAP = new Map<string, string>([
  ['remote_overview', 'overview.json'],
  ['remote_freshness', 'freshness.json'],
  ['remote_data_inventory', 'data_inventory.json'],
  ['remote_contract_summary', 'contract_summary.json'],
]);

const RESOURCE_FILE_MAP = new Map<string, string>(
  RESOURCE_FILES.map((resource) => [resource.uri, resource.fileName]),
);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizePrefix(raw: string | undefined): string {
  const trimmed = (raw ?? 'latest/').trim().replace(/^\/+/, '');
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function normalizeAllowedOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseBearerTokens(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length >= 24);
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization')?.trim();
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  return match?.[1] ?? null;
}

/**
 * Presence-only check for Cloudflare Access headers (`CF-Access-Jwt-Assertion`
 * or Service Token pair). Real cryptographic JWT verification is enforced by
 * Cloudflare Access at the edge; Bearer token auth is the Worker-side gate.
 */
function hasCfAccessHeaders(request: Request): boolean {
  const jwt = request.headers.get('cf-access-jwt-assertion')?.trim();
  if (jwt && jwt.length > 0) return true;
  const clientId = request.headers.get('cf-access-client-id')?.trim();
  const clientSecret = request.headers.get('cf-access-client-secret')?.trim();
  return Boolean(clientId && clientSecret);
}

function digestsEqualConstantTime(a: Uint8Array, b: Uint8Array): boolean {
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (left: ArrayBufferView, right: ArrayBufferView) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(a, b);
  }
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length && i < b.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

async function verifyBearerToken(
  provided: string,
  expectedTokens: readonly string[],
): Promise<boolean> {
  if (!provided || expectedTokens.length === 0) return false;
  const encoder = new TextEncoder();
  const providedHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(provided)),
  );
  let matched = false;
  for (const candidate of expectedTokens) {
    const candidateHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    );
    if (digestsEqualConstantTime(providedHash, candidateHash)) {
      matched = true;
    }
  }
  return matched;
}

function securityHeaders(allowedOrigin: string | null, reqOrigin: string | null): Headers {
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  });
  if (allowedOrigin && reqOrigin === allowedOrigin) {
    headers.set('access-control-allow-origin', allowedOrigin);
    headers.set('vary', 'Origin');
    headers.set('access-control-allow-methods', 'POST, DELETE, OPTIONS');
    headers.set(
      'access-control-allow-headers',
      'content-type, authorization, mcp-session-id, mcp-protocol-version, cf-access-client-id, cf-access-client-secret',
    );
  }
  return headers;
}

function jsonReply(
  body: unknown,
  status: number,
  baseHeaders: Headers,
  extra?: Record<string, string>,
): Response {
  const headers = new Headers(baseHeaders);
  headers.set('content-type', 'application/json; charset=utf-8');
  if (extra) {
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function rpcOk(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

function rpcErr(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function toolResult(text: string, isError: boolean, structured?: Record<string, unknown>) {
  return {
    content: [{ type: 'text', text }],
    isError,
    ...(structured ? { structuredContent: structured } : {}),
  };
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const len = Number(contentLength);
    if (Number.isFinite(len) && len > maxBytes) return null;
  }
  const body = request.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (step.done) break;
      const chunk = step.value;
      if (!chunk) continue;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function loadSnapshotJson(
  bucket: SnapshotR2Bucket,
  key: string,
): Promise<{ ok: true; text: string; data: unknown } | { ok: false; error: string }> {
  const obj = await bucket.get(key);
  if (!obj) {
    return { ok: false, error: `Sanitized snapshot object not found in R2: ${key}` };
  }
  const text = await obj.text();
  try {
    return { ok: true, text, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, error: `Snapshot object is invalid JSON: ${key}` };
  }
}

async function handleRpcMessage(
  raw: unknown,
  env: RemoteAuditWorkerEnv,
  prefix: string,
): Promise<{
  response: Record<string, unknown> | null;
  rpcMethod?: string;
  toolName?: string;
  isInit?: boolean;
}> {
  if (!isPlainRecord(raw)) {
    return { response: rpcErr(null, -32600, 'Invalid Request') };
  }
  const hasId = raw.id !== undefined && raw.id !== null;
  const id = raw.id;
  const method = typeof raw.method === 'string' ? raw.method : '';
  if (!method) {
    return { response: hasId ? rpcErr(id, -32600, 'Missing method') : null };
  }
  if (method.startsWith('notifications/') || !hasId) {
    return { response: null, rpcMethod: method };
  }
  const params = isPlainRecord(raw.params) ? raw.params : {};

  switch (method) {
    case 'initialize': {
      const protocolVersion =
        typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
      return {
        rpcMethod: method,
        isInit: true,
        response: rpcOk(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
          },
          serverInfo: WORKER_MCP_SERVER_INFO,
          instructions:
            'Always-on read-only SecureBot remote MCP serving sanitized aggregate snapshots from R2 (zero raw customer records, zero live upstream calls). Check remote_freshness (sourceCoverage) before interpreting metrics.',
        }),
      };
    }
    case 'ping':
      return { rpcMethod: method, response: rpcOk(id, {}) };
    case 'tools/list':
      return { rpcMethod: method, response: rpcOk(id, { tools: WORKER_TOOL_DEFINITIONS }) };
    case 'resources/list':
      return {
        rpcMethod: method,
        response: rpcOk(id, {
          resources: RESOURCE_FILES.map((r) => ({
            uri: r.uri,
            name: r.name,
            description: r.description,
            mimeType: 'application/json',
          })),
        }),
      };
    case 'resources/read': {
      const uri = typeof params.uri === 'string' ? params.uri : '';
      const fileName = RESOURCE_FILE_MAP.get(uri);
      if (!fileName) {
        return { rpcMethod: method, response: rpcErr(id, -32602, `Unknown resource: ${uri}`) };
      }
      const loaded = await loadSnapshotJson(env.SNAPSHOT_BUCKET, `${prefix}${fileName}`);
      if (!loaded.ok) {
        return { rpcMethod: method, response: rpcErr(id, -32002, loaded.error) };
      }
      return {
        rpcMethod: method,
        response: rpcOk(id, {
          contents: [{ uri, mimeType: 'application/json', text: loaded.text }],
        }),
      };
    }
    case 'tools/call': {
      const toolName = typeof params.name === 'string' ? params.name : '';
      if (!toolName) {
        return {
          rpcMethod: method,
          response: rpcErr(id, -32602, 'tools/call requires params.name'),
        };
      }
      const args = isPlainRecord(params.arguments) ? params.arguments : {};
      if (toolName === 'remote_list_snapshots') {
        const rawLimit = typeof args.limit === 'number' ? Math.floor(args.limit) : 25;
        const limit = Math.min(100, Math.max(1, rawLimit));
        const listing = await env.SNAPSHOT_BUCKET.list({ prefix, limit });
        const payload = {
          prefix,
          truncated: listing.truncated,
          objects: listing.objects.map((o) => ({
            key: o.key,
            size: o.size,
            uploaded: o.uploaded.toISOString(),
          })),
        };
        return {
          rpcMethod: method,
          toolName,
          response: rpcOk(id, toolResult(JSON.stringify(payload, null, 2), false, payload)),
        };
      }
      const fileName = TOOL_FILE_MAP.get(toolName);
      if (!fileName) {
        return {
          rpcMethod: method,
          toolName,
          response: rpcErr(id, -32601, `Unknown tool: ${toolName}`),
        };
      }
      const loaded = await loadSnapshotJson(env.SNAPSHOT_BUCKET, `${prefix}${fileName}`);
      if (!loaded.ok) {
        return {
          rpcMethod: method,
          toolName,
          response: rpcOk(id, toolResult(loaded.error, true)),
        };
      }
      const structured = isPlainRecord(loaded.data) ? loaded.data : undefined;
      return {
        rpcMethod: method,
        toolName,
        response: rpcOk(id, toolResult(loaded.text, false, structured)),
      };
    }
    default:
      return { rpcMethod: method, response: rpcErr(id, -32601, `Method not found: ${method}`) };
  }
}

export default {
  async fetch(request: Request, env: RemoteAuditWorkerEnv): Promise<Response> {
    const startedAt = Date.now();
    const url = new URL(request.url);
    const reqOrigin = request.headers.get('origin');
    const allowedOrigin = normalizeAllowedOrigin(env.ALLOWED_ORIGIN);
    const secHeaders = securityHeaders(allowedOrigin, reqOrigin);
    const prefix = normalizePrefix(env.SNAPSHOT_PREFIX);
    const requireCfAccess = !/^(?:0|false|no|off)$/i.test((env.REQUIRE_CF_ACCESS ?? 'true').trim());

    const logRequest = (status: number, rpcMethod?: string, toolName?: string): void => {
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          method: request.method,
          path: url.pathname,
          status,
          ...(rpcMethod ? { rpcMethod } : {}),
          ...(toolName ? { toolName } : {}),
          durationMs: Math.max(0, Date.now() - startedAt),
        }),
      );
    };

    try {
      if (request.method === 'OPTIONS') {
        if (reqOrigin && (!allowedOrigin || reqOrigin !== allowedOrigin)) {
          logRequest(403);
          return jsonReply({ error: 'Origin not allowed' }, 403, secHeaders);
        }
        logRequest(204);
        return new Response(null, { status: 204, headers: secHeaders });
      }

      if (url.pathname === '/health' && request.method === 'GET') {
        logRequest(200);
        return jsonReply(
          {
            ok: true,
            service: WORKER_MCP_SERVER_INFO.name,
            version: WORKER_MCP_SERVER_INFO.version,
            transport: 'streamable-http',
            mode: 'sanitized-r2-read-only',
            requireCfAccess,
            toolCount: WORKER_TOOL_DEFINITIONS.length,
          },
          200,
          secHeaders,
        );
      }

      if (url.pathname !== '/mcp') {
        logRequest(404);
        return jsonReply({ error: 'Not Found' }, 404, secHeaders);
      }

      if (reqOrigin && (!allowedOrigin || reqOrigin !== allowedOrigin)) {
        logRequest(403);
        return jsonReply({ error: 'Origin not allowed' }, 403, secHeaders);
      }

      if (requireCfAccess && !hasCfAccessHeaders(request)) {
        logRequest(401);
        return jsonReply({ error: 'Cloudflare Access credentials required' }, 401, secHeaders);
      }

      const expectedTokens = parseBearerTokens(env.REMOTE_MCP_BEARER_TOKEN);
      if (expectedTokens.length === 0) {
        console.error(JSON.stringify({ event: 'missing-bearer-secret' }));
        return jsonReply({ error: 'Server auth not configured' }, 503, secHeaders);
      }
      const token = extractBearerToken(request);
      if (!token || !(await verifyBearerToken(token, expectedTokens))) {
        logRequest(401);
        return jsonReply({ error: 'Unauthorized' }, 401, secHeaders, {
          'www-authenticate': 'Bearer realm="securereview-remote-mcp"',
        });
      }

      if (request.method === 'GET') {
        logRequest(405);
        return jsonReply({ error: 'Method Not Allowed: use POST /mcp' }, 405, secHeaders, {
          allow: 'POST, DELETE, OPTIONS',
        });
      }
      if (request.method === 'DELETE') {
        logRequest(204);
        return new Response(null, { status: 204, headers: secHeaders });
      }
      if (request.method !== 'POST') {
        logRequest(405);
        return jsonReply({ error: 'Method Not Allowed' }, 405, secHeaders, {
          allow: 'POST, DELETE, OPTIONS',
        });
      }

      const contentType = request.headers.get('content-type') ?? '';
      if (!/application\/json/i.test(contentType)) {
        logRequest(415);
        return jsonReply({ error: 'Unsupported Media Type' }, 415, secHeaders);
      }

      const rawBody = await readBoundedBody(request, WORKER_MCP_MAX_BODY_BYTES);
      if (rawBody === null) {
        logRequest(413);
        return jsonReply({ error: 'Payload Too Large' }, 413, secHeaders);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody) as unknown;
      } catch {
        logRequest(400);
        return jsonReply(rpcErr(null, -32700, 'Parse error'), 400, secHeaders);
      }

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          logRequest(400);
          return jsonReply(rpcErr(null, -32600, 'Empty batch'), 400, secHeaders);
        }
        if (parsed.length > WORKER_MCP_MAX_BATCH_SIZE) {
          logRequest(413, 'batch-too-large');
          return jsonReply(
            rpcErr(null, -32600, `Batch too large (max ${WORKER_MCP_MAX_BATCH_SIZE} items)`),
            413,
            secHeaders,
          );
        }
        const responses: Record<string, unknown>[] = [];
        let sessionId: string | undefined;
        for (const item of parsed) {
          const outcome = await handleRpcMessage(item, env, prefix);
          if (outcome.isInit && !sessionId) sessionId = crypto.randomUUID();
          if (outcome.response) responses.push(outcome.response);
        }
        if (responses.length === 0) {
          logRequest(202, 'batch-notification');
          return new Response(null, { status: 202, headers: secHeaders });
        }
        logRequest(200, 'batch');
        return jsonReply(
          responses,
          200,
          secHeaders,
          sessionId ? { 'mcp-session-id': sessionId } : undefined,
        );
      }

      const outcome = await handleRpcMessage(parsed, env, prefix);
      if (!outcome.response) {
        logRequest(202, outcome.rpcMethod, outcome.toolName);
        return new Response(null, { status: 202, headers: secHeaders });
      }
      logRequest(200, outcome.rpcMethod, outcome.toolName);
      return jsonReply(
        outcome.response,
        200,
        secHeaders,
        outcome.isInit ? { 'mcp-session-id': crypto.randomUUID() } : undefined,
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'worker-unhandled-error',
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      return jsonReply({ error: 'Internal Server Error' }, 500, secHeaders);
    }
  },
};
