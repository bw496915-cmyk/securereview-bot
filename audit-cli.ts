import { join, resolve } from 'node:path';

import { AUDIT_DEFAULTS, createAuditOptions } from './src/audit/config.ts';
import { ansiPaint } from './src/audit/domain-art.ts';
import { AUDIT_DOMAIN_BRANDING, AUDIT_DOMAIN_LIST } from './src/audit/domains.ts';
import type { runAudit as RunAuditFn } from './src/audit/run.ts';
import type { AuditOptions } from './src/audit/types.ts';
import { resolveAuditPaths } from './src/core/audit-paths.ts';

const WORKSPACE_ROOT =
  /^B:\\~BUN/i.test(import.meta.dir) || import.meta.dir.startsWith('/$bunfs')
    ? process.cwd()
    : import.meta.dir;

interface ParsedArgs {
  options: Partial<AuditOptions> & { dataDir?: string; outDir?: string };
  watch: boolean;
  help: boolean;
  failOnReconciliation: boolean;
}

function parseTime(value: string): number {
  if (/^\d+(\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) throw new Error('Invalid timestamp: ' + value);
    return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : Math.floor(numeric);
  }
  const millis = Date.parse(value);
  if (!Number.isFinite(millis)) throw new Error('Invalid ISO timestamp: ' + value);
  return Math.floor(millis / 1000);
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined) throw new Error('Missing value for ' + flag);
  return value;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const options: ParsedArgs['options'] = {};
  let watch = false;
  let help = false;
  let failOnReconciliation = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--watch') {
      watch = true;
    } else if (arg === '--fail-on-reconciliation') {
      failOnReconciliation = true;
    } else if (arg === '--data-dir') {
      options.dataDir = requireValue(argv, index, arg);
      index += 1;
    } else if (arg === '--out-dir') {
      options.outDir = requireValue(argv, index, arg);
      index += 1;
    } else if (arg === '--gsbuilder-dir' || arg === '--ppm-dir') {
      const dir = requireValue(argv, index, arg);
      options.gsBuilderDir = dir;
      options.ppmDir = dir;
      index += 1;
    } else if (arg === '--fantasy402-dir' || arg === '--f402-dir') {
      options.fantasy402Dir = requireValue(argv, index, arg);
      index += 1;
    } else if (arg === '--r2-dir') {
      options.r2Dir = requireValue(argv, index, arg);
      index += 1;
    } else if (arg === '--from') {
      options.from = parseTime(requireValue(argv, index, arg));
      index += 1;
    } else if (arg === '--to') {
      options.to = parseTime(requireValue(argv, index, arg));
      index += 1;
    } else if (arg === '--report-from') {
      options.reportFrom = parseTime(requireValue(argv, index, arg));
      index += 1;
    } else if (arg === '--report-to') {
      options.reportTo = parseTime(requireValue(argv, index, arg));
      index += 1;
    } else if (arg === '--min-player') {
      options.minTicketsForPlayer = Number(requireValue(argv, index, arg));
      index += 1;
    } else if (arg === '--min-market') {
      options.minTicketsForMarket = Number(requireValue(argv, index, arg));
      index += 1;
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  return { options, watch, help, failOnReconciliation };
}

