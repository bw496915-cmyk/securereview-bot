import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createAuditOptions } from './config.ts';
import { fingerprintInputFiles, loadInput } from './load.ts';
import { runAudit } from './run.ts';
import type { RawBet } from './types.ts';

let root = '';
let dataDir = '';
let outDir = '';
let cliOutDir = '';
let bundleDir = '';

function makeTicket(index: number, won: boolean): RawBet {
  const odds = index < 10 ? 2 : 3;
  const toWin = 100 * (odds - 1);
  const result = won ? toWin : -100;
  return {
    id: 'leg-' + index,
    betGroupId: 'ticket-' + index,
    sequenceNumber: '1',
    partnerUserID: 'PLAYER_REGRESSION',
    userID: '42',
    profile: 'PLAYER_PLAYER_REGRESSION',
    agent: 'AGENT_REGRESSION',
    sID: '1',
    lID: '10',
    eID: 'E' + (index + 1),
    team1: 'Home',
    team2: 'Away',
    period: 'm',
    bet: '100',
    betDetails: JSON.stringify({ m: 5, k: 1 }),
    fVal: String(odds),
    fVal_new: String(odds),
    isWin: won ? '1' : '0',
    logTime: '1797138000',
    eventStartTime: '1797138000',
    state: '2',
    calcTime: '1797138100',
    resultTime: '1797138100',
    currency: 'USD',
    ticketNumber: 'T' + index,
    result: String(result),
    reversedCredit: null,
    rrSizeMap: '1',
    betGroupFinalOdds: String(odds),
    betGroupToWin: String(toWin),
    type: '0',
    betGroupResult: String(result),
    marketTypeCategory: 'Main Lines',
    freeBetDetails: null,
    ifBet: null,
    teaserName: null,
    openParlay: null,
    openSpots: null,
  };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'betting-audit-test-'));
  dataDir = join(root, 'data');
  outDir = join(root, 'out');
  cliOutDir = join(root, 'cli-out');
  bundleDir = join(root, 'bundle');
  await mkdir(dataDir, { recursive: true });
  await mkdir(bundleDir, { recursive: true });

  const tickets: RawBet[] = [];
  for (let index = 0; index < 20; index += 1) {
    tickets.push(makeTicket(index, index < 9 || (index >= 10 && index < 19)));
  }

  const summaryRows = [
    {
      groupName: 'TEST',
      sport: 'SOCCER',
      wagerType: 'TOTAL',
      marketTypeCategory: 'MAIN LINES',
      periodType: 'GAME',
      bet: 2000,
      risk: 2000,
      toWin: 3000,
      profit: -2500,
      wagerCount: 20,
      legCount: 20,
    },
  ];
  const userRows = [
    {
      partnerUserId: 'PLAYER_REGRESSION',
      userId: '42',
      agent: 'AGENT_REGRESSION',
      bet: 2000,
      risk: 2000,
      toWin: 3000,
      profit: -2500,
      wagerCount: 20,
      legCount: 20,
    },
  ];

  await Promise.all([
    writeFile(
      join(bundleDir, 'gslive-audit-bundle-2026-12-21T00-00-00Z.json'),
      JSON.stringify({
        metadata: {
          currency: 'USD',
          marketTemplatesById: { '5': { description: 'Total', category: 'Main Lines' } },
          eventsMetadata: { sports: { '1': { n: 'Soccer' } } },
        },
        events: [{ eventId: 'E1', sport: 'Soccer', league: 'Test League', isMajorLeague: false }],
        users: userRows,
        summary: summaryRows,
        bets: tickets,
        source: {
          partnerId: 118,
          fromUnix: 1797138000,
          toUnix: 1797138100,
        },
      }),
    ),
    writeFile(join(dataDir, 'users-all-118.json'), JSON.stringify(userRows)),
    writeFile(join(dataDir, 'summary-all-118.json'), JSON.stringify(summaryRows)),
    writeFile(
      join(dataDir, 'mt-meta.json'),
      JSON.stringify({
        currency: 'USD',
        marketTemplatesById: { '5': { description: 'Total', category: 'Main Lines' } },
        eventsMetadata: { sports: { '1': { n: 'Soccer' } } },
      }),
    ),
    writeFile(
      join(dataDir, 'events-wide-118.json'),
      JSON.stringify([
        { eventId: 'E1', sport: 'Soccer', league: 'Test League', isMajorLeague: false },
      ]),
    ),
    writeFile(join(dataDir, 'bets-a.json'), JSON.stringify({ r: { bets: tickets.slice(0, 10) } })),
    writeFile(
      join(dataDir, 'bets-b.json'),
      JSON.stringify({ bets: [...tickets.slice(10), tickets[0]] }),
    ),
  ]);
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe('loader and export contract', () => {
  test('merges shapes and deduplicates leg ids', async () => {
    const loaded = await loadInput(dataDir);
    expect(loaded.rawBets).toHaveLength(20);
    expect(loaded.duplicateLegsSkipped).toBe(1);
    expect(loaded.files.bets).toEqual(['bets-a.json', 'bets-b.json']);
    expect(loaded.eventMap.has('E1')).toBe(true);
    expect(loaded.betFileStats).toHaveLength(2);
    expect(loaded.files.bundles).toEqual([]);
  });

  test('infers report window from canonical bets-all wrapper while merging bet files', async () => {
    const canonicalDir = await mkdtemp(join(tmpdir(), 'audit-canonical-'));
    try {
      await writeFile(
        join(canonicalDir, 'bets-all-118-log.json'),
        JSON.stringify({ from: 100, to: 200, r: { bets: [makeTicket(1, true)] } }),
      );
      await writeFile(
        join(canonicalDir, 'bets-pre7-118-log.json'),
        JSON.stringify({ from: 50, to: 99, r: { bets: [makeTicket(2, true)] } }),
      );
      await writeFile(
        join(canonicalDir, 'events-wide-118.json'),
        JSON.stringify([{ eventId: 'E1', sport: 'Soccer', league: 'Test League' }]),
      );

      const loaded = await loadInput(canonicalDir);
      expect(loaded.files.bets).toEqual(['bets-all-118-log.json', 'bets-pre7-118-log.json']);
      expect(loaded.rawBets).toHaveLength(2);
      expect(loaded.source).toEqual({ fromUnix: 100, toUnix: 200 });
    } finally {
      await rm(canonicalDir, { recursive: true, force: true });
    }
  });

  test('normalizes string/millisecond bet wrappers and unions multiple canonical windows', async () => {
    const edgeDir = await mkdtemp(join(tmpdir(), 'audit-window-edge-'));
    try {
      await writeFile(
        join(edgeDir, 'bets-all-a.json'),
        JSON.stringify({
          from: 1_700_000_000_000,
          to: 1_700_000_100_000,
          r: { bets: [makeTicket(1, true)] },
        }),
      );
      await writeFile(
        join(edgeDir, 'bets-all-b.json'),
        JSON.stringify({
          from: '1700000050',
          to: '1700000200',
          r: { bets: [makeTicket(2, true)] },
        }),
      );
      await writeFile(
        join(edgeDir, 'events-wide-118.json'),
        JSON.stringify([{ eventId: 'E1', sport: 'Soccer', league: 'Test League' }]),
      );

      const loaded = await loadInput(edgeDir);
      expect(loaded.files.bets).toEqual(['bets-all-a.json', 'bets-all-b.json']);
      expect(loaded.rawBets).toHaveLength(2);
      expect(loaded.source).toEqual({ fromUnix: 1_700_000_000, toUnix: 1_700_000_200 });
    } finally {
      await rm(edgeDir, { recursive: true, force: true });
    }
  });

  test('loads a single collector bundle', async () => {
    const loaded = await loadInput(bundleDir);
    expect(loaded.rawBets).toHaveLength(20);
    expect(loaded.files.bundles).toHaveLength(1);
    expect(loaded.eventMap.has('E1')).toBe(true);
    expect(loaded.metadata.currency).toBe('USD');
  });

  test('collector script parses and documents history backfill and 4-basis deep pull-in', async () => {
    const scriptPath = resolve(import.meta.dir, '../../scripts/gslive-collect.browser.js');
    const script = await readFile(scriptPath, 'utf8');
    await import(scriptPath);
    expect(script).toContain('historyLookbackDays');
    expect(script).toContain('betFetchFromUnix');
    expect(script).toContain("'calcTime', 'logTime', 'eventStartTime', 'resultTime'");
    expect(script).toContain('gsliveCollectPlayerDeep');
    expect(script).toContain('systemPlayers');
    expect(script).toContain('fetchActivityLogPaginated');
  });

  test('fingerprint includes relevant exports', async () => {
    const fingerprint = await fingerprintInputFiles(dataDir);
    expect(fingerprint).toContain('bets-a.json');
    expect(fingerprint).toContain('mt-meta.json');
    expect(fingerprint).toContain('events-wide-118.json');
  });
});

