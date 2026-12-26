import { isFantasy402Host, isFantasy402LivePaused } from '../audit/fantasy402.ts';
import { isPlainRecord as isRecord } from '../core/coerce.ts';
import { buildRemoteTlsFetchOptions, type RemoteTlsOptions } from '../core/remote-url.ts';
import { isLiveNetworkAllowed } from '../tools/live-network-policy.ts';
import { findMcpServer, requireMcpServer, resolveMcpServers } from './registry.ts';
import {
  type McpCallResult,
  type McpEnv,
  McpError,
  type McpErrorCode,
  type McpInitializeResult,
  type McpServerConnection,
  type McpServerInfo,
  type McpToolDefinition,
} from './types.ts';

export { McpError };
export type { McpErrorCode };

export interface McpClientOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  env?: McpEnv;
  /** Optional caller abort signal combined with the per-request timeout. */
  signal?: AbortSignal;
  /** Retry count for transient HTTP 502/503/504 responses (default 1; never retries 429). */
  retries?: number;
  /** Base backoff in ms between transient retries (default 150ms). */
  retryDelayMs?: number;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
}

interface JsonRpcRequestMessage {
  jsonrpc: '2.0';
  id?: number;
  method: string;
  params?: unknown;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const PROTOCOL_VERSION = '2025-03-26';

export function parseSseJsonRpc(body: string, id: number): JsonRpcResponse | null {
  const matches: JsonRpcResponse[] = [];
  let dataLines: string[] = [];
  const flush = (): void => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const entries = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of entries) {
      if (isRecord(entry) && entry.id === id) matches.push(entry);
    }
  };
  for (const line of body.split(/\r?\n/)) {
    if (line === '') flush();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  flush();
  return matches[0] ?? null;
}

export interface McpClient {
  initialize(): Promise<McpInitializeResult>;
  listTools(): Promise<McpToolDefinition[]>;
  callTool(name: string, args?: Record<string, unknown>): Promise<McpCallResult>;
  close(): void;
  [Symbol.dispose](): void;
}

abstract class BaseMcpClient implements McpClient {
  protected nextId = 1;
  protected initialized = false;
  protected initResult: McpInitializeResult | null = null;

  protected abstract request(
    method: string,
    params: unknown,
    notification?: boolean,
  ): Promise<unknown>;

  abstract close(): void;

  [Symbol.dispose](): void {
    this.close();
  }

  async initialize(): Promise<McpInitializeResult> {
    if (this.initialized && this.initResult) return this.initResult;
    const raw = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'audit-bot-mcp', version: '0.1.0' },
    });
    if (!isRecord(raw) || typeof raw.protocolVersion !== 'string') {
      throw new McpError('Invalid MCP initialize result', 'rpc_error');
    }
    const result: McpInitializeResult = {
      protocolVersion: raw.protocolVersion,
      capabilities: isRecord(raw.capabilities) ? raw.capabilities : {},
    };
    if (isRecord(raw.serverInfo)) {
      const info: McpServerInfo = {};
      if (typeof raw.serverInfo.name === 'string') info.name = raw.serverInfo.name;
      if (typeof raw.serverInfo.version === 'string') info.version = raw.serverInfo.version;
      result.serverInfo = info;
    }
    this.protocolVersion = result.protocolVersion;
    this.initResult = result;
    this.initialized = true;
    await this.request('notifications/initialized', undefined, true);
    return result;
  }

  protected protocolVersion = '';

  async listTools(): Promise<McpToolDefinition[]> {
    await this.initialize();
    const raw = await this.request('tools/list', {});
    if (!isRecord(raw) || !Array.isArray(raw.tools)) {
      throw new McpError('Invalid MCP tools/list result', 'rpc_error');
    }
    const tools: McpToolDefinition[] = [];
    for (const item of raw.tools) {
      if (!isRecord(item) || typeof item.name !== 'string') continue;
      const tool: McpToolDefinition = { name: item.name };
      if (typeof item.description === 'string') tool.description = item.description;
      if (item.inputSchema !== undefined) tool.inputSchema = item.inputSchema;
      tools.push(tool);
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpCallResult> {
    await this.initialize();
    const raw = await this.request('tools/call', { name, arguments: args });
    if (!isRecord(raw)) {
      throw new McpError('Invalid MCP tools/call result', 'rpc_error');
    }
    return raw;
  }
}

const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);
const NATIVE_MCP_FETCH = globalThis.fetch;

