import { isPlainRecord } from '../core/coerce.ts';
import type { DataCompletenessReport } from './data-completeness.ts';
import {
  normalizeSourceCoverageReport,
  PROFILE_LIFETIME_FILL_MIN_PCT,
  PROFILE_MATCH_MIN_PCT,
  type SourceCoverageReport,
} from './source-coverage.ts';
import type { AuditRunSummary } from './types.ts';
import { AUDIT_OUTPUT_SCHEMA_VERSION } from './writer-guard.ts';

export const GROUNDING_ACCOUNTING_SCHEMA_VERSION = 1 as const;
export type GroundingAccountingSchemaVersion = typeof GROUNDING_ACCOUNTING_SCHEMA_VERSION;

export type VerificationFace = 'D' | 'C' | 'M';
export type VerificationFaceStatus = 'discharged' | 'degraded' | 'blocked';
export type ExternalChannelAvailability =
  'available' | 'stale' | 'missing' | 'rbac_blocked' | 'unmeasured';
export type LifetimeFieldsObservation = 'observed_nonzero' | 'unmeasured_placeholder' | 'absent';

export interface AttributedSuppression {
  readonly rule: string;
  readonly face: 'D' | 'M';
  readonly reason: string;
}

export interface ClosedInputChannel {
  readonly id: string;
  readonly feedKey: string;
  readonly label: string;
  readonly status: 'fresh' | 'stale' | 'missing';
  readonly latestRecordAt: string | null;
  readonly coverageSource: string;
  readonly coversReportWindow: boolean | null;
}

export interface ExternalChannelAccounting {
  readonly id: string;
  readonly label: string;
  readonly status: ExternalChannelAvailability;
  readonly requiredFor: readonly string[];
  readonly currentSignal: string;
  readonly remediation: string;
}

export interface DeterminationFace {
  readonly status: VerificationFaceStatus;
  readonly owes: 'witness';
  readonly summary: string;
  readonly missingWitnesses: readonly string[];
  readonly unmeasuredPlaceholders: readonly string[];
  readonly rbacBlockedEndpoints: readonly string[];
}

export interface CertifiabilityFace {
  readonly status: VerificationFaceStatus;
  readonly owes: 'voucher';
  readonly summary: string;
  readonly reconciliationGatePassed: boolean;
  readonly reconciliationGateReason: string | null;
  readonly settlementCoverageRate: number | null;
  readonly settlementMismatches: number;
  readonly deterministicIssues: number;
  readonly reportErrorKeys: readonly string[];
  readonly droppedBetRows: number;
  readonly writerSchemaVersion: number;
  readonly profilingFingerprint: string | null;
}

export interface MonotonicityFace {
  readonly status: VerificationFaceStatus;
  readonly owes: 'watcher';
  readonly summary: string;
  readonly sourceCoverageStatus: 'fresh' | 'stale' | 'missing' | 'unavailable';
  readonly staleFeeds: readonly string[];
  readonly missingFeeds: readonly string[];
  readonly sourceWindowShortfalls: readonly string[];
  readonly writerGuardProtected: true;
}

export interface GroundingAccountingReport {
  readonly schemaVersion: GroundingAccountingSchemaVersion;
  readonly generatedAt: string;
  readonly overallStatus: VerificationFaceStatus;
  readonly failClosedScoring: {
    readonly status: 'allowed' | 'suppressed';
    readonly suppressedRules: readonly string[];
    readonly attributedSuppressions: readonly AttributedSuppression[];
    readonly reasons: readonly string[];
  };
  readonly faces: {
    readonly determination: DeterminationFace;
    readonly certifiability: CertifiabilityFace;
    readonly monotonicity: MonotonicityFace;
  };
  readonly threeSourceAccounting: {
    readonly closedInputs: readonly ClosedInputChannel[];
    readonly refineryOutputs: readonly string[];
    readonly externalChannels: readonly ExternalChannelAccounting[];
  };
  readonly defeasibleNotes: readonly string[];
}

export interface GroundingAccountingInput {
  readonly runSummary?: AuditRunSummary | Readonly<Record<string, unknown>> | null;
  readonly sourceCoverage?: SourceCoverageReport | null;
  readonly dataCompleteness?: DataCompletenessReport | null;
  readonly nowIso?: string;
}

