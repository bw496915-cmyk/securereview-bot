import { join } from 'node:path';

import { computeSnapshotFreshness } from '../audit/freshness.ts';
import { classifySharedIp, isKnownRelayOrCgnatIp } from '../audit/linkage.ts';
import type { AuditBotStore } from '../bot/store.ts';
import { toFiniteNumber as num } from '../core/coerce.ts';
import { type CsvRecord, parseCsvRecords } from '../core/csv.ts';
import { runCloudflareConnectionAudit } from '../mcp/cloudflare-audit.ts';
import type { McpEnv } from '../mcp/types.ts';
import { numOrNull, optBool, optEnum, optInt, optStr, splitTokens, str } from './shared.ts';

export type IpLookupStoreSlice = Pick<
  AuditBotStore,
  | 'ppmCoBetLinks'
  | 'linkageEdges'
  | 'ppmCoBetEvidence'
  | 'linkageClusters'
  | 'gsLinkageById'
  | 'gsPlayerById'
  | 'playerForensics'
>;

async function readCsvIfExists(path: string): Promise<CsvRecord[]> {
  const file = Bun.file(path);
  return (await file.exists()) ? parseCsvRecords(await file.text()) : [];
}

function toUpperMap(rows: readonly CsvRecord[], key: string): Map<string, CsvRecord> {
  const map = new Map<string, CsvRecord>();
  for (const r of rows) {
    const k = (r[key] ?? '').trim().toUpperCase();
    if (k) map.set(k, r);
  }
  return map;
}

/**
 * Loads only the CSV slices needed by `queryIpLookup`:
 * - Always reads 4 base CSVs (`ppm_cobet_linkage.csv`, `linkage_edges.csv`,
 *   `ppm_cobet_evidence.csv`, `linkage_clusters.csv`).
 * - When `includePlayerContext` is true (i.e. `playerId` is provided), also
 *   reads `account_linkage.csv`, `player_scores.csv`, and `player_forensics.csv`
 *   and builds `gsLinkageById` / `gsPlayerById`.
 */
export async function loadIpLookupStoreSlice(
  outDir: string,
  options: { includePlayerContext?: boolean } = {},
): Promise<IpLookupStoreSlice> {
  const includePlayerContext = options.includePlayerContext === true;
  const {
    ppmCoBetLinks,
    linkageEdges,
    ppmCoBetEvidence,
    linkageClusters,
    gsLinkage,
    playerScores,
    playerForensics,
  } = await Promise.allKeyed({
    ppmCoBetLinks: readCsvIfExists(join(outDir, 'ppm_cobet_linkage.csv')),
    linkageEdges: readCsvIfExists(join(outDir, 'linkage_edges.csv')),
    ppmCoBetEvidence: readCsvIfExists(join(outDir, 'ppm_cobet_evidence.csv')),
    linkageClusters: readCsvIfExists(join(outDir, 'linkage_clusters.csv')),
    gsLinkage: includePlayerContext
      ? readCsvIfExists(join(outDir, 'account_linkage.csv'))
      : Promise.resolve<CsvRecord[]>([]),
    playerScores: includePlayerContext
      ? readCsvIfExists(join(outDir, 'player_scores.csv'))
      : Promise.resolve<CsvRecord[]>([]),
    playerForensics: includePlayerContext
      ? readCsvIfExists(join(outDir, 'player_forensics.csv'))
      : Promise.resolve<CsvRecord[]>([]),
  });

  return {
    ppmCoBetLinks,
    linkageEdges,
    ppmCoBetEvidence,
    linkageClusters,
    gsLinkageById: includePlayerContext
      ? toUpperMap(gsLinkage, 'playerId')
      : new Map<string, CsvRecord>(),
    gsPlayerById: includePlayerContext
      ? toUpperMap(playerScores, 'playerId')
      : new Map<string, CsvRecord>(),
    playerForensics,
  };
}

const IP_LOOKUP_PLAYER_ID_MAX_LEN = 60;

export async function loadAndQueryIpLookup(
  outDir: string,
  input: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const includePlayerContext = Boolean(optStr(input, 'playerId', IP_LOOKUP_PLAYER_ID_MAX_LEN));
  const slice = await loadIpLookupStoreSlice(outDir, { includePlayerContext });
  return queryIpLookup(slice, input);
}

