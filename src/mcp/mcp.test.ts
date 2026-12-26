import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { helpText as auditCliHelpText, runCli as runAuditCli } from '../../audit-cli.ts';
import { mcpHelpText, runMcpCli } from './cli.ts';
import {
  askDeepWiki,
  callMcpTool,
  createMcpClient,
  type DeepWikiLogEntry,
  extractMcpText,
  isValidRepoName,
  listMcpTools,
  McpError,
  parseSseJsonRpc,
  probeMcpServer,
  readDeepWikiContents,
  readDeepWikiStructure,
} from './client.ts';
import {
  BUILTIN_MCP_DEFINITIONS,
  endpointOf,
  findMcpServer,
  mcpCatalog,
  mcpStatusView,
  parseCustomMcpServers,
  requireMcpServer,
  resolveMcpServers,
} from './registry.ts';
import type { McpServerConnection } from './types.ts';

const LIVE_ENV = { AUDIT_TOOLS_LIVE_NETWORK: '1', FANTASY402_ALLOW_LIVE: '1' };

type JsonRpcRequest = {
  jsonrpc: string;
  id?: number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown>; [key: string]: unknown };
};

interface FakeRpcOptions {
  serverInfo?: Record<string, unknown> | null;
  capabilities?: Record<string, unknown>;
  protocolVersion?: string;
  sessionId?: string;
  tools?: unknown;
  toolResult?: (name: string, args: Record<string, unknown>) => unknown;
  rawOverride?: (req: JsonRpcRequest) => Response | undefined;
  requests?: JsonRpcRequest[];
  headersLog?: Headers[];
}

function jsonResponse(
  id: number | undefined,
  payload: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', ...(id !== undefined ? { id } : {}), ...(payload as object) }),
    {
      status: 200,
      headers: { 'content-type': 'application/json', ...headers },
    },
  );
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function asFetch(fn: FetchLike): typeof fetch {
  return fn as unknown as typeof fetch;
}

function rpcBody(init?: RequestInit): JsonRpcRequest {
  const raw = init?.body;
  return JSON.parse(typeof raw === 'string' ? raw : '{}') as JsonRpcRequest;
}

function makeRpcFetch(options: FakeRpcOptions = {}): typeof fetch {
  return asFetch((_input, init) => {
    const req = rpcBody(init);
    options.requests?.push(req);
    if (init?.headers) options.headersLog?.push(new Headers(init.headers));
    const override = options.rawOverride?.(req);
    if (override) return Promise.resolve(override);
    if (req.method === 'notifications/initialized') {
      return Promise.resolve(new Response('', { status: 202 }));
    }
    if (req.method === 'initialize') {
      const result: Record<string, unknown> = {
        protocolVersion: options.protocolVersion ?? '2025-03-26',
        capabilities: options.capabilities === undefined ? { tools: {} } : options.capabilities,
      };
      if (options.serverInfo !== null) {
        result.serverInfo = options.serverInfo ?? { name: 'fake', version: '1.2.3' };
      }
      return Promise.resolve(
        jsonResponse(
          req.id,
          { result },
          options.sessionId ? { 'mcp-session-id': options.sessionId } : {},
        ),
      );
    }
    if (req.method === 'tools/list') {
      const tools = options.tools ?? [
        { name: 'echo', description: 'Echo text', inputSchema: { type: 'object' } },
        { name: 'no_desc' },
      ];
      return Promise.resolve(jsonResponse(req.id, { result: { tools } }));
    }
    if (req.method === 'tools/call') {
      const name = req.params?.name ?? '';
      const args = req.params?.arguments ?? {};
      const result = options.toolResult
        ? options.toolResult(name, args)
        : { content: [{ type: 'text', text: 'ok' }] };
      if (result instanceof Response) return Promise.resolve(result);
      return Promise.resolve(jsonResponse(req.id, { result }));
    }
    return Promise.resolve(
      jsonResponse(req.id, { error: { message: 'unexpected method ' + req.method } }),
    );
  });
}

function httpServer(overrides: Partial<McpServerConnection> = {}): McpServerConnection {
  return {
    id: 'test',
    label: 'Test MCP',
    description: 'Test MCP server',
    transport: 'http',
    url: 'https://mcp.example.test/mcp',
    headers: {},
    status: 'ready',
    requiresToken: false,
    tokenEnvs: [],
    capabilities: ['test'],
    source: 'custom',
    ...overrides,
  };
}

function stdioServer(
  extraArgs: readonly string[] = [],
  overrides: Partial<McpServerConnection> = {},
): McpServerConnection {
  const fixture = join(process.cwd(), 'src', 'mcp', '__fixtures__', 'mcp-stdio-fixture.ts');
  return {
    id: 'fixture',
    label: 'Fixture',
    description: 'Stdio fixture server',
    transport: 'stdio',
    headers: {},
    command: process.execPath,
    args: [fixture, ...extraArgs],
    env: LIVE_ENV,
    status: 'ready',
    requiresToken: false,
    tokenEnvs: [],
    capabilities: ['test'],
    source: 'custom',
    ...overrides,
  };
}

function deepWikiFetch(): typeof fetch {
  return makeRpcFetch({
    toolResult: (name, args) => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({ result: name + ':' + JSON.stringify(args) }),
        },
      ],
    }),
  });
}