export function helpText(): string {
  return [
    'Usage: bun audit-cli.ts [options]',
    '       bun audit-cli.ts new-domain <id> [domain options]',
    '       bun audit-cli.ts mcp <status|tools|call|ask|wiki|docs|audit> [options]',
    '       bun audit-cli.ts codehealth [all|branding|collisions|slow|deps] [--json|--format json] [--max-findings=N] [--check]',
    '       bun audit-cli.ts deps [--root <dir>] [--json] [--check] [--strict] [--no-pm] [--live-audit]',
    '       bun audit-cli.ts deadcode [--root <dir>] [--json] [--check] [--strict] [--no-tsc] [--include-test-only]',
    '',
    'Options:',
    '  --data-dir <path>       Directory containing gsLive bets-*.json, mt-meta.json, events-*.json (default: data/gslive)',
    '  --out-dir <path>        Output directory (default: reports/audit/latest)',
    '  --gsbuilder-dir <path>  Optional directory containing gsBuilder (PPM) bet-report*.csv exports (default: data/ppm)',
    '  --ppm-dir <path>        Backward-compatible alias for --gsbuilder-dir',
    '  --fantasy402-dir <path> Directory with fantasy402 live-bundle.json or live-wagers/kpis JSON (default: data/fantasy402)',
    '  --f402-dir <path>       Backward-compatible alias for --fantasy402-dir',
    '  --r2-dir <path>         Directory with R2 sidecar snapshots (customer-patterns, wagers-by-state, customer-profiles-harvest; default: data/r2)',
    '  --from <iso|unix>    Optional analysis-window start',
    '  --to <iso|unix>      Optional analysis-window end',
    '  --report-from <iso|unix>  Report snapshot window start for reconciliation',
    '  --report-to <iso|unix>    Report snapshot window end for reconciliation',
    '  --min-player <n>     Minimum tickets for player FDR testing (default: ' +
      AUDIT_DEFAULTS.minTicketsForPlayer +
      ')',
    '  --min-market <n>     Minimum tickets for market tests (default: ' +
      AUDIT_DEFAULTS.minTicketsForMarket +
      ')',
    '  --watch              Re-run when input files change',
    '  --fail-on-reconciliation  Exit with code 2 when player or summary reconciliation has mismatches',
    '  --help, -h           Show this help',
    '',
    'Domain adapters:',
    '  Registered domains: ' +
      AUDIT_DOMAIN_LIST.map((spec) => {
        const plain = spec.id + ' (/' + spec.id + ')';
        if (!process.stdout.isTTY) return plain;
        const accent = AUDIT_DOMAIN_BRANDING[spec.id]?.accent ?? '#ffffff';
        return ansiPaint(spec.emoji + ' ' + plain, accent);
      }).join(', '),
    '  new-domain <id>      Scaffold an adapter + test and register it in src/audit/domains.ts',
    '                       (same as "bun scripts/new-domain.ts <id>")',
    '  new-domain --help    Show scaffold options (--label, --host, --origin, --emoji, --accent, --aliases, --dry-run, ...)',
    '',
    'MCP integrations:',
    '  mcp status [--probe] [--json]  Show DeepWiki, GitHub, Cloudflare and custom MCP servers',
    '  mcp tools <server>             List tools exposed by an MCP server',
    '  mcp call <server> <tool> [json]  Call an MCP tool',
    '  mcp ask <owner/repo> <question>  Ask DeepWiki about a GitHub repository',
    '  mcp wiki <owner/repo> [mode]   Read DeepWiki structure or contents',
    '  mcp --help                     Show MCP CLI help and env configuration',
    '',
    'Canonical profiling & 19-dimension slice analytics:',
    '  slices [dimension] [options]   Query 19-dim period/market/latency/value slices (--help for flags)',
    '  profile <playerId> [--exact]   Inspect cross-domain canonical sibling profile & slices',
    '  profile --mode <top|multi|clv|ev|latency|slippage>  List canonical player leaderboard',
    '',
    'Examples:',
    '  bun audit-cli.ts --data-dir "data/gslive" --out-dir "reports/audit/latest"',
    '  bun audit-cli.ts new-domain gspoker --label "gsPoker" --host poker.sportswidgets.pro',
    '',
  ].join('\n');
}

