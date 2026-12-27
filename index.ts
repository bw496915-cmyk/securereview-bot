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
export {
  applyHeaders,
  BASE_SECURITY_HEADERS,
  buildBearerAuthHeaders,
  buildCfAccessHeaders,
  buildCorsHeaders,
  buildR2CasHeaders,
  buildR2MetadataHeaders,
  buildSecurityHeaders,
  extractBearerTokenFromHeaders,
  hasCfAccessAuthHeaders,
  headersToRecord,
  mergeHeaders,
  redactHeaders,
  SENSITIVE_HEADER_NAMES,
} from './src/core/http-headers.ts';
export type {
  CorsHeadersOptions,
  HttpHeadersInit,
  R2CasHeadersOptions,
  SecurityHeadersOptions,
} from './src/core/http-headers.ts';
export {
  buildR2CanonicalUrl,
  buildR2CanonicalUrls,
  buildR2LocalSidecarUrl,
  buildR2ObjectTarget,
  buildR2ObjectUrl,
  buildR2PublicUrl,
  buildR2S3EndpointUrl,
  classifyR2ObjectKey,
  createR2S3Client,
  decodeR2KeyPath,
  DEFAULT_R2_OPS_BUCKET,
  DEFAULT_R2_SANITIZED_BUCKET,
  encodeR2KeyPath,
  fromR2LocalSidecarUrl,
  joinR2Key,
  matchR2KeyGlob,
  normalizeR2AccountId,
  normalizeR2Bucket,
  normalizeR2Jurisdiction,
  normalizeR2ObjectKey,
  parseR2Url,
  R2_CORE_OPS_FEEDS,
  R2_JURISDICTIONS,
  R2_SEARCH_PATTERNS,
  R2_SIDECAR_FEEDS,
  R2_SIGV4_SENSITIVE_PARAMS,
  R2_URL_PATTERNS,
  redactR2PresignedUrl,
  resolveR2ServerEndpoint,
} from './src/core/r2-url.ts';
export type {
  ClassifiedR2ObjectKey,
  CreateR2S3ClientOptions,
  ParsedR2Url,
  ParsedR2UrlSearch,
  R2CanonicalUrls,
  R2ConfigSource,
  R2EnvLike,
  R2Jurisdiction,
  R2ObjectKeyKind,
  R2ObjectTarget,
  R2S3ClientBundle,
  R2ServerEndpoint,
  R2SidecarFeedSpec,
  R2SignedGetOptions,
  R2SignedPutOptions,
  R2SignedRequest,
  R2UrlStyle,
  ResolvedR2Endpoint,
  ResolveR2EndpointConfigOptions,
} from './src/core/r2-url.ts';
export {
  assertBindHostAllowed,
  buildServerAddress,
  buildServerUrl,
  buildServerUrlPattern,
  buildWebSocketUrl,
  DEFAULT_PORTS,
  formatUrlHostname,
  isIpLiteralHostname,
  isLoopbackHostname,
  isLoopbackIpAddress,
  normalizeAllowedOrigin,
  normalizeHostname,
  parsePort,
  parseServerAddress,
  resolveBunServePort,
  resolvePort,
  resolveServerBindConfig,
  serverAddressFromBunServer,
  toAsciiHostname,
  toNodeHttpOptions,
  toUnicodeHostname,
} from './src/core/server-address.ts';
export {
  buildExactQueryPattern,
  buildQueryParamPattern,
  buildUrlFromParts,
  createStrictUrlPattern,
  escapeUrlPatternText,
  inspectUrlPattern,
  parseUrlSearch,
  readQueryParam,
  readQueryParamAll,
  URL_PATTERN_NO_CREDS,
  URL_PATTERN_STRICT_ORIGIN,
} from './src/core/remote-url.ts';
export type { UrlPartsInput, UrlPatternComponents } from './src/core/remote-url.ts';
export type {
  ServerAddress,
  ServerBindConfig,
  ServerProtocol,
  ServerQueryValue,
} from './src/core/server-address.ts';
export {
  CANONICAL_PROTOCOLS,
  getDefaultPort,
  getProtocolSpec,
  HTTP_PROTOCOLS,
  HTTP_TRANSPORT_VERSIONS,
  isSecureProtocol,
  LOCAL_PROTOCOLS,
  NETWORK_PROTOCOLS,
  normalizeProtocol,
  parseCanonicalProtocol,
  parseHttpProtocol,
  parseNetworkProtocol,
  parseStorageProtocol,
  PROTOCOL_SPECS,
  requireProtocol,
  resolveHttpTransportProtocol,
  STORAGE_PROTOCOLS,
  toHttpProtocol,
  toUrlProtocol,
  toWebSocketProtocol,
  WS_PROTOCOLS,
} from './src/core/url-protocol.ts';
export type {
  CanonicalProtocol,
  HttpProtocol,
  HttpTransportVersion,
  LocalProtocol,
  NetworkProtocol,
  ProtocolFamily,
  ProtocolSpec,
  ResolvedHttpTransportProtocol,
  StorageProtocol,
  WebSocketProtocol,
} from './src/core/url-protocol.ts';