class HttpMcpClient extends BaseMcpClient {
  private readonly server: McpServerConnection;
  private readonly tlsOptions: RemoteTlsOptions;
  private readonly customFetch: typeof fetch | null;
  private readonly httpSession: Bun.FetchSession | null;
  private readonly timeoutMs: number;
  private readonly signal: AbortSignal | undefined;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly env: McpEnv;
  private sessionId = '';

  constructor(server: McpServerConnection, options: McpClientOptions = {}) {
    super();
    this.server = server;
    this.tlsOptions = buildRemoteTlsFetchOptions(server.url ?? '');
    this.customFetch = options.fetch ?? null;
    this.env = options.env ?? process.env;
    this.httpSession =
      !options.fetch && typeof Bun !== 'undefined' && typeof Bun.FetchSession === 'function'
        ? this.tlsOptions.tls
          ? new Bun.FetchSession({ tls: { serverName: this.tlsOptions.tls.serverName } })
          : new Bun.FetchSession()
        : null;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.signal = options.signal;
    this.maxRetries = Math.max(0, Math.min(3, options.retries ?? 1));
    this.retryDelayMs = Math.max(0, Math.min(5000, options.retryDelayMs ?? 150));
  }

  private doFetch(url: string, init: RequestInit): Promise<Response> {
    if (!isLiveNetworkAllowed(this.env)) {
      return Promise.reject(
        new McpError(
          '[PAUSED] Outbound MCP HTTP requests are disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
          'transport_error',
        ),
      );
    }
    if (isFantasy402Host(url, this.env) && isFantasy402LivePaused(this.env)) {
      return Promise.reject(
        new McpError(
          `[PAUSED] Outbound request to ${url} is paused. Set FANTASY402_ALLOW_LIVE=1 to re-enable.`,
          'transport_error',
        ),
      );
    }
    const nextInit: RequestInit & { tls?: { serverName: string } } = {
      ...init,
      ...(this.tlsOptions.tls ? { tls: { serverName: this.tlsOptions.tls.serverName } } : {}),
    };
    if (this.customFetch) return this.customFetch(url, nextInit);
    if (globalThis.fetch !== NATIVE_MCP_FETCH) return globalThis.fetch(url, nextInit);
    if (this.httpSession) return this.httpSession.fetch(url, nextInit);
    return fetch(url, nextInit);
  }

  private async sendOnce(method: string, message: JsonRpcRequestMessage): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...this.server.headers,
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    if (this.protocolVersion) headers['mcp-protocol-version'] = this.protocolVersion;

    let attempt = 0;
    while (true) {
      let res: Response;
      try {
        const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
        const requestSignal = this.signal
          ? AbortSignal.any([this.signal, timeoutSignal])
          : timeoutSignal;
        res = await this.doFetch(this.server.url ?? '', {
          method: 'POST',
          headers,
          body: JSON.stringify(message),
          signal: requestSignal,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new McpError('MCP ' + method + ' request failed: ' + detail, 'transport_error');
      }
      if (res.status === 429) {
        const retryAfter = res.headers.get('retry-after')?.trim();
        await res.text().catch(() => '');
        throw new McpError(
          'MCP ' +
            method +
            ' rate limited (HTTP 429)' +
            (retryAfter ? ' (Retry-After: ' + retryAfter + ')' : '') +
            '; not retrying.',
          'http_error',
          429,
        );
      }
      if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < this.maxRetries) {
        await res.text().catch(() => '');
        attempt += 1;
        if (this.retryDelayMs > 0) {
          await Bun.sleep(this.retryDelayMs * attempt);
        }
        continue;
      }
      return res;
    }
  }