function logSummary(outputs: Awaited<ReturnType<typeof RunAuditFn>>): void {
  const { summary } = outputs;
  console.log('Audit complete');
  console.log(
    '  tickets: ' +
      summary.tickets +
      ' | settled: ' +
      summary.settledTickets +
      ' | scored: ' +
      summary.scoredTickets,
  );
  console.log(
    '  players scored: ' +
      summary.scoredPlayers +
      ' | player alerts: ' +
      summary.playerAlerts +
      ' | agents: ' +
      summary.agentCount,
  );
  console.log(
    '  evidence rows: ' +
      summary.playerEvidenceRows +
      ' | dossiers: ' +
      summary.dossierCount +
      ' | pricing exceptions: ' +
      summary.pricingExceptions +
      ' | deterministic issues: ' +
      summary.deterministicIssues,
  );
  console.log(
    '  forensic rows: ' +
      summary.forensicRows +
      ' | linkage rows: ' +
      summary.accountLinkageRows +
      ' | reconciliation diagnostics: ' +
      summary.reconciliationDiagnosticRows,
  );
  console.log(
    '  statistics rows: ' +
      summary.statisticsRows +
      ' | summary recon segments: ' +
      summary.summaryReconciliationSegments +
      ' | summary recon mismatches: ' +
      summary.summaryReconciliationMismatches,
  );
  console.log(
    '  pattern rows: ' +
      summary.patternRows +
      ' | replay cutoffs: ' +
      summary.replayCutoffs +
      ' | replay alerts: ' +
      summary.replayAlertInstances +
      ' | replay snapshots: ' +
      summary.replaySnapshotRows,
  );
  console.log(
    '  pattern model backtest AUC: ' +
      summary.predictionBacktestAuc.toFixed(3) +
      ' | snapshot model backtest AUC: ' +
      summary.snapshotPredictionBacktestAuc.toFixed(3),
  );
  console.log(
    '  settlement coverage: ' +
      summary.settlementCovered +
      '/' +
      summary.settlementLegs +
      ' (' +
      (summary.settlementCoverageRate * 100).toFixed(1) +
      '%) | settlement mismatches: ' +
      summary.settlementMismatches,
  );
  console.log(
    '  CLV snapshots: ' +
      summary.clvSnapshots +
      ' | CLV matched legs: ' +
      summary.clvMatchedLegs +
      ' | CLV coverage: ' +
      (summary.clvCoverageRate * 100).toFixed(1) +
      '% | avg CLV: ' +
      (summary.clvAverage * 100).toFixed(2) +
      '%',
  );
  console.log(
    '  market registry: ' +
      summary.registryTemplates +
      ' templates | observed markets: ' +
      summary.registryObservedMarkets +
      ' | supported: ' +
      summary.registrySupportedObservedMarkets +
      ' | unsupported: ' +
      summary.registryUnsupportedObservedMarkets,
  );
  if ((summary.ppmLegs ?? 0) > 0) {
    console.log(
      '  gsBuilder (PPM) domain: ' +
        summary.ppmLegs +
        ' legs | ' +
        summary.ppmTickets +
        ' tickets | ' +
        summary.ppmPlayers +
        ' players (' +
        summary.ppmOverlapPlayers +
        ' overlap) | +EV legs: ' +
        summary.ppmPositiveEvLegs +
        ' | sharp: ' +
        summary.ppmSharpCandidates +
        ' | co-bet/IP links: ' +
        (summary.ppmCoBetLinks ?? 0) +
        ' (ded-IP: ' +
        (summary.ppmDedicatedIpLinks ?? 0) +
        ') | issues: ' +
        summary.ppmIssues,
    );
  }
  if ((summary.fantasy402Wagers ?? 0) > 0 || (summary.fantasy402Customers ?? 0) > 0) {
    const f = summary.domains?.fantasy402;
    console.log(
      '  fantasy402 domain: ' +
        summary.fantasy402Wagers +
        ' wagers | ' +
        summary.fantasy402Customers +
        ' customers (' +
        (f?.overlapPlayers ?? 0) +
        ' 3-way overlap) | flags: ' +
        summary.fantasy402Flags +
        ' | cross-domain flagged: ' +
        (f?.crossDomainFlaggedPlayers ?? 0) +
        ' | cross-writer wagers: ' +
        (f?.crossWriterWagers ?? 0) +
        ' | multi-domain players: ' +
        (summary.crossDomainMultiDomainPlayers ?? 0),
    );
  }
  console.log(
    '  betlog meta & pull-in: custom PLAYER_* profiles: ' +
      (summary.customPlayerProfiles ?? 0) +
      ' (switched: ' +
      (summary.profileSwitchPlayers ?? 0) +
      ') | elevated bot-delay (>=10s): ' +
      (summary.elevatedBotDelayPlayers ?? 0) +
      ' | cross-platform asymmetries: ' +
      (summary.crossPlatformAsymmetries ?? 0) +
      ' | trader action queue: ' +
      (summary.traderActionCount ?? 0) +
      ' (immediate: ' +
      (summary.immediateActionCount ?? 0) +
      ') | supp confirm: ' +
      (summary.supplementalConfirmLegs ?? 0) +
      ' (rejected: ' +
      (summary.supplementalRejectedLegs ?? 0) +
      ')',
  );
  if (outputs.profilingReport) {
    const ps = outputs.profilingReport.summary;
    const p50 =
      ps.latency.gsLive.medianAcceptSec !== null
        ? ps.latency.gsLive.medianAcceptSec.toFixed(2) + 's'
        : '—';
    const p90 =
      ps.latency.gsLive.p90AcceptSec !== null
        ? ps.latency.gsLive.p90AcceptSec.toFixed(2) + 's'
        : '—';
    console.log(
      '  canonical profiling: ' +
        ps.legs +
        ' legs (' +
        ps.gsLegs +
        ' gs / ' +
        ps.ppmLegs +
        ' ppm / ' +
        ps.f402Legs +
        ' f402 open) | ' +
        ps.canonicalPlayers +
        ' stems (' +
        ps.multiDomainPlayers +
        ' multi-domain) | gsLive accept p50/p90: ' +
        p50 +
        '/' +
        p90 +
        ' | R2 CLV stems: ' +
        ps.clvCoverage.profilesWithCustomerClv,
    );
  }
  console.log('  output: ' + summary.outDir);
}

