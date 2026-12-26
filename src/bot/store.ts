import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  buildCustomerAuditReport,
  CUSTOMER_AUDIT_SUMMARY_FILENAME,
  type CustomerAuditReport,
  type CustomerAuditSummary,
  type CustomerPatternsCache,
  LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME,
} from '../audit/customer-audit.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  buildSnapshotDomainRollups,
  getDomainAdapter,
} from '../audit/domains.ts';
import { type CrossDomainSummary, type Fantasy402Report } from '../audit/fantasy402.ts';
import { safeFileName } from '../audit/html.ts';
import type {
  CachedLegsEnvelope,
  CustomerProfilesHarvestCacheFile,
  HarvestProfile,
  ProfileLeg,
} from '../audit/profiling-data.ts';
import { datasetFromProfileLegs, type ProfilingDataset } from '../audit/profiling-engine.ts';
import type { AuditDomainRollup } from '../audit/types.ts';
import {
  refreshF402OpenWinnerSlicesInStore,
  type WinnerBreakdownSummary,
} from '../audit/winner-breakdowns.ts';
import { isPlainRecord } from '../core/coerce.ts';
import type { ConnectionAuditReport } from '../mcp/cloudflare-audit.ts';

export type CsvRecord = Record<string, string>;

export function parseCsvRecords(text: string): CsvRecord[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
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
  const out: CsvRecord[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const cols = rows[r]!;
    const obj: CsvRecord = {};
    for (let c = 0; c < header.length; c += 1) {
      obj[header[c]!] = cols[c] ?? '';
    }
    out.push(obj);
  }
  return out;
}

async function readCsvIfExists(path: string): Promise<CsvRecord[]> {
  const file = Bun.file(path);
  return (await file.exists()) ? parseCsvRecords(await file.text()) : [];
}

async function readJsonOrFallback<T>(path: string, fallback: T): Promise<T> {
  if (!existsSync(path)) return fallback;
  try {
    return (await Bun.file(path).json()) as T;
  } catch (err) {
    throw new Error(
      'Corrupt JSON report ' + path + ': ' + (err instanceof Error ? err.message : String(err)),
      { cause: err },
    );
  }
}

