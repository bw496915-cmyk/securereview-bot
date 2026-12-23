import { resolve } from 'node:path';
import { loadAuditBotStore } from '../bot/store.ts';
import { queryPlayerProfile, querySliceAnalytics } from './audit-tools.ts';
import { explainWhySharp, findSharpLookalikes } from './lookalikes.ts';
import type { CrossDomainPlayerProfile } from './profiling-engine.ts';
import { SLICE_DIMENSIONS, SLICE_SORT_FIELDS, type SliceBreakdownRow } from './slice-analytics.ts';

function requireVal(argv: readonly string[], idx: number, flag: string): string {
  const v = argv[idx + 1];
  if (v === undefined) throw new Error(`Missing value for ${flag}`);
  return v;
}

function money(v: number): string {
  const abs = Math.abs(Math.round(v)).toLocaleString('en-US');
  return (v < 0 ? '-$' : '$') + abs;
}

function moneySigned(v: number): string {
  if (v > 0.005) return '+' + money(v);
  if (v < -0.005) return money(v);
  return '$0';
}

function fmtPct(v: number | null): string {
  return v === null || !Number.isFinite(v) ? '—' : (v * 100).toFixed(1) + '%';
}

function fmtBps(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const r = Math.round(v * 10) / 10;
  return (r > 0 ? '+' : '') + r.toFixed(1) + 'bps';
}

function fmtSec(v: number | null): string {
  return v === null || !Number.isFinite(v) ? '—' : v.toFixed(1) + 's';
}

const PROFILE_STRING_FIELDS = new Set([
  'playerId',
  'canonicalKey',
  'playerIds',
  'agents',
  'domains',
  'harvestContextType',
  'topSport',
  'topSubSport',
  'topPeriod',
  'topMarket',
  'topBetType',
  'topProfile',
]);

export function profileRowToJson(row: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (PROFILE_STRING_FIELDS.has(key)) {
      out[key] = value;
    } else if (value === '' || value === undefined || value === null) {
      out[key] = null;
    } else {
      const parsed = Number(value);
      out[key] = Number.isFinite(parsed) ? parsed : value;
    }
  }
  return out;
}

