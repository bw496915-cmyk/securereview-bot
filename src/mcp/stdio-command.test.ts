import { describe, expect, test } from 'bun:test';

import { createMcpClient } from './client.ts';
import type { McpServerConnection } from './types.ts';

function stdioServer(overrides: Partial<McpServerConnection> = {}): McpServerConnection {
  return {
    id: 'missing-command',
    label: 'Missing command fixture',
    description: 'Missing stdio command fixture',
    transport: 'stdio',
    headers: {},
    command: 'definitely-not-a-real-mcp-command-xyz',
    args: [],
    env: {},
    status: 'ready',
    requiresToken: false,
    tokenEnvs: [],
    capabilities: [],
    source: 'custom',
    ...overrides,
  };
}

describe('MCP stdio command validation', () => {
  test('fails fast with not_ready when the command is not on PATH', async () => {
    const client = createMcpClient(stdioServer());
    try {
      await expect(client.initialize()).rejects.toMatchObject({
        code: 'not_ready',
        message: 'MCP stdio command not found: definitely-not-a-real-mcp-command-xyz',
      });
    } finally {
      client.close();
    }
  });

  test('resolves commands against the configured child environment PATH', async () => {
    const client = createMcpClient(
      stdioServer({
        command: 'definitely-not-a-real-mcp-command-xyz',
        env: { PATH: '' },
      }),
    );
    try {
      await expect(client.initialize()).rejects.toMatchObject({
        code: 'not_ready',
        message: 'MCP stdio command not found: definitely-not-a-real-mcp-command-xyz',
      });
    } finally {
      client.close();
    }
  });
});