describe('MCP registry', () => {
  test('resolves built-in readiness, auth headers, URL overrides and invalid URLs', () => {
    expect(BUILTIN_MCP_DEFINITIONS.map((item) => item.id)).toEqual([
      'deepwiki',
      'github',
      'cloudflare',
      'cloudflare-docs',
      'bookdeskops',
      'bookdeskops-portal',
    ]);
    const defaults = resolveMcpServers({});
    expect(defaults.map((server) => server.id)).toEqual([
      'deepwiki',
      'github',
      'cloudflare',
      'cloudflare-docs',
      'bookdeskops',
      'bookdeskops-portal',
    ]);
    expect(defaults[0]?.status).toBe('ready');
    expect(defaults[1]?.status).toBe('needs_token');
    expect(defaults[1]?.statusDetail).toContain('GITHUB_TOKEN');
    expect(defaults[2]?.status).toBe('needs_token');
    expect(defaults[3]?.status).toBe('ready');
    expect(defaults[4]?.status).toBe('needs_token');
    expect(defaults[5]?.status).toBe('needs_token');
    expect(defaults[0]?.headers).toEqual({});
    expect(mcpStatusView(defaults[0]!).authMethod).toBe('none');
    expect(mcpStatusView(defaults[1]!).authMethod).toBe('bearer');
    expect(mcpStatusView(defaults[4]!).authMethod).toBe('cf-access');

    const ready = resolveMcpServers({
      MCP_GITHUB_TOKEN: '  ghp_test  ',
      GITHUB_TOKEN: 'ignored',
      CLOUDFLARE_API_TOKEN: 'cf_test',
      MCP_DEEPWIKI_URL: 'https://deepwiki.example.test/mcp',
      MCP_DEEPWIKI_TOKEN: 'dw_test',
    });
    expect(ready[0]?.status).toBe('ready');
    expect(ready[0]?.url).toBe('https://deepwiki.example.test/mcp');
    expect(ready[0]?.headers.Authorization).toBe('Bearer dw_test');
    expect(ready[1]?.status).toBe('ready');
    expect(ready[1]?.headers.Authorization).toBe('Bearer ghp_test');
    expect(ready[2]?.status).toBe('ready');
    expect(ready[2]?.headers.Authorization).toBe('Bearer cf_test');

    const invalid = resolveMcpServers({ MCP_DEEPWIKI_URL: 'ftp://example.test/mcp' });
    expect(invalid[0]?.status).toBe('misconfigured');
    expect(invalid[0]?.statusDetail).toContain('Invalid URL in MCP_DEEPWIKI_URL');
    const malformed = resolveMcpServers({ MCP_DEEPWIKI_URL: 'not a valid url' });
    expect(malformed[0]?.status).toBe('misconfigured');
  });

  test('parses custom HTTP and stdio servers and validation errors', () => {
    expect(parseCustomMcpServers(undefined, {})).toEqual([]);
    expect(parseCustomMcpServers('   ', {})).toEqual([]);
    expect(() => parseCustomMcpServers('{', {})).toThrow('MCP_SERVERS is not valid JSON');
    expect(() => parseCustomMcpServers('"nope"', {})).toThrow('must be a JSON array or object');
    expect(() => parseCustomMcpServers('[{"label":"missing id"}]', {})).toThrow(
      'needs a string id',
    );
    expect(() => parseCustomMcpServers('{"Bad Id":{"url":"https://x.test"}}', {})).toThrow(
      'Invalid MCP server id',
    );
    expect(() => parseCustomMcpServers('{"ok":42}', {})).toThrow('Invalid MCP server config');
    expect(() => parseCustomMcpServers('{"ok":{"transport":5}}', {})).toThrow(
      'Unsupported MCP transport for ok: number',
    );
    expect(() => parseCustomMcpServers('{"ok":{"transport":"grpc"}}', {})).toThrow(
      'Unsupported MCP transport for ok: grpc',
    );
    expect(() =>
      parseCustomMcpServers(
        '[{"id":"a","url":"https://a.test"},{"id":"A","url":"https://b.test"}]',
        {},
      ),
    ).toThrow('Duplicate MCP server id: a');

    const parsed = parseCustomMcpServers(
      JSON.stringify({
        Stdio: {
          label: '  ',
          description: 123,
          capabilities: ['one', '', 7],
          args: ['--flag', '', 4],
          env: { A: '1', B: 2 },
          command: ' bun ',
          docsUrl: ' https://docs.example.test ',
        },
        MissingStdio: { transport: 'stdio', args: [], env: 'nope' },
        Http: {
          label: '  HTTP Server ',
          url: ' https://custom.example.test/mcp ',
          tokenEnv: ' CUSTOM_TOKEN ',
          headers: { 'X-Test': 'yes', 'Content-Length': 4 },
          capabilities: [],
          docsUrl: '  ',
        },
        Literal: {
          url: 'https://literal.example.test/mcp',
          token: ' literal-token ',
          tokenEnv: 'MISSING_TOKEN',
          headers: { authorization: 'Custom existing' },
        },
        InvalidPost: {
          transport: 'http',
          label: 'Bad Post',
          url: 'https://bad.example.test/mcp',
          token: 5,
          tokenEnv: '  ',
        },
        MissingUrl: { url: 'ftp://invalid.test' },
      }),
      { CUSTOM_TOKEN: ' env-token ', MISSING_TOKEN: 'should-not-override' },
    );
    const byId = new Map(parsed.map((server) => [server.id, server]));
    const stdio = byId.get('stdio');
    expect(stdio?.transport).toBe('stdio');
    expect(stdio?.label).toBe('stdio');
    expect(stdio?.description).toBe('');
    expect(stdio?.capabilities).toEqual(['one']);
    expect(stdio?.args).toEqual(['--flag']);
    expect(stdio?.env).toEqual({ A: '1' });
    expect(stdio?.command).toBe('bun');
    expect(stdio?.docsUrl).toBe('https://docs.example.test');
    expect(stdio?.status).toBe('ready');

    const missingStdio = byId.get('missingstdio');
    expect(missingStdio?.status).toBe('misconfigured');
    expect(missingStdio?.statusDetail).toBe('Missing stdio command');
    expect(missingStdio?.args).toEqual([]);
    expect(missingStdio?.env).toEqual({});

    const http = byId.get('http');
    expect(http?.label).toBe('HTTP Server');
    expect(http?.url).toBe('https://custom.example.test/mcp');
    expect(http?.headers.Authorization).toBe('Bearer env-token');
    expect(http?.capabilities).toEqual(['custom']);
    expect(http?.tokenEnvs).toEqual(['CUSTOM_TOKEN']);
    expect(http?.requiresToken).toBe(true);
    expect(http?.status).toBe('ready');
    expect(http?.docsUrl).toBeUndefined();

    const literal = byId.get('literal');
    expect(literal?.headers.authorization).toBe('Custom existing');
    expect(literal?.headers.Authorization).toBeUndefined();

    const invalidPost = byId.get('invalidpost');
    expect(invalidPost?.status).toBe('ready');
    expect(invalidPost?.tokenEnvs).toEqual([]);
    expect(invalidPost?.requiresToken).toBe(false);

    const missingUrl = byId.get('missurl') ?? byId.get('missingurl');
    expect(missingUrl?.status).toBe('misconfigured');
    expect(missingUrl?.statusDetail).toBe('Missing or invalid url');

    const needsToken = parseCustomMcpServers(
      '{"authed":{"url":"https://auth.example.test/mcp","tokenEnv":"MISSING_TOKEN"}}',
      { MISSING_TOKEN: '   ' },
    );
    expect(needsToken[0]?.status).toBe('needs_token');
    expect(needsToken[0]?.statusDetail).toBe('Set MISSING_TOKEN');

    const arrayParsed = parseCustomMcpServers(
      '[{"id":"array","url":"https://array.example.test/mcp","args":["x"],"capabilities":"nope"}]',
      {},
    );
    expect(arrayParsed[0]?.id).toBe('array');
    expect(arrayParsed[0]?.status).toBe('ready');

    const literalAuthWithTokenEnv = parseCustomMcpServers(
      JSON.stringify({
        authHeader: {
          url: 'https://auth-header.example.test/mcp',
          tokenEnv: 'MISSING_TOKEN',
          headers: { Authorization: 'Bearer literal-header' },
        },
      }),
      {},
    )[0]!;
    expect(literalAuthWithTokenEnv.status).toBe('ready');
    expect(literalAuthWithTokenEnv.authMethod).toBe('bearer');

    const cfHeaderMissing = parseCustomMcpServers(
      JSON.stringify({
        cfAccess: {
          url: 'https://cf-access.example.test/mcp',
          headerEnvs: { 'CF-Access-Client-Id': 'CF_ID', 'CF-Access-Client-Secret': 'CF_SECRET' },
        },
      }),
      {},
    )[0]!;
    expect(cfHeaderMissing.status).toBe('needs_token');
    expect(cfHeaderMissing.authMethod).toBe('cf-access');
  });

  test('surfaces custom config errors and duplicate built-in ids in resolved catalogs', () => {
    const broken = resolveMcpServers({ MCP_SERVERS: '{invalid' });
    const errorServer = broken.find((server) => server.id === 'mcp-servers-config');
    expect(errorServer?.status).toBe('misconfigured');
    expect(errorServer?.statusDetail).toBe('MCP_SERVERS is not valid JSON');
    expect(mcpCatalog({ MCP_SERVERS: '{invalid' }).servers).toHaveLength(7);

    const duplicate = resolveMcpServers({
      MCP_SERVERS: JSON.stringify([
        { id: 'deepwiki', url: 'https://dupe.example.test/mcp' },
        { id: 'extra', url: 'https://extra.example.test/mcp', capabilities: ['x'] },
      ]),
    });
    expect(duplicate).toHaveLength(8);
    expect(duplicate[6]?.id).toBe('deepwiki');
    expect(duplicate[6]?.status).toBe('misconfigured');
    expect(duplicate[6]?.statusDetail).toBe('Duplicate built-in server id: deepwiki');
    expect(duplicate[6]?.headers).toEqual({});
    expect(duplicate[7]?.id).toBe('extra');
    expect(duplicate[7]?.status).toBe('ready');
  });

  test('finds servers, formats endpoints and status views', () => {
    expect(findMcpServer('  DEEPWIKI ', {})?.id).toBe('deepwiki');
    expect(findMcpServer('missing', {})).toBeUndefined();
    expect(resolveMcpServers().length).toBeGreaterThanOrEqual(3);

    const stdio = parseCustomMcpServers('{"srv":{"command":"node","args":["server.js"]}}', {})[0]!;
    expect(endpointOf(stdio)).toBe('node server.js');
    expect(endpointOf({ ...stdio, command: undefined, args: undefined })).toBe('');
    expect(endpointOf(httpServer())).toBe('https://mcp.example.test/mcp');
    expect(endpointOf(httpServer({ url: undefined }))).toBe('');
    // Extra endpointOf edge cases: empty command, populated args, and empty args.
    expect(endpointOf({ ...stdio, command: undefined, args: ['server.js'] })).toBe('server.js');
    expect(endpointOf({ ...stdio, args: [] })).toBe('node');

    const sanitizedView = mcpStatusView({
      ...httpServer(),
      authMethod: undefined,
      url: 'https://user:pass@mcp.example.test/mcp?token=secret-query#fragment',
      headers: {
        'CF-Access-Client-Id': 'client-id',
        'CF-Access-Client-Secret': 'client-secret',
      },
    });
    expect(sanitizedView.endpoint).toBe('https://mcp.example.test/mcp');
    expect(sanitizedView.authMethod).toBe('cf-access');
    expect(JSON.stringify(sanitizedView)).not.toContain('secret-query');
    expect(JSON.stringify(sanitizedView)).not.toContain('user:pass');

    const partialCfView = mcpStatusView({
      ...httpServer(),
      authMethod: undefined,
      headers: { 'CF-Access-Client-Id': 'client-id-only' },
    });
    expect(partialCfView.authMethod).toBe('none');
    const bearerView = mcpStatusView({
      ...httpServer(),
      authMethod: undefined,
      headers: { authorization: 'Bearer literal-token' },
    });
    expect(bearerView.authMethod).toBe('bearer');
    expect(JSON.stringify(bearerView)).not.toContain('literal-token');

    const readyView = mcpStatusView(httpServer({ docsUrl: 'https://docs.example.test' }));
    expect(readyView.ready).toBe(true);
    expect(readyView.endpoint).toBe('https://mcp.example.test/mcp');
    expect(readyView.docsUrl).toBe('https://docs.example.test');
    expect(readyView.statusDetail).toBeUndefined();

    const missing = mcpStatusView(
      httpServer({
        status: 'misconfigured',
        statusDetail: 'broken',
        source: 'builtin',
      }),
    );
    expect(missing.ready).toBe(false);
    expect(missing.statusDetail).toBe('broken');
    expect(missing.docsUrl).toBeUndefined();
    expect(mcpCatalog({}).servers.map((server) => server.id)).toContain('deepwiki');
  });
});