function padR(s: string, len: number): string {
  return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

function padL(s: string, len: number): string {
  return s.length >= len ? s.slice(0, len) : ' '.repeat(len - s.length) + s;
}

export function profilingCliHelpText(cmd: 'slices' | 'profile'): string {
  if (cmd === 'slices') {
    return [
      'Usage: bun audit-cli.ts slices [dimension] [options]',
      '',
      'Dimensions (' + SLICE_DIMENSIONS.length + '):',
      '  ' + SLICE_DIMENSIONS.join(', '),
      '',
      'Options:',
      '  --domain <all|gslive|gsbuilder|fantasy402>  Domain scope (default: all)',
      '  --sort <' + SLICE_SORT_FIELDS.join('|') + '>  Sort field (default: netUsd)',
      '  --order <desc|asc>                          Sort order (default: desc)',
      '  --sport <name>       --sub-sport <name>     --period <code/name>',
      '  --market <name>      --market-kind <kind>   --market-id <id>',
      '  --bet-type <type>    --profile <name>       --agent <agent>',
      '  --player <id>        --exact                Single player (disable sibling merge)',
      '  --min-count <n>      Minimum legs per slice (default: 5)',
      '  --limit <n>          Max rows (default: 20)',
      '  --out-dir <path>     Audit output directory (default: reports/audit/latest)',
      '  --json               Output structured JSON',
      '',
      'Examples:',
      '  bun audit-cli.ts slices sport_period --sort netUsd --limit 15',
      '  bun audit-cli.ts slices market_period --sport BASKETBALL --period Q1',
      '  bun audit-cli.ts slices profile --domain gslive --sort latencyP90',
    ].join('\n');
  }
  return [
    'Usage: bun audit-cli.ts profile <playerId> [--exact] [--out-dir <path>] [--json]',
    '       bun audit-cli.ts profile [--mode top|multi|clv|ev|latency|slippage] [--domain <id>] [--limit <n>] [--out-dir <path>] [--json]',
    '',
    'Examples:',
    '  bun audit-cli.ts profile EMM102',
    '  bun audit-cli.ts profile WINN58_0 --exact',
    '  bun audit-cli.ts profile --mode multi --limit 15',
    '  bun audit-cli.ts profile --mode clv --json',
  ].join('\n');
}

function defaultOutDir(explicit?: string): string {
  if (explicit) return resolve(explicit);
  const envOut = process.env.AUDIT_OUT_DIR?.trim();
  if (envOut) return resolve(envOut);
  return resolve(import.meta.dir, '..', '..', 'reports', 'audit', 'latest');
}

export async function runSlicesCli(argv: readonly string[]): Promise<number> {
  const input: Record<string, unknown> = {
    dimension: 'sport_period',
    scopeDomain: 'all',
    sortBy: 'netUsd',
    sortOrder: 'desc',
    minCount: 5,
    limit: 20,
    includeSiblings: true,
  };
  let outDirArg: string | undefined;
  let asJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === '--help' || a === '-h') {
      console.log(profilingCliHelpText('slices'));
      return 0;
    } else if (a === '--json') {
      asJson = true;
    } else if (a === '--exact') {
      input.includeSiblings = false;
    } else if (a === '--out-dir') {
      outDirArg = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--dimension' || a === '--dim') {
      input.dimension = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--domain' || a === '--scope') {
      input.scopeDomain = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--sort' || a === '--sort-by') {
      input.sortBy = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--order' || a === '--sort-order') {
      input.sortOrder = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--min-count') {
      input.minCount = Number(requireVal(argv, i, a));
      i += 1;
    } else if (a === '--limit') {
      input.limit = Number(requireVal(argv, i, a));
      i += 1;
    } else if (a === '--sport') {
      input.sport = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--sub-sport') {
      input.subSport = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--period') {
      input.period = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--market') {
      input.market = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--market-kind') {
      input.marketKind = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--market-id') {
      input.marketId = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--bet-type') {
      input.betType = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--profile') {
      input.profile = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--agent') {
      input.agent = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--player') {
      input.playerId = requireVal(argv, i, a);
      i += 1;
    } else if (!a.startsWith('-')) {
      input.dimension = a;
    } else {
      throw new Error(`Unknown slices option: ${a}`);
    }
  }

  const store = await loadAuditBotStore(defaultOutDir(outDirArg));
  const res = querySliceAnalytics(store, input);
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
    return 0;
  }

  const rows = (res.rows as SliceBreakdownRow[] | undefined) ?? [];
  console.log(
    `Slices [${String(res.dimension)}] domain=${String(res.scopeDomain)} sort=${String(res.sortBy)} (${String(res.sortOrder)}) | matched=${Number(res.matchedLegs ?? 0).toLocaleString('en-US')} legs across ${String(res.totalSlices)} slices`,
  );
  if (rows.length === 0) {
    console.log('No slices matched the current filters.');
    return 0;
  }
  console.log(
    [
      padR('SLICE', 30),
      padL('LEGS', 7),
      padL('PLRS', 6),
      padL('WIN%', 7),
      padL('NET USD', 11),
      padL('SLIP', 9),
      padL('PPM EV', 9),
      padL('CLV', 9),
      padL('p90', 7),
    ].join(' '),
  );
  console.log('-'.repeat(103));
  for (const r of rows) {
    console.log(
      [
        padR(r.label || r.sliceKey, 30),
        padL(String(r.legs), 7),
        padL(String(r.customers), 6),
        padL(r.settledLegs > 0 ? fmtPct(r.winRate) : 'OPEN', 7),
        padL(r.settledLegs > 0 ? moneySigned(r.playerNetUsd) : money(r.openRiskUsd), 11),
        padL(fmtBps(r.slippageAvgBps), 9),
        padL(fmtBps(r.evEdgeBps), 9),
        padL(fmtBps(r.customerClvBpsAvg), 9),
        padL(fmtSec(r.p90AcceptSec), 7),
      ].join(' '),
    );
  }
  return 0;
}

