import { resolveManagerToolsDomainScope } from '../src/audit/manager-tools-contract.ts';
import {
  checkManagerToolsSession,
  clearStoredManagerToolsSession,
  getManagerToolsAuthStatusAsync,
  type ManagerToolsDomain,
  probeManagerToolsSession,
  signInManagerTools,
} from '../src/mcp/manager-tools-session.ts';

/**
 * Local CLI for LinePros Manager Tools session management:
 *   - LinePros Live        (plive.sportswidgets.pro, aliases plive/live/gslive)
 *   - LinePros Props & SGP (ppm.sportswidgets.pro,   aliases ppm/prematch/gsbuilder)
 * Reads credentials strictly from gitignored `.env.local` (never from CLI arguments or
 * stdout logs) and persists ONLY session state (never passwords) to `data/mt-sessions.json`.
 *
 * Usage:
 *   bun scripts/mt-session.ts status [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts login  [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts check  [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts probe  [--domain=all|plive|ppm]
 *   bun scripts/mt-session.ts logout [--domain=all|plive|ppm]
 */

const args = process.argv.slice(2);
const action = (args[0] ?? 'status').toLowerCase();
const domainFlag = args.find((a) => a.startsWith('--domain='))?.slice('--domain='.length) ?? 'all';
const domainArg = resolveManagerToolsDomainScope(domainFlag);

if (!domainArg) {
  console.error(
    `Invalid --domain value: ${domainFlag} (expected all | plive | ppm | gslive | gsbuilder | live | prematch)`,
  );
  process.exit(1);
}

const domains: ManagerToolsDomain[] = domainArg === 'all' ? ['gslive', 'gsbuilder'] : [domainArg];

if (action === 'status') {
  const status = await Promise.all(domains.map((d) => getManagerToolsAuthStatusAsync(d)));
  console.log(JSON.stringify({ action, status }, null, 2));
} else if (action === 'login') {
  const results = await Promise.all(domains.map((d) => signInManagerTools(d)));
  console.log(JSON.stringify({ action, results }, null, 2));
  if (results.some((r) => !r.ok)) process.exit(1);
} else if (action === 'check') {
  const checks = await Promise.all(domains.map((d) => checkManagerToolsSession(d)));
  console.log(JSON.stringify({ action, checks }, null, 2));
  if (checks.some((c) => !c.authenticated)) process.exit(1);
} else if (action === 'probe') {
  const probes = await Promise.all(
    domains.map((d) => probeManagerToolsSession(d, { autoRefresh: true })),
  );
  console.log(JSON.stringify({ action, probes }, null, 2));
  if (probes.some((p) => !p.authenticated)) process.exit(1);
} else if (action === 'logout' || action === 'clear') {
  await clearStoredManagerToolsSession(domainArg);
  console.log(JSON.stringify({ action: 'logout', cleared: domainArg }, null, 2));
} else {
  console.error(
    `Unknown action: ${action}\nUsage: bun scripts/mt-session.ts <status|login|check|probe|logout> [--domain=gslive|gsbuilder|all]`,
  );
  process.exit(1);
}
