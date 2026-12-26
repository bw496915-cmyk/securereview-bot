import { join } from 'node:path';

import type { AuditRunSummary } from '../audit/types.ts';

export type CsvRow = Record<string, string>;

function parseCsv(text: string): CsvRow[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];
  const header = rows[0]!.map((h) => h.replace(/^\uFEFF/, '').trim());
  const output: CsvRow[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const record: CsvRow = {};
    for (let c = 0; c < header.length; c += 1) record[header[c]!] = rows[r]![c] ?? '';
    output.push(record);
  }
  return output;
}

async function csv(outDir: string, file: string): Promise<CsvRow[]> {
  const f = Bun.file(join(outDir, file));
  return (await f.exists()) ? parseCsv(await f.text()) : [];
}

async function json(outDir: string, file: string): Promise<Record<string, unknown>> {
  const parsed = (await Bun.file(join(outDir, file))
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  return parsed ?? {};
}

export interface PlayerSnapshotBundle {
  score?: CsvRow;
  forensic?: CsvRow;
  stat?: CsvRow;
  micro?: CsvRow;
  betlog?: CsvRow;
  pattern?: CsvRow;
  prediction?: CsvRow;
  ppm?: CsvRow;
  action?: CsvRow;
  asymmetry?: CsvRow;
}

export interface AuditSnapshot {
  reportDir: string;
  loadedAt: string;
  summary: AuditRunSummary;
  ppmSummary: Record<string, unknown>;
  betlogSummary: Record<string, unknown>;
  predictionBacktest: Record<string, unknown>;
  playerScores: CsvRow[];
  playerAlerts: CsvRow[];
  playerEvidence: CsvRow[];
  playerForensics: CsvRow[];
  playerStatistics: CsvRow[];
  playerMicrostructure: CsvRow[];
  playerBetlogMeta: CsvRow[];
  playerPatterns: CsvRow[];
  playerPredictions: CsvRow[];
  agentSummary: CsvRow[];
  issues: CsvRow[];
  pricingExceptions: CsvRow[];
  reconciliation: CsvRow[];
  reconciliationDiagnostics: CsvRow[];
  linkageClusters: CsvRow[];
  linkageEdges: CsvRow[];
  shadowPeers: CsvRow[];
  patternCatalog: CsvRow[];
  patternArchetypes: CsvRow[];
  patternCooccurrence: CsvRow[];
  ppmPlayers: CsvRow[];
  ppmMarkets: CsvRow[];
  ppmEvents: CsvRow[];
  ppmIssues: CsvRow[];
  ppmCoBetLinks: CsvRow[];
  traderActions: CsvRow[];
  priceMovement: CsvRow[];
  profiles: CsvRow[];
  betlogSlices: CsvRow[];
  deepEvents: CsvRow[];
  asymmetries: CsvRow[];
  collarGroups: CsvRow[];
  byPlayerId: Map<string, PlayerSnapshotBundle>;
}

function indexBy(rows: readonly CsvRow[], key: string): Map<string, CsvRow> {
  const map = new Map<string, CsvRow>();
  for (const row of rows) {
    const value = (row[key] ?? '').trim().toUpperCase();
    if (value) map.set(value, row);
  }
  return map;
}

async function loadSnapshot(outDir: string): Promise<AuditSnapshot> {
  const {
    summary,
    ppmSummary,
    betlogSummary,
    predictionBacktest,
    playerScores,
    playerAlerts,
    playerEvidence,
    playerForensics,
    playerStatistics,
    playerMicrostructure,
    playerBetlogMeta,
    playerPatterns,
    playerPredictions,
    agentSummary,
    issues,
    pricingExceptions,
    reconciliation,
    reconciliationDiagnostics,
    linkageClusters,
    linkageEdges,
    shadowPeers,
    patternCatalog,
    patternArchetypes,
    patternCooccurrence,
    ppmPlayers,
    ppmMarkets,
    ppmEvents,
    ppmIssues,
    ppmCoBetLinks,
    traderActions,
    priceMovement,
    profiles,
    betlogSlices,
    deepEvents,
    asymmetries,
    collarGroups,
  } = await Promise.allKeyed({
    summary: json(outDir, 'run_summary.json'),
    ppmSummary: json(outDir, 'ppm_summary.json'),
    betlogSummary: json(outDir, 'betlog_meta_summary.json'),
    predictionBacktest: json(outDir, 'prediction_backtest_summary.json'),
    playerScores: csv(outDir, 'player_scores.csv'),
    playerAlerts: csv(outDir, 'winning_player_anomalies.csv'),
    playerEvidence: csv(outDir, 'player_anomaly_evidence.csv'),
    playerForensics: csv(outDir, 'player_forensics.csv'),
    playerStatistics: csv(outDir, 'player_statistics.csv'),
    playerMicrostructure: csv(outDir, 'player_microstructure.csv'),
    playerBetlogMeta: csv(outDir, 'player_betlog_meta.csv'),
    playerPatterns: csv(outDir, 'player_patterns.csv'),
    playerPredictions: csv(outDir, 'player_predictions.csv'),
    agentSummary: csv(outDir, 'agent_summary.csv'),
    issues: csv(outDir, 'data_quality_issues.csv'),
    pricingExceptions: csv(outDir, 'pricing_exceptions.csv'),
    reconciliation: csv(outDir, 'report_reconciliation.csv'),
    reconciliationDiagnostics: csv(outDir, 'reconciliation_diagnostics.csv'),
    linkageClusters: csv(outDir, 'linkage_clusters.csv'),
    linkageEdges: csv(outDir, 'linkage_edges.csv'),
    shadowPeers: csv(outDir, 'linkage_shadow_peers.csv'),
    patternCatalog: csv(outDir, 'pattern_catalog.csv'),
    patternArchetypes: csv(outDir, 'pattern_archetypes.csv'),
    patternCooccurrence: csv(outDir, 'pattern_cooccurrence.csv'),
    ppmPlayers: csv(outDir, 'ppm_player_scores.csv'),
    ppmMarkets: csv(outDir, 'ppm_market_ev.csv'),
    ppmEvents: csv(outDir, 'ppm_event_ev.csv'),
    ppmIssues: csv(outDir, 'ppm_issues.csv'),
    ppmCoBetLinks: csv(outDir, 'ppm_cobet_linkage.csv'),
    traderActions: csv(outDir, 'trader_action_queue.csv'),
    priceMovement: csv(outDir, 'price_movement_proxy.csv'),
    profiles: csv(outDir, 'profile_template_audit.csv'),
    betlogSlices: csv(outDir, 'betlog_special_slices.csv'),
    deepEvents: csv(outDir, 'betlog_deep_events.csv'),
    asymmetries: csv(outDir, 'cross_platform_profile_asymmetry.csv'),
    collarGroups: csv(outDir, 'collar_evasion_diagnostics.csv'),
  });

  const scoreMap = indexBy(playerScores, 'playerId');
  const forensicMap = indexBy(playerForensics, 'playerId');
  const statMap = indexBy(playerStatistics, 'playerId');
  const microMap = indexBy(playerMicrostructure, 'playerId');
  const betlogMap = indexBy(playerBetlogMeta, 'playerId');
  const patternMap = indexBy(playerPatterns, 'playerId');
  const predMap = indexBy(playerPredictions, 'playerId');
  const ppmMap = indexBy(ppmPlayers, 'playerId');
  const asymMap = indexBy(asymmetries, 'playerId');
  const actionMap = new Map<string, CsvRow>();
  for (const row of traderActions) {
    if ((row.targetType ?? '').toLowerCase() === 'player') {
      const id = (row.targetId ?? '').trim().toUpperCase();
      if (id) actionMap.set(id, row);
    }
  }
  const byPlayerId = new Map<string, PlayerSnapshotBundle>();
  const ids = new Set<string>([
    ...scoreMap.keys(),
    ...forensicMap.keys(),
    ...statMap.keys(),
    ...microMap.keys(),
    ...betlogMap.keys(),
    ...patternMap.keys(),
    ...predMap.keys(),
    ...ppmMap.keys(),
    ...actionMap.keys(),
    ...asymMap.keys(),
  ]);
  for (const id of ids) {
    byPlayerId.set(id, {
      score: scoreMap.get(id),
      forensic: forensicMap.get(id),
      stat: statMap.get(id),
      micro: microMap.get(id),
      betlog: betlogMap.get(id),
      pattern: patternMap.get(id),
      prediction: predMap.get(id),
      ppm: ppmMap.get(id),
      action: actionMap.get(id),
      asymmetry: asymMap.get(id),
    });
  }

  return {
    reportDir: outDir,
    loadedAt: new Date().toISOString(),
    summary: summary as unknown as AuditRunSummary,
    ppmSummary,
    betlogSummary,
    predictionBacktest,
    playerScores,
    playerAlerts,
    playerEvidence,
    playerForensics,
    playerStatistics,
    playerMicrostructure,
    playerBetlogMeta,
    playerPatterns,
    playerPredictions,
    agentSummary,
    issues,
    pricingExceptions,
    reconciliation,
    reconciliationDiagnostics,
    linkageClusters,
    linkageEdges,
    shadowPeers,
    patternCatalog,
    patternArchetypes,
    patternCooccurrence,
    ppmPlayers,
    ppmMarkets,
    ppmEvents,
    ppmIssues,
    ppmCoBetLinks,
    traderActions,
    priceMovement,
    profiles,
    betlogSlices,
    deepEvents,
    asymmetries,
    collarGroups,
    byPlayerId,
  };
}

export class AuditReportStore {
  private readonly reportDir: string;
  private snapshot: AuditSnapshot | null = null;
  private inFlight: Promise<AuditSnapshot> | null = null;

  constructor(reportDir: string) {
    this.reportDir = reportDir;
  }

  getReportDir(): string {
    return this.reportDir;
  }

  invalidate(): void {
    const hadSnapshot = this.snapshot !== null;
    this.snapshot = null;
    this.inFlight = null;
    if (hadSnapshot && typeof Bun.gc === 'function') {
      Bun.gc(false);
    }
  }

  async getSnapshot(force = false): Promise<AuditSnapshot> {
    if (!force && this.snapshot) return this.snapshot;
    if (!force && this.inFlight) return this.inFlight;
    const prev = this.snapshot;
    const p: Promise<AuditSnapshot> = loadSnapshot(this.reportDir)
      .then((next) => {
        if (this.inFlight === p) {
          this.snapshot = next;
          if (prev && typeof Bun.gc === 'function') {
            Bun.gc(false);
          }
        }
        return next;
      })
      .finally(() => {
        if (this.inFlight === p) this.inFlight = null;
      });
    this.inFlight = p;
    return p;
  }
}
