import {
  askDeepWiki,
  callBookdeskOpsTool,
  callMcpTool,
  executeCloudflareApi,
  extractMcpText,
  listMcpTools,
  listPortalServers,
  type McpClientOptions,
  type McpProbeResult,
  type McpToolOptions,
  probeMcpServer,
  readDeepWikiContents,
  readDeepWikiStructure,
  searchCloudflareApi,
  searchCloudflareDocs,
  searchPortalTools,
  togglePortalServer,
} from './client.ts';
import {
  type CloudflareInventory,
  type DnsLookup,
  type ProbeTarget,
  runCloudflareConnectionAudit,
} from './cloudflare-audit.ts';
import {
  CODE_MODE_TARGETS,
  type CodeModeRecipeParams,
  type CodeModeTarget,
  listCodeModeRecipes,
  runCodeModeRecipe,
} from './codemode.ts';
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
    '  cf <subcmd> [arg]              Cloudflare MCP hub (status|tools|docs <q>|search <js>|exec <js>|audit)',
    '  portal <subcmd> [arg]          Cloudflare MCP Portal (list|tools|toggle <id>|untoggle <id>)',
    '  codemode <list|run> [id]       Run read-only Code Mode recipes (portal.* / cf.* / customer.* / audit.* / domains.*)',
    '  sportsdesk <op> [arg]          SportsDesk / BookDeskOps R2 Ops MCP (freshness|gslive|pending|agents|wagers|search|patterns|describe|r2)',
    '  audit [--json]                 Run cross-domain infra, DNS, Access & tunnel connection audit',
    '  help, --help                   Show this help',
    '',
    'Server aliases: sportsdesk / sportsdeskmcp -> bookdeskops, portal -> bookdeskops-portal, cf -> cloudflare, cf-docs -> cloudflare-docs',
    '',
    'Configuration:',
    '  DeepWiki is enabled by default (https://mcp.deepwiki.com/mcp).',
    '  Cloudflare Docs is auth-free by default (https://docs.mcp.cloudflare.com/mcp).',
    '  GitHub:     GITHUB_TOKEN (or GH_TOKEN / MCP_GITHUB_TOKEN), optional MCP_GITHUB_URL',
    '  Cloudflare: CLOUDFLARE_API_TOKEN (or CF_API_TOKEN), optional MCP_CLOUDFLARE_URL, CLOUDFLARE_ACCOUNT_ID',
    '  BookDeskOps / SportsDesk Ops MCP: BOOKDESKOPS_CF_ACCESS_CLIENT_ID + _SECRET (or SPORTSDESK_CF_ACCESS_* / CF_ACCESS_*)',
    '                       Cloudflare Access service token headers, or MCP_BOOKDESKOPS_TOKEN / SPORTSDESK_MCP_TOKEN',
    '  BookDeskOps MCP Portal: MCP_BOOKDESKOPS_PORTAL_TOKEN / SPORTSDESK_PORTAL_TOKEN or the CF Access service token envs above',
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
  return (
    server.id.padEnd(12) + ' ' + server.transport.padEnd(5) + ' ' + detail + '  ' + server.endpoint
  );
}

