import {
  askDeepWiki,
  callMcpTool,
  extractMcpText,
  listMcpTools,
  probeMcpServer,
  readDeepWikiContents,
  readDeepWikiStructure,
  searchCloudflareDocs,
  type McpClientOptions,
  type McpProbeResult,
  type McpToolOptions,
} from './client.ts';
import {
  runCloudflareConnectionAudit,
  type CloudflareInventory,
  type DnsLookup,
  type ProbeTarget,
} from './cloudflare-audit.ts';
import { findMcpServer, mcpStatusView, resolveMcpServers } from './registry.ts';
import type { McpEnv, McpServerStatusView } from './types.ts';

export interface McpCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  env?: McpEnv;
  fetch?: typeof fetch;
  timeoutMs?: number;
  auditTargets?: readonly ProbeTarget[];
  auditInventory?: CloudflareInventory | null;
  auditInventoryPath?: string;
  auditR2Freshness?: unknown;
  auditDnsLookup?: DnsLookup;
}

export function mcpHelpText(): string {
  return [
    'Usage: bun mcp-cli.ts <command> [options]',
    '       bun run audit -- mcp <command> [options]',
    '',
    'Commands:',
    '  status [--probe] [--json]      Show configured MCP servers (DeepWiki, GitHub, Cloudflare, Docs, BookDeskOps, custom)',
    '  tools <server>                 List tools exposed by an MCP server',
    '  call <server> <tool> [json]    Call an MCP tool with a JSON object of arguments',
    '  ask <owner/repo> <question>    Ask DeepWiki a question about a GitHub repository',
    '  wiki <owner/repo> [mode]       Read DeepWiki structure (default) or contents for a repository',
    '  docs <query>                   Search Cloudflare Docs MCP (no token needed)',
    '  audit [--json]                 Run cross-domain infra, DNS, Access & tunnel connection audit',
    '  help, --help                   Show this help',
    '',
    'Configuration:',
    '  DeepWiki is enabled by default (https://mcp.deepwiki.com/mcp).',
    '  Cloudflare Docs is auth-free by default (https://docs.mcp.cloudflare.com/mcp).',
    '  GitHub:     GITHUB_TOKEN (or GH_TOKEN / MCP_GITHUB_TOKEN), optional MCP_GITHUB_URL',
    '  Cloudflare: CLOUDFLARE_API_TOKEN, optional MCP_CLOUDFLARE_URL, CLOUDFLARE_ACCOUNT_ID',
    '  BookDeskOps Ops MCP: BOOKDESKOPS_CF_ACCESS_CLIENT_ID + _SECRET (or CF_ACCESS_CLIENT_ID/_SECRET)',
    '                       Cloudflare Access service token headers, or MCP_BOOKDESKOPS_TOKEN',
    '  BookDeskOps MCP Portal: MCP_BOOKDESKOPS_PORTAL_TOKEN or the CF Access service token envs above',
    '  Custom:     MCP_SERVERS JSON array/object of { id, url | command, args, tokenEnv, headerEnvs, ... }',
    '',
    'Examples:',
    '  bun mcp-cli.ts status --probe',
    '  bun mcp-cli.ts tools deepwiki',
    '  bun mcp-cli.ts ask facebook/react "How does the reconciler work?"',
    '  bun mcp-cli.ts call github get_me',
    '',
  ].join('\n');
}

function formatCliError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatStatusLine(server: McpServerStatusView, probe?: McpProbeResult): string {
  const detail = probe
    ? probe.ok
      ? 'probe=ready tools=' + (probe.toolCount ?? 0) + ' ' + probe.latencyMs + 'ms'
      : 'probe=' + probe.status + (probe.error ? ' (' + probe.error + ')' : '')
    : server.status + (server.statusDetail ? ' (' + server.statusDetail + ')' : '');
  return server.id.padEnd(12) + ' ' + server.transport.padEnd(5) + ' ' + detail + '  ' + server.endpoint;
}

