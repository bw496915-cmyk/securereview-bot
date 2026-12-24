/**
 * Unified pure barrel & coverage summary for all `plive.sportswidgets.pro` Manager Tools
 * normalizers and constants (zero I/O, zero dependency cycles).
 *
 * Bridges:
 *   - `manager-tools-supplement.ts` (`warehouseLines`, `botDelay`, `playerRatings`, `partnerRatingTranches`, `groupSettings`/`schemas`, `partnerConfig`, `reportPeriods`, `{e:1,r:[],d}` RBAC envelope)
 *   - `fixed-odds-parlays.ts` (sport-scoped merge key diverging intentionally from upstream `hun()`, Tiers 1–5)
 *   - `upstream-row-normalizers.ts` (`Wdn()` `supplementalConfirmation`, `San()`/`wan()` `freeBets`, `DELETE ?partner=` quirk)
 *   - `live-events.ts` (`liveEvents` `0..3` lifecycle enum cleanly isolated from `P0` bet-row `state`, `sId`/`cId`/`lId`)
 *   - `system-players.ts` (14-code `xu` scoring matrix, 6 `FE` labels, 5 `JZ` automation signs, 4 `RV` timing signals, `P0` `betState` enum)
 *   - `activity-log-vigs.ts` (`activityLog` cursor + `0|1` flags, `vigs` `"*"` blocked sentinel & `bJt` formula)
 */

export {
  VIG_BLOCKED_SENTINEL,
  buildActivityLogQueryParams,
  convertVigFractionToPrice,
  emptyVigsReport,
  isVigBlockedValue,
  normalizeActivityLogPage,
  normalizeVigsReport,
  normalizeVigValue,
  type ActivityLogQueryFlags,
  type ActivityLogQueryParams,
  type NormalizedActivityLogPage,
  type NormalizedActivityLogRow,
  type NormalizedVigEntry,
  type NormalizedVigRow,
  type NormalizedVigsReport,
} from './activity-log-vigs.ts';

export {
  GANCHROW_DOMAINS,
  buildGanchrowCircleRoom,
  resolveGanchrowDomainByHostOrFlavor,
  type GanchrowDomainId,
  type GanchrowDomainSpec,
  type GanchrowFlavor,
} from './ganchrow-flavors.ts';

export {
  buildPlatformRollup,
  type BuckeyePlatformRollup,
  type FlaggedCountMode,
  type PlatformDomainMetrics,
  type PlatformOverlapSummary,
  type PlatformRollupRow,
  type PlatformRollupSummary,
  type SettledDataScope,
} from './platform-rollup.ts';

export {
  fixedOddsLeagueMergeKey,
  normalizeFixedOddsParlay,
  parseIntStrict,
  resolveFixedOddsLeagueRule,
  type FixedOddsLeagueMatch,
  type FixedOddsMatchTier,
  type FixedOddsParlayQuery,
  type FixedOddsParlayType,
  type MarketIdSet,
  type NormalizedFixedOddsLeagueRule,
  type NormalizedFixedOddsLeg,
  type NormalizedFixedOddsParlay,
} from './fixed-odds-parlays.ts';

export {
  LIVE_EVENT_STATE_LABELS,
  asCountryId,
  normalizeLiveEventRow,
  parseLiveEventState,
  summarizeLiveEvents,
  type LiveEventCountryId,
  type LiveEventStateCode,
  type LiveEventStateInfo,
  type LiveEventStateLabel,
  type LiveEventsMetadataLookup,
  type LiveEventsSummary,
  type NormalizedLiveEventRow,
} from './live-events.ts';

export {
  asLeagueId,
  asSportId,
  detectManagerToolsErrorEnvelope,
  extractBotDelayPolicies,
  extractGroupSettingSchemas,
  extractGroupSettings,
  extractPartnerRatingTranches,
  extractPlayerRatings,
  extractReportPeriods,
  extractWarehouseLineSnapshots,
  normalizeManagerToolsSupplement,
  type BotDelayPolicyRow,
  type GSLiveLeagueId,
  type GSLiveSportId,
  type GroupSettingRow,
  type GroupSettingSchemaRow,
  type ManagerToolsErrorEnvelope,
  type ManagerToolsSupplementSummary,
  type NormalizedManagerToolsSupplement,
  type PartnerRatingTrancheRow,
  type PlayerRatingRuleRow,
  type WarehouseLineSnapshot,
} from './manager-tools-supplement.ts';

export {
  SYSTEM_PLAYER_AUTOMATION_SIGNS,
  SYSTEM_PLAYER_REASON_CODES,
  SYSTEM_PLAYER_REASONS,
  SYSTEM_PLAYER_TIMING_LABELS,
  SYSTEM_PLAYER_TIMING_SIGNALS,
  UPSTREAM_BET_STATE_CODES,
  canAccessSystemPlayers,
  evaluateLocalBotSignals,
  evaluateLocalBotSignalsForPlayer,
  extractSystemPlayerMetrics,
  normalizeSystemPlayerRow,
  parseUpstreamBetState,
  scoreSystemPlayerReasons,
  type LocalBotDetectorBetRow,
  type LocalBotDetectorMetrics,
  type LocalBotDetectorOptions,
  type LocalBotDetectorPlayerResult,
  type NormalizedSystemPlayerRow,
  type SystemPlayerAutomationSignCode,
  type SystemPlayerReasonCode,
  type SystemPlayerReasonMeta,
  type SystemPlayerTelemetryMetrics,
  type SystemPlayerTimingLabel,
  type SystemPlayerTimingSignalCode,
  type UpstreamBetStateCode,
  type UpstreamBetStateLabel,
} from './system-players.ts';