describe('MCP client primitives', () => {
  test('parses SSE JSON-RPC payloads across events, arrays, invalid lines and multiple data lines', () => {
    const sse = [
      '',
      'event: message',
      'data: {"jsonrpc":"2.0","id":99,"result":{"ok":false}}',
      '',
      'data: not-json',
      '',
      'data:    ',
      '',
      'data: {"jsonrpc":"2.0","id":7,',
      'data: "result":{"split":true}}',
      '',
      'data: [{"id":5,"result":{"n":1}},{"id":1,"result":{"ok":true}},5,{"result":1}]',
      '',
    ].join('\r\n');
    expect(parseSseJsonRpc(sse, 1)).toEqual({ id: 1, result: { ok: true } });
    expect(parseSseJsonRpc(sse, 7)).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { split: true },
    });
    expect(parseSseJsonRpc('data: {"id": 1}\n', 2)).toBeNull();
    expect(parseSseJsonRpc('', 1)).toBeNull();
    expect(parseSseJsonRpc('data: {"id":1}\n\ndata: {"id":1,"result":"second"}\n', 1)?.result).toBe(
      undefined,
    );
  });

  test('handles HTTP JSON responses, sessions, headers, tools, calls and validation', async () => {
    const requests: JsonRpcRequest[] = [];
    const headersLog: Headers[] = [];
    const fetchImpl = makeRpcFetch({
      sessionId: 'session-123',
      requests,
      headersLog,
      toolResult: (name, args) => {
        if (name === 'structured') return { structuredContent: { name, args } };
        if (name === 'empty') return {};
        if (name === 'image') {
          return {
            content: [{ type: 'text', text: 'hello' }, { type: 'image' }, { type: 'text' }],
          };
        }
        return { content: [{ type: 'text', text: 'called:' + name }] };
      },
    });
    const server = httpServer({ headers: { 'X-Custom': '1' } });

    const tools = await listMcpTools(server, { fetch: fetchImpl, env: LIVE_ENV });
    expect(tools.server).toBe('test');
    expect(tools.serverInfo).toEqual({ name: 'fake', version: '1.2.3' });
    expect(tools.tools).toEqual([
      { name: 'echo', description: 'Echo text', inputSchema: { type: 'object' } },
      { name: 'no_desc' },
    ]);
    expect(headersLog[0]?.get('x-custom')).toBe('1');
    expect(headersLog[1]?.get('mcp-session-id')).toBe('session-123');
    expect(headersLog[1]?.get('mcp-protocol-version')).toBe('2025-03-26');
    expect(requests.map((req) => req.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);

    const called = await callMcpTool(
      server,
      'echo',
      { text: 'hi' },
      { fetch: fetchImpl, env: LIVE_ENV },
    );
    expect(called.content?.[0]?.text).toBe('called:echo');

    const client = createMcpClient(server, { fetch: fetchImpl, timeoutMs: 1000, env: LIVE_ENV });
    const init = await client.initialize();
    expect(await client.initialize()).toBe(init);
    expect(await client.callTool('echo')).toEqual({
      content: [{ type: 'text', text: 'called:echo' }],
    });
    expect(await client.callTool('structured', { a: 1 })).toEqual({
      structuredContent: { name: 'structured', args: { a: 1 } },
    });
    client.close();

    const minimal = await listMcpTools(httpServer({ id: 'minimal' }), {
      fetch: makeRpcFetch({
        serverInfo: null,
        capabilities: undefined,
        tools: [{ name: 'only' }, { description: 'no name' }, null, { name: 5 }],
      }),
      env: LIVE_ENV,
    });
    expect(minimal.serverInfo).toBeUndefined();
    expect(minimal.tools).toEqual([{ name: 'only' }]);

    const invalidInitServer = httpServer();
    await expect(
      listMcpTools(invalidInitServer, {
        fetch: makeRpcFetch({
          rawOverride: () => jsonResponse(1, { result: { protocolVersion: 5 } }),
        }),
        env: LIVE_ENV,
      }),
    ).rejects.toMatchObject({ code: 'rpc_error', message: 'Invalid MCP initialize result' });

    const invalidTools = httpServer();
    await expect(
      listMcpTools(invalidTools, { fetch: makeRpcFetch({ tools: 'nope' }), env: LIVE_ENV }),
    ).rejects.toMatchObject({ code: 'rpc_error', message: 'Invalid MCP tools/list result' });

    const invalidCall = httpServer();
    await expect(
      callMcpTool(
        invalidCall,
        'x',
        {},
        {
          fetch: makeRpcFetch({
            rawOverride: (req) =>
              req.method === 'tools/call' ? jsonResponse(req.id, { result: [] }) : undefined,
          }),
          env: LIVE_ENV,
        },
      ),
    ).rejects.toMatchObject({ code: 'rpc_error', message: 'Invalid MCP tools/call result' });

    const sparseInfo = await listMcpTools(httpServer(), {
      fetch: makeRpcFetch({ serverInfo: { name: 'only-name' } }),
      env: LIVE_ENV,
    });
    expect(sparseInfo.serverInfo).toEqual({ name: 'only-name' });
    const emptyInfo = await listMcpTools(httpServer(), {
      fetch: makeRpcFetch({ serverInfo: {} }),
      env: LIVE_ENV,
    });
    expect(emptyInfo.serverInfo).toEqual({});
  });

  test('handles HTTP SSE responses and protocol errors', async () => {
    const fetchSse = asFetch((_input, init) => {
      const req = rpcBody(init);
      if (req.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      const result =
        req.method === 'initialize'
          ? { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'sse' } }
          : req.method === 'tools/list'
            ? { tools: [{ name: 'sse_tool' }] }
            : { content: [{ type: 'text', text: 'sse-ok' }] };
      const body =
        'event: message\r\ndata: ' +
        JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) +
        '\r\n\r\n';
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        }),
      );
    });

    const server = httpServer();
    const tools = await listMcpTools(server, { fetch: fetchSse, env: LIVE_ENV });
    expect(tools.serverInfo).toEqual({ name: 'sse' });
    expect(tools.tools).toEqual([{ name: 'sse_tool' }]);
    const called = await callMcpTool(server, 'sse_tool', {}, { fetch: fetchSse, env: LIVE_ENV });
    expect(extractMcpText(called)).toBe('sse-ok');

    const noMatchFetch = asFetch((_input, init) => {
      const req = rpcBody(init);
      if (req.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      if (req.method === 'initialize') {
        return Promise.resolve(
          jsonResponse(req.id, {
            result: { protocolVersion: '2025-03-26', capabilities: {} },
          }),
        );
      }
      return Promise.resolve(
        new Response('data: {"id":999,"result":{}}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
    });
    await expect(
      callMcpTool(server, 'x', {}, { fetch: noMatchFetch, env: LIVE_ENV }),
    ).rejects.toMatchObject({
      code: 'rpc_error',
      message: 'MCP tools/call returned no matching event',
    });

    const invalidJsonFetch = asFetch(() =>
      Promise.resolve(
        new Response('not-json', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    await expect(
      listMcpTools(server, {
        fetch: invalidJsonFetch,
        env: LIVE_ENV,
      }),
    ).rejects.toMatchObject({
      code: 'rpc_error',
      message: 'MCP initialize returned invalid JSON',
    });

    const invalidPayloadFetch = asFetch((_input, init) => {
      const req = rpcBody(init);
      if (req.method === 'initialize') {
        return Promise.resolve(
          new Response('[]', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('', { status: 202 }));
    });
    await expect(
      listMcpTools(server, {
        fetch: invalidPayloadFetch,
        env: LIVE_ENV,
      }),
    ).rejects.toMatchObject({
      code: 'rpc_error',
      message: 'MCP initialize returned invalid JSON-RPC payload',
    });
  });

  test('reports HTTP, transport and RPC failures with MCP error codes', async () => {
    const server = httpServer();
    const unauthorized = asFetch(() => Promise.resolve(new Response('denied', { status: 401 })));
    await expect(
      listMcpTools(server, { fetch: unauthorized, env: LIVE_ENV }),
    ).rejects.toMatchObject({
      code: 'unauthorized',
      message: 'MCP initialize failed: HTTP 401',
    });

    const forbidden = asFetch(() => Promise.resolve(new Response('denied', { status: 403 })));
    await expect(
      callMcpTool(server, 'x', {}, { fetch: forbidden, env: LIVE_ENV }),
    ).rejects.toMatchObject({
      code: 'unauthorized',
    });

    const serverError = asFetch(() => Promise.resolve(new Response('oops', { status: 500 })));
    await expect(listMcpTools(server, { fetch: serverError, env: LIVE_ENV })).rejects.toMatchObject(
      {
        code: 'http_error',
        message: 'MCP initialize failed: HTTP 500',
      },
    );

    const networkError = asFetch(() => Promise.reject(new Error('network down')));
    await expect(
      listMcpTools(server, { fetch: networkError, env: LIVE_ENV }),
    ).rejects.toMatchObject({
      code: 'transport_error',
      message: 'MCP initialize request failed: network down',
    });

    const rpcErrorFetch = makeRpcFetch({
      rawOverride: (req) =>
        req.method === 'initialize'
          ? jsonResponse(req.id, { error: { code: -1, message: 'bad initialize' } })
          : undefined,
    });
    await expect(
      listMcpTools(server, { fetch: rpcErrorFetch, env: LIVE_ENV }),
    ).rejects.toMatchObject({
      code: 'rpc_error',
      message: 'MCP initialize error: bad initialize',
    });

    const bareErrorFetch = makeRpcFetch({
      rawOverride: (req) =>
        req.method === 'tools/call' ? jsonResponse(req.id, { error: {} }) : undefined,
    });
    await expect(
      callMcpTool(server, 'x', {}, { fetch: bareErrorFetch, env: LIVE_ENV }),
    ).rejects.toMatchObject({
      code: 'rpc_error',
      message: 'MCP tools/call error: Unknown MCP error',
    });
  });

  test('extracts MCP text content and validates repo names', () => {
    expect(
      extractMcpText({
        content: [
          { type: 'text', text: 'first' },
          { type: 'image' },
          { type: 'text' },
          { type: 'text', text: 'second' },
        ],
      }),
    ).toBe('first\n[image]\n[text]\nsecond');
    expect(extractMcpText({ structuredContent: { ok: true } })).toBe(
      JSON.stringify({ ok: true }, null, 2),
    );
    expect(extractMcpText({})).toBe('');
    expect(extractMcpText({ content: [] })).toBe('');

    expect(isValidRepoName('owner/repo')).toBe(true);
    expect(isValidRepoName('  owner/repo.name-1  ')).toBe(true);
    expect(isValidRepoName('not-a-repo')).toBe(false);
    expect(isValidRepoName('owner/repo/extra')).toBe(false);
  });

  test('runs DeepWiki convenience workflows and error paths', async () => {
    const fetchImpl = deepWikiFetch();
    expect(
      await askDeepWiki('owner/repo', ' how does it work? ', { fetch: fetchImpl, env: LIVE_ENV }),
    ).toBe('ask_wiki_question:{"repoName":"owner/repo","question":"how does it work?"}');
    expect(await readDeepWikiStructure(' owner/repo ', { fetch: fetchImpl, env: LIVE_ENV })).toBe(
      'read_wiki_structure:{"repoName":"owner/repo"}',
    );
    expect(await readDeepWikiContents('owner/repo', { fetch: fetchImpl, env: LIVE_ENV })).toBe(
      'read_wiki_contents:{"repoName":"owner/repo"}',
    );

    await expect(askDeepWiki('bad repo', 'q', { fetch: fetchImpl, env: LIVE_ENV })).rejects.toThrow(
      'Invalid repository name "bad repo" (expected owner/repo)',
    );
    await expect(
      askDeepWiki('owner/repo', '   ', { fetch: fetchImpl, env: LIVE_ENV }),
    ).rejects.toThrow('Provide a DeepWiki question');

    const plainText = await askDeepWiki('owner/repo', 'q', {
      fetch: makeRpcFetch({
        toolResult: () => ({ content: [{ type: 'text', text: 'plain answer' }] }),
      }),
      env: LIVE_ENV,
    });
    expect(plainText).toBe('plain answer');

    const noResult = await readDeepWikiStructure('owner/repo', {
      fetch: makeRpcFetch({
        toolResult: () => ({ content: [{ type: 'text', text: '{"other":"value"}' }] }),
      }),
      env: LIVE_ENV,
    });
    expect(noResult).toBe('{"other":"value"}');

    await expect(
      askDeepWiki('owner/repo', 'q', {
        fetch: makeRpcFetch({
          toolResult: () => ({
            isError: true,
            content: [{ type: 'text', text: 'deepwiki broke' }],
          }),
        }),
        env: LIVE_ENV,
      }),
    ).rejects.toThrow('DeepWiki ask_wiki_question failed: deepwiki broke');

    await expect(
      askDeepWiki('owner/repo', 'q', {
        fetch: makeRpcFetch({ toolResult: () => ({ isError: true }) }),
        env: LIVE_ENV,
      }),
    ).rejects.toThrow('DeepWiki ask_wiki_question failed: unknown error');
  });

  test('emits structured DeepWiki call logs with monotonic duration and sampling', async () => {
    const entries: DeepWikiLogEntry[] = [];
    await askDeepWiki('owner/repo', 'q', {
      fetch: deepWikiFetch(),
      env: LIVE_ENV,
      log: { sink: (entry) => entries.push(entry) },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: 'deepwiki.call',
      tool: 'ask_wiki_question',
      repo: 'owner/repo',
      ok: true,
    });
    expect(typeof entries[0]?.ts).toBe('number');
    expect(entries[0]!.durationMs).toBeGreaterThanOrEqual(0);
    expect(entries[0]).not.toHaveProperty('errorCode');

    const errorEntries: DeepWikiLogEntry[] = [];
    await expect(
      askDeepWiki('owner/repo', 'q', {
        fetch: makeRpcFetch({
          toolResult: () => ({
            isError: true,
            content: [{ type: 'text', text: 'deepwiki broke' }],
          }),
        }),
        env: LIVE_ENV,
        log: { sink: (entry) => errorEntries.push(entry) },
      }),
    ).rejects.toThrow('DeepWiki ask_wiki_question failed: deepwiki broke');
    expect(errorEntries).toHaveLength(1);
    expect(errorEntries[0]).toMatchObject({
      event: 'deepwiki.call',
      tool: 'ask_wiki_question',
      repo: 'owner/repo',
      ok: false,
      errorCode: 'rpc_error',
    });

    const sampledOut: DeepWikiLogEntry[] = [];
    await readDeepWikiStructure('owner/repo', {
      fetch: deepWikiFetch(),
      env: LIVE_ENV,
      log: { successSampleRate: 0, sink: (entry) => sampledOut.push(entry) },
    });
    expect(sampledOut).toEqual([]);
    await readDeepWikiStructure('owner/repo', {
      fetch: makeRpcFetch({
        toolResult: () => ({
          isError: true,
          content: [{ type: 'text', text: 'nope' }],
        }),
      }),
      env: LIVE_ENV,
      log: { errorSampleRate: 0, sink: (entry) => sampledOut.push(entry) },
    }).catch(() => undefined);
    expect(sampledOut).toEqual([]);
  });

  test('requireMcpServer resolves exact ids and aliases and throws config_error when missing', () => {
    expect(requireMcpServer(' DEEPWIKI ', {}).id).toBe('deepwiki');
    expect(requireMcpServer('cf', {}).id).toBe('cloudflare');
    let caught: unknown;
    try {
      requireMcpServer('missing-server', {});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpError);
    expect((caught as McpError).code).toBe('config_error');
    expect((caught as McpError).message).toBe('MCP server "missing-server" is not configured');
  });

  test('probes readiness, success, auth failures and unreachable servers', async () => {
    const notReadyWithDetail = httpServer({
      id: 'needs',
      status: 'needs_token',
      statusDetail: 'Set TOKEN',
    });
    const detailedProbe = await probeMcpServer(notReadyWithDetail);
    expect(detailedProbe.id).toBe('needs');
    expect(detailedProbe.ok).toBe(false);
    expect(detailedProbe.status).toBe('needs_token');
    expect(detailedProbe.error).toBe('Set TOKEN');
    expect(typeof detailedProbe.latencyMs).toBe('number');

    const notReadyBare = httpServer({ id: 'bare', status: 'misconfigured' });
    const bareProbe = await probeMcpServer(notReadyBare);
    expect(bareProbe.ok).toBe(false);
    expect(bareProbe.status).toBe('misconfigured');
    expect(bareProbe.error).toBeUndefined();

    const okProbe = await probeMcpServer(httpServer(), {
      fetch: makeRpcFetch(),
      env: LIVE_ENV,
    });
    expect(okProbe.ok).toBe(true);
    expect(okProbe.status).toBe('ready');
    expect(okProbe.protocolVersion).toBe('2025-03-26');
    expect(okProbe.toolCount).toBe(2);
    expect(okProbe.serverInfo).toEqual({ name: 'fake', version: '1.2.3' });

    const authProbe = await probeMcpServer(httpServer(), {
      fetch: asFetch(() => Promise.resolve(new Response('nope', { status: 401 }))),
      env: LIVE_ENV,
    });
    expect(authProbe.ok).toBe(false);
    expect(authProbe.status).toBe('needs_token');
    expect(authProbe.error).toContain('HTTP 401');

    const notReadyProbe = await probeMcpServer(httpServer({ command: '', transport: 'stdio' }), {
      env: LIVE_ENV,
    });
    expect(notReadyProbe.ok).toBe(false);
    expect(notReadyProbe.status).toBe('misconfigured');

    const unreachableProbe = await probeMcpServer(httpServer(), {
      fetch: asFetch(() => Promise.reject(new Error('offline'))),
      env: LIVE_ENV,
    });
    expect(unreachableProbe.ok).toBe(false);
    expect(unreachableProbe.status).toBe('unreachable');
    expect(unreachableProbe.error).toContain('offline');
  });

  test('refuses calls to servers that are not ready', async () => {
    const github = findMcpServer('github', {})!;
    await expect(listMcpTools(github, { env: LIVE_ENV })).rejects.toThrow(
      'github is needs_token: Set one of',
    );
    const bare = httpServer({ status: 'misconfigured' });
    await expect(callMcpTool(bare, 'x', {}, { env: LIVE_ENV })).rejects.toMatchObject({
      code: 'not_ready',
      message: 'test is misconfigured',
    });
    expect(new McpError('problem', 'timeout')).toMatchObject({
      name: 'McpError',
      code: 'timeout',
      message: 'problem',
    });
  });
});

describe('MCP stdio client', () => {
  test('initializes, lists tools and calls tools through a stdio JSON-RPC process', async () => {
    const server = stdioServer();
    const client = createMcpClient(server, { timeoutMs: 5000 });
    try {
      const init = await client.initialize();
      expect(init.protocolVersion).toBe('2025-03-26');
      expect(init.capabilities).toEqual({ tools: {} });
      expect(init.serverInfo).toEqual({ name: 'fixture', version: '1.0.0' });
      const tools = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        'echo',
        'no_desc',
        'fail',
        'structured',
        'rpc_error',
      ]);
      expect(tools[0]?.inputSchema).toEqual({ type: 'object' });
      expect(tools[1]?.description).toBeUndefined();
      expect(await client.callTool('echo')).toEqual({
        content: [{ type: 'text', text: 'echo:{}' }],
      });
      expect(await client.callTool('echo', { a: 1 })).toEqual({
        content: [{ type: 'text', text: 'echo:{"a":1}' }],
      });
      expect(await client.callTool('structured')).toEqual({
        structuredContent: { ok: true },
      });
      expect(await client.callTool('fail')).toEqual({
        isError: true,
        content: [{ type: 'text', text: 'boom' }],
      });
      await expect(client.callTool('rpc_error')).rejects.toMatchObject({
        code: 'rpc_error',
        message: 'MCP tools/call error: boom rpc',
      });
      await expect(client.callTool('rpc_error_nomsg')).rejects.toMatchObject({
        code: 'rpc_error',
        message: 'MCP tools/call error: Unknown MCP error',
      });
    } finally {
      client.close();
    }
  });

  test('handles minimal initialize results and invalid tool lists', async () => {
    const minimal = await listMcpTools(
      stdioServer(['--quiet', '--no-capabilities', '--no-server-info']),
      { env: LIVE_ENV, timeoutMs: 5000 },
    );
    expect(minimal.serverInfo).toBeUndefined();
    expect(minimal.tools).toHaveLength(5);

    const nameOnly = await listMcpTools(stdioServer(['--name-only']), {
      env: LIVE_ENV,
      timeoutMs: 5000,
    });
    expect(nameOnly.serverInfo).toEqual({ name: 'fixture' });

    await expect(
      listMcpTools(stdioServer(['--bad-tools']), { env: LIVE_ENV, timeoutMs: 5000 }),
    ).rejects.toMatchObject({ code: 'rpc_error', message: 'Invalid MCP tools/list result' });
  });

  test('times out, reports closed stdout and missing commands', async () => {
    const hanging = createMcpClient(stdioServer(['--hang-init']), { timeoutMs: 80 });
    try {
      await expect(hanging.initialize()).rejects.toMatchObject({ code: 'timeout' });
    } finally {
      hanging.close();
    }

    const exiting = createMcpClient(stdioServer(['--quiet', '--exit-on-tools']), {
      timeoutMs: 5000,
    });
    try {
      await exiting.initialize();
      await expect(exiting.listTools()).rejects.toMatchObject({
        code: 'transport_error',
        message: 'MCP process closed stdout during tools/list',
      });
    } finally {
      exiting.close();
    }

    const missing = createMcpClient(stdioServer([], { command: '' }));
    missing.close();
    await expect(missing.initialize()).rejects.toMatchObject({
      code: 'not_ready',
      message: 'Missing MCP stdio command',
    });
    missing.close();

    const passing = await probeMcpServer(stdioServer(['--quiet']), { timeoutMs: 5000 });
    expect(passing.ok).toBe(true);
    expect(passing.toolCount).toBe(5);
  });
});

describe('MCP CLI', () => {
  function capture(): {
    out: string[];
    err: string[];
    io: { out: (line: string) => void; err: (line: string) => void };
  } {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      io: {
        out: (line) => out.push(line),
        err: (line) => err.push(line),
      },
    };
  }

  test('prints help and forwards through the audit CLI', async () => {
    const { out, err, io } = capture();
    expect(mcpHelpText()).toContain('Usage: bun mcp-cli.ts');
    expect(mcpHelpText()).toContain('MCP_SERVERS');
    expect(await runMcpCli([], { ...io, env: LIVE_ENV })).toBe(1);
    expect(await runMcpCli(['help'], { ...io, env: LIVE_ENV })).toBe(0);
    expect(await runMcpCli(['--help'], { ...io, env: LIVE_ENV })).toBe(0);
    expect(await runMcpCli(['-h'], { ...io, env: LIVE_ENV })).toBe(0);
    expect(out.join('\n')).toContain('MCP servers');
    expect(err).toEqual([]);

    const help = auditCliHelpText();
    expect(help).toContain('bun audit-cli.ts mcp <status|tools|call|ask|wiki|docs|audit>');
    expect(help).toContain('MCP integrations:');

    const logs: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    try {
      expect(await runAuditCli(['mcp', '--help'])).toBe(0);
      expect(await runMcpCli(['--help'], { env: LIVE_ENV })).toBe(0);
      expect(await runMcpCli(['unknown-command'], { env: LIVE_ENV })).toBe(1);
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    expect(logs.join('\n')).toContain('Usage: bun mcp-cli.ts');
    expect(logs.join('\n')).toContain('Unknown MCP command');
  });

  test('runs status, tools, call, ask and wiki commands', async () => {
    const fetchImpl = deepWikiFetch();

    const statusCapture = capture();
    expect(await runMcpCli(['status'], { ...statusCapture.io, env: LIVE_ENV })).toBe(0);
    expect(statusCapture.out.join('\n')).toContain('deepwiki');
    expect(statusCapture.out.join('\n')).toContain('needs_token');

    const probeCapture = capture();
    expect(
      await runMcpCli(['status', '--probe'], {
        ...probeCapture.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);
    const probeText = probeCapture.out.join('\n');
    expect(probeText).toContain('probe=ready tools=2');
    expect(probeText).toContain('probe=needs_token');
    expect(probeText).toContain('(Set one of: MCP_GITHUB_TOKEN');

    const jsonCapture = capture();
    expect(
      await runMcpCli(['status', '--probe', '--json'], {
        ...jsonCapture.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);
    const payload = JSON.parse(jsonCapture.out[0] ?? '') as {
      servers: { id: string; probe?: { ok: boolean } }[];
    };
    expect(payload.servers.find((s) => s.id === 'deepwiki')?.probe?.ok).toBe(true);

    const jsonNoProbe = capture();
    expect(await runMcpCli(['status', '--json'], { ...jsonNoProbe.io, env: LIVE_ENV })).toBe(0);
    const noProbe = JSON.parse(jsonNoProbe.out[0] ?? '') as {
      servers: { id: string; probe?: unknown }[];
    };
    expect(noProbe.servers[0]?.probe).toBeUndefined();

    const toolsCapture = capture();
    expect(
      await runMcpCli(['tools', 'deepwiki'], {
        ...toolsCapture.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);
    expect(toolsCapture.out.join('\n')).toContain('Tools on deepwiki (fake 1.2.3): 2');
    expect(toolsCapture.out.join('\n')).toContain('echo - Echo text');
    expect(toolsCapture.out.join('\n')).toContain('  no_desc');

    const toolsNoInfo = capture();
    expect(
      await runMcpCli(['tools', 'deepwiki'], {
        ...toolsNoInfo.io,
        env: LIVE_ENV,
        fetch: makeRpcFetch({ serverInfo: null, tools: [{ name: 'only' }] }),
      }),
    ).toBe(0);
    expect(toolsNoInfo.out.join('\n')).toContain('Tools on deepwiki: 1');

    const toolsMissing = capture();
    expect(await runMcpCli(['tools'], { ...toolsMissing.io, env: LIVE_ENV })).toBe(1);
    expect(toolsMissing.err.join('\n')).toContain('Usage: bun mcp-cli.ts tools <server>');

    const toolsUnknown = capture();
    expect(await runMcpCli(['tools', 'nope'], { ...toolsUnknown.io, env: LIVE_ENV })).toBe(1);
    expect(toolsUnknown.err.join('\n')).toContain('Unknown MCP server: nope');

    const toolsError = capture();
    expect(
      await runMcpCli(['tools', 'deepwiki'], {
        ...toolsError.io,
        env: LIVE_ENV,
        fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))),
      }),
    ).toBe(1);
    expect(toolsError.err.join('\n')).toContain('HTTP 500');

    const callCapture = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo', '{"x":1}'], {
        ...callCapture.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);
    expect(callCapture.out[0]).toContain('echo:');

    const callDefaultArgs = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo'], {
        ...callDefaultArgs.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);

    const callToolError = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo'], {
        ...callToolError.io,
        env: LIVE_ENV,
        fetch: makeRpcFetch({
          toolResult: () => ({ isError: true, content: [{ type: 'text', text: 'failed tool' }] }),
        }),
      }),
    ).toBe(1);
    expect(callToolError.err.join('\n')).toContain('failed tool');

    const callToolErrorNoText = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo'], {
        ...callToolErrorNoText.io,
        env: LIVE_ENV,
        fetch: makeRpcFetch({ toolResult: () => ({ isError: true }) }),
      }),
    ).toBe(1);
    expect(callToolErrorNoText.err.join('\n')).toContain('MCP tool returned an error');

    const callEmptyResult = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo'], {
        ...callEmptyResult.io,
        env: LIVE_ENV,
        fetch: makeRpcFetch({ toolResult: () => ({}) }),
      }),
    ).toBe(0);
    expect(callEmptyResult.out[0]).toBe('{}');

    const callMissing = capture();
    expect(await runMcpCli(['call', 'deepwiki'], { ...callMissing.io, env: LIVE_ENV })).toBe(1);
    expect(callMissing.err.join('\n')).toContain('Usage: bun mcp-cli.ts call <server> <tool>');

    const callBadJson = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo', '{bad'], { ...callBadJson.io, env: LIVE_ENV }),
    ).toBe(1);
    expect(callBadJson.err.join('\n')).toContain('Invalid JSON arguments');

    const callNonObject = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo', '[]'], { ...callNonObject.io, env: LIVE_ENV }),
    ).toBe(1);
    expect(callNonObject.err.join('\n')).toContain('Tool arguments must be a JSON object');

    const callUnknown = capture();
    expect(await runMcpCli(['call', 'nope', 'echo'], { ...callUnknown.io, env: LIVE_ENV })).toBe(1);
    expect(callUnknown.err.join('\n')).toContain('Unknown MCP server: nope');

    const callRpcError = capture();
    expect(
      await runMcpCli(['call', 'deepwiki', 'echo'], {
        ...callRpcError.io,
        env: LIVE_ENV,
        fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))),
      }),
    ).toBe(1);
    expect(callRpcError.err.join('\n')).toContain('HTTP 500');

    const askCapture = capture();
    expect(
      await runMcpCli(['ask', 'owner/repo', 'how', 'does', 'it', 'work'], {
        ...askCapture.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);
    expect(askCapture.out[0]).toContain('ask_wiki_question:');

    const askMissing = capture();
    expect(await runMcpCli(['ask'], { ...askMissing.io, env: LIVE_ENV })).toBe(1);
    expect(askMissing.err.join('\n')).toContain('Usage: bun mcp-cli.ts ask');

    const askError = capture();
    expect(await runMcpCli(['ask', 'bad', 'question'], { ...askError.io, env: LIVE_ENV })).toBe(1);
    expect(askError.err.join('\n')).toContain('Invalid repository name');

    const askNetworkError = capture();
    expect(
      await runMcpCli(['ask', 'owner/repo', 'question'], {
        ...askNetworkError.io,
        env: LIVE_ENV,
        fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))),
      }),
    ).toBe(1);
    expect(askNetworkError.err.join('\n')).toContain('HTTP 500');

    const wikiStructure = capture();
    expect(
      await runMcpCli(['wiki', 'owner/repo'], {
        ...wikiStructure.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);
    expect(wikiStructure.out[0]).toContain('read_wiki_structure:');

    const wikiContents = capture();
    expect(
      await runMcpCli(['wiki', 'owner/repo', 'CONTENTS'], {
        ...wikiContents.io,
        env: LIVE_ENV,
        fetch: fetchImpl,
      }),
    ).toBe(0);
    expect(wikiContents.out[0]).toContain('read_wiki_contents:');

    const wikiMissing = capture();
    expect(await runMcpCli(['wiki'], { ...wikiMissing.io, env: LIVE_ENV })).toBe(1);
    expect(wikiMissing.err.join('\n')).toContain('Usage: bun mcp-cli.ts wiki');

    const wikiBadMode = capture();
    expect(
      await runMcpCli(['wiki', 'owner/repo', 'badmode'], { ...wikiBadMode.io, env: LIVE_ENV }),
    ).toBe(1);
    expect(wikiBadMode.err.join('\n')).toContain('Unknown wiki mode: badmode');

    const wikiError = capture();
    expect(await runMcpCli(['wiki', 'bad repo'], { ...wikiError.io, env: LIVE_ENV })).toBe(1);
    expect(wikiError.err.join('\n')).toContain('Invalid repository name');

    const effectiveServer = httpServer({
      status: 'needs_token',
      statusDetail: 'Set TOKEN',
    });
    expect(mcpStatusView(effectiveServer).statusDetail).toContain('Set TOKEN');
  });

  test('HttpMcpClient uses Bun.FetchSession over live HTTP and supports using/Symbol.dispose', async () => {
    const server = Bun.serve({
      port: 0,
      routes: {
        '/mcp': {
          POST: async (req) => {
            const body = (await req.json()) as { id?: number; method: string };
            if (body.method === 'initialize') {
              return Response.json(
                {
                  jsonrpc: '2.0',
                  id: body.id,
                  result: {
                    protocolVersion: '2025-03-26',
                    capabilities: {},
                    serverInfo: { name: 'session-test', version: '1.0.0' },
                  },
                },
                { headers: { 'mcp-session-id': 'sess-fetch-1' } },
              );
            }
            if (body.method === 'notifications/initialized') {
              return new Response(null, { status: 202 });
            }
            return Response.json({
              jsonrpc: '2.0',
              id: body.id,
              result: { tools: [{ name: 'ping_tool', description: 'Ping' }] },
            });
          },
        },
      },
      fetch: () => new Response('Not Found', { status: 404 }),
    });

    try {
      using client = createMcpClient(httpServer({ url: server.url.origin + '/mcp' }), {
        env: LIVE_ENV,
      });
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['ping_tool']);
    } finally {
      await server.stop(true);
    }
  });
});