export async function runCodehealthCli(argv: readonly string[], rootDir?: string): Promise<number> {
  let json = false;
  let check = false;
  let maxFindings: number | undefined;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '--json') {
      json = true;
      continue;
    }
    if (a === '--check') {
      check = true;
      continue;
    }
    if (a === '--format') {
      const fmt = argv[++i];
      if (!fmt || (fmt !== 'json' && fmt !== 'text')) {
        console.error('codehealth: --format must be "json" or "text"');
        return 2;
      }
      json = fmt === 'json';
      continue;
    }
    if (a.startsWith('--format=')) {
      const fmt = a.slice('--format='.length);
      if (fmt !== 'json' && fmt !== 'text') {
        console.error('codehealth: --format must be "json" or "text"');
        return 2;
      }
      json = fmt === 'json';
      continue;
    }
    if (a === '--max-findings') {
      const raw = argv[++i];
      if (raw === undefined) {
        console.error('codehealth: --max-findings requires a numeric value');
        return 2;
      }
      maxFindings = Number(raw);
      continue;
    }
    if (a.startsWith('--max-findings=')) {
      const raw = a.slice('--max-findings='.length);
      maxFindings = raw ? Number(raw) : Number.NaN;
      continue;
    }
    if (a.startsWith('--')) {
      console.error('codehealth: unknown flag ' + a);
      return 2;
    }
    positional.push(a);
  }
  if (positional.length > 1) {
    console.error('codehealth: unexpected extra positional argument ' + positional[1]);
    return 2;
  }
  const section = (positional[0] ?? 'all').toLowerCase();
  const [
    { formatCodebaseInsightsText, parseCodebaseInsightsOptions, queryCodebaseInsights },
    { formatCliLatencyBlock },
    { getRuntimeTelemetrySnapshot },
  ] = await Promise.all([
    import('./src/audit/codebase-insights.ts'),
    import('./src/core/diagnostics-telemetry-format.ts'),
    import('./src/core/runtime-telemetry.ts'),
  ]);
  const parsed = parseCodebaseInsightsOptions({
    section,
    maxFindings: maxFindings ?? 30,
  });
  if (!parsed.ok) {
    console.error('codehealth: ' + parsed.error);
    return 2;
  }
  try {
    const r = await queryCodebaseInsights(
      rootDir ? { ...parsed.options, rootDir } : parsed.options,
    );
    if (json) {
      console.log(JSON.stringify(r, null, 2));
    } else {
      console.log(formatCodebaseInsightsText(r));
      const snapshot = getRuntimeTelemetrySnapshot();
      if (snapshot) console.log('\n' + formatCliLatencyBlock(snapshot));
    }
    if (check) {
      const s = r.summary;
      // Intentionally excludes `blockingSyncFsFindings` (currently PID lock helpers in
      // `src/bot/instance-lock.ts`); collisions, branding conflicts, and cookie domain mutations fail.
      const failed =
        s.exactDefinitionCollisions > 0 ||
        s.caseInsensitiveCollisions > 0 ||
        s.brandingConstantConflicts > 0 ||
        s.brandTagCollisions > 0 ||
        s.cookieDomainMutations > 0 ||
        s.depsErrors > 0;
      if (failed) return 1;
    }
    return 0;
  } catch (err) {
    console.error(
      err instanceof Error ? err.message : 'codehealth failed with a non-Error rejection',
    );
    return 1;
  }
}