export function queryIpLookup(
  store: IpLookupStoreSlice,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const ipRaw = optStr(input, 'ip', 64);
  const playerRaw = optStr(input, 'playerId', IP_LOOKUP_PLAYER_ID_MAX_LEN)?.toUpperCase();
  const limit = optInt(input, 'limit', 1, 200, 50);
  const ipNeedle = ipRaw?.toLowerCase();

  const rowHasIp = (csv: string | undefined): boolean => {
    if (!ipNeedle) return false;
    return splitTokens(csv).some((tok) => tok.toLowerCase().includes(ipNeedle));
  };

  const matchedPpmLinks = store.ppmCoBetLinks.filter((r) => {
    if (!ipNeedle && !playerRaw) return str(r.dedicatedSharedIps).trim() !== '';
    const byIp = rowHasIp(r.dedicatedSharedIps) || rowHasIp(r.relaySharedIps);
    const byPlayer =
      !!playerRaw &&
      (str(r.sharpPlayerId).toUpperCase() === playerRaw ||
        str(r.peerPlayerId).toUpperCase() === playerRaw);
    return byIp || byPlayer;
  });

  const matchedGsEdges = store.linkageEdges.filter((e) => {
    const byIp = rowHasIp(e.dedicatedIps) || rowHasIp(e.relayIps);
    const byPlayer =
      !!playerRaw &&
      (str(e.playerA).toUpperCase() === playerRaw || str(e.playerB).toUpperCase() === playerRaw);
    if (!ipNeedle && !playerRaw) return str(e.dedicatedIps).trim() !== '';
    return byIp || byPlayer;
  });

  const matchedCoBetPlays = store.ppmCoBetEvidence.filter((ev) => {
    if (!ipNeedle && !playerRaw) return false;
    const byIp = ipNeedle ? str(ev.sharedIp).toLowerCase().includes(ipNeedle) : false;
    const byPlayer =
      !!playerRaw &&
      [ev.sharpPlayerId, ev.peerPlayerId, ev.leaderId, ev.followerId].some(
        (p) => str(p).toUpperCase() === playerRaw,
      );
    return byIp || byPlayer;
  });

  const matchedClusters = store.linkageClusters.filter((c) => {
    const byIp = rowHasIp(c.dedicatedIps);
    const byPlayer =
      !!playerRaw && splitTokens(c.members).some((m) => m.toUpperCase() === playerRaw);
    return byIp || byPlayer;
  });

  const counterpartyMap = new Map<
    string,
    { playerId: string; agents: Set<string>; relations: Set<string>; maxConfidence: number }
  >();
  const touchPlayer = (id: unknown, agent: unknown, rel: string, conf: number): void => {
    const pid = str(id).trim().toUpperCase();
    if (!pid) return;
    const entry = counterpartyMap.get(pid) ?? {
      playerId: str(id).trim(),
      agents: new Set<string>(),
      relations: new Set<string>(),
      maxConfidence: 0,
    };
    if (str(agent)) entry.agents.add(str(agent));
    entry.relations.add(rel);
    entry.maxConfidence = Math.max(entry.maxConfidence, conf);
    counterpartyMap.set(pid, entry);
  };
  for (const r of matchedPpmLinks) {
    touchPlayer(r.sharpPlayerId, r.sharpAgent, 'ppm_cobet', num(r.confidenceScore));
    touchPlayer(r.peerPlayerId, r.peerAgent, 'ppm_cobet', num(r.confidenceScore));
  }
  for (const e of matchedGsEdges) {
    touchPlayer(e.playerA, e.agentA, 'gs_edge', num(e.confidenceScore));
    touchPlayer(e.playerB, e.agentB, 'gs_edge', num(e.confidenceScore));
  }

  let ipClassification: string | null = null;
  let isRelayCgnat: boolean | null = null;
  if (ipRaw && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ipRaw)) {
    isRelayCgnat = isKnownRelayOrCgnatIp(ipRaw);
    const degree = counterpartyMap.size;
    ipClassification = classifySharedIp(ipRaw, degree);
  }

  const accountLinkage = playerRaw ? (store.gsLinkageById.get(playerRaw) ?? null) : null;
  const gsForensic = playerRaw ? (store.gsPlayerById.get(playerRaw) ?? null) : null;

  return {
    query: { ip: ipRaw ?? null, playerId: playerRaw ?? null },
    ipClassification,
    isKnownRelayOrCgnat: isRelayCgnat,
    classificationNote:
      'relay_or_nat / high-degree shared IPs can be shared carrier NAT or corporate egress — require co-bet timing or additional linkage signals.',
    summary: {
      ppmLinksMatched: matchedPpmLinks.length,
      ppmDedicatedLinks: matchedPpmLinks.filter(
        (r) => str(r.ipCrossRefStatus) === 'dedicated_ip_match',
      ).length,
      gsEdgesMatched: matchedGsEdges.length,
      gsDedicatedEdges: matchedGsEdges.filter((e) => str(e.dedicatedIps).trim() !== '').length,
      coBetPlaysMatched: matchedCoBetPlays.length,
      clustersMatched: matchedClusters.length,
      uniquePlayersInvolved: counterpartyMap.size,
    },
    playerContext: playerRaw
      ? {
          accountLinkage,
          gsScore: gsForensic
            ? {
                playerId: gsForensic.playerId,
                agent: gsForensic.agent,
                severity: gsForensic.severity,
                tickets: gsForensic.tickets,
                profit: gsForensic.profit,
              }
            : null,
          forensicsSummary: (() => {
            const f = store.playerForensics.find(
              (row) => str(row.playerId).toUpperCase() === playerRaw,
            );
            return f
              ? {
                  ipCount: num(f.ipCount),
                  sameIpFlaggedPeers: str(f.sameIpFlaggedPeers),
                  userGroupIds: str(f.userGroupIds),
                }
              : null;
          })(),
        }
      : null,
    playersInvolved: [...counterpartyMap.values()]
      .sort((a, b) => b.maxConfidence - a.maxConfidence)
      .slice(0, limit)
      .map((e) => ({
        playerId: e.playerId,
        agents: [...e.agents],
        relations: [...e.relations],
        maxConfidence: e.maxConfidence,
      })),
    ppmLinks: matchedPpmLinks.slice(0, limit).map((r) => ({
      sharpPlayerId: str(r.sharpPlayerId),
      peerPlayerId: str(r.peerPlayerId),
      sharpAgent: str(r.sharpAgent),
      peerAgent: str(r.peerAgent),
      ipCrossRefStatus: str(r.ipCrossRefStatus),
      dedicatedSharedIps: str(r.dedicatedSharedIps),
      relaySharedIps: str(r.relaySharedIps),
      matchingPlays: num(r.matchingPlays),
      medianDeltaSec: numOrNull(r.medianDeltaSec),
      timingRole: str(r.timingRole),
      confidenceScore: numOrNull(r.confidenceScore),
    })),
    gsEdges: matchedGsEdges.slice(0, limit).map((e) => ({
      playerA: str(e.playerA),
      playerB: str(e.playerB),
      agentA: str(e.agentA),
      agentB: str(e.agentB),
      dedicatedIps: str(e.dedicatedIps),
      relayIps: str(e.relayIps),
      confidenceScore: numOrNull(e.confidenceScore),
      primarySignal: str(e.primarySignal),
      syncCoBets: numOrNull(e.syncCoBets),
    })),
    coBetSharedIpPlays: matchedCoBetPlays.slice(0, limit).map((ev) => ({
      eventId: str(ev.eventId),
      sharedIp: str(ev.sharedIp),
      leaderId: str(ev.leaderId),
      followerId: str(ev.followerId),
      leaderBetTimeIso: str(ev.leaderBetTimeIso),
      followerBetTimeIso: str(ev.followerBetTimeIso),
      deltaSec: numOrNull(ev.deltaSec),
      oddsMove: numOrNull(ev.oddsMove),
      priceImpact: str(ev.priceImpact),
      market: str(ev.market),
    })),
    clusters: matchedClusters.slice(0, limit).map((c) => ({
      clusterId: str(c.clusterId),
      label: str(c.label),
      members: str(c.members),
      dedicatedIps: str(c.dedicatedIps),
      combinedProfit: numOrNull(c.combinedProfit),
    })),
  };
}