describe('mcpStatusView', () => {
  test('redacts credentials, query params, and hashes from http endpoints', () => {
    const view = mcpStatusView(
      httpServer({
        url: 'https://user:s3cr3t@mcp.example.test/mcp?token=abc&mode=fast#frag',
      }),
    );

    expect(view.endpoint).toBe('https://mcp.example.test/mcp');
    expect('headers' in view).toBe(false);
    expect('headerEnvs' in view).toBe(false);
    expect('env' in view).toBe(false);
  });

  test('leaves stdio endpoints untouched', () => {
    const view = mcpStatusView({
      ...httpServer(),
      transport: 'stdio',
      url: undefined,
      command: 'bun',
      args: ['run', 'server.ts', '--url=https://a:b@host?k=v'],
    });

    expect(view.endpoint).toBe('bun run server.ts --url=https://a:b@host?k=v');
  });

  test('requires both CF Access headers to report cf-access authMethod', () => {
    const partialIdOnly = mcpStatusView(
      httpServer({
        headers: { 'CF-Access-Client-Id': 'id-only' },
      }),
    );
    expect(partialIdOnly.authMethod).toBe('none');

    const partialSecretOnly = mcpStatusView(
      httpServer({
        headers: { 'cf-access-client-secret': 'secret-only' },
      }),
    );
    expect(partialSecretOnly.authMethod).toBe('none');

    const partialWithBearer = mcpStatusView(
      httpServer({
        headers: {
          'CF-Access-Client-Id': 'id-only',
          Authorization: 'Bearer tok',
        },
      }),
    );
    expect(partialWithBearer.authMethod).toBe('bearer');

    const fullCfAccess = mcpStatusView(
      httpServer({
        headers: {
          'cf-access-client-id': 'id-123',
          'CF-ACCESS-CLIENT-SECRET': 'sec-456',
        },
      }),
    );
    expect(fullCfAccess.authMethod).toBe('cf-access');
  });

  test('prefers explicit server.authMethod over header inference', () => {
    const view = mcpStatusView(
      httpServer({
        authMethod: 'bearer',
        headers: {
          'CF-Access-Client-Id': 'id-123',
          'CF-Access-Client-Secret': 'sec-456',
        },
      }),
    );

    expect(view.authMethod).toBe('bearer');
  });
});
