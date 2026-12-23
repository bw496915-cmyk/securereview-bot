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
export * from './src/audit/branded.ts';
export * from './src/audit/pattern-variants.ts';
export { queryLookalikesTool, buildLookalikeExplanation } from './src/audit/lookalikes-tool.ts';
export type {
  LookalikeMatch,
  LookalikeExplanation,
  FeatureAttribution,
  IncludeLookalikesInput,
  IncludeLookalikesOptions,
} from './src/audit/lookalikes-tool.ts';