const REFINERY_OUTPUTS: readonly string[] = [
  'deterministic integrity checks (checks.ts)',
  'P&L and summary reconciliation (reconcile.ts, summary-reconciliation.ts)',
  'exact statistical screens & CUSUM (scoring.ts, statistics.ts)',
  'account linkage & PPM co-bet chains (linkage.ts, ppm.ts)',
  'independent settlement oracle (settlement-oracle.ts)',
  'zero-lookahead walk-forward replay (replay.ts)',
];

const STATUS_SEVERITY: Record<VerificationFaceStatus, number> = {
  discharged: 0,
  degraded: 1,
  blocked: 2,
};

function worstFaceStatus(statuses: readonly VerificationFaceStatus[]): VerificationFaceStatus {
  let worst: VerificationFaceStatus = 'discharged';
  for (const s of statuses) {
    if (STATUS_SEVERITY[s] > STATUS_SEVERITY[worst]) worst = s;
  }
  return worst;
}

function readNum(rec: Readonly<Record<string, unknown>> | null, key: string): number {
  if (!rec) return 0;
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function readOptNum(rec: Readonly<Record<string, unknown>> | null, key: string): number | null {
  if (!rec) return null;
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function readOptStr(rec: Readonly<Record<string, unknown>> | null, key: string): string | null {
  if (!rec) return null;
  const val = rec[key];
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function feedStatusById(
  sc: SourceCoverageReport | null,
  id: string,
): 'fresh' | 'stale' | 'missing' | null {
  if (!sc) return null;
  const found = sc.feeds.find((f) => f.id === id);
  return found ? found.status : null;
}

function mapFeedAvailability(
  status: 'fresh' | 'stale' | 'missing' | null,
): ExternalChannelAvailability {
  if (status === 'fresh') return 'available';
  if (status === 'stale') return 'stale';
  if (status === 'missing') return 'missing';
  return 'unmeasured';
}

function attributeSuppressionFace(rule: string, sc: SourceCoverageReport): 'D' | 'M' {
  if (rule.startsWith('window-shortfall:')) return 'M';
  if (rule === 'profile_derived_signals' || rule === 'lifetime_profitability_signals') return 'D';
  if (
    rule === 'closing_line_sharp' ||
    rule === 'ring_cluster_member:customer-patterns' ||
    rule === 'cross_domain_unthrottled:clv-sharp'
  ) {
    return feedStatusById(sc, 'customerPatterns') === 'stale' ? 'M' : 'D';
  }
  if (rule === 'gsLive.bets-derived scoring') {
    return feedStatusById(sc, 'gsLive.bets') === 'stale' ? 'M' : 'D';
  }
  if (rule === 'gsBuilder.bets-derived scoring') {
    return feedStatusById(sc, 'gsBuilder.bets') === 'stale' ? 'M' : 'D';
  }
  if (rule === 'fantasy402.live-derived scoring') {
    return feedStatusById(sc, 'fantasy402.live') === 'stale' ? 'M' : 'D';
  }
  return sc.staleFeeds.length > 0 || sc.sourceWindowShortfalls.length > 0 ? 'M' : 'D';
}

function findReasonForRule(rule: string, reasons: readonly string[]): string {
  const match = reasons.find((r) => r.includes(rule));
  if (match) return match;
  if (rule === 'closing_line_sharp' || rule === 'ring_cluster_member:customer-patterns') {
    return reasons.find((r) => r.includes('customer-patterns') || r.includes('CLV')) ?? rule;
  }
  if (rule === 'cross_domain_unthrottled:clv-sharp') {
    return (
      reasons.find((r) => r.includes('closing_line_sharp') || r.includes('customer-patterns')) ??
      rule
    );
  }
  if (rule === 'profile_derived_signals') {
    return reasons.find((r) => r.includes('profile match rate')) ?? rule;
  }
  if (rule === 'lifetime_profitability_signals') {
    return reasons.find((r) => r.includes('lifetimeNet fill')) ?? rule;
  }
  if (rule.startsWith('window-shortfall:')) {
    return reasons.find((r) => r.includes('source window shortfall')) ?? rule;
  }
  return reasons[0] ?? rule;
}

/**
 * Returns true only when closing-line value has real backing measurements.
 * When `priceSnapshots === 0 && eventLogs === 0`, CLV is unavailable (not 0%).
 */
export function isClvMeasured(
  clv:
    { readonly snapshots?: number | null; readonly matchedLegs?: number | null } | null | undefined,
  sourceCoverage?: SourceCoverageReport | null,
): boolean {
  if (sourceCoverage && sourceCoverage.clv.available === false) return false;
  const snapshots = Number(clv?.snapshots ?? 0);
  const matchedLegs = Number(clv?.matchedLegs ?? 0);
  return (
    (Number.isFinite(snapshots) && snapshots > 0) ||
    (Number.isFinite(matchedLegs) && matchedLegs > 0)
  );
}

/**
 * Computes orthogonal D/C/M verification faces and Three-Source Accounting
 * from `sourceCoverage` (sole freshness authority), reconciliation gates,
 * settlement oracle checks, and Manager Tools RBAC scope.
 */
export function buildGroundingAccounting(
  input: GroundingAccountingInput,
): GroundingAccountingReport {
  const runRec: Readonly<Record<string, unknown>> | null = isPlainRecord(input.runSummary)
    ? input.runSummary
    : null;
  const sourceCoverage =
    input.sourceCoverage ?? (runRec ? normalizeSourceCoverageReport(runRec.sourceCoverage) : null);
  const generatedAt =
    input.nowIso ??
    readOptStr(runRec, 'generatedAt') ??
    sourceCoverage?.generatedAt ??
    new Date().toISOString();

  // Read summary signals safely
  const clvSnapshots = readNum(runRec, 'clvSnapshots');
  const clvMatchedLegs = readNum(runRec, 'clvMatchedLegs');
  const clvMeasured = sourceCoverage
    ? sourceCoverage.clv.available
    : isClvMeasured({ snapshots: clvSnapshots, matchedLegs: clvMatchedLegs });

  const fantasy402Wagers = readNum(runRec, 'fantasy402Wagers');
  const f402FeedStatus = feedStatusById(sourceCoverage, 'fantasy402.live');
  const fantasy402Loaded =
    fantasy402Wagers > 0 || (f402FeedStatus !== null && f402FeedStatus !== 'missing');

  const rbacMatrix = input.dataCompleteness?.rbacMatrix ?? null;
  const rbacScope = rbacMatrix?.sessionScope ?? 'unknown';
  const rbacBlockedEndpoints: string[] =
    rbacScope === 'agent-only' && rbacMatrix ? [...rbacMatrix.doNotChaseOnAgent] : [];

  // 1. Determination face (D) — owes a witness
  const missingWitnesses: string[] = [];
  const unmeasuredPlaceholders: string[] = [];

  if (!sourceCoverage) {
    missingWitnesses.push('sourceCoverage:absent');
  } else {
    for (const feedId of sourceCoverage.missingFeeds) {
      missingWitnesses.push(`feed:${feedId}`);
    }
  }
  if (!clvMeasured) {
    missingWitnesses.push('clv:priceSnapshots+eventLogs');
    unmeasuredPlaceholders.push(
      'clv (opening->accepted price-movement proxy only, not closing-line CLV)',
    );
  }
  if (sourceCoverage) {
    const { profiles } = sourceCoverage;
    if (profiles.auditUniverse > 0 && (profiles.matchRatePct ?? 0) < PROFILE_MATCH_MIN_PCT) {
      missingWitnesses.push('profiles:low_match_rate');
    }
    if (profiles.harvestProfiles > 0) {
      const fillPct = (profiles.lifetimeNetNonZero / profiles.harvestProfiles) * 100;
      if (fillPct < PROFILE_LIFETIME_FILL_MIN_PCT) {
        missingWitnesses.push('profiles:lifetime_fields_unmeasured');
      }
      if (
        profiles.lifetimeFieldsAreUnmeasuredPlaceholders &&
        profiles.lifetimeNetNonZero < profiles.harvestProfiles
      ) {
        unmeasuredPlaceholders.push(
          'customerProfiles.lifetimeFields (zeros are unmeasured placeholders, not $0)',
        );
      }
    }
  }
  if (fantasy402Loaded) {
    missingWitnesses.push('fantasy402:settled_wl_absent');
  }
  if (rbacBlockedEndpoints.length > 0) {
    missingWitnesses.push('managerTools:agent_403_endpoints');
  }

  const dStatus: VerificationFaceStatus =
    !sourceCoverage || sourceCoverage.missingFeeds.length > 0
      ? 'blocked'
      : missingWitnesses.length > 0
        ? 'degraded'
        : 'discharged';
  const determination: DeterminationFace = {
    status: dStatus,
    owes: 'witness',
    summary:
      dStatus === 'discharged'
        ? 'All required witness feeds and external channels for this run are present.'
        : dStatus === 'blocked'
          ? `Missing required witness source(s): ${missingWitnesses.join(', ')}.`
          : `Witness gaps limit certainty: ${missingWitnesses.join(', ')}.`,
    missingWitnesses,
    unmeasuredPlaceholders,
    rbacBlockedEndpoints,
  };

  // 2. Certifiability face (C) — owes a voucher
  const reconciliationGateRecorded = typeof runRec?.reconciliationGatePassed === 'boolean';
  const reconciliationGatePassed = runRec?.reconciliationGatePassed === true;
  const reconciliationGateReason = readOptStr(runRec, 'reconciliationGateReason');
  const settlementCoverageRate = readOptNum(runRec, 'settlementCoverageRate');
  const settlementMismatches = readNum(runRec, 'settlementMismatches');
  const settlementLegs = readNum(runRec, 'settlementLegs');
  const deterministicIssues = readNum(runRec, 'deterministicIssues');
  const reportErrorKeys = isPlainRecord(runRec?.reportErrors)
    ? Object.keys(runRec.reportErrors)
    : [];
  const droppedBetRows = readNum(runRec, 'droppedBetRows');
  const profilingFingerprint = readOptStr(runRec, 'profilingFingerprint');

  const cBlockedReasons: string[] = [];
  if (!reconciliationGateRecorded) {
    cBlockedReasons.push('reconciliation gate not recorded in run_summary');
  } else if (!reconciliationGatePassed) {
    cBlockedReasons.push(reconciliationGateReason ?? 'reconciliation gate failed');
  }
  if (settlementMismatches > 0) {
    cBlockedReasons.push(`${settlementMismatches} settlement mismatch(es)`);
  }
  if (reportErrorKeys.length > 0) {
    cBlockedReasons.push(`collector report error(s): ${reportErrorKeys.join(', ')}`);
  }

  const cDegradedReasons: string[] = [];
  if (settlementLegs > 0 && settlementCoverageRate !== null && settlementCoverageRate < 1) {
    cDegradedReasons.push(`settlement coverage ${(settlementCoverageRate * 100).toFixed(1)}%`);
  }
  if (deterministicIssues > 0) {
    cDegradedReasons.push(`${deterministicIssues} deterministic issue(s)`);
  }
  if (droppedBetRows > 0) {
    cDegradedReasons.push(`${droppedBetRows} dropped bet row(s)`);
  }

  const cStatus: VerificationFaceStatus =
    cBlockedReasons.length > 0
      ? 'blocked'
      : cDegradedReasons.length > 0
        ? 'degraded'
        : 'discharged';
  const certifiability: CertifiabilityFace = {
    status: cStatus,
    owes: 'voucher',
    summary:
      cStatus === 'discharged'
        ? 'Reconciliation gate, settlement checks, and deterministic invariants passed.'
        : cStatus === 'blocked'
          ? `Certifiability blocked: ${cBlockedReasons.join('; ')}.`
          : `Certifiability passed with caveats: ${cDegradedReasons.join('; ')}.`,
    reconciliationGatePassed,
    reconciliationGateReason,
    settlementCoverageRate,
    settlementMismatches,
    deterministicIssues,
    reportErrorKeys,
    droppedBetRows,
    writerSchemaVersion: AUDIT_OUTPUT_SCHEMA_VERSION,
    profilingFingerprint,
  };

  // 3. Monotonicity face (M) — owes a watcher (solely governed by sourceCoverage)
  let monotonicity: MonotonicityFace;
  if (!sourceCoverage) {
    monotonicity = {
      status: 'blocked',
      owes: 'watcher',
      summary: 'sourceCoverage is unavailable; file mtimes cannot certify feed freshness.',
      sourceCoverageStatus: 'unavailable',
      staleFeeds: [],
      missingFeeds: [],
      sourceWindowShortfalls: [],
      writerGuardProtected: true,
    };
  } else {
    const staleFeeds = [...sourceCoverage.staleFeeds];
    const missingFeeds = [...sourceCoverage.missingFeeds];
    const sourceWindowShortfalls = [...sourceCoverage.sourceWindowShortfalls];
    const mStatus: VerificationFaceStatus =
      staleFeeds.length > 0 || sourceWindowShortfalls.length > 0
        ? 'blocked'
        : missingFeeds.length > 0
          ? 'degraded'
          : 'discharged';
    monotonicity = {
      status: mStatus,
      owes: 'watcher',
      summary:
        mStatus === 'discharged'
          ? 'All source feeds are fresh and cover the report window (record timestamps, not mtimes).'
          : mStatus === 'blocked'
            ? `Stale or truncated source feed(s): stale=[${staleFeeds.join(', ')}], shortfalls=[${sourceWindowShortfalls.join(', ')}].`
            : `Present feeds are fresh, but missing feed(s) lack freshness attestation: [${missingFeeds.join(', ')}].`,
      sourceCoverageStatus: sourceCoverage.status,
      staleFeeds,
      missingFeeds,
      sourceWindowShortfalls,
      writerGuardProtected: true,
    };
  }

  // 4. Fail-closed scoring with D/M attribution
  const failClosedScoring = sourceCoverage
    ? {
        status: sourceCoverage.scoring.status,
        suppressedRules: [...sourceCoverage.scoring.suppressedRules],
        attributedSuppressions: sourceCoverage.scoring.suppressedRules.map((rule) => ({
          rule,
          face: attributeSuppressionFace(rule, sourceCoverage),
          reason: findReasonForRule(rule, sourceCoverage.scoring.reasons),
        })),
        reasons: [...sourceCoverage.scoring.reasons],
      }
    : {
        status: 'suppressed' as const,
        suppressedRules: ['sourceCoverage:unavailable'],
        attributedSuppressions: [
          {
            rule: 'sourceCoverage:unavailable',
            face: 'M' as const,
            reason: 'sourceCoverage missing from run_summary; file mtimes cannot certify freshness',
          },
        ],
        reasons: ['sourceCoverage missing from run_summary; file mtimes cannot certify freshness'],
      };

  // 5. Three-Source Accounting (Closed Inputs Y, Refineries, External Channels E)
  const closedInputs: ClosedInputChannel[] = sourceCoverage
    ? sourceCoverage.feeds
        .filter((f) => f.id !== 'clv' && !f.id.startsWith('stream.'))
        .map((f) => ({
          id: f.id,
          feedKey: f.feedKey,
          label: f.label,
          status: f.status,
          latestRecordAt: f.latestRecordAt,
          coverageSource: f.coverageSource,
          coversReportWindow: f.coversReportWindow,
        }))
    : [];

  const cpFeedStatus = feedStatusById(sourceCoverage, 'customerPatterns');
  const profFeedStatus = feedStatusById(sourceCoverage, 'customerProfiles');
  const lifetimeFillPct =
    sourceCoverage && sourceCoverage.profiles.harvestProfiles > 0
      ? (sourceCoverage.profiles.lifetimeNetNonZero / sourceCoverage.profiles.harvestProfiles) * 100
      : null;

  const externalChannels: ExternalChannelAccounting[] = [
    {
      id: 'clv_price_snapshots',
      label: 'Closing-line CLV price snapshots / eventLogs',
      status: clvMeasured ? 'available' : 'missing',
      requiredFor: ['closing_line_sharp', 'true closing-line CLV'],
      currentSignal: sourceCoverage
        ? `priceSnapshots=${sourceCoverage.clv.priceSnapshots}, eventLogs=${sourceCoverage.clv.eventLogs}`
        : `snapshots=${clvSnapshots}, matchedLegs=${clvMatchedLegs}`,
      remediation: clvMeasured
        ? 'Keep collecting timestamped price snapshots / eventLogs.'
        : 'Ingest timestamped price-snapshots.json or Manager Tools eventLogs; do not treat missing CLV as 0%.',
    },
    {
      id: 'customer_patterns_r2',
      label: 'R2 customer-patterns/latest.json',
      status: mapFeedAvailability(cpFeedStatus),
      requiredFor: [
        'closing_line_sharp',
        'ring_cluster_member:customer-patterns',
        'cross_domain_unthrottled:clv-sharp',
      ],
      currentSignal: cpFeedStatus ?? 'not recorded',
      remediation:
        cpFeedStatus === 'fresh'
          ? 'Monitor 10-min R2 refresh cadence.'
          : 'Refresh R2 customer-patterns producer job.',
    },
    {
      id: 'customer_profiles_harvest',
      label: 'Harvest customer lifetime profiles',
      status:
        profFeedStatus === 'fresh'
          ? lifetimeFillPct !== null && lifetimeFillPct < PROFILE_LIFETIME_FILL_MIN_PCT
            ? 'unmeasured'
            : 'available'
          : mapFeedAvailability(profFeedStatus),
      requiredFor: ['profile_derived_signals', 'lifetime_profitability_signals'],
      currentSignal: sourceCoverage
        ? `matched=${sourceCoverage.profiles.profilesMatched}/${sourceCoverage.profiles.auditUniverse}, lifetimeNetNonZero=${sourceCoverage.profiles.lifetimeNetNonZero}/${sourceCoverage.profiles.harvestProfiles}`
        : 'not recorded',
      remediation:
        lifetimeFillPct !== null && lifetimeFillPct < PROFILE_LIFETIME_FILL_MIN_PCT
          ? 'Harvest non-zero lifetime metrics; zero fields remain unmeasured placeholders, not $0.'
          : 'Keep customer-profiles harvest synchronized with audit universe.',
    },
    {
      id: 'fantasy402_settled_wl',
      label: 'Fantasy402 settled W/L & CLV exports',
      status: fantasy402Loaded ? 'missing' : 'unmeasured',
      requiredFor: [
        'Fantasy402 settled ROI/win-rate',
        'Fantasy402 14-day CLV',
        'post-off deletions',
      ],
      currentSignal: fantasy402Loaded
        ? 'open_liability only (no settled W/L feed captured)'
        : 'Fantasy402 not loaded',
      remediation: fantasy402Loaded
        ? 'Export Fantasy402 §12 Agent Performance, §13 Closing Line Analysis, or §17 Deleted Wagers.'
        : 'Load Fantasy402 bundle when auditing Buckeye PPH.',
    },
    {
      id: 'manager_tools_staff_rbac',
      label: 'Manager Tools staff-gated RBAC endpoints',
      status:
        rbacScope === 'staff'
          ? 'available'
          : rbacScope === 'agent-only'
            ? 'rbac_blocked'
            : 'unmeasured',
      requiredFor: [
        'warehouseLines',
        'botDelay',
        'playerRatings',
        'partnerRatingTranches',
        'fixedOddsParlays',
        'systemPlayers',
        'freeBets',
        'activityLog',
      ],
      currentSignal:
        rbacScope === 'agent-only'
          ? `agent-only session (${rbacBlockedEndpoints.length} endpoints 403-blocked)`
          : rbacScope === 'staff'
            ? 'staff session (line history accessible)'
            : 'session scope unknown',
      remediation:
        rbacScope === 'agent-only'
          ? 'Do not chase HTTP 403 endpoints on agent credentials; use documented local fallbacks.'
          : 'Verify Manager Tools session scope explicitly when staff-gated signals are required.',
    },
    {
      id: 'human_analyst_boundary',
      label: 'Human analyst judgment & model adequacy',
      status: 'unmeasured',
      requiredFor: [
        'policy enforcement approval',
        'model adequacy review',
        'novel fraud interpretation',
      ],
      currentSignal: 'outside closed computation (permanently requires human channel E)',
      remediation: 'Keep human review on the specification and enforcement boundary.',
    },
  ];

  // 6. Defeasible notes
  const defeasibleNotes: string[] = [
    'sourceCoverage (raw record timestamps) is the sole freshness authority; artifactCoherence reflects rebuild mtimes only.',
    'Closed audit computation refines structure already in Y without originating new empirical bits about unobserved state.',
    'Model adequacy and policy/enforcement decisions stay on the human determination (D) boundary.',
  ];
  if (!clvMeasured) {
    defeasibleNotes.push(
      'CLV is unmeasured (no price snapshots / event logs); never report proxy movement as 0% CLV.',
    );
  }
  if (unmeasuredPlaceholders.some((p) => p.includes('lifetimeFields'))) {
    defeasibleNotes.push(
      'Zero customer-profiles lifetime fields are unmeasured placeholders, not $0 or 0 measured activity.',
    );
  }

  return {
    schemaVersion: GROUNDING_ACCOUNTING_SCHEMA_VERSION,
    generatedAt,
    overallStatus: worstFaceStatus([
      determination.status,
      certifiability.status,
      monotonicity.status,
    ]),
    failClosedScoring,
    faces: {
      determination,
      certifiability,
      monotonicity,
    },
    threeSourceAccounting: {
      closedInputs,
      refineryOutputs: REFINERY_OUTPUTS,
      externalChannels,
    },
    defeasibleNotes,
  };
}

export interface PlayerGroundingInput {
  readonly inGsLive?: boolean;
  readonly inGsBuilder?: boolean;
  readonly inF402Live?: boolean;
  readonly lifetimeFieldsObservation?: LifetimeFieldsObservation;
}

export interface PlayerGroundingContext {
  readonly overallStatus: VerificationFaceStatus;
  readonly faces: {
    readonly determination: VerificationFaceStatus;
    readonly certifiability: VerificationFaceStatus;
    readonly monotonicity: VerificationFaceStatus;
  };
  readonly lifetimeFieldsObservation: LifetimeFieldsObservation;
  readonly applicableSuppressions: readonly AttributedSuppression[];
  readonly unmeasuredSignals: readonly string[];
  readonly caveats: readonly string[];
}

/**
 * Projects run-level grounding & D/C/M verification accounting onto a single
 * player identity without mixing domain units or hiding unmeasured signals.
 */
export function buildPlayerGroundingContext(
  report: GroundingAccountingReport,
  player: PlayerGroundingInput = {},
): PlayerGroundingContext {
  const applicableSuppressions = report.failClosedScoring.attributedSuppressions.filter((sup) => {
    if (sup.rule === 'gsLive.bets-derived scoring') return player.inGsLive === true;
    if (sup.rule === 'gsBuilder.bets-derived scoring') return player.inGsBuilder === true;
    if (sup.rule === 'fantasy402.live-derived scoring') return player.inF402Live === true;
    return true;
  });

  const unmeasuredSignals: string[] = [];
  const clvChannel = report.threeSourceAccounting.externalChannels.find(
    (c) => c.id === 'clv_price_snapshots',
  );
  if (clvChannel && clvChannel.status !== 'available') {
    unmeasuredSignals.push('clv:unavailable (opening->accepted price-movement proxy only)');
  }
  if (player.inF402Live === true) {
    unmeasuredSignals.push('fantasy402:open_liability_only (no settled W/L feed)');
  }
  const lifetimeFieldsObservation: LifetimeFieldsObservation =
    player.lifetimeFieldsObservation ??
    (report.faces.determination.unmeasuredPlaceholders.some((p) => p.includes('lifetimeFields'))
      ? 'unmeasured_placeholder'
      : 'absent');
  if (lifetimeFieldsObservation === 'unmeasured_placeholder') {
    unmeasuredSignals.push(
      'customerProfiles.lifetimeFields:unmeasured_placeholder (zeros are unmeasured placeholders, not $0)',
    );
  } else if (lifetimeFieldsObservation === 'absent') {
    unmeasuredSignals.push(
      'customerProfiles.lifetimeFields:absent (no harvest profile record for player)',
    );
  }

  const caveats: string[] = [];
  if (report.faces.certifiability.status === 'blocked') {
    caveats.push(`Certifiability (C) blocked: ${report.faces.certifiability.summary}`);
  }
  if (report.faces.monotonicity.status === 'blocked') {
    caveats.push(`Monotonicity (M) blocked: ${report.faces.monotonicity.summary}`);
  }
  if (applicableSuppressions.length > 0) {
    caveats.push(
      `Suppressed scoring rules (${applicableSuppressions.length}): ${applicableSuppressions
        .map((s) => `${s.rule} [${s.face}]`)
        .join(', ')}`,
    );
  }
  for (const sig of unmeasuredSignals) {
    caveats.push(`Unmeasured signal: ${sig}`);
  }

  return {
    overallStatus: report.overallStatus,
    faces: {
      determination: report.faces.determination.status,
      certifiability: report.faces.certifiability.status,
      monotonicity: report.faces.monotonicity.status,
    },
    lifetimeFieldsObservation,
    applicableSuppressions,
    unmeasuredSignals,
    caveats,
  };
}