export async function queryConnectionHealth(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
  ctx?: { mcpEnv?: McpEnv; fetch?: typeof fetch },
): Promise<Record<string, unknown>> {
  const live = optBool(input, 'live', false);
  const severity = optEnum(input, 'severity', ['all', 'critical', 'high', 'medium', 'info'], 'all');
  const limit = optInt(input, 'limit', 1, 200, 25);

  let report = store.connectionAudit;
  let source = report ? 'cached' : 'none';
  let liveError: string | null = null;
  if (live) {
    try {
      report = await runCloudflareConnectionAudit({ env: ctx?.mcpEnv, fetch: ctx?.fetch });
      source = 'live';
    } catch (error) {
      liveError = error instanceof Error ? error.message : String(error);
      source = report ? 'cached_after_live_error' : 'none';
    }
  }

  const connMinRank: Record<string, number> = { all: -1, info: 0, medium: 2, high: 3, critical: 4 };
  const filteredFindings = report
    ? report.findings
        .filter((f) => {
          const rank =
            f.severity === 'critical'
              ? 4
              : f.severity === 'high'
                ? 3
                : f.severity === 'medium'
                  ? 2
                  : 1;
          return rank >= (connMinRank[severity] ?? -1);
        })
        .slice(0, limit)
    : [];

  const f402 = store.fantasy402Summary;
  const bridgeJobsOk = num(f402.bridgeJobsOk);
  const bridgeJobsTotal = num(f402.bridgeJobsTotal);
  const gatesFail = num(f402.gatesFail);
  const r2Fresh = num(f402.r2Fresh);
  const r2Total = num(f402.r2Total);
  const oracleMismatches = num(store.settlementSummary.mismatches);
  const oracleCoverage = numOrNull(store.settlementSummary.coverageRate);
  const oracleCoverageLow = oracleCoverage !== null && oracleCoverage < 0.9;
  const f402VolumeMismatches = num(f402.volumeMismatches);
  const critCount = report ? report.summary.criticalCount : 0;
  const highCount = report ? report.summary.highCount : 0;
  const runSummary = store.runSummary ?? {};
  const gatePassed =
    typeof runSummary.reconciliationGatePassed === 'boolean'
      ? runSummary.reconciliationGatePassed
      : null;
  const gateReason =
    typeof runSummary.reconciliationGateReason === 'string'
      ? runSummary.reconciliationGateReason
      : null;

  // Local snapshot freshness: missing or expired reports make the health verdict
  // degraded even when no Cloudflare/bridge/oracle findings are available.
  const runSummaryPresent = Object.keys(runSummary).length > 0;
  const reportGeneratedAt =
    typeof runSummary.generatedAt === 'string' && runSummary.generatedAt.trim()
      ? runSummary.generatedAt
      : null;
  const localUpdatedAt = store.snapshotUpdatedAt ?? reportGeneratedAt;
  const localUpdatedMs = localUpdatedAt ? Date.parse(localUpdatedAt) : Number.NaN;
  const localSnapshotAgeSec = Number.isFinite(localUpdatedMs)
    ? Math.max(0, Math.round((Date.now() - localUpdatedMs) / 1000))
    : null;
  const localSnapshotThresholdSec = 1800;
  const localSnapshotMissing = !runSummaryPresent;
  const localSnapshotStale =
    runSummaryPresent &&
    localSnapshotAgeSec !== null &&
    localSnapshotAgeSec > localSnapshotThresholdSec;
  const diskFreshness = computeSnapshotFreshness(store.outDir);
  const connectionGeneratedAt = report?.summary.generatedAt ?? null;
  const connectionGeneratedMs = connectionGeneratedAt
    ? Date.parse(connectionGeneratedAt)
    : Number.NaN;
  const connectionAgeSec = Number.isFinite(connectionGeneratedMs)
    ? Math.max(0, Math.round((Date.now() - connectionGeneratedMs) / 1000))
    : null;
  const connectionStale = !live && connectionAgeSec !== null && connectionAgeSec > 6 * 3600;

  const warnings: string[] = [];
  if (localSnapshotMissing) {
    warnings.push(
      'Local report snapshot is missing (reports/audit/latest/run_summary.json not loaded) — run the audit pipeline/refresh before trusting dashboard or bot data.',
    );
  } else if (localSnapshotStale) {
    warnings.push(
      `Local report snapshot is stale (${localSnapshotAgeSec}s old; updated ${localUpdatedAt}; threshold ${localSnapshotThresholdSec}s). Re-run the audit refresh.`,
    );
  }
  if (gatePassed === false) {
    warnings.push(
      `Local report reconciliation gate failed: ${gateReason ?? 'mismatches detected'} (run_summary.json).`,
    );
  }
  if (bridgeJobsTotal > 0 && bridgeJobsOk < bridgeJobsTotal) {
    warnings.push(`Fantasy402 bridge jobs OK ${bridgeJobsOk}/${bridgeJobsTotal}.`);
  }
  if (gatesFail > 0)
    warnings.push(`${gatesFail} reconciliation gate(s) failing on Fantasy402 bridge.`);
  if (f402VolumeMismatches > 0) {
    warnings.push(`Fantasy402 bridge volume mismatches: ${f402VolumeMismatches}.`);
  }
  if (r2Total > 0 && r2Fresh < r2Total) warnings.push(`R2 snapshots fresh ${r2Fresh}/${r2Total}.`);
  if (oracleMismatches > 0) warnings.push(`Settlement oracle mismatches: ${oracleMismatches}.`);
  if (oracleCoverageLow) {
    warnings.push(
      `Settlement oracle coverage is ${(oracleCoverage * 100).toFixed(1)}% (${num(store.settlementSummary.skipped)} legs skipped) — zero mismatches only covers tested legs.`,
    );
  }
  if (connectionStale) {
    warnings.push(
      `Cached connection audit is stale (${connectionAgeSec}s old; generated ${connectionGeneratedAt}). Use live=true to refresh.`,
    );
  }
  if (store.customerAuditSummary?.customerPatternsStale) {
    warnings.push('customer-patterns snapshot is stale relative to policy window.');
  }
  for (const w of store.customerAuditSummary?.sourceWarnings ?? []) warnings.push(w);
  for (const w of store.winnerBreakdownSummary?.sourceWarnings ?? []) warnings.push(w);

  let verdict: 'healthy' | 'degraded' | 'critical' = 'healthy';
  if (critCount > 0 || gatesFail > 0) verdict = 'critical';
  else if (
    highCount > 0 ||
    bridgeJobsOk < bridgeJobsTotal ||
    r2Fresh < r2Total ||
    oracleMismatches > 0 ||
    oracleCoverageLow ||
    f402VolumeMismatches > 0 ||
    gatePassed === false ||
    localSnapshotMissing ||
    localSnapshotStale ||
    connectionStale ||
    Boolean(store.customerAuditSummary?.customerPatternsStale)
  ) {
    verdict = 'degraded';
  }

  return {
    verdict,
    verdictReasons: warnings.slice(0, 10),
    localReconciliation: { passed: gatePassed, reason: gateReason },
    localSnapshotFreshness: {
      present: runSummaryPresent,
      updatedAt: localUpdatedAt,
      ageSec: localSnapshotAgeSec,
      thresholdSec: localSnapshotThresholdSec,
      stale: localSnapshotStale,
      missing: localSnapshotMissing,
      disk: diskFreshness,
    },
    bridge: {
      jobsOk: bridgeJobsOk,
      jobsTotal: bridgeJobsTotal,
      gatesPass: num(f402.gatesPass),
      gatesFail,
      gatesSkipped: num(f402.gatesSkipped),
      r2Fresh,
      r2Total,
      asOf: f402.asOf ?? null,
      source: f402.source ?? null,
      volumeMismatches: f402VolumeMismatches,
    },
    settlementOracle: {
      legs: num(store.settlementSummary.legs),
      covered: num(store.settlementSummary.covered),
      matched: num(store.settlementSummary.matched),
      mismatches: oracleMismatches,
      coverageRate: oracleCoverage,
      coverageLow: oracleCoverageLow,
      skipped: num(store.settlementSummary.skipped),
      skippedByReason: store.settlementSummary.skippedByReason ?? {},
    },
    connectionAuditFreshness: {
      generatedAt: connectionGeneratedAt,
      ageSec: connectionAgeSec,
      stale: connectionStale,
    },
    gradeLagStates: store.winnerBreakdownSummary?.r2StateRollup
      ? {
          capturedAt: store.winnerBreakdownSummary.r2StateRollup.capturedAt,
          windowText: store.winnerBreakdownSummary.r2StateRollup.windowText,
          states: store.winnerBreakdownSummary.r2StateRollup.states.map((s) => ({
            state: s.state,
            wagers: s.wagers,
            gradeLagP50: s.gradeLagP50,
          })),
        }
      : null,
    topReconciliationDiscrepancies: [...store.reconDiagnostics]
      .sort((a, b) => Math.abs(num(b.profitDiff)) - Math.abs(num(a.profitDiff)))
      .slice(0, 10)
      .map((r) => ({
        playerId: str(r.playerId),
        agent: str(r.agent),
        reportProfit: num(r.reportProfit),
        calcProfit: num(r.calcProfit),
        profitDiff: num(r.profitDiff),
        legDiff: num(r.legDiff),
        bestMatchingBasis: str(r.bestMatchingBasis),
        causeHint: str(r.causeHint),
      })),
    sourceWarnings: [
      ...new Set([
        ...(store.customerAuditSummary?.sourceWarnings ?? []),
        ...(store.winnerBreakdownSummary?.sourceWarnings ?? []),
      ]),
    ],
    connectionAudit: report
      ? {
          source,
          liveError,
          summary: report.summary,
          hostProbes: report.hostProbes.slice(0, limit),
          findings: filteredFindings,
        }
      : {
          source: 'none',
          liveError,
          message:
            'No cached Cloudflare connection audit report. Call connection_health with { live: true } or run /mcp audit.',
        },
  };
}