async function readFirstJsonOrFallback<T>(paths: readonly string[], fallback: T): Promise<T> {
  for (const path of paths) {
    if (existsSync(path)) return readJsonOrFallback(path, fallback);
  }
  return fallback;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function numField(rec: Record<string, unknown>, key: string): number {
  const n = Number(rec[key] ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function toCsvRows(rows: readonly object[]): CsvRecord[] {
  return rows.map((row) => {
    const out: CsvRecord = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] =
        typeof v === 'string'
          ? v
          : typeof v === 'number' || typeof v === 'boolean'
            ? String(v)
            : '';
    }
    return out;
  });
}

function groupByUpperMap(rows: readonly CsvRecord[], field: string): Map<string, CsvRecord[]> {
  const map = new Map<string, CsvRecord[]>();
  for (const r of rows) {
    const k = (r[field] ?? '').trim().toUpperCase();
    if (!k) continue;
    const arr = map.get(k) ?? [];
    arr.push(r);
    map.set(k, arr);
  }
  return map;
}

function indexByUpperMap(rows: readonly CsvRecord[], field: string): Map<string, CsvRecord> {
  const map = new Map<string, CsvRecord>();
  for (const r of rows) {
    const k = (r[field] ?? '').trim().toUpperCase();
    if (k) map.set(k, r);
  }
  return map;
}

export function applyFantasy402Report(store: AuditBotStore, report: Fantasy402Report): void {
  store.fantasy402Summary = { ...report.summary };
  store.crossDomainSummary = report.crossDomain;
  store.fantasy402Wagers = toCsvRows(report.wagers);
  store.fantasy402WagersByPlayer = groupByUpperMap(store.fantasy402Wagers, 'playerId');
  store.fantasy402Players = toCsvRows(report.players);
  store.fantasy402PlayerById = indexByUpperMap(store.fantasy402Players, 'playerId');
  store.fantasy402Flags = toCsvRows(report.flags);
  store.crossDomainConnections = toCsvRows(report.connections);

  const rollups = buildSnapshotDomainRollups({
    runSummary: store.runSummary,
    ppmSummary: store.ppmSummary,
    fantasy402Summary: store.fantasy402Summary,
    settlementSummary: store.settlementSummary,
    linkageClusterCount: store.linkageClusters.length,
    ppmSharpCount: store.ppmSharps.length,
    ppmCoBetLinkCount: store.ppmCoBetLinks.length,
    ppmDedicatedIpLinkCount: store.ppmCoBetLinks.filter(
      (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
    ).length,
  });
  if (rollups.fantasy402) {
    store.domainsSummary.fantasy402 = rollups.fantasy402;
    const prevDomains = isPlainRecord(store.runSummary.domains) ? store.runSummary.domains : {};
    store.runSummary.domains = { ...prevDomains, fantasy402: rollups.fantasy402 };
  }
  store.runSummary.fantasy402Wagers = report.summary.wagers;
  store.runSummary.fantasy402Customers = report.summary.customers;
  store.runSummary.fantasy402Flags = report.summary.flagsCount;
  store.runSummary.crossDomainMultiDomainPlayers = report.crossDomain.overlap.multiDomainPlayers;
  if (
    store.playerScores.length > 0 ||
    store.ppmPlayers.length > 0 ||
    store.runSummary.crossDomainUniqueFlaggedPlayers !== undefined
  ) {
    const unionFlagged = new Set<string>();
    for (const row of store.playerScores) {
      const sev = (row.severity ?? '').trim().toLowerCase();
      if (sev === 'high' || sev === 'medium' || sev === 'low') {
        const id = (row.playerId ?? '').trim().toUpperCase();
        if (id) unionFlagged.add(id);
      }
    }
    const ppmSource = store.ppmPlayers.length > 0 ? store.ppmPlayers : store.ppmSharps;
    for (const row of ppmSource) {
      const sev = (row.severity ?? 'none').trim().toLowerCase();
      if (sev !== 'none' && sev !== '') {
        const id = (row.playerId ?? '').trim().toUpperCase();
        if (id) unionFlagged.add(id);
      }
    }
    for (const p of report.players) {
      if (p.customerFlagsCount > 0) {
        const id = p.playerId.trim().toUpperCase();
        if (id) unionFlagged.add(id);
      }
    }
    store.runSummary.crossDomainUniqueFlaggedPlayers = unionFlagged.size;
  }
  if (Array.isArray(store.winnerBreakdownRows) && store.winnerBreakdownRows.length > 0) {
    refreshF402OpenWinnerSlicesInStore(store);
  }
}

export function applyConnectionAuditReport(
  store: AuditBotStore,
  audit: ConnectionAuditReport,
): void {
  store.connectionAudit = audit;
}

export function applyCustomerAuditReport(store: AuditBotStore, report: CustomerAuditReport): void {
  store.customerAuditSummary = report.summary;
  store.customerAuditRows = toCsvRows(report.rows);
  store.customerAuditById = indexByUpperMap(store.customerAuditRows, 'customerId');
  store.profilingDataset = undefined;
}

export function applyProfilingHarvestCache(
  store: AuditBotStore,
  harvestFile: CustomerProfilesHarvestCacheFile,
): void {
  store.customerProfilesHarvest = [...harvestFile.rows];
  store.profilingDataset = undefined;
}

export function getOrBuildStoreProfilingDataset(store: AuditBotStore): ProfilingDataset | null {
  if (store.profilingDataset) return store.profilingDataset;
  const legs = store.profileLegs ?? [];
  if (legs.length === 0) return null;
  const patternRows: Array<Record<string, unknown>> = [];
  for (const r of store.customerAuditRows) {
    if (r.inCustomerPatterns !== 'true') continue;
    const rawClv = r.cpClvBps ?? '';
    if (rawClv === '') continue;
    const clvNum = Number(rawClv);
    if (!Number.isFinite(clvNum)) continue;
    patternRows.push({
      customerId: r.customerId ?? '',
      agentId: r.agent ?? '',
      masterAgentId: r.masterAgent ?? '',
      styles: r.cpStyles ?? '',
      sharpAxisScore: Number(r.cpSharpAxis ?? 0),
      clvBps: clvNum,
      betCount: Number(r.cpBetCount ?? 0),
    });
  }
  const summaryRec = store.profilingSummary ?? {};
  const harvestMetaRec = asRecord(summaryRec.harvestMeta);
  const cpMetaRec = asRecord(summaryRec.customerPatternsMeta);
  const ds = datasetFromProfileLegs({
    legs,
    pipelineClvByBetId: store.profilingPipelineClvByBetId,
    customerPatternRows: patternRows,
    customerPatternsMeta: {
      generatedAt:
        typeof cpMetaRec?.generatedAt === 'string'
          ? cpMetaRec.generatedAt
          : (store.customerAuditSummary?.customerPatternsGeneratedAt ?? null),
      uploadedAt: typeof cpMetaRec?.uploadedAt === 'string' ? cpMetaRec.uploadedAt : null,
      rowCount: patternRows.length,
    },
    harvestRows: store.customerProfilesHarvest ?? [],
    harvestMeta: harvestMetaRec
      ? {
          fetchedAt: typeof harvestMetaRec.fetchedAt === 'string' ? harvestMetaRec.fetchedAt : null,
          generatedAt:
            typeof harvestMetaRec.generatedAt === 'string' ? harvestMetaRec.generatedAt : null,
          sourceKey: typeof harvestMetaRec.sourceKey === 'string' ? harvestMetaRec.sourceKey : null,
        }
      : null,
    fingerprint: typeof summaryRec.fingerprint === 'string' ? summaryRec.fingerprint : '',
    builtAt: typeof summaryRec.generatedAt === 'string' ? summaryRec.generatedAt : store.loadedAt,
  });
  store.profilingDataset = ds;
  return ds;
}

export function buildCustomerAuditFromStore(
  store: AuditBotStore,
  customerPatterns: CustomerPatternsCache | null,
  wagersByState: Record<string, unknown> | null,
): CustomerAuditReport {
  const toMap = (rows: readonly CsvRecord[]): Map<string, Record<string, unknown>> => {
    const m = new Map<string, Record<string, unknown>>();
    for (const r of rows) {
      const k = (r.playerId ?? '').trim().toUpperCase();
      if (k) m.set(k, r);
    }
    return m;
  };
  const n = (v: unknown): number => {
    const x = Number(v ?? 0);
    return Number.isFinite(x) ? x : 0;
  };
  const asOfRaw = store.fantasy402Summary.asOf;
  const rawCoverage = store.runSummary.sourceCoverage as
    { feeds?: Array<{ id?: unknown; status?: unknown }> } | undefined;
  const rawFeeds = Array.isArray(rawCoverage?.feeds) ? rawCoverage.feeds : null;
  const feedFresh = (id: string): boolean =>
    Boolean(rawFeeds?.some((f) => f?.id === id && f.status === 'fresh'));
  const coverageGate = rawFeeds
    ? {
        gsLive: feedFresh('gsLive.bets'),
        gsBuilder: feedFresh('gsBuilder.bets'),
        f402: feedFresh('fantasy402.live'),
        customerPatterns: feedFresh('customerPatterns'),
      }
    : undefined;
  return buildCustomerAuditReport({
    customerPatterns,
    wagersByState,
    fantasy402Report: {
      summary: { asOf: typeof asOfRaw === 'string' ? asOfRaw : '' },
      players: store.fantasy402Players.map((p) => ({
        playerId: p.playerId ?? '',
        agent: p.agent ?? '—',
        wagers: n(p.wagers),
        openRisk: n(p.openRisk),
        flagsCount: n(p.flagsCount),
        ...(p.customerFlagsCount !== undefined && p.customerFlagsCount !== ''
          ? { customerFlagsCount: n(p.customerFlagsCount) }
          : {}),
        ...(p.contextFlagsCount !== undefined && p.contextFlagsCount !== ''
          ? { contextFlagsCount: n(p.contextFlagsCount) }
          : {}),
        alertWriterWagers: n(p.alertWriterWagers),
        blockedWriterWagers: n(p.blockedWriterWagers),
        crossWriterWagers: n(p.crossWriterWagers),
        flagRules: p.flagRules ?? '',
      })),
      flags: store.fantasy402Flags.map((f) => ({
        rule: f.rule ?? f.code ?? '',
        playerIds: f.playerIds ?? '',
      })),
    },
    gsLivePlayers: toMap(store.playerScores),
    gsBetlog: toMap(store.playerBetlogMeta),
    gsPatterns: toMap(store.playerPatterns),
    gsBuilderPlayers: toMap(store.ppmPlayers),
    ...(coverageGate ? { coverageGate } : {}),
  });
}

export function normalizeDomainsRollup(raw: unknown): AuditDomainRollup | null {
  const root = asRecord(raw);
  if (!root) return null;
  // Require the original core domains; newer domains default cleanly on pre-upgrade snapshots.
  if (!asRecord(root.gslive) || !asRecord(root.gsbuilder)) return null;
  const entries: Record<string, AuditDomainRollup[string]> = {};
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    const spec = adapter.spec;
    const source = asRecord(root[spec.id]) ?? {};
    const entry: AuditDomainRollup[string] = {
      id: spec.id,
      label: typeof source.label === 'string' && source.label ? source.label : spec.label,
      managerToolsOrigin:
        typeof source.managerToolsOrigin === 'string' && source.managerToolsOrigin
          ? source.managerToolsOrigin
          : spec.managerToolsOrigin,
    };
    for (const key of adapter.rollupKeys) {
      entry[key] = numField(source, key);
    }
    entries[spec.id] = entry;
  }
  return entries as AuditDomainRollup;
}

export interface AuditBotStore {
  outDir: string;
  loadedAt: string;
  snapshotUpdatedAt: string | null;
  runSummary: Record<string, unknown>;
  domainsSummary: AuditDomainRollup;
  ppmSummary: Record<string, unknown>;
  fantasy402Summary: Record<string, unknown>;
  crossDomainSummary: CrossDomainSummary | null;
  fantasy402Wagers: CsvRecord[];
  fantasy402WagersByPlayer: Map<string, CsvRecord[]>;
  fantasy402Players: CsvRecord[];
  fantasy402PlayerById: Map<string, CsvRecord>;
  fantasy402Flags: CsvRecord[];
  crossDomainConnections: CsvRecord[];
  connectionAudit: ConnectionAuditReport | null;
  customerAuditSummary: CustomerAuditSummary | null;
  customerAuditRows: CsvRecord[];
  customerAuditById: Map<string, CsvRecord>;
  winnerBreakdownSummary: WinnerBreakdownSummary | null;
  winnerBreakdownRows: CsvRecord[];
  profilingSummary?: Record<string, unknown> | null;
  playerProfiles?: CsvRecord[];
  playerProfileById?: Map<string, CsvRecord>;
  sliceBreakdownRows?: CsvRecord[];
  profileLegs?: ProfileLeg[];
  profilingPipelineClvByBetId?: Map<string, number>;
  customerProfilesHarvest?: HarvestProfile[];
  profilingDataset?: ProfilingDataset;
  linkageSummary: Record<string, unknown>;
  settlementSummary: Record<string, unknown>;
  marketRegistrySummary: Record<string, unknown>;
  betlogSummary: Record<string, unknown>;
  replaySummary: Record<string, unknown>;
  predictionBacktestSummary: Record<string, unknown>;
  snapshotBacktestSummary: Record<string, unknown>;
  clvSummary: Record<string, unknown>;
  playerScores: CsvRecord[];
  playerAlerts: CsvRecord[];
  playerForensics: CsvRecord[];
  playerStatistics: CsvRecord[];
  playerPatterns: CsvRecord[];
  playerPredictions: CsvRecord[];
  patternPredictions: CsvRecord[];
  playerMicrostructure: CsvRecord[];
  collarGroups: CsvRecord[];
  playerBetlogMeta: CsvRecord[];
  profileTemplates: CsvRecord[];
  betlogSlices: CsvRecord[];
  betlogDeepEvents: CsvRecord[];
  traderActions: CsvRecord[];
  asymmetries: CsvRecord[];
  agentSummary: CsvRecord[];
  issues: CsvRecord[];
  pricingExceptions: CsvRecord[];
  marketRegistry: CsvRecord[];
  priceMovement: CsvRecord[];
  replayAlerts: CsvRecord[];
  reconDiagnostics: CsvRecord[];
  linkageClusters: CsvRecord[];
  linkageEdges: CsvRecord[];
  linkageShadowPeers: CsvRecord[];
  patternCatalog: CsvRecord[];
  patternArchetypes: CsvRecord[];
  ppmPlayers: CsvRecord[];
  ppmSharps: CsvRecord[];
  ppmMarkets: CsvRecord[];
  ppmEvents: CsvRecord[];
  ppmIssues: CsvRecord[];
  ppmCoBetLinks: CsvRecord[];
  ppmCoBetEvidence: CsvRecord[];
  ppmCoBetChains: CsvRecord[];
  ppmDossierLegs: CsvRecord[];
  ppmOddsBuckets: CsvRecord[];
  gsEvidence: CsvRecord[];
  gsPlayerById: Map<string, CsvRecord>;
  gsForensicById: Map<string, CsvRecord>;
  gsStatById: Map<string, CsvRecord>;
  gsPatternById: Map<string, CsvRecord>;
  gsPredById: Map<string, CsvRecord>;
  gsDiagById: Map<string, CsvRecord>;
  gsMicroById: Map<string, CsvRecord>;
  gsBetlogById: Map<string, CsvRecord>;
  gsLinkageById: Map<string, CsvRecord>;
  linkageClusterById: Map<string, CsvRecord>;
  collarGroupById: Map<string, CsvRecord>;
  traderActionByPlayer: Map<string, CsvRecord>;
  asymmetryByPlayer: Map<string, CsvRecord>;
  ppmPlayerById: Map<string, CsvRecord>;
  ppmLegsByPlayer: Map<string, CsvRecord[]>;
  ppmBucketsByPlayer: Map<string, CsvRecord[]>;
  gsEvidenceByPlayer: Map<string, CsvRecord[]>;
  hasGsDossier: (playerId: string) => boolean;
  hasPpmDossier: (playerId: string) => boolean;
  hasGsBuilderDossier: (playerId: string) => boolean;
  gsDossierPath: (playerId: string) => string;
  ppmDossierPath: (playerId: string) => string;
  gsBuilderDossierPath: (playerId: string) => string;
}

export async function loadAuditBotStore(outDir: string): Promise<AuditBotStore> {
  const {
    runSummary,
    domainsSummaryRaw,
    ppmSummary,
    fantasy402Summary,
    crossDomainSummary,
    connectionAudit,
    linkageSummary,
    settlementSummary,
    marketRegistrySummary,
    betlogSummary,
    replaySummary,
    predictionBacktestSummary,
    snapshotBacktestSummary,
    clvSummary,
    playerScores,
    playerAlerts,
    playerForensics,
    playerStatistics,
    playerPatterns,
    playerPredictions,
    patternPredictions,
    playerMicrostructure,
    collarGroups,
    playerBetlogMeta,
    profileTemplates,
    betlogSlices,
    betlogDeepEvents,
    traderActions,
    asymmetries,
    agentSummary,
    issues,
    pricingExceptions,
    marketRegistry,
    priceMovement,
    replayAlerts,
    reconDiagnostics,
    linkageClusters,
    linkageEdges,
    linkageShadowPeers,
    patternCatalog,
    patternArchetypes,
    ppmPlayers,
    ppmMarkets,
    ppmEvents,
    ppmIssues,
    ppmCoBetLinks,
    ppmCoBetEvidence,
    ppmCoBetChains,
    ppmDossierLegs,
    ppmOddsBuckets,
    gsEvidence,
    fantasy402Wagers,
    fantasy402Players,
    fantasy402Flags,
    crossDomainConnections,
    customerAuditSummaryRaw,
    customerAuditRows,
    winnerBreakdownSummary,
    winnerBreakdownRows,
    profilingSummary,
    playerProfiles,
    sliceBreakdownRows,
    profilingLegsRaw,
    customerProfilesHarvestRaw,
    gsLinkage,
  } = await Promise.allKeyed({
    runSummary: readJsonOrFallback<Record<string, unknown>>(join(outDir, 'run_summary.json'), {}),
    domainsSummaryRaw: readJsonOrFallback<unknown>(join(outDir, 'domains_summary.json'), null),
    ppmSummary: readJsonOrFallback<Record<string, unknown>>(join(outDir, 'ppm_summary.json'), {}),
    fantasy402Summary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'fantasy402_summary.json'),
      {},
    ),
    crossDomainSummary: readJsonOrFallback<CrossDomainSummary | null>(
      join(outDir, 'cross_domain_audit.json'),
      null,
    ),
    connectionAudit: readJsonOrFallback<ConnectionAuditReport | null>(
      join(outDir, 'cloudflare_connection_audit.json'),
      null,
    ),
    linkageSummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'linkage_summary.json'),
      {},
    ),
    settlementSummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'settlement_oracle_summary.json'),
      {},
    ),
    marketRegistrySummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'market_registry_summary.json'),
      {},
    ),
    betlogSummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'betlog_meta_summary.json'),
      {},
    ),
    replaySummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'replay_summary.json'),
      {},
    ),
    predictionBacktestSummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'prediction_backtest_summary.json'),
      {},
    ),
    snapshotBacktestSummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'snapshot_prediction_backtest_summary.json'),
      {},
    ),
    clvSummary: readJsonOrFallback<Record<string, unknown>>(join(outDir, 'clv_summary.json'), {}),
    playerScores: readCsvIfExists(join(outDir, 'player_scores.csv')),
    playerAlerts: readCsvIfExists(join(outDir, 'winning_player_anomalies.csv')),
    playerForensics: readCsvIfExists(join(outDir, 'player_forensics.csv')),
    playerStatistics: readCsvIfExists(join(outDir, 'player_statistics.csv')),
    playerPatterns: readCsvIfExists(join(outDir, 'player_patterns.csv')),
    playerPredictions: readCsvIfExists(join(outDir, 'snapshot_player_predictions.csv')),
    patternPredictions: readCsvIfExists(join(outDir, 'player_predictions.csv')),
    playerMicrostructure: readCsvIfExists(join(outDir, 'player_microstructure.csv')),
    collarGroups: readCsvIfExists(join(outDir, 'collar_evasion_diagnostics.csv')),
    playerBetlogMeta: readCsvIfExists(join(outDir, 'player_betlog_meta.csv')),
    profileTemplates: readCsvIfExists(join(outDir, 'profile_template_audit.csv')),
    betlogSlices: readCsvIfExists(join(outDir, 'betlog_special_slices.csv')),
    betlogDeepEvents: readCsvIfExists(join(outDir, 'betlog_deep_events.csv')),
    traderActions: readCsvIfExists(join(outDir, 'trader_action_queue.csv')),
    asymmetries: readCsvIfExists(join(outDir, 'cross_platform_profile_asymmetry.csv')),
    agentSummary: readCsvIfExists(join(outDir, 'agent_summary.csv')),
    issues: readCsvIfExists(join(outDir, 'data_quality_issues.csv')),
    pricingExceptions: readCsvIfExists(join(outDir, 'pricing_exceptions.csv')),
    marketRegistry: readCsvIfExists(join(outDir, 'market_registry.csv')),
    priceMovement: readCsvIfExists(join(outDir, 'price_movement_proxy.csv')),
    replayAlerts: readCsvIfExists(join(outDir, 'replay_alerts.csv')),
    reconDiagnostics: readCsvIfExists(join(outDir, 'reconciliation_diagnostics.csv')),
    linkageClusters: readCsvIfExists(join(outDir, 'linkage_clusters.csv')),
    linkageEdges: readCsvIfExists(join(outDir, 'linkage_edges.csv')),
    linkageShadowPeers: readCsvIfExists(join(outDir, 'linkage_shadow_peers.csv')),
    patternCatalog: readCsvIfExists(join(outDir, 'pattern_catalog.csv')),
    patternArchetypes: readCsvIfExists(join(outDir, 'pattern_archetypes.csv')),
    ppmPlayers: readCsvIfExists(join(outDir, 'ppm_player_scores.csv')),
    ppmMarkets: readCsvIfExists(join(outDir, 'ppm_market_ev.csv')),
    ppmEvents: readCsvIfExists(join(outDir, 'ppm_event_ev.csv')),
    ppmIssues: readCsvIfExists(join(outDir, 'ppm_issues.csv')),
    ppmCoBetLinks: readCsvIfExists(join(outDir, 'ppm_cobet_linkage.csv')),
    ppmCoBetEvidence: readCsvIfExists(join(outDir, 'ppm_cobet_evidence.csv')),
    ppmCoBetChains: readCsvIfExists(join(outDir, 'ppm_cobet_chains.csv')),
    ppmDossierLegs: readCsvIfExists(join(outDir, 'ppm_dossier_legs.csv')),
    ppmOddsBuckets: readCsvIfExists(join(outDir, 'ppm_odds_buckets.csv')),
    gsEvidence: readCsvIfExists(join(outDir, 'player_anomaly_evidence.csv')),
    fantasy402Wagers: readCsvIfExists(join(outDir, 'fantasy402_wagers.csv')),
    fantasy402Players: readCsvIfExists(join(outDir, 'fantasy402_players.csv')),
    fantasy402Flags: readCsvIfExists(join(outDir, 'fantasy402_flags.csv')),
    crossDomainConnections: readCsvIfExists(join(outDir, 'cross_domain_connections.csv')),
    customerAuditSummaryRaw: readFirstJsonOrFallback<CustomerAuditSummary | null>(
      [
        join(outDir, CUSTOMER_AUDIT_SUMMARY_FILENAME),
        join(outDir, LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME),
      ],
      null,
    ),
    customerAuditRows: readCsvIfExists(join(outDir, 'customer_audit.csv')),
    winnerBreakdownSummary: readJsonOrFallback<WinnerBreakdownSummary | null>(
      join(outDir, 'winner_breakdowns_summary.json'),
      null,
    ),
    winnerBreakdownRows: readCsvIfExists(join(outDir, 'winner_breakdowns.csv')),
    profilingSummary: readJsonOrFallback<Record<string, unknown> | null>(
      join(outDir, 'profiling_summary.json'),
      null,
    ),
    playerProfiles: readCsvIfExists(join(outDir, 'player_profiles.csv')),
    sliceBreakdownRows: readCsvIfExists(join(outDir, 'slice_breakdowns.csv')),
    profilingLegsRaw: readJsonOrFallback<CachedLegsEnvelope | null>(
      join(outDir, 'profiling_legs.json'),
      null,
    ),
    customerProfilesHarvestRaw: readFirstJsonOrFallback<CustomerProfilesHarvestCacheFile | null>(
      [
        join(outDir, 'customer-profiles-harvest.json'),
        join(outDir, 'customer_profiles_harvest.json'),
      ],
      null,
    ),
    gsLinkage: readCsvIfExists(join(outDir, 'account_linkage.csv')),
  });
  const customerAuditSummary = customerAuditSummaryRaw;
  const profileLegs: ProfileLeg[] = Array.isArray(profilingLegsRaw?.legs)
    ? profilingLegsRaw.legs
    : [];
  const profilingPipelineClvByBetId = new Map<string, number>(
    Array.isArray(profilingLegsRaw?.pipelineClvEntries) ? profilingLegsRaw.pipelineClvEntries : [],
  );
  const customerProfilesHarvest: HarvestProfile[] = Array.isArray(customerProfilesHarvestRaw?.rows)
    ? customerProfilesHarvestRaw.rows
    : [];
  const toUpperMap = (rows: readonly CsvRecord[], key: string): Map<string, CsvRecord> => {
    const map = new Map<string, CsvRecord>();
    for (const r of rows) {
      const k = (r[key] ?? '').trim().toUpperCase();
      if (k) map.set(k, r);
    }
    return map;
  };
  const groupByUpper = (rows: readonly CsvRecord[], key: string): Map<string, CsvRecord[]> => {
    const map = new Map<string, CsvRecord[]>();
    for (const r of rows) {
      const k = (r[key] ?? '').trim().toUpperCase();
      if (!k) continue;
      const arr = map.get(k) ?? [];
      arr.push(r);
      map.set(k, arr);
    }
    return map;
  };

  const traderActionByPlayer = new Map<string, CsvRecord>();
  for (const act of traderActions) {
    const tid = (act.targetId ?? '').trim().toUpperCase();
    if (tid && (act.targetType ?? '').toLowerCase() === 'player') {
      traderActionByPlayer.set(tid, act);
    }
    for (const member of (act.linkedAccounts ?? '').split(';')) {
      const m = member.trim().toUpperCase();
      if (m && !traderActionByPlayer.has(m)) {
        traderActionByPlayer.set(m, act);
      }
    }
  }

  const byKey = (rows: readonly CsvRecord[], key: string): Map<string, CsvRecord> => {
    const map = new Map<string, CsvRecord>();
    for (const row of rows) {
      const value = (row[key] ?? '').trim().toUpperCase();
      if (value) map.set(value, row);
    }
    return map;
  };
  const linkageClusterById = byKey(linkageClusters, 'clusterId');
  const collarGroupById = byKey(collarGroups, 'groupId');
  const playerProfileById = toUpperMap(playerProfiles, 'playerId');
  for (const row of playerProfiles) {
    for (const alias of [row.canonicalKey, ...(row.playerIds ?? '').split(';')]) {
      const key = (alias ?? '').trim().toUpperCase();
      if (key && !playerProfileById.has(key)) playerProfileById.set(key, row);
    }
  }

  const ppmSharps = ppmPlayers.filter((p) => (p.severity ?? 'none') !== 'none');
  const gsDossierPath = (playerId: string): string =>
    join(
      outDir,
      getDomainAdapter('gslive')?.spec.dossierDir ?? 'dossiers',
      safeFileName(playerId) + '.html',
    );
  const ppmDossierPath = (playerId: string): string =>
    join(
      outDir,
      getDomainAdapter('gsbuilder')?.spec.dossierDir ?? 'gsbuilder-dossiers',
      safeFileName(playerId) + '.html',
    );

  const computedDomains = buildSnapshotDomainRollups({
    runSummary,
    ppmSummary,
    fantasy402Summary,
    settlementSummary,
    linkageClusterCount: linkageClusters.length,
    ppmSharpCount: ppmSharps.length,
    ppmCoBetLinkCount: ppmCoBetLinks.length,
    ppmDedicatedIpLinkCount: ppmCoBetLinks.filter(
      (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
    ).length,
  });
  const domainsSummary =
    normalizeDomainsRollup(domainsSummaryRaw) ??
    normalizeDomainsRollup(runSummary.domains) ??
    computedDomains;
  const snapshotUpdatedAt =
    typeof runSummary.generatedAt === 'string' && runSummary.generatedAt
      ? runSummary.generatedAt
      : null;

  return {
    outDir,
    loadedAt: new Date().toISOString(),
    snapshotUpdatedAt,
    runSummary,
    domainsSummary,
    ppmSummary,
    fantasy402Summary,
    crossDomainSummary,
    fantasy402Wagers,
    fantasy402WagersByPlayer: groupByUpperMap(fantasy402Wagers, 'playerId'),
    fantasy402Players,
    fantasy402PlayerById: toUpperMap(fantasy402Players, 'playerId'),
    fantasy402Flags,
    crossDomainConnections,
    connectionAudit,
    customerAuditSummary,
    customerAuditRows,
    customerAuditById: toUpperMap(customerAuditRows, 'customerId'),
    winnerBreakdownSummary,
    winnerBreakdownRows,
    profilingSummary,
    playerProfiles,
    playerProfileById,
    sliceBreakdownRows,
    profileLegs,
    profilingPipelineClvByBetId,
    customerProfilesHarvest,
    linkageSummary,
    settlementSummary,
    marketRegistrySummary,
    betlogSummary,
    replaySummary,
    predictionBacktestSummary,
    snapshotBacktestSummary,
    clvSummary,
    playerScores,
    playerAlerts,
    playerForensics,
    playerStatistics,
    playerPatterns,
    playerPredictions,
    patternPredictions,
    playerMicrostructure,
    collarGroups,
    playerBetlogMeta,
    profileTemplates,
    betlogSlices,
    betlogDeepEvents,
    traderActions,
    asymmetries,
    agentSummary,
    issues,
    pricingExceptions,
    marketRegistry,
    priceMovement,
    replayAlerts,
    reconDiagnostics,
    linkageClusters,
    linkageEdges,
    linkageShadowPeers,
    patternCatalog,
    patternArchetypes,
    ppmPlayers,
    ppmSharps,
    ppmMarkets,
    ppmEvents,
    ppmIssues,
    ppmCoBetLinks,
    ppmCoBetEvidence,
    ppmCoBetChains,
    ppmDossierLegs,
    ppmOddsBuckets,
    gsEvidence,
    gsPlayerById: toUpperMap(playerScores, 'playerId'),
    gsForensicById: toUpperMap(playerForensics, 'playerId'),
    gsStatById: toUpperMap(playerStatistics, 'playerId'),
    gsPatternById: toUpperMap(playerPatterns, 'playerId'),
    gsPredById: toUpperMap(playerPredictions, 'playerId'),
    gsDiagById: toUpperMap(reconDiagnostics, 'playerId'),
    gsMicroById: toUpperMap(playerMicrostructure, 'playerId'),
    gsBetlogById: toUpperMap(playerBetlogMeta, 'playerId'),
    gsLinkageById: toUpperMap(gsLinkage, 'playerId'),
    linkageClusterById,
    collarGroupById,
    traderActionByPlayer,
    asymmetryByPlayer: toUpperMap(asymmetries, 'playerId'),
    ppmPlayerById: toUpperMap(ppmPlayers, 'playerId'),
    ppmLegsByPlayer: groupByUpper(ppmDossierLegs, 'playerId'),
    ppmBucketsByPlayer: groupByUpper(ppmOddsBuckets, 'playerId'),
    gsEvidenceByPlayer: groupByUpper(gsEvidence, 'playerId'),
    hasGsDossier: (playerId: string) => existsSync(gsDossierPath(playerId)),
    hasPpmDossier: (playerId: string) => existsSync(ppmDossierPath(playerId)),
    hasGsBuilderDossier: (playerId: string) => existsSync(ppmDossierPath(playerId)),
    gsDossierPath,
    ppmDossierPath,
    gsBuilderDossierPath: ppmDossierPath,
  };
}

export async function loadWatchlist(path: string): Promise<string[]> {
  const parsed: unknown = await Bun.file(path)
    .json()
    .catch(() => null);
  if (!Array.isArray(parsed)) return [];
  return [
    ...new Set(
      parsed.map((x) => (typeof x === 'string' ? x.trim().toUpperCase() : '')).filter(Boolean),
    ),
  ];
}

export async function saveWatchlist(path: string, items: readonly string[]): Promise<string[]> {
  const clean = [...new Set(items.map((x) => x.trim().toUpperCase()).filter(Boolean))].sort();
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(clean, null, 2)}\n`);
  return clean;
}

export type { CsvRow, AuditSnapshot, PlayerSnapshotBundle } from './snapshot-store.ts';
export { AuditReportStore } from './snapshot-store.ts';