export async function runMcpCli(
  argv: readonly string[] = [],
  io: Partial<McpCliIo> = {},
): Promise<number> {
  const out = io.out ?? ((line: string) => console.log(line));
  const err = io.err ?? ((line: string) => console.error(line));
  const env = io.env;
  const clientOptions: McpClientOptions = {
    env,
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
      probes = await Promise.all(servers.map((server) => probeMcpServer(server, clientOptions)));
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
        ? ' (' + [result.serverInfo.name, result.serverInfo.version].filter(Boolean).join(' ') + ')'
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

  if (
    command === 'sportsdesk' ||
    command === 'sportsdeskmcp' ||
    command === 'f402' ||
    command === 'ops' ||
    command === 'bookdeskops'
  ) {
    const op = (argv[1] ?? 'freshness').toLowerCase();
    const rest = argv.slice(2).filter((a) => a.toLowerCase() !== '--json');
    const tail = rest.join(' ').trim();
    const toolMap: Record<string, { tool: string; args: Record<string, unknown> }> = {
      freshness: { tool: 'ops_freshness_summary', args: {} },
      sla: { tool: 'ops_freshness_summary', args: {} },
      gslive: { tool: 'gslive_tally_summary', args: { includeCells: true } },
      tally: { tool: 'gslive_tally_summary', args: { includeCells: true } },
      pending: {
        tool: 'f402_pending_summary',
        args: { limit: 20, ...(tail ? { sport: tail.toUpperCase() } : {}) },
      },
      agents: {
        tool: 'agent_lookup',
        args: tail ? { query: tail, limit: 15 } : { limit: 15 },
      },
      wagers: {
        tool: 'wager_query',
        args: tail ? { customerId: tail, limit: 20 } : { limit: 20 },
      },
      search: {
        tool: 'wager_search',
        args: tail ? { customerId: tail, limit: 20 } : { limit: 20 },
      },
      patterns: {
        tool: 'customer_pattern_search',
        args: tail ? { query: tail, limit: 20 } : { limit: 20 },
      },
      describe: { tool: 'wager_describe', args: {} },
      r2: {
        tool: 'r2_list_reports',
        args: { ...(tail ? { prefix: tail } : {}), limit: 50 },
      },
    };
    const spec = toolMap[op];
    if (!spec) {
      err(
        'Unknown sportsdesk op: ' +
          op +
          ' (expected freshness|gslive|pending|agents|wagers|search|patterns|describe|r2)',
      );
      return 1;
    }
    try {
      const data = await callBookdeskOpsTool(spec.tool, spec.args, toolOptions);
      out(typeof data === 'string' ? data : JSON.stringify(data, null, 2));
      return 0;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  if (command === 'portal') {
    const sub = (argv[1] ?? 'list').toLowerCase();
    try {
      if (sub === 'list') {
        const res = await listPortalServers(toolOptions);
        out(JSON.stringify(res, null, 2));
        return 0;
      }
      if (sub === 'tools') {
        const code = argv.slice(2).join(' ').trim() || undefined;
        const res = await searchPortalTools(code, toolOptions);
        out(typeof res === 'string' ? res : JSON.stringify(res, null, 2));
        return 0;
      }
      if (sub === 'toggle' || sub === 'untoggle') {
        const target = argv[2] ?? '';
        if (!target) {
          err('Usage: bun mcp-cli.ts portal ' + sub + ' <server_id>');
          return 1;
        }
        const res = await togglePortalServer(target, sub, toolOptions);
        out(typeof res === 'string' ? res : JSON.stringify(res, null, 2));
        return 0;
      }
      err('Unknown portal subcommand: ' + sub + ' (expected list|tools|toggle|untoggle)');
      return 1;
    } catch (error) {
      err(formatCliError(error));
      return 1;
    }
  }

  if (command === 'cf' || command === 'cloudflare') {
    const sub = (argv[1] ?? 'status').toLowerCase();
    const tail = argv.slice(2).join(' ').trim();
    if (sub === 'status') {
      const cfServers = ['cloudflare', 'cloudflare-docs', 'bookdeskops-portal']
        .map((id) => findMcpServer(id, env))
        .filter((s): s is NonNullable<typeof s> => s !== undefined);
      const probes = await Promise.all(cfServers.map((s) => probeMcpServer(s, clientOptions)));
      out('Cloudflare MCP stack:');
      for (let i = 0; i < cfServers.length; i += 1) {
        out('  ' + formatStatusLine(mcpStatusView(cfServers[i]!), probes[i]));
      }
      return 0;
    }
    if (sub === 'tools') {
      const server = findMcpServer('cloudflare', env);
      if (!server) {
        err('cloudflare MCP server is not registered');
        return 1;
      }
      try {
        const result = await listMcpTools(server, clientOptions);
        out('Tools on cloudflare: ' + result.tools.length);
        for (const t of result.tools) {
          out('  ' + t.name + (t.description ? ' - ' + t.description : ''));
        }
        return 0;
      } catch (error) {
        err(formatCliError(error));
        return 1;
      }
    }
    if (sub === 'docs') {
      return await runMcpCli(['docs', ...argv.slice(2)], io);
    }
    if (sub === 'audit') {
      return await runMcpCli(['audit', ...argv.slice(2)], io);
    }
    if (sub === 'search' || sub === 'exec' || sub === 'execute') {
      if (!tail) {
        err('Usage: bun mcp-cli.ts cf ' + sub + ' <js-code>');
        return 1;
      }
      try {
        const res =
          sub === 'search'
            ? await searchCloudflareApi(tail, toolOptions)
            : await executeCloudflareApi(tail, toolOptions);
        out(typeof res === 'string' ? res : JSON.stringify(res, null, 2));
        return 0;
      } catch (error) {
        err(formatCliError(error));
        return 1;
      }
    }
    err('Unknown cf subcommand: ' + sub + ' (expected status|tools|docs|search|exec|audit)');
    return 1;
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

  if (command === 'codemode') {
    const sub = (argv[1] ?? 'list').toLowerCase();
    const rest = argv.slice(2);
    const asJson = rest.some((a) => a.toLowerCase() === '--json');
    const flagValue = (prefix: string): string | undefined => {
      const hit = rest.find((a) => a.startsWith(prefix));
      return hit ? hit.slice(prefix.length) : undefined;
    };
    if (sub === 'list') {
      const rawTarget = flagValue('--target=')?.toLowerCase();
      const target: CodeModeTarget | undefined = (CODE_MODE_TARGETS as readonly string[]).includes(
        rawTarget ?? '',
      )
        ? (rawTarget as CodeModeTarget)
        : undefined;
      const recipes = listCodeModeRecipes(target).map((r) => ({
        id: r.id,
        target: r.target,
        mode: r.mode,
        readOnly: r.readOnly,
        description: r.description,
      }));
      if (asJson) {
        out(JSON.stringify(recipes, null, 2));
      } else {
        for (const r of recipes) {
          out(`  ${r.id.padEnd(22)} [${r.target}/${r.mode}] ${r.description}`);
        }
      }
      return 0;
    }
    if (sub === 'run') {
      const recipeId = rest.find((a) => !a.startsWith('--'));
      if (!recipeId) {
        err(
          'Usage: bun mcp-cli.ts codemode run <recipeId> [--query=...] [--name=...] [--player=...] [--zone=...] [--zone-id=...] [--record-type=...] [--prefix=...] [--tier=...] [--rule=...] [--agent=...] [--domain=...] [--channel=...] [--category=...] [--code=...] [--dimension=...] [--scope-domain=...] [--policy=...] [--min-severity=...] [--min-score=...] [--min-domains=...] [--min-confidence=...] [--min-count=...] [--sort-by=...] [--sort-order=...] [--session-action=...] [--permission-key=...] [--params=<json>] [--limit=N] [--account=...] [--json]',
        );
        return 1;
      }
      const rawParams = flagValue('--params=');
      let baseParams: Record<string, unknown> = {};
      if (rawParams !== undefined) {
        try {
          const parsed: unknown = JSON.parse(rawParams);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            err('--params must be a JSON object');
            return 1;
          }
          baseParams = parsed as Record<string, unknown>;
        } catch (error) {
          err('Invalid --params JSON: ' + (error instanceof Error ? error.message : String(error)));
          return 1;
        }
      }
      const strFlag = (name: string): string | undefined => flagValue(`--${name}=`);
      const numFlag = (name: string): number | undefined => {
        const raw = flagValue(`--${name}=`);
        if (raw === undefined) return undefined;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : undefined;
      };
      const boolFlag = (name: string): boolean | undefined => {
        const raw = flagValue(`--${name}=`);
        if (raw === undefined) return undefined;
        if (raw === 'true' || raw === '1') return true;
        if (raw === 'false' || raw === '0') return false;
        return undefined;
      };
      const explicit: Partial<CodeModeRecipeParams> = {
        query: strFlag('query'),
        name: strFlag('name'),
        accountId: strFlag('account'),
        zone: strFlag('zone'),
        zoneId: strFlag('zone-id'),
        recordType: strFlag('record-type'),
        prefix: strFlag('prefix'),
        playerId: strFlag('player') ?? strFlag('player-id'),
        tier: strFlag('tier'),
        rule: strFlag('rule'),
        agent: strFlag('agent'),
        domain: strFlag('domain'),
        channel: strFlag('channel'),
        category: strFlag('category'),
        code: strFlag('code'),
        dimension: strFlag('dimension'),
        scopeDomain: strFlag('scope-domain'),
        policyProfile: strFlag('policy'),
        minSeverity: strFlag('min-severity'),
        sortBy: strFlag('sort-by'),
        sortOrder: strFlag('sort-order'),
        sessionAction: strFlag('session-action'),
        permissionKey: strFlag('permission-key'),
        minScore: numFlag('min-score'),
        minDomains: numFlag('min-domains'),
        minConfidence: numFlag('min-confidence'),
        minCount: numFlag('min-count'),
        offset: numFlag('offset'),
        limit: numFlag('limit'),
        includeRules: boolFlag('include-rules'),
        includeSessions: boolFlag('include-sessions'),
        includeSiblings: boolFlag('include-siblings'),
        unflaggedOnly: boolFlag('unflagged-only'),
        simulate: boolFlag('simulate'),
      };
      const flagParams = Object.fromEntries(
        Object.entries(explicit).filter(([, value]) => value !== undefined),
      );
      const params = { ...baseParams, ...flagParams } as CodeModeRecipeParams;
      const result = await runCodeModeRecipe(recipeId, params, toolOptions);
      if (!result.ok) {
        err(result.error ?? `Code Mode recipe ${recipeId} failed`);
        if (asJson) out(JSON.stringify(result, null, 2));
        return 1;
      }
      out(JSON.stringify(asJson ? result : result.data, null, 2));
      return 0;
    }
    err('Unknown codemode subcommand: ' + sub + ' (expected list|run)');
    return 1;
  }

  err('Unknown MCP command: ' + command + '. Run "bun mcp-cli.ts --help".');
  return 1;
}