export async function runRunDiffCli(argv: readonly string[]): Promise<number> {
  let applyPatchPath: string | undefined;
  let wantJson = false;
  const filteredArgs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--apply-patch') {
      const next = argv[i + 1];
      if (!next) {
        console.error('Missing file path for --apply-patch');
        return 1;
      }
      applyPatchPath = resolve(next);
      i++;
    } else if (arg.startsWith('--apply-patch=')) {
      const val = arg.slice('--apply-patch='.length).trim();
      if (!val) {
        console.error('Missing file path for --apply-patch');
        return 1;
      }
      applyPatchPath = resolve(val);
    } else if (arg === '--json') {
      wantJson = true;
    } else if (arg === '--patch') {
      // Handled locally below; skip passing into parseArgs.
    } else {
      filteredArgs.push(arg);
    }
  }
  const parsed = parseArgs(filteredArgs);
  const {
    applyRunSummaryPatch,
    diffRunSummaries,
    formatRunSummaryDiffText,
    loadRunSummaryJson,
    previousRunSummaryDir,
    stableSummaryJson,
  } = await import('./src/audit/run-summary-diff.ts');
  const outDir = resolve(
    parsed.options.outDir ?? resolve(WORKSPACE_ROOT, 'reports', 'audit', 'latest'),
  );
  const prevPath = join(previousRunSummaryDir(outDir), 'run_summary.json');
  const latestPath = join(outDir, 'run_summary.json');
  try {
    if (applyPatchPath) {
      const [prev, patchText] = await Promise.all([
        loadRunSummaryJson(prevPath),
        Bun.file(applyPatchPath).text(),
      ]);
      const patched = applyRunSummaryPatch(stableSummaryJson(prev), patchText);
      console.log(patched);
      return 0;
    }
    const [prev, next] = await Promise.all([
      loadRunSummaryJson(prevPath),
      loadRunSummaryJson(latestPath),
    ]);
    const res = diffRunSummaries(prev, next);
    if (wantJson) {
      console.log(
        JSON.stringify(
          {
            ...res,
            stableSummaryJson: stableSummaryJson(prev),
            nextStableSummaryJson: stableSummaryJson(next),
          },
          null,
          2,
        ),
      );
      return 0;
    }
    console.log(formatRunSummaryDiffText(res));
    if (argv.includes('--patch')) {
      console.log(`\n(${res.hunkCount} hunks)\n` + res.patch);
    }
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'run-summary diff failed');
    return 1;
  }
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const command = argv[0]?.toLowerCase();
  if (command === 'new-domain' || command === 'newdomain') {
    const { runNewDomainCli } = await import('./scripts/new-domain.ts');
    return runNewDomainCli(argv.slice(1), 'bun audit-cli.ts new-domain');
  }
  if (command === 'mcp') {
    const { runMcpCli } = await import('./src/mcp/cli.ts');
    return runMcpCli(argv.slice(1));
  }
  if (command === 'slices' || command === 'slice') {
    const { runSlicesCli } = await import('./src/audit/profiling-cli.ts');
    return runSlicesCli(argv.slice(1));
  }
  if (command === 'profile' || command === 'profiles' || command === 'profiling') {
    const { runProfileCli } = await import('./src/audit/profiling-cli.ts');
    return runProfileCli(argv.slice(1));
  }
  if (command === 'lookalikes' || command === 'hidden') {
    const { runLookalikesCli } = await import('./src/audit/profiling-cli.ts');
    return runLookalikesCli(argv.slice(1));
  }
  if (command === 'codehealth' || command === 'code-insights' || command === 'insights') {
    return runCodehealthCli(argv.slice(1));
  }
  if (command === 'deps' || command === 'deps-audit' || command === 'pm-audit') {
    const { runAuditDepsCli } = await import('./scripts/audit-deps.ts');
    return runAuditDepsCli(argv.slice(1));
  }
  if (command === 'deadcode' || command === 'dead-code') {
    const { runAuditDeadCodeCli } = await import('./scripts/audit-dead-code.ts');
    return runAuditDeadCodeCli(argv.slice(1));
  }
  if (command === 'rundiff' || command === 'run-diff') {
    return runRunDiffCli(argv.slice(1));
  }
  if (command === 'help') {
    console.log(helpText());
    return 0;
  }
  const parsed = parseArgs(argv);
  if (parsed.help) {
    console.log(helpText());
    return 0;
  }

  const cliCwd = process.cwd();
  const resolveFlag = (value: string | undefined): string | undefined =>
    value === undefined ? undefined : resolve(cliCwd, value);
  const resolvedPaths = resolveAuditPaths({
    rootDir: WORKSPACE_ROOT,
    env: process.env,
    flags: {
      dataDir: resolveFlag(parsed.options.dataDir),
      gsBuilderDir: resolveFlag(parsed.options.gsBuilderDir),
      ppmDir: resolveFlag(parsed.options.ppmDir),
      fantasy402Dir: resolveFlag(parsed.options.fantasy402Dir),
      r2Dir: resolveFlag(parsed.options.r2Dir),
      outDir: resolveFlag(parsed.options.outDir),
    },
  });
  const dataDir = resolvedPaths.gsLiveDir;
  const isTempTestRun =
    dataDir.includes('betting-audit-test-') &&
    parsed.options.gsBuilderDir === undefined &&
    parsed.options.ppmDir === undefined;
  const defaultPpmDir = isTempTestRun ? undefined : resolvedPaths.ppmDir;
  const defaultF402Dir =
    dataDir.includes('betting-audit-test-') && parsed.options.fantasy402Dir === undefined
      ? undefined
      : resolvedPaths.fantasy402Dir;
  const defaultR2Dir =
    dataDir.includes('betting-audit-test-') && parsed.options.r2Dir === undefined
      ? undefined
      : resolvedPaths.r2Dir;

  const options = createAuditOptions({
    dataDir,
    outDir: resolvedPaths.outDir,
    gsBuilderDir: defaultPpmDir,
    ppmDir: defaultPpmDir,
    fantasy402Dir: defaultF402Dir,
    r2Dir: defaultR2Dir,
    from: parsed.options.from,
    to: parsed.options.to,
    reportFrom: parsed.options.reportFrom,
    reportTo: parsed.options.reportTo,
    minTicketsForPlayer: parsed.options.minTicketsForPlayer,
    minTicketsForMarket: parsed.options.minTicketsForMarket,
  });

  const [{ runAudit }, { snapshotPreviousRunSummary }] = await Promise.all([
    import('./src/audit/run.ts'),
    import('./src/audit/run-summary-diff.ts'),
  ]);

  if (!parsed.watch) {
    await snapshotPreviousRunSummary(options.outDir);
    const outputs = await runAudit(options);
    logSummary(outputs);
    if (parsed.failOnReconciliation && !outputs.summary.reconciliationGatePassed) {
      console.error('Reconciliation gate failed: report mismatches remain.');
      return 2;
    }
    return 0;
  }

  const { fingerprintInputFiles } = await import('./src/audit/load.ts');
  console.log('Watching ' + options.dataDir + ' for bet exports. Press Ctrl+C to stop.');
  const watchAbort = new AbortController();
  const stopWatch = (): void => {
    watchAbort.abort();
  };
  process.on('SIGINT', stopWatch);
  process.on('SIGTERM', stopWatch);
  let lastFingerprint = '';
  try {
    while (!watchAbort.signal.aborted) {
      let fingerprint = '';
      try {
        fingerprint = await fingerprintInputFiles(options.dataDir);
      } catch (error) {
        console.error('Watcher could not read data directory: ' + String(error));
      }
      if (fingerprint && fingerprint !== lastFingerprint) {
        lastFingerprint = fingerprint;
        try {
          await snapshotPreviousRunSummary(options.outDir);
          logSummary(await runAudit(options));
        } catch (error) {
          console.error('Audit failed: ' + String(error));
        }
      }
      if (watchAbort.signal.aborted) break;
      await new Promise<void>((resolveSleep) => {
        const timer = setTimeout(resolveSleep, 15_000);
        watchAbort.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolveSleep();
          },
          { once: true },
        );
      });
    }
    return 0;
  } finally {
    process.off('SIGINT', stopWatch);
    process.off('SIGTERM', stopWatch);
  }
}

if (import.meta.main) {
  runCli()
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
