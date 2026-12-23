import { createInterface } from 'node:readline';

const args = new Set(process.argv.slice(2));

function send(payload: unknown): void {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  let request: {
    id?: number;
    method?: string;
    params?: { name?: string; arguments?: Record<string, unknown> };
  };
  try {
    request = JSON.parse(line) as typeof request;
  } catch {
    return;
  }
  if (request.method === 'initialize') {
    if (args.has('--hang-init')) return;
    if (!args.has('--quiet')) {
      process.stdout.write('\n');
      process.stdout.write('not json\n');
      send({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info' } });
      send({ jsonrpc: '2.0', id: 999, method: 'ping' });
    }
    const result: Record<string, unknown> = { protocolVersion: '2025-03-26' };
    if (!args.has('--no-capabilities')) result.capabilities = { tools: {} };
    if (!args.has('--no-server-info')) {
      result.serverInfo = args.has('--name-only')
        ? { name: 'fixture' }
        : { name: 'fixture', version: '1.0.0' };
    }
    send({ jsonrpc: '2.0', id: request.id, result });
    if (args.has('--exit-after-init')) process.exit(0);
    return;
  }
  if (request.method === 'notifications/initialized') return;
  if (request.method === 'tools/list') {
    if (args.has('--exit-on-tools')) process.exit(0);
    if (args.has('--bad-tools')) {
      send({ jsonrpc: '2.0', id: request.id, result: { tools: 'nope' } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: request.id,
      result: {
        tools: [
          { name: 'echo', description: 'Echo text', inputSchema: { type: 'object' } },
          { name: 'no_desc' },
          { description: 'missing name' },
          { name: 'fail', description: 'Returns an error result' },
          { name: 'structured', description: 'Returns structured content' },
          { name: 'rpc_error', description: 'Returns a JSON-RPC error' },
        ],
      },
    });
    return;
  }
  if (request.method === 'tools/call') {
    const name = request.params?.name ?? '';
    if (name === 'rpc_error') {
      send({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'boom rpc' } });
      return;
    }
    if (name === 'rpc_error_nomsg') {
      send({ jsonrpc: '2.0', id: request.id, error: {} });
      return;
    }
    if (name === 'fail') {
      send({
        jsonrpc: '2.0',
        id: request.id,
        result: { isError: true, content: [{ type: 'text', text: 'boom' }] },
      });
      return;
    }
    if (name === 'structured') {
      send({ jsonrpc: '2.0', id: request.id, result: { structuredContent: { ok: true } } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: request.id,
      result: {
        content: [
          { type: 'text', text: 'echo:' + JSON.stringify(request.params?.arguments ?? {}) },
        ],
      },
    });
  }
});