export async function runProfileCli(argv: readonly string[]): Promise<number> {
  let playerId = '';
  let includeSiblings = true;
  let mode = 'top';
  let domain = '';
  let limit = 15;
  let outDirArg: string | undefined;
  let asJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === '--help' || a === '-h') {
      console.log(profilingCliHelpText('profile'));
      return 0;
    } else if (a === '--json') {
      asJson = true;
    } else if (a === '--exact') {
      includeSiblings = false;
    } else if (a === '--out-dir') {
      outDirArg = requireVal(argv, i, a);
      i += 1;
    } else if (a === '--mode') {
      mode = requireVal(argv, i, a).toLowerCase();
      i += 1;
    } else if (a === '--domain') {
      domain = requireVal(argv, i, a).toLowerCase();
      i += 1;
    } else if (a === '--limit') {
      limit = Math.max(1, Math.min(200, Math.floor(Number(requireVal(argv, i, a)))));
      i += 1;
    } else if (!a.startsWith('-') && !playerId) {
      playerId = a;
    } else {
      throw new Error(`Unknown profile option: ${a}`);
    }
  }

  const store = await loadAuditBotStore(defaultOutDir(outDirArg));
  if (playerId) {
    const res = queryPlayerProfile(store, { playerId, includeSiblings });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
      return res.found ? 0 : 1;
    }
    const xp = res.crossDomainProfile as CrossDomainPlayerProfile | null;
    if (!res.found || !xp?.found || !xp.profile) {
      console.error(`No canonical profile found for "${playerId}".`);
      return 1;
    }
    const p = xp.profile;
    console.log(
      `Canonical Profile: ${p.playerId} (stem=${xp.canonicalKey ?? p.canonicalKey}, handles=${xp.identityIds.join(', ')}, mode=${includeSiblings ? 'siblings-merged' : 'exact-only'})`,
    );
    console.log(
      `  Agents: ${xp.agents.join(', ') || '—'} | Domains: ${p.domains.join(' + ')} | Legs: ${p.legs} (gs=${p.gsLegs}, ppm=${p.ppmLegs}, f402=${p.f402Legs})`,
    );
    console.log(
      `  Settled: ${p.wins}W-${p.losses}L (${fmtPct(p.winRate)}) | Risk: ${money(p.settledRiskUsd)} | Net: ${moneySigned(p.playerNetUsd)} (${fmtPct(p.roi)} ROI) | Open Risk: ${money(p.openRiskUsd)}`,
    );
    console.log(
      `  Value (separated): gsLive Slippage=${fmtBps(xp.price.gsLive.slippageAvgBps)} | PPM EV=${fmtBps(xp.price.gsBuilder.evEdgeBps)} | R2 Cust CLV=${fmtBps(xp.measuredClv.customerPatternsClvBps ?? xp.measuredClv.harvestClvBps)} | Pipeline CLV=${fmtBps(xp.price.pipelineClvBpsAvg)}`,
    );
    console.log(
      `  gsLive Latency: p50=${fmtSec(xp.latency.gsLive.medianAcceptSec)} | p90=${fmtSec(xp.latency.gsLive.p90AcceptSec)} | max=${fmtSec(xp.latency.gsLive.maxAcceptSec)} | >20s stalls=${xp.latency.gsLive.overrun20sCount} | <delay bypass=${xp.latency.gsLive.delayBypassCount}`,
    );
    const sp = xp.breakdowns.sport_period ?? [];
    if (sp.length > 0) {
      console.log('  Top Sport × Period slices:');
      for (const s of sp.slice(0, 5)) {
        console.log(
          `    - ${s.label}: ${s.legs}L | ${s.settledLegs > 0 ? moneySigned(s.playerNetUsd) : 'OPEN ' + money(s.openRiskUsd)} | slip=${fmtBps(s.slippageAvgBps)} | ev=${fmtBps(s.evEdgeBps)}`,
        );
      }
    }
    return 0;
  }

  const numOrNull = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  let rows = (store.playerProfiles ?? []).filter((r) => {
    if (domain && !(r.domains ?? '').toLowerCase().split(';').includes(domain)) return false;
    if (mode === 'multi') return Number(r.domainCount ?? 0) > 1;
    if (mode === 'clv')
      return (numOrNull(r.customerPatternsClvBps) ?? numOrNull(r.harvestClvBps)) !== null;
    if (mode === 'ev') return numOrNull(r.ppmEvEdgeBps) !== null;
    if (mode === 'latency') return numOrNull(r.gsLatencyP90Sec) !== null;
    if (mode === 'slippage') return numOrNull(r.gsSlippageAvgBps) !== null;
    return true;
  });
  rows = [...rows].sort((a, b) => {
    if (mode === 'multi') {
      return (
        Number(b.domainCount ?? 0) - Number(a.domainCount ?? 0) ||
        Math.abs(Number(b.playerNetUsd ?? 0)) - Math.abs(Number(a.playerNetUsd ?? 0))
      );
    }
    if (mode === 'clv') {
      return (
        (numOrNull(b.customerPatternsClvBps) ?? numOrNull(b.harvestClvBps) ?? -1e9) -
        (numOrNull(a.customerPatternsClvBps) ?? numOrNull(a.harvestClvBps) ?? -1e9)
      );
    }
    if (mode === 'ev')
      return (numOrNull(b.ppmEvEdgeBps) ?? -1e9) - (numOrNull(a.ppmEvEdgeBps) ?? -1e9);
    if (mode === 'latency')
      return (numOrNull(b.gsLatencyP90Sec) ?? -1e9) - (numOrNull(a.gsLatencyP90Sec) ?? -1e9);
    if (mode === 'slippage')
      return (numOrNull(b.gsSlippageAvgBps) ?? -1e9) - (numOrNull(a.gsSlippageAvgBps) ?? -1e9);
    return Number(b.playerNetUsd ?? 0) - Number(a.playerNetUsd ?? 0);
  });

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          mode,
          domain: domain || null,
          totalMatched: rows.length,
          rows: rows.slice(0, limit).map(profileRowToJson),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  console.log(
    `Canonical Profiles [mode=${mode}] domain=${domain || 'all'} | matched=${rows.length}`,
  );
  console.log(
    [
      padR('STEM', 16),
      padR('DOMAINS', 22),
      padL('LEGS', 6),
      padL('NET USD', 11),
      padL('CLV', 9),
      padL('PPM EV', 9),
      padL('p90', 7),
    ].join(' '),
  );
  console.log('-'.repeat(86));
  for (const r of rows.slice(0, limit)) {
    const clv = numOrNull(r.customerPatternsClvBps) ?? numOrNull(r.harvestClvBps);
    console.log(
      [
        padR(r.canonicalKey || r.playerId || '', 16),
        padR((r.domains || '').replaceAll(';', '+'), 22),
        padL(r.legs || '0', 6),
        padL(moneySigned(Number(r.playerNetUsd ?? 0)), 11),
        padL(fmtBps(clv), 9),
        padL(fmtBps(numOrNull(r.ppmEvEdgeBps)), 9),
        padL(fmtSec(numOrNull(r.gsLatencyP90Sec)), 7),
      ].join(' '),
    );
  }
  return 0;
}

