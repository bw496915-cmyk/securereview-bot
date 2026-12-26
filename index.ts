export { runAudit } from './src/audit/run.ts';
export type { AuditOutputs } from './src/audit/report.ts';
export { loadAuditBotStore } from './src/bot/store.ts';
export { AUDIT_TOOL_DEFINITIONS } from './src/audit/audit-tool-definitions.ts';
export { callAuditTool } from './src/audit/audit-tools.ts';
export type { DomainBranding, HexColor, ResolvedDomainBranding } from './src/audit/domains.ts';
export { AUDIT_DOMAIN_BRANDING, getDomainBranding } from './src/audit/domains.ts';
export {
  renderDomainBadgeImage,
  ansiPaint,
  rgbChannels,
  computeAssetEtag,
} from './src/audit/domain-art.ts';
export type { BadgeImageFormat, DomainBadgeImage } from './src/audit/domain-art.ts';
export { AUDIT_POLICIES, resolveAuditPolicy } from './src/audit/policy.ts';
export type { AuditPolicy, AuditPolicyProfileId } from './src/audit/policy.ts';
export {
  asPlayerId,
  toCanonicalStem,
  asAgentId,
  asEventId,
  asMarketId,
  asTicketId,
  asUsd,
  asUnixSec,
  asSeconds,
  asSlippageBps,
  asEvEdgeBps,
  asClosingClvBps,
  asScore0To100,
  asUserGroupId,
  asExactPValue,
  asTopWinShareBps,
  shareToTopWinBps,
  isoToUnixSec,
  deriveAuditWindowSec,
} from './src/audit/branded.ts';
export type {
  Brand,
  PlayerId,
  CanonicalStem,
  AgentId,
  EventId,
  MarketId,
  TicketId,
  UsdAmount,
  UnixSec,
  Seconds,
  SlippageBps,
  EvEdgeBps,
  ClosingClvBps,
  Score0To100,
  UserGroupId,
  ExactPValue,
  TopWinShareBps,
} from './src/audit/branded.ts';
export {
  PATTERN_VARIANT_IDS,
  PATTERN_VARIANT_SPECS,
  classifyPatternVariants,
  jaccardBps,
} from './src/audit/pattern-variants.ts';
export type {
  PatternVariant,
  PatternVariantCategory,
  PatternVariantSpec,
  PatternMetrics,
} from './src/audit/pattern-variants.ts';
export { queryLookalikesTool, buildLookalikeExplanation } from './src/audit/lookalikes-tool.ts';
export type {
  LookalikeMatch,
  LookalikeExplanation,
  FeatureAttribution,
  IncludeLookalikesInput,
  IncludeLookalikesOptions,
} from './src/audit/lookalikes-tool.ts';
export {
  PROFILE_STRING_FIELDS,
  fmtBps,
  fmtPct,
  fmtSec,
  parseProfileNumber,
} from './src/audit/profiling-format.ts';
export {
  AUDIT_DIFF_METRICS,
  diffAuditRunSummaries,
  writeAuditRunDiff,
} from './src/audit/audit-diff.ts';
export { buildPlatformRollup } from './src/audit/platform-rollup.ts';
export type {
  BuckeyePlatformRollup,
  FlaggedCountMode,
  PlatformDomainMetrics,
  PlatformOverlapSummary,
  PlatformRollupRow,
  PlatformRollupSummary,
  SettledDataScope,
} from './src/audit/platform-rollup.ts';
export { buildDataCompletenessAudit } from './src/audit/data-completeness.ts';
export type {
  CompletenessCategory,
  CompletenessStatus,
  DataCompletenessCheck,
  DataCompletenessCounts,
  DataCompletenessInput,
  DataCompletenessReport,
  TraderActionsCoverage,
} from './src/audit/data-completeness.ts';
export {
  buildGroundingAccounting,
  buildPlayerGroundingContext,
  GROUNDING_ACCOUNTING_SCHEMA_VERSION,
  isClvMeasured,
} from './src/audit/grounding.ts';
export type {
  AttributedSuppression,
  CertifiabilityFace,
  ClosedInputChannel,
  DeterminationFace,
  ExternalChannelAccounting,
  ExternalChannelAvailability,
  GroundingAccountingInput,
  GroundingAccountingReport,
  GroundingAccountingSchemaVersion,
  LifetimeFieldsObservation,
  MonotonicityFace,
  PlayerGroundingContext,
  PlayerGroundingInput,
  VerificationFace,
  VerificationFaceStatus,
} from './src/audit/grounding.ts';
export {
  assertFantasy402LiveAllowed,
  FANTASY402_ALLOW_LIVE_ENV,
  isFantasy402Host,
  isFantasy402LivePaused,
} from './src/audit/fantasy402.ts';
export { getEnabledBuildFeatures, isDebugAuditEnabled } from './src/core/build-features.ts';
export type { BuildFeatureFlagsSnapshot } from './src/core/build-features.ts';
export {
  auditBunDependencies,
  auditBunDependenciesStaticSync,
  formatBunDependencyAuditText,
  parseBunfigInstallPolicy,
  parseBunLockText,
} from './src/core/bun-deps-audit.ts';
export type {
  BunDependencyAuditOptions,
  BunDependencyAuditReport,
  BunfigInstallPolicy,
  CatalogReference,
  DepAuditFinding,
  DiscoveredWorkspace,
  ParsedBunLock,
} from './src/core/bun-deps-audit.ts';
export {
  auditDeadCode,
  formatDeadCodeAuditText,
  parseModuleImportsAndExports,
} from './src/core/dead-code-audit.ts';
export type {
  DeadCodeAuditOptions,
  DeadCodeAuditReport,
  DeadCodeAuditSummary,
  DeadCodeFinding,
  DeadCodeKind,
  DeadCodeSeverity,
  ParsedExportEntry,
  ParsedImportEntry,
  ParsedModuleGraphInfo,
  ParsedReExportEntry,
  TscUnusedCheckResult,
} from './src/core/dead-code-audit.ts';