  protected async request(
    method: string,
    params: unknown,
    notification = false,
    allowSessionReset = true,
  ): Promise<unknown> {
    const id = notification ? undefined : this.nextId++;
    const message: JsonRpcRequestMessage = { jsonrpc: '2.0', method };
    if (id !== undefined) message.id = id;
    if (params !== undefined) message.params = params;
    const res = await this.sendOnce(method, message);
    const session = res.headers.get('mcp-session-id');
    if (session) this.sessionId = session;
    if (
      !res.ok &&
      (res.status === 404 || res.status === 410) &&
      this.sessionId &&
      allowSessionReset &&
      method !== 'initialize' &&
      !notification
    ) {
      // Streamable HTTP MCP servers return 404/410 when a session expires; re-initialize once.
      await res.text().catch(() => '');
      this.sessionId = '';
      this.initialized = false;
      this.initResult = null;
      await this.initialize();
      return await this.request(method, params, notification, false);
    }
    if (!res.ok) {
      const errText = await res.text();
      const wwwAuth = (res.headers.get('www-authenticate') ?? '').toLowerCase();
      const isCfAccess =
        wwwAuth.startsWith('cloudflare-access') || errText.includes('cloudflareaccess.com');
      const code: McpErrorCode =
        res.status === 401 || res.status === 403 ? 'unauthorized' : 'http_error';
      const hint = isCfAccess
        ? ' (blocked by Cloudflare Access — set CF-Access-Client-Id/Secret service token headers)'
        : wwwAuth.startsWith('bearer')
          ? ' (OAuth/Bearer required — set a valid token)'
          : '';
      throw new McpError('MCP ' + method + ' failed: HTTP ' + res.status + hint, code, res.status);
    }
    if (notification) {
      await res.text();
      return null;
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    let payload: JsonRpcResponse;
    if (contentType.includes('text/event-stream')) {
      const text = await res.text();
      const parsed = parseSseJsonRpc(text, id as number);
      if (!parsed) {
        throw new McpError('MCP ' + method + ' returned no matching event', 'rpc_error');
      }
      payload = parsed;
    } else {
      const text = await res.text();
      const looksLikeLoginPage =
        contentType.includes('text/html') ||
        /Sign in.*Cloudflare Access|cloudflareaccess\.com\/cdn-cgi\/access/i.test(
          text.slice(0, 15_000),
        );
      if (looksLikeLoginPage) {
        throw new McpError(
          'MCP ' +
            method +
            ' returned an HTML login page (Cloudflare Access / SSO) instead of JSON-RPC. Configure CF-Access-Client-Id and CF-Access-Client-Secret headers or a valid Bearer token.',
          'unauthorized',
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new McpError('MCP ' + method + ' returned invalid JSON', 'rpc_error');
      }
      if (!isRecord(parsed)) {
        throw new McpError('MCP ' + method + ' returned invalid JSON-RPC payload', 'rpc_error');
      }
      payload = parsed;
    }
    if (payload.error) {
      const detail = payload.error.message ?? 'Unknown MCP error';
      throw new McpError('MCP ' + method + ' error: ' + detail, 'rpc_error');
    }
    return payload.result;
  }

  close(): void {
    this.sessionId = '';
    this.httpSession?.close();
  }
}

interface LineReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
}

class StdioMcpClient extends BaseMcpClient {
  private readonly server: McpServerConnection;
  private readonly timeoutMs: number;
  private reader: LineReader | null = null;
  private writeLine: ((line: string) => Promise<void>) | null = null;
  private killProc: (() => void) | null = null;
  private readonly decoder = new TextDecoder();
  private buffer = '';