export async function runLookalikesCli(argv: readonly string[]): Promise<number> {
  let anchorPlayerId = '';
  let unflaggedOnly = true;
  let limit = 15;
  let minTickets = 10;
  let outDirArg: string | undefined;
  let asJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === '--help' || a === '-h') {
      console.log(
        [
          'Usage: bun audit-cli.ts lookalikes [anchorPlayerId] [--all] [--min-tickets <n>] [--limit <n>] [--out-dir <path>] [--json]',
          '',
          'Examples:',
          '  bun audit-cli.ts lookalikes',
          '  bun audit-cli.ts lookalikes EMM102',
          '  bun audit-cli.ts lookalikes EMM102 --all --limit 20',
        ].join('\n'),
      );
      return 0;
    } else if (a === '--all') {
      unflaggedOnly = false;
    } else if (a === '--json') {
      asJson = true;
    } else if (a === '--limit') {
      limit = Math.max(1, Math.min(100, Math.floor(Number(requireVal(argv, i, a)))));
      i += 1;
    } else if (a === '--min-tickets') {
      minTickets = Math.max(1, Math.floor(Number(requireVal(argv, i, a))));
      i += 1;
    } else if (a === '--out-dir') {
      outDirArg = requireVal(argv, i, a);
      i += 1;
    } else if (!a.startsWith('-') && !anchorPlayerId) {
      anchorPlayerId = a;
    } else {
      throw new Error(`Unknown lookalikes option: ${a}`);
    }
  }

  const store = await loadAuditBotStore(defaultOutDir(outDirArg));
  const anchor = anchorPlayerId ? explainWhySharp(store, anchorPlayerId) : null;
  const rows = findSharpLookalikes(store, {
    anchorPlayerId: anchorPlayerId || undefined,
    unflaggedOnly,
    minTickets,
    limit,
  });

  if (asJson) {
    console.log(JSON.stringify({ anchor, unflaggedOnly, total: rows.length, rows }, null, 2));
    return 0;
  }

  if (anchor?.found) {
    console.log(`Why ${anchor.playerId} is sharp:`);
    for (const r of anchor.reasons) console.log(`  - ${r}`);
    console.log('');
  }
  console.log(
    `Sharp Lookalikes (${unflaggedOnly ? 'unflagged hidden sharps only' : 'all sharp peers'}) | found=${rows.length}`,
  );
  console.log(
    [
      padR('PLAYER', 14),
      padR('AGENT', 12),
      padR('SEV', 7),
      padL('SCORE', 5),
      padL('W-L', 7),
      padL('PROFIT', 10),
      padL('EX-TOP', 10),
      padL('ODDS', 6),
      padL('MAXL%', 6),
      padL('WINZ', 6),
      padL('CUSUM', 6),
    ].join(' '),
  );
  console.log('-'.repeat(98));
  for (const r of rows) {
    console.log(
      [
        padR(r.playerId, 14),
        padR(r.agent, 12),
        padR(r.severity, 7),
        padL(String(r.lookalikeScore), 5),
        padL(`${r.wins}-${r.losses}`, 7),
        padL(moneySigned(r.profit), 10),
        padL(moneySigned(r.profitExcludingTopWin), 10),
        padL(r.avgOdds.toFixed(2), 6),
        padL(r.maxLimitSharePct + '%', 6),
        padL(r.winZ.toFixed(2), 6),
        padL(r.cusum.toFixed(2), 6),
      ].join(' '),
    );
  }
  return 0;
}