describe('integrated audit run', () => {
  test('produces scored players, pricing exceptions, and report files', async () => {
    const options = createAuditOptions({
      dataDir,
      outDir,
      minTicketsForPlayer: 10,
      minTicketsForMarket: 20,
    });
    const outputs = await runAudit(options);
    expect(outputs.summary.tickets).toBe(20);
    expect(outputs.summary.scoredPlayers).toBe(1);
    expect(outputs.playerScores).toHaveLength(1);
    expect(outputs.playerScores[0]?.tickets).toBe(20);
    expect(outputs.playerScores[0]?.wins).toBe(18);
    expect(outputs.playerScores[0]?.severity).toBe('high');
    expect(outputs.marketScores).toHaveLength(1);
    expect(outputs.marketScores[0]?.tickets).toBe(20);
    expect(outputs.marketScores[0]?.hold).toBeLessThan(0);
    expect(outputs.marketScores[0]?.severity).not.toBe('none');

    const files = [
      'index.html',
      'run_summary.json',
      'data_quality_issues.csv',
      'player_scores.csv',
      'winning_player_anomalies.csv',
      'player_anomaly_evidence.csv',
      'agent_summary.csv',
      'report_reconciliation.csv',
      'reconciliation_diagnostics.csv',
      'player_forensics.csv',
      'player_odds_buckets.csv',
      'account_linkage.csv',
      'player_statistics.csv',
      'summary_reconciliation.csv',
      'player_patterns.csv',
      'pattern_catalog.csv',
      'player_betlog_meta.csv',
      'profile_template_audit.csv',
      'betlog_special_slices.csv',
      'betlog_deep_events.csv',
      'cross_platform_profile_asymmetry.csv',
      'trader_action_queue.csv',
      'betlog_meta_summary.json',
      'replay_events.csv',
      'replay_alerts.csv',
      'replay_snapshots.csv',
      'replay_summary.json',
      'prediction_model.json',
      'prediction_backtest.csv',
      'prediction_backtest_summary.json',
      'player_predictions.csv',
      'snapshot_prediction_model.json',
      'snapshot_prediction_backtest.csv',
      'snapshot_prediction_backtest_summary.json',
      'snapshot_player_predictions.csv',
      'settlement_oracle.csv',
      'settlement_oracle_market_summary.csv',
      'settlement_oracle_summary.json',
      'market_registry.csv',
      'market_registry_families.csv',
      'market_audit.csv',
      'market_registry_summary.json',
      'clv_report.csv',
      'clv_summary.json',
      'price_movement_proxy.csv',
      'dossiers/index.html',
      'market_pricing_scores.csv',
      'pricing_exceptions.csv',
    ];
    for (const file of files) {
      const info = await stat(join(outDir, file));
      expect(info.size).toBeGreaterThan(0);
    }

    const anomalies = await readFile(join(outDir, 'winning_player_anomalies.csv'), 'utf8');
    const evidence = await readFile(join(outDir, 'player_anomaly_evidence.csv'), 'utf8');
    const agents = await readFile(join(outDir, 'agent_summary.csv'), 'utf8');
    const exceptions = await readFile(join(outDir, 'pricing_exceptions.csv'), 'utf8');
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(anomalies).toContain('PLAYER_REGRESSION');
    expect(evidence).toContain('PLAYER_REGRESSION');
    expect(agents).toContain('AGENT_REGRESSION');
    expect(exceptions).toContain('SOCCER');
    expect(html).toContain('Betting Integrity');
    expect(html).toContain('Grounding (D/C/M):');
    expect(html).toContain('Determination (D · witness):');
  });

  test('reconciles ticket rollups against users-report rows', async () => {
    const options = createAuditOptions({
      dataDir,
      outDir: join(root, 'reconcile-out'),
      reportFrom: 1797138000,
      reportTo: 1797138100,
      minTicketsForPlayer: 10,
      minTicketsForMarket: 20,
    });
    const outputs = await runAudit(options);
    expect(outputs.summary.reportReconciliation?.players).toBe(1);
    expect(outputs.summary.reportReconciliation?.mismatches).toBe(0);
    expect(outputs.summary.reconciliationDiagnosticRows).toBe(0);
    expect(outputs.summary.summaryReconciliationSegments).toBe(1);
    expect(outputs.summary.summaryReconciliationMismatches).toBe(0);
    expect(outputs.summary.reconciliationGatePassed).toBe(true);
    expect(outputs.summary.registryTemplates).toBeGreaterThan(0);
    const csv = await readFile(join(root, 'reconcile-out', 'report_reconciliation.csv'), 'utf8');
    expect(csv).toContain('PLAYER_REGRESSION');
    expect(csv).toContain(',true,');
  });

  test('respects an explicit analysis window', async () => {
    const options = createAuditOptions({
      dataDir,
      outDir: join(root, 'window-out'),
      from: 1797138000,
      to: 1797138050,
      minTicketsForPlayer: 10,
      minTicketsForMarket: 20,
    });
    const outputs = await runAudit(options);
    expect(outputs.summary.tickets).toBe(20);
    expect(outputs.summary.analysisFrom).toBe('2026-12-13T05:00:00.000Z');
    expect(outputs.profilingReport?.summary.window.fromIso).toBe('2026-12-13T05:00:00.000Z');
    expect(outputs.profilingReport?.summary.window.toIso).not.toBeNull();
    expect(outputs.summary.sourceCoverage?.status).toBeDefined();
    expect(outputs.summary.groundingAccounting?.schemaVersion).toBe(1);
    expect(outputs.summary.groundingAccounting?.faces.determination.status).toBeDefined();
    expect(outputs.summary.groundingAccounting?.faces.certifiability.status).toBeDefined();
    expect(outputs.summary.groundingAccounting?.faces.monotonicity.status).toBeDefined();
  });
});