export async function runMcpCli(
  argv: readonly string[] = [],
  io: Partial<McpCliIo> = {},
): Promise<number> {
  const out = io.out ?? ((line: string) => console.log(line));
  const err = io.err ?? ((line: string) => console.error(line));
  const env = io.env;
  const clientOptions: McpClientOptions = {
    fetch: io.fetch,
    timeoutMs: io.timeoutMs,
  };
  const toolOptions: McpToolOptions = {
    env,
    fetch: io.fetch,
    timeoutMs: io.timeoutMs,
  };
  const command = (argv[0] ?? '').toLowerCase();
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    out(mcpHelpText());
    return command ? 0 : 1;
  }

  if (command === 'status') {
    const flags = new Set(argv.slice(1).map((arg) => arg.toLowerCase()));
    const shouldProbe = flags.has('--probe');
    const asJson = flags.has('--json');
    const servers = resolveMcpServers(env);
    let probes: McpProbeResult[] = [];
    if (shouldProbe) {
      probes = await Promise.all(
        servers.map((server) => probeMcpServer(server, clientOptions)),
      );
    }
    if (asJson) {
      const payload = servers.map((server, index) => {
        const view = mcpStatusView(server);
        const probe = probes[index];
        return probe ? { ...view, probe } : view;
      });
      out(JSON.stringify({ servers: payload }, null, 2));
      return 0;
    }
    out('MCP servers:');
    for (let index = 0; index < servers.length; index += 1) {
      out('  ' + formatStatusLine(mcpStatusView(servers[index]!), probes[index]));
    }
    return 0;
  }

  if (command === 'tools') {
    const serverId = argv[1];
    if (!serverId) {
      err('Usage: bun mcp-cli.ts tools <server>');
      return 1;
    }
    const server = findMcpServer(serverId, env);
    if (!server) {
      err('Unknown MCP server: ' + serverId);
      return 1;
    }
    try {
      const result = await listMcpTools(server, clientOptions);
      const info = result.serverInfo
        ? ' (' +
          [result.serverInfo.name, result.serverInfo.version].filter(Boolean).join(' ') +
          ')'
        : '';
      out('Tools on ' + result.server + info + ': ' + result.tools.length);
      for (const tool of result.tools) {
        out('  ' + tool.name + (tool.description ? ' - ' + tool.description : ''));
      }
      return 0;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  if (command === 'call') {
    const serverId = argv[1];
    const toolName = argv[2];
    const rawArgs = argv[3];
    if (!serverId || !toolName) {
      err('Usage: bun mcp-cli.ts call <server> <tool> [json-args]');
      return 1;
    }
    let args: Record<string, unknown> = {};
    if (rawArgs !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawArgs);
      } catch {
        err('Invalid JSON arguments: ' + rawArgs);
        return 1;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        err('Tool arguments must be a JSON object');
        return 1;
      }
      args = parsed as Record<string, unknown>;
    }
    const server = findMcpServer(serverId, env);
    if (!server) {
      err('Unknown MCP server: ' + serverId);
      return 1;
    }
    try {
      const result = await callMcpTool(server, toolName, args, clientOptions);
      const text = extractMcpText(result);
      if (result.isError) {
        err(text || 'MCP tool returned an error');
        return 1;
      }
      out(text || JSON.stringify(result, null, 2));
      return 0;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  if (command === 'ask') {
    const repo = argv[1];
    const question = argv.slice(2).join(' ').trim();
    if (!repo || !question) {
      err('Usage: bun mcp-cli.ts ask <owner/repo> <question>');
      return 1;
    }
    try {
      out(await askDeepWiki(repo, question, toolOptions));
      return 0;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  if (command === 'wiki') {
    const repo = argv[1];
    const mode = (argv[2] ?? 'structure').toLowerCase();
    if (!repo) {
      err('Usage: bun mcp-cli.ts wiki <owner/repo> [structure|contents]');
      return 1;
    }
    if (mode !== 'structure' && mode !== 'contents') {
      err('Unknown wiki mode: ' + mode + ' (expected structure or contents)');
      return 1;
    }
    try {
      out(
        mode === 'structure'
          ? await readDeepWikiStructure(repo, toolOptions)
          : await readDeepWikiContents(repo, toolOptions),
      );
      return 0;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  if (command === 'docs') {
    const query = argv.slice(1).join(' ').trim();
    if (!query) {
      err('Usage: bun mcp-cli.ts docs <query>');
      return 1;
    }
    try {
      const chunks = await searchCloudflareDocs(query, toolOptions);
      for (const c of chunks.slice(0, 5)) {
        out('• ' + c.title + (c.url ? ' — ' + c.url : ''));
        out('  ' + c.text.replace(/\s+/g, ' ').slice(0, 320));
      }
      return 0;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  if (command === 'audit') {
    const asJson = argv.slice(1).some((a) => a.toLowerCase() === '--json');
    try {
      const report = await runCloudflareConnectionAudit({
        env,
        fetch: io.fetch,
        timeoutMs: io.timeoutMs,
        targets: io.auditTargets,
        inventory: io.auditInventory,
        cachedInventoryPath: io.auditInventoryPath,
        r2Freshness: io.auditR2Freshness,
        dnsLookup: io.auditDnsLookup,
      });
      if (asJson) {
        out(JSON.stringify(report, null, 2));
        return 0;
      }
      const s = report.summary;
      out(
        `Connection audit (${s.inventorySource}): hosts=${s.hostsProbed} dnsOk=${s.dnsOkCount} protected=${s.cfAccessProtectedCount} | findings critical=${s.criticalCount} high=${s.highCount} medium=${s.mediumCount} info=${s.infoCount} (${s.durationMs}ms)`,
      );
      for (const f of report.findings) {
        out(`  [${f.severity.toUpperCase()}] ${f.domain} — ${f.title}`);
        out(`      ${f.detail}`);
        out(`      Fix: ${f.recommendation}`);
      }
      return report.summary.criticalCount > 0 ? 2 : 0;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  err('Unknown MCP command: ' + command + '. Run "bun mcp-cli.ts --help".');
  return 1;
}