  constructor(server: McpServerConnection, options: McpClientOptions = {}) {
    super();
    this.server = server;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private ensureStarted(): LineReader {
    if (this.reader) return this.reader;
    const command = this.server.command ?? '';
    if (!command) {
      throw new McpError('Missing MCP stdio command', 'not_ready');
    }
    const args = this.server.args ?? [];
    const childEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') childEnv[key] = value;
    }
    Object.assign(childEnv, this.server.env ?? {});
    const resolved = Bun.which(command, { PATH: childEnv.PATH ?? process.env.PATH ?? '' });
    if (!resolved) {
      throw new McpError('MCP stdio command not found: ' + command, 'not_ready');
    }
    const proc = Bun.spawn([command, ...args], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      env: childEnv,
      windowsHide: true,
    });
    const stdin = proc.stdin;
    this.writeLine = async (line: string): Promise<void> => {
      await stdin.write(line);
      await stdin.flush();
    };
    const stdout = proc.stdout as unknown as { getReader(): LineReader };
    const reader = stdout.getReader();
    this.reader = reader;
    this.killProc = () => {
      proc.kill();
    };
    return reader;
  }

  private async readLine(reader: LineReader): Promise<string | null> {
    for (;;) {
      const idx = this.buffer.indexOf('\n');
      if (idx >= 0) {
        const line = this.buffer.slice(0, idx).replace(/\r$/, '');
        this.buffer = this.buffer.slice(idx + 1);
        return line;
      }
      const chunk = await reader.read();
      if (chunk.done) {
        const rest = this.buffer.replace(/\r$/, '');
        this.buffer = '';
        return rest || null;
      }
      this.buffer += this.decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });
    }
  }

  private async readResponse(method: string, id: number, reader: LineReader): Promise<unknown> {
    for (;;) {
      const line = await this.readLine(reader);
      if (line === null) {
        throw new McpError('MCP process closed stdout during ' + method, 'transport_error');
      }
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(parsed) || parsed.id !== id) continue;
      if (isRecord(parsed.error)) {
        const detail =
          typeof parsed.error.message === 'string' ? parsed.error.message : 'Unknown MCP error';
        throw new McpError('MCP ' + method + ' error: ' + detail, 'rpc_error');
      }
      return parsed.result;
    }
  }

  protected async request(method: string, params: unknown, notification = false): Promise<unknown> {
    const reader = this.ensureStarted();
    const id = notification ? undefined : this.nextId++;
    const message: JsonRpcRequestMessage = { jsonrpc: '2.0', method };
    if (id !== undefined) message.id = id;
    if (params !== undefined) message.params = params;
    await this.writeLine!(JSON.stringify(message) + '\n');
    if (notification) return null;
    const requestId = id as number;
    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new McpError('MCP ' + method + ' timed out after ' + this.timeoutMs + 'ms', 'timeout'),
        );
      }, this.timeoutMs);
      this.readResponse(method, requestId, reader).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new McpError(String(error), 'transport_error'));
        },
      );
    });
  }

  close(): void {
    if (this.killProc) {
      this.killProc();
      this.killProc = null;
    }
    this.reader = null;
    this.writeLine = null;
    this.buffer = '';
  }
}

export function createMcpClient(
  server: McpServerConnection,
  options: McpClientOptions = {},
): McpClient {
  if (server.transport === 'stdio') return new StdioMcpClient(server, options);
  return new HttpMcpClient(server, options);
}

export type McpProbeStatus = 'ready' | 'needs_token' | 'misconfigured' | 'unreachable';

export interface McpProbeResult {
  id: string;
  ok: boolean;
  status: McpProbeStatus;
  serverInfo?: McpServerInfo;
  protocolVersion?: string;
  toolCount?: number;
  toolNames?: string[];
  latencyMs: number;
  error?: string;
}

export async function probeMcpServer(
  server: McpServerConnection,
  options: McpClientOptions = {},
): Promise<McpProbeResult> {
  const started = Date.now();
  if (server.status !== 'ready') {
    const result: McpProbeResult = {
      id: server.id,
      ok: false,
      status: server.status,
      latencyMs: Date.now() - started,
    };
    if (server.statusDetail) result.error = server.statusDetail;
    return result;
  }
  const client = createMcpClient(server, options);
  try {
    const init = await client.initialize();
    const tools = await client.listTools();
    const result: McpProbeResult = {
      id: server.id,
      ok: true,
      status: 'ready',
      protocolVersion: init.protocolVersion,
      toolCount: tools.length,
      toolNames: tools.map((t) => t.name),
      latencyMs: Date.now() - started,
    };
    if (init.serverInfo) result.serverInfo = init.serverInfo;
    return result;
  } catch (error) {
    const code = error instanceof McpError ? error.code : 'transport_error';
    const status: McpProbeStatus =
      code === 'unauthorized'
        ? 'needs_token'
        : code === 'not_ready'
          ? 'misconfigured'
          : 'unreachable';
    return {
      id: server.id,
      ok: false,
      status,
      error: error instanceof Error ? error.message : String(error),
      latencyMs: Date.now() - started,
    };
  } finally {
    client.close();
  }
}