export {
  buildFreeBetDeleteRequest,
  parseSupplementalConfirmation,
  partitionFreeBets,
  resolveBetRowStatusLabel,
  resolveFreeBetStatus,
  type FreeBetStatus,
  type NormalizedFreeBetRow,
  type PartitionedFreeBets,
  type SupplementalConfirmationState,
} from './upstream-row-normalizers.ts';

export type UpstreamContractConfidence =
  'sample-confirmed' | 'bundle-confirmed' | '403-agent-blocked' | 'devtools-reported';

export interface UpstreamContractEntry {
  readonly id: string;
  readonly endpoint: string;
  readonly confidence: UpstreamContractConfidence;
  readonly hasNormalizer: boolean;
  readonly notes: string;
}

export const UPSTREAM_CONTRACT_REGISTRY: readonly UpstreamContractEntry[] = [
  {
    id: 'partnerConfig',
    endpoint: '/manager-tools/partnerConfig/',
    confidence: 'sample-confirmed',
    hasNormalizer: true,
    notes: 'Live 200 array[1]: [{ id: "118", name, allow: "1" }]',
  },
  {
    id: 'groupSettings',
    endpoint: '/manager-tools/groups/settings/',
    confidence: 'sample-confirmed',
    hasNormalizer: true,
    notes: 'Live 200 array[51]: setting schemas (dataType/defaultValue/settings)',
  },
  {
    id: 'reportPeriods',
    endpoint: '/manager-tools/reports/periods/index.php',
    confidence: 'sample-confirmed',
    hasNormalizer: true,
    notes: 'Live 200 array[20] of strings',
  },
  {
    id: 'warehouseLines',
    endpoint: '/manager-tools/eventsWarehouse/getLines.php',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: 'price1/price2/price3 -> oddsId 1/2/3; sID/lID + sId/lId fallback',
  },
  {
    id: 'botDelay',
    endpoint: '/manager-tools/groups/botDelay/index.php',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: 'PUT/POST/DELETE mutations skipped; 6 blocked:* status codes mapped',
  },
  {
    id: 'playerRatings',
    endpoint: '/manager-tools/playerRatings/',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: 'Agent 403 returns { e: 1, r: [], d }',
  },
  {
    id: 'partnerRatingTranches',
    endpoint: '/manager-tools/partnerRatingTranches/',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: 'groupName, minEV, minWagerCount, rating',
  },
  {
    id: 'fixedOddsParlays',
    endpoint: '/manager-tools/fixedOddsParlays/index.php',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: 'Sport-scoped merge key diverging from hun(); Tiers 1-5 precedence',
  },
  {
    id: 'systemPlayers',
    endpoint: '/manager-tools/reports/systemPlayers/',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: '14 xu reasons, 6 FE labels, 5 JZ signs, 4 RV signals, P0 betState',
  },
  {
    id: 'freeBets',
    endpoint: '/manager-tools/freeBets/users/index.php',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: 'Set-membership active/closed split; DELETE singular ?partner= quirk',
  },
  {
    id: 'activityLog',
    endpoint: '/manager-tools/reports/activityLog/',
    confidence: '403-agent-blocked',
    hasNormalizer: true,
    notes: 'Cursor-paginated nextCursor with 5 numeric 0|1 include* flags',
  },
  {
    id: 'vigs',
    endpoint: '/manager-tools/vigs/',
    confidence: 'bundle-confirmed',
    hasNormalizer: true,
    notes: 'GET ?groupId=; sentinel "*" = Blocked; vig->price formula documented',
  },
  {
    id: 'getBetsByIds',
    endpoint: '/manager-tools/ajax.php?action=getBetsByIds',
    confidence: 'bundle-confirmed',
    hasNormalizer: true,
    notes: 'Batch 500, concurrency 4; reuses Wdn() supplementalConfirmation parser',
  },
  {
    id: 'liveEvents',
    endpoint: 'liveEvents-2f8bec425e.min.js',
    confidence: 'devtools-reported',
    hasNormalizer: true,
    notes: 'Event lifecycle 0..3 isolated from P0 betState; sId/cId/lId metadata',
  },
];

export interface UpstreamCoverageSummary {
  readonly total: number;
  readonly withNormalizer: number;
  readonly byConfidence: Readonly<Record<UpstreamContractConfidence, number>>;
}

export function summarizeUpstreamContractCoverage(
  entries: readonly UpstreamContractEntry[] = UPSTREAM_CONTRACT_REGISTRY,
): UpstreamCoverageSummary {
  const byConfidence: Record<UpstreamContractConfidence, number> = {
    'sample-confirmed': 0,
    'bundle-confirmed': 0,
    '403-agent-blocked': 0,
    'devtools-reported': 0,
  };
  let withNormalizer = 0;
  for (const entry of entries) {
    byConfidence[entry.confidence] += 1;
    if (entry.hasNormalizer) withNormalizer += 1;
  }
  return { total: entries.length, withNormalizer, byConfidence };
}