describe('bundle audit run', () => {
  test('runs directly from collector bundle files', async () => {
    const options = createAuditOptions({
      dataDir: bundleDir,
      outDir: join(root, 'bundle-out'),
      minTicketsForPlayer: 10,
      minTicketsForMarket: 20,
    });
    const outputs = await runAudit(options);
    expect(outputs.summary.tickets).toBe(20);
    expect(outputs.summary.inputFiles.bundles).toHaveLength(1);
    expect(outputs.summary.agentCount).toBe(1);
    expect(outputs.summary.playerEvidenceRows).toBe(20);
    expect(outputs.summary.forensicRows).toBe(1);
    expect(outputs.summary.oddsBucketRows).toBeGreaterThan(0);
    expect(outputs.summary.patternRows).toBe(1);
    expect(outputs.summary.predictionRows).toBe(1);
    expect(outputs.summary.snapshotPredictionRows).toBe(1);
    expect(outputs.summary.accountLinkageRows).toBe(1);
    expect(outputs.summary.dossierCount).toBe(1);
    expect(outputs.summary.reportReconciliation?.mismatches).toBe(0);
    expect(outputs.summary.summaryReconciliationMismatches).toBe(0);
  });
});

describe('CLI regression coverage', () => {
  test('prints help and exits zero', () => {
    const entry = resolve(import.meta.dir, '../../audit-cli.ts');
    const proc = Bun.spawnSync([process.execPath, entry, '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain('Usage: bun audit-cli.ts');
  });

  test('runs end-to-end from command-line arguments', async () => {
    const entry = resolve(import.meta.dir, '../../audit-cli.ts');
    const proc = Bun.spawnSync(
      [
        process.execPath,
        entry,
        '--data-dir',
        dataDir,
        '--out-dir',
        cliOutDir,
        '--from',
        '1797138000',
        '--to',
        '1797138100',
      ],
      { stdout: 'pipe', stderr: 'pipe', windowsHide: true },
    );
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain('Audit complete');
    const summary = JSON.parse(await readFile(join(cliOutDir, 'run_summary.json'), 'utf8')) as {
      tickets: number;
    };
    expect(summary.tickets).toBe(20);
  });
});
