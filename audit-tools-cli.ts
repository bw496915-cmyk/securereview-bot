import { join } from 'node:path';

import { AUDIT_TOOL_DEFINITIONS } from './src/audit/audit-tool-definitions.ts';
import { AuditToolInputError, callAuditTool } from './src/audit/audit-tools.ts';
import { type AuditBotStore, loadAuditBotStore } from './src/bot/store.ts';
import type { McpEnv } from './src/mcp/types.ts';

export interface AuditToolsCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  env?: McpEnv;
  store?: AuditBotStore;
  fetch?: typeof fetch;
}

export function auditToolsHelpText(): string {
  return [
    'Sportsbook & Telegram Audit Tools CLI (read-only)',
    '',
    'Usage:',
    '  bun audit-tools-cli.ts list [--json]',
    '  bun audit-tools-cli.ts schemas',
    '  bun audit-tools-cli.ts call <tool> [jsonArgs]',
    '',
    'Examples:',
    '  bun audit-tools-cli.ts list',
    '  bun audit-tools-cli.ts call overview',
    '  bun audit-tools-cli.ts call customer_base \'{"tier":"high","limit":10}\'',
    '  bun audit-tools-cli.ts call winners \'{"dimension":"channel","sortBy":"playerNetUsd"}\'',
    '  bun audit-tools-cli.ts call channel_domain \'{"domain":"fantasy402"}\'',
    '  bun audit-tools-cli.ts call wager_issues \'{"category":"past_posting","limit":10}\'',
    '  bun audit-tools-cli.ts call wager_issues \'{"category":"slow_feed"}\'',
    '  bun audit-tools-cli.ts call ip_lookup \'{"ip":"66.56.60.67"}\'',
    '  bun audit-tools-cli.ts call connection_health \'{"live":false}\'',
    '  bun audit-tools-cli.ts call manager_tools_session \'{"action":"status","domain":"plive"}\'',
    '  bun audit-tools-cli.ts call manager_tools_session \'{"action":"permissions","permissionKey":"users/find-user"}\'',
    '  bun audit-tools-cli.ts call manager_tools_contract \'{"topic":"session"}\'',
    '  bun audit-tools-cli.ts call manager_tools_contract \'{"topic":"id_lookup","wagerId":"2147483648"}\'',
    '  bun audit-tools-cli.ts call telegram_command \'{"command":"/anomalies copy"}\'',
    '',
    'Tools: ' + AUDIT_TOOL_DEFINITIONS.map((t) => t.name).join(', '),
    '',
    'Data dir: AUDIT_OUT_DIR env or reports/audit/latest. All tools are read-only.',
  ].join('\n');
}

export async function runAuditToolsCli(
  argv: readonly string[],
  io: AuditToolsCliIo,
): Promise<number> {
  const args = [...argv];
  const cmd = (args.shift() ?? '').trim().toLowerCase();

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    io.out(auditToolsHelpText());
    return cmd ? 0 : 1;
  }

  if (cmd === 'list' || cmd === 'schemas') {
    const asJson = cmd === 'schemas' || args.includes('--json');
    if (asJson) {
      io.out(JSON.stringify(AUDIT_TOOL_DEFINITIONS, null, 2));
    } else {
      io.out(AUDIT_TOOL_DEFINITIONS.map((t) => `${t.name}\n  ${t.description}`).join('\n\n'));
    }
    return 0;
  }

  if (cmd !== 'call') {
    io.err(`Unknown command "${cmd}". Run: bun audit-tools-cli.ts --help`);
    return 1;
  }

  const toolName = args.shift() ?? '';
  if (!toolName) {
    io.err('Usage: bun audit-tools-cli.ts call <tool> [jsonArgs]');
    return 1;
  }

  let parsedArgs: Record<string, unknown> = {};
  const rawJson = args.join(' ').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        io.err('jsonArgs must be a JSON object');
        return 1;
      }
      parsedArgs = parsed as Record<string, unknown>;
    } catch (error) {
      io.err('Invalid JSON args: ' + (error instanceof Error ? error.message : String(error)));
      return 1;
    }
  }

  try {
    const env = io.env ?? process.env;
    const outDir =
      env.AUDIT_OUT_DIR?.trim() || join(import.meta.dirname, 'reports', 'audit', 'latest');
    const store = io.store ?? (await loadAuditBotStore(outDir));
    const result = await callAuditTool(toolName, parsedArgs, {
      store,
      mcpEnv: env,
      fetch: io.fetch,
    });
    io.out(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    const message =
      error instanceof AuditToolInputError
        ? error.message
        : 'Tool failed: ' + (error instanceof Error ? error.message : String(error));
    io.err(message);
    return 1;
  }
}

if (import.meta.main) {
  const code = await runAuditToolsCli(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
  process.exit(code);
}
