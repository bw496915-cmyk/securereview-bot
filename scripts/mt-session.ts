import { resolveManagerToolsDomainScope } from '../src/audit/manager-tools-contract.ts';
import {
  checkManagerToolsSession,
  clearStoredManagerToolsSession,
  getManagerToolsAuthStatusAsync,
  inspectManagerToolsEnvMetadata,
  type ManagerToolsDomain,
  probeManagerToolsSession,
  pruneManagerToolsSessions,
  signInManagerTools,
} from '../src/mcp/manager-tools-session.ts';
import type { McpEnv } from '../src/mcp/types.ts';

/**
 * Local CLI for LinePros Manager Tools session management:
 *   - LinePros Live        (plive.sportswidgets.pro, aliases plive/live/gslive)
 *   - LinePros Props & SGP (ppm.sportswidgets.pro,   aliases ppm/prematch/gsbuilder)
 * Reads credentials strictly from gitignored `.env.local` (never from CLI arguments or
 * stdout logs) and persists ONLY session state (never passwords) to `data/mt-sessions.json`.
 *
 * Usage:
 *   bun scripts/mt-session.ts status   [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts diagnose [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts login    [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts check    [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts probe    [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts prune    [--dry-run] [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts logout   [--domain=all|plive|ppm]
 */

export interface MtSessionCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  env?: McpEnv;
  fetch?: typeof fetch;
}

const USAGE_TEXT =
  'Usage: bun scripts/mt-session.ts <status|diagnose|login|check|probe|prune|logout> [--dry-run] [--domain=gslive|gsbuilder|all]';

export async function runMtSessionCli(
  argv: readonly string[],
  io: MtSessionCliIo = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
): Promise<number> {
  const args = [...argv];
  const action = (args[0] ?? 'status').toLowerCase();
  if (action === '--help' || action === '-h' || action === 'help') {
    io.out(USAGE_TEXT);
    return 0;
  }
  const dryRun = args.includes('--dry-run');
  const domainFlag =
    args.find((a) => a.startsWith('--domain='))?.slice('--domain='.length) ?? 'all';
  const domainArg = resolveManagerToolsDomainScope(domainFlag);

  if (!domainArg) {
    io.err(
      `Invalid --domain value: ${domainFlag} (expected all | plive | ppm | gslive | gsbuilder | live | prematch)`,
    );
    return 1;
  }

  const domains: ManagerToolsDomain[] = domainArg === 'all' ? ['gslive', 'gsbuilder'] : [domainArg];
  const env = io.env ?? process.env;
  const fetchImpl = io.fetch;

  if (action === 'status') {
    const status = await Promise.all(domains.map((d) => getManagerToolsAuthStatusAsync(d, env)));
    io.out(JSON.stringify({ action, status }, null, 2));
    return 0;
  }
  if (action === 'diagnose') {
    const report = await Promise.all(
      domains.map(async (d) => ({
        status: await getManagerToolsAuthStatusAsync(d, env),
        env: inspectManagerToolsEnvMetadata(d, env),
      })),
    );
    io.out(JSON.stringify({ action, domains: report }, null, 2));
    return 0;
  }
  if (action === 'login') {
    const results = await Promise.all(
      domains.map((d) => signInManagerTools(d, { env, fetch: fetchImpl })),
    );
    io.out(JSON.stringify({ action, results }, null, 2));
    return results.some((r) => !r.ok) ? 1 : 0;
  }
  if (action === 'check') {
    const checks = await Promise.all(
      domains.map((d) => checkManagerToolsSession(d, { env, fetch: fetchImpl })),
    );
    io.out(JSON.stringify({ action, checks }, null, 2));
    return checks.some((c) => !c.authenticated) ? 1 : 0;
  }
  if (action === 'probe') {
    const probes = await Promise.all(
      domains.map((d) => probeManagerToolsSession(d, { env, fetch: fetchImpl, autoRefresh: true })),
    );
    io.out(JSON.stringify({ action, probes }, null, 2));
    return probes.some((p) => !p.authenticated) ? 1 : 0;
  }
  if (action === 'prune') {
    const results = await pruneManagerToolsSessions(domains, {
      dryRun,
      env,
      fetch: fetchImpl,
    });
    io.out(JSON.stringify({ action: 'prune', dryRun, results }, null, 2));
    return 0;
  }
  if (action === 'logout' || action === 'clear') {
    await clearStoredManagerToolsSession(domainArg, env);
    io.out(JSON.stringify({ action: 'logout', cleared: domainArg }, null, 2));
    return 0;
  }
  io.err(`Unknown action: ${action}\n${USAGE_TEXT}`);
  return 1;
}

if (import.meta.main) {
  process.exit(await runMtSessionCli(process.argv.slice(2)));
}