export interface McpToolListResult {
  server: string;
  serverInfo?: McpServerInfo;
  tools: McpToolDefinition[];
}

function assertReady(server: McpServerConnection): void {
  if (server.status !== 'ready') {
    const detail = server.statusDetail ? ': ' + server.statusDetail : '';
    throw new McpError(server.id + ' is ' + server.status + detail, 'not_ready');
  }
}

export async function listMcpTools(
  server: McpServerConnection,
  options: McpClientOptions = {},
): Promise<McpToolListResult> {
  assertReady(server);
  const client = createMcpClient(server, options);
  try {
    const init = await client.initialize();
    const tools = await client.listTools();
    const result: McpToolListResult = { server: server.id, tools };
    if (init.serverInfo) result.serverInfo = init.serverInfo;
    return result;
  } finally {
    client.close();
  }
}

export async function callMcpTool(
  server: McpServerConnection,
  toolName: string,
  args: Record<string, unknown> = {},
  options: McpClientOptions = {},
): Promise<McpCallResult> {
  assertReady(server);
  const client = createMcpClient(server, options);
  try {
    return await client.callTool(toolName, args);
  } finally {
    client.close();
  }
}

export function extractMcpText(result: McpCallResult): string {
  const parts: string[] = [];
  for (const item of result.content ?? []) {
    if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
    else if (item.type) parts.push('[' + item.type + ']');
  }
  if (parts.length > 0) return parts.join('\n');
  if (result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return '';
}

const REPO_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isValidRepoName(value: string): boolean {
  return REPO_NAME_RE.test(value.trim());
}

function readDeepWikiResult(result: McpCallResult, tool: string): string {
  const text = extractMcpText(result);
  if (result.isError) {
    throw new McpError('DeepWiki ' + tool + ' failed: ' + (text || 'unknown error'), 'rpc_error');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (isRecord(parsed) && typeof parsed.result === 'string') return parsed.result;
  return text;
}

export interface DeepWikiLogEntry {
  ts: number; // WallClock (ms since epoch)
  event: 'deepwiki.call';
  tool: DeepWikiTool;
  repo: string;
  ok: boolean;
  durationMs: number; // MonotonicClock (Bun.nanoseconds delta)
  errorCode?: string;
}

export interface DeepWikiLogOptions {
  successSampleRate?: number; // default: 1.0 (0.0–1.0)
  errorSampleRate?: number; // default: 1.0 (0.0–1.0)
  sink?: (entry: DeepWikiLogEntry) => void;
}

export interface McpToolOptions {
  env?: McpEnv;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  log?: DeepWikiLogOptions;
}

export type DeepWikiToolArgs = {
  ask_wiki_question: { repoName: string; question: string };
  read_wiki_structure: { repoName: string };
  read_wiki_contents: { repoName: string };
};

export type DeepWikiTool = keyof DeepWikiToolArgs;

const defaultLogSink = (entry: DeepWikiLogEntry): void => {
  const line = `${JSON.stringify(entry)}\n`;
  if (entry.ok) {
    process.stdout.write(line);
  } else {
    process.stderr.write(line);
  }
};

function shouldSample(rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return Math.random() < rate;
}

function emitDeepWikiLog(entry: DeepWikiLogEntry, log?: DeepWikiLogOptions): void {
  const rate = entry.ok ? (log?.successSampleRate ?? 1) : (log?.errorSampleRate ?? 1);
  if (!shouldSample(rate)) return;
  (log?.sink ?? defaultLogSink)(entry);
}

function getDeepWikiServer(env?: McpEnv): McpServerConnection {
  return requireMcpServer('deepwiki', env);
}

async function callDeepWiki<T extends DeepWikiTool>(
  tool: T,
  args: DeepWikiToolArgs[T],
  options: McpToolOptions = {},
): Promise<string> {
  const startNs = Bun.nanoseconds();
  let ok = false;
  let errorCode: string | undefined;

  try {
    const server = getDeepWikiServer(options.env);
    const result = await callMcpTool(server, tool, args, options);
    const output = readDeepWikiResult(result, tool);
    ok = true;
    return output;
  } catch (err) {
    errorCode = err instanceof McpError ? err.code : 'unknown_error';
    throw err;
  } finally {
    const durationMs = Number(((Bun.nanoseconds() - startNs) / 1e6).toFixed(3));
    emitDeepWikiLog(
      {
        ts: Date.now(),
        event: 'deepwiki.call',
        tool,
        repo: args.repoName,
        ok,
        durationMs,
        ...(errorCode ? { errorCode } : {}),
      },
      options.log,
    );
  }
}

function assertRepoName(repo: string): string {
  const trimmed = repo.trim();
  if (!isValidRepoName(trimmed)) {
    throw new McpError('Invalid repository name "' + repo + '" (expected owner/repo)', 'rpc_error');
  }
  return trimmed;
}

export async function askDeepWiki(
  repo: string,
  question: string,
  options: McpToolOptions = {},
): Promise<string> {
  const repoName = assertRepoName(repo);
  const trimmedQuestion = question.trim();
  if (!trimmedQuestion) {
    throw new McpError('Provide a DeepWiki question', 'rpc_error');
  }
  return await callDeepWiki('ask_wiki_question', { repoName, question: trimmedQuestion }, options);
}

export async function readDeepWikiStructure(
  repo: string,
  options: McpToolOptions = {},
): Promise<string> {
  const repoName = assertRepoName(repo);
  return await callDeepWiki('read_wiki_structure', { repoName }, options);
}

export async function readDeepWikiContents(
  repo: string,
  options: McpToolOptions = {},
): Promise<string> {
  const repoName = assertRepoName(repo);
  return await callDeepWiki('read_wiki_contents', { repoName }, options);
}

function decodeXmlText(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

export interface CloudflareDocChunk {
  url: string;
  title: string;
  text: string;
}

export function parseCloudflareDocsXml(xml: string): CloudflareDocChunk[] {
  const out: CloudflareDocChunk[] = [];
  const re =
    /<result>\s*<url>([\s\S]*?)<\/url>\s*<title>([\s\S]*?)<\/title>\s*<text>([\s\S]*?)<\/text>\s*<\/result>/g;
  for (const m of xml.matchAll(re)) {
    out.push({
      url: decodeXmlText(m[1] ?? '').trim(),
      title: decodeXmlText(m[2] ?? '').trim(),
      text: decodeXmlText(m[3] ?? '').trim(),
    });
  }
  return out;
}

export async function searchCloudflareDocs(
  query: string,
  options: McpToolOptions = {},
): Promise<CloudflareDocChunk[]> {
  const trimmed = query.trim();
  if (!trimmed) throw new McpError('Provide a search query', 'rpc_error');
  const server = requireMcpServer('cloudflare-docs', options.env);
  const result = await callMcpTool(
    server,
    'search_cloudflare_documentation',
    { query: trimmed },
    options,
  );
  const text = extractMcpText(result);
  if (result.isError) {
    throw new McpError('Cloudflare Docs search failed: ' + text, 'rpc_error');
  }
  const chunks = parseCloudflareDocsXml(text);
  if (chunks.length > 0) return chunks;
  // Fallback for JSON array payloads if schema changes.
  try {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .filter(isRecord)
        .slice(0, 6)
        .map((item) => ({
          url: typeof item.url === 'string' ? item.url : '',
          title: typeof item.title === 'string' ? item.title : '',
          text: typeof item.text === 'string' ? item.text : text,
        }));
    }
  } catch {
    // Plain text response — wrap as single chunk.
  }
  return [{ url: '', title: 'Cloudflare Docs', text }];
}

export async function callBookdeskOpsTool(
  tool: string,
  args: Record<string, unknown> = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  const server = requireMcpServer('bookdeskops', options.env);
  const result = await callMcpTool(server, tool, args, options);
  const text = extractMcpText(result);
  if (result.isError) {
    throw new McpError('bookdeskops ' + tool + ' failed: ' + text.slice(0, 600), 'rpc_error');
  }
  if (result.structuredContent !== undefined && !text) return result.structuredContent;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Alias matching "sportsdeskmcp" naming for BookDeskOps R2 Ops MCP. */
export const callSportsDeskTool = callBookdeskOpsTool;

export function getBookdeskOpsFreshness(
  slaMinutes?: number,
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool(
    'ops_freshness_summary',
    slaMinutes !== undefined ? { slaMinutes } : {},
    options,
  );
}

export function getBookdeskOpsGsLiveTally(
  includeCells = true,
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('gslive_tally_summary', { includeCells }, options);
}

export function getBookdeskOpsPendingSummary(
  args: { sport?: string; rotation?: string; period?: string; limit?: number } = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('f402_pending_summary', args, options);
}

export function queryBookdeskOpsWagers(
  args: {
    customerId?: string;
    rotNum?: string;
    state?: string;
    from?: string;
    to?: string;
    limit?: number;
  } = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('wager_query', args, options);
}

export function searchBookdeskOpsWagers(
  args: { customerId?: string; rotNum?: string; limit?: number } = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('wager_search', args, options);
}

export function describeBookdeskOpsWagers(options: McpToolOptions = {}): Promise<unknown> {
  return callBookdeskOpsTool('wager_describe', {}, options);
}

export function searchBookdeskOpsCustomerPatterns(
  args: {
    customerId?: string;
    query?: string;
    style?: string;
    ringClusterId?: string;
    limit?: number;
  } = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('customer_pattern_search', args, options);
}

export function lookupBookdeskOpsAgents(
  args: { agentId?: string; query?: string; limit?: number } = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('agent_lookup', args, options);
}

export function listBookdeskOpsR2Reports(
  args: { prefix?: string; limit?: number } = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('r2_list_reports', args, options);
}

export function headBookdeskOpsR2Object(
  key: string,
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool('r2_head_object', { key }, options);
}

export function getBookdeskOpsR2JsonReport(
  key: string,
  maxBytes?: number,
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskOpsTool(
    'r2_get_json_report',
    maxBytes !== undefined ? { key, maxBytes } : { key },
    options,
  );
}

function parseJsonOrText(result: McpCallResult): unknown {
  const text = extractMcpText(result);
  if (!text && result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export async function callCloudflareMcpTool(
  tool: string,
  args: Record<string, unknown> = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  const server = requireMcpServer('cloudflare', options.env);
  const result = await callMcpTool(server, tool, args, options);
  if (result.isError) {
    throw new McpError(
      'cloudflare ' + tool + ' failed: ' + extractMcpText(result).slice(0, 600),
      'rpc_error',
    );
  }
  return parseJsonOrText(result);
}

export function searchCloudflareApi(code: string, options: McpToolOptions = {}): Promise<unknown> {
  const trimmed = code.trim();
  if (!trimmed) throw new McpError('Provide a Code Mode search snippet', 'rpc_error');
  return callCloudflareMcpTool('search', { code: trimmed }, options);
}

export function executeCloudflareApi(
  code: string,
  options: McpToolOptions & { accountId?: string } = {},
): Promise<unknown> {
  const trimmed = code.trim();
  if (!trimmed) throw new McpError('Provide a Code Mode execute snippet', 'rpc_error');
  const accountId =
    options.accountId?.trim() || (options.env ?? process.env).CLOUDFLARE_ACCOUNT_ID?.trim();
  return callCloudflareMcpTool(
    'execute',
    accountId ? { code: trimmed, account_id: accountId } : { code: trimmed },
    options,
  );
}

export async function callBookdeskPortalTool(
  tool: string,
  args: Record<string, unknown> = {},
  options: McpToolOptions = {},
): Promise<unknown> {
  const server = requireMcpServer('bookdeskops-portal', options.env);
  const result = await callMcpTool(server, tool, args, options);
  if (result.isError) {
    throw new McpError(
      'bookdeskops-portal ' + tool + ' failed: ' + extractMcpText(result).slice(0, 600),
      'rpc_error',
    );
  }
  return parseJsonOrText(result);
}

export interface PortalUpstreamServer {
  id: string;
  name: string;
  enabled: boolean;
  rawLine: string;
}

export function parsePortalServersText(text: string): PortalUpstreamServer[] {
  const servers: PortalUpstreamServer[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Available MCP Servers') || line.startsWith('Use portal_toggle')) {
      continue;
    }
    const bullet = line.replace(/^[-*•]\s*/, '');
    const m = /^([A-Za-z0-9_.-]+)(?:\s*\(([^)]+)\))?(?:\s*[-–:]\s*(.+))?$/.exec(bullet);
    if (!m) continue;
    const enabled = /\b(enabled|active|connected|on|true)\b/i.test(bullet);
    servers.push({
      id: m[1]!,
      name: (m[2] ?? m[1]!).trim(),
      enabled,
      rawLine: bullet,
    });
  }
  return servers;
}

export async function listPortalServers(options: McpToolOptions = {}): Promise<{
  servers: PortalUpstreamServer[];
  raw: unknown;
}> {
  const raw = await callBookdeskPortalTool('portal_list_servers', {}, options);
  if (Array.isArray(raw)) {
    const servers = raw.filter(isRecord).map((r) => ({
      id: typeof r.id === 'string' ? r.id : typeof r.name === 'string' ? r.name : '',
      name: typeof r.name === 'string' ? r.name : typeof r.id === 'string' ? r.id : '',
      enabled: Boolean(r.enabled ?? r.connected),
      rawLine: JSON.stringify(r),
    }));
    return { servers, raw };
  }
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  return { servers: parsePortalServersText(text), raw };
}

export function togglePortalServer(
  serverId: string,
  action: 'toggle' | 'untoggle' = 'toggle',
  options: McpToolOptions = {},
): Promise<unknown> {
  const trimmed = serverId.trim();
  if (!trimmed) throw new McpError('Provide an upstream portal server id', 'rpc_error');
  return callBookdeskPortalTool(
    'portal_toggle_single_server',
    { server_id: trimmed, action },
    options,
  );
}

const DEFAULT_PORTAL_TOOL_SEARCH =
  'async () => { const t = await codemode.tools(); return t.map(x => ({ name: x.name, rawName: x.rawName, description: x.description || "" })); }';

export function searchPortalTools(
  code = DEFAULT_PORTAL_TOOL_SEARCH,
  options: McpToolOptions = {},
): Promise<unknown> {
  return callBookdeskPortalTool('portal_codemode_search', { code }, options);
}

export function executePortalCode(code: string, options: McpToolOptions = {}): Promise<unknown> {
  const trimmed = code.trim();
  if (!trimmed) throw new McpError('Provide a Portal Code Mode script', 'rpc_error');
  const wrapped = trimmed.startsWith('/* @codemode unwrap-mcp-results */')
    ? trimmed
    : '/* @codemode unwrap-mcp-results */ ' + trimmed;
  return callBookdeskPortalTool('portal_codemode_execute', { code: wrapped }, options);
}

export async function probeMcpServers(
  serverIds?: readonly string[],
  options: McpClientOptions = {},
): Promise<McpProbeResult[]> {
  const servers =
    serverIds && serverIds.length > 0
      ? serverIds
          .map((id) => findMcpServer(id, options.env))
          .filter((s): s is McpServerConnection => s !== undefined)
      : resolveMcpServers(options.env);
  return await Promise.all(servers.map((server) => probeMcpServer(server, options)));
}
