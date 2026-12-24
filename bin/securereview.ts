#!/usr/bin/env bun
import pkg from '../package.json' with { type: 'json' };
import { runDataCommand } from '../src/cli/data.ts';

function usage(): void {
  console.log(`securereview <command>

Commands:
  data status [--json] [--verbose]
                          Live source coverage vs stored snapshot
  data verify             Exit 0 only when all live core feeds are fresh
  data verify --strict    Also require available CLV and allowed scoring
  data rebuild            Rebuild audit artifacts from existing inputs
  data collect f402       Refresh Fantasy402 feed
  data collect r2         Refresh R2-derived feeds
  data watch [--interval-min <n>] [--once] [--collect f402|r2|gslive|gsbuilder]
                          Rebuild when local inputs change; --collect also fetches that feed
  data where              Print export steps for gsLive and PPM
  version                 Print version
  help                    Show this help

Environment:
  AUDIT_GSLIVE_DIR        gsLive bet files (bets-*.json, bundles; legacy: AUDIT_DATA_DIR)
  AUDIT_PPM_DIR           PPM exports (bet-report_*.csv, ppm-bets-*.csv; legacy: AUDIT_GSBUILDER_DIR)
  AUDIT_FANTASY402_DIR    F402 exports (default: data/fantasy402)
  AUDIT_OUT_DIR           Report output dir (default: reports/audit/latest)
`);
}

export async function runSecurereviewCli(argv: readonly string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'data':
      return runDataCommand(rest);
    case 'version':
    case '--version':
    case '-v':
      console.log(pkg.version);
      return 0;
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      usage();
      return 0;
    default:
      console.error(`Unknown command: ${cmd}\n`);
      usage();
      return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runSecurereviewCli(process.argv.slice(2));
}
