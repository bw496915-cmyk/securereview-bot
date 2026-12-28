import type { PlayerSeverity, Severity } from './types.ts';

export type AuditPolicyProfileId = 'balanced' | 'conservative' | 'aggressive';
export type AuditPolicyMinSeverity = Severity;

export interface TierCutoffs {
  readonly high: number;
  readonly medium: number;
  readonly watch: number;
}

export interface AuditPolicy {
  readonly id: AuditPolicyProfileId | 'custom';
  readonly baseProfile: AuditPolicyProfileId;
  readonly label: string;
  readonly description: string;
  readonly tierCutoffs: TierCutoffs;
  readonly wagerMinSeverity: AuditPolicyMinSeverity;
  /** Minimum confidence score (0 = no minimum-confidence gate). */
  readonly wagerMinConfidence: number;
  readonly sliceMinCount: number;
  readonly winnerMinCount: number;
}

export interface AuditPolicyOverrides {
  tierHigh?: number;
  tierMedium?: number;
  tierWatch?: number;
  wagerMinSeverity?: AuditPolicyMinSeverity;
  wagerMinConfidence?: number;
  sliceMinCount?: number;
  winnerMinCount?: number;
}

export const AUDIT_POLICY_PROFILES: readonly AuditPolicyProfileId[] = [
  'balanced',
  'conservative',
  'aggressive',
];

const SEVERITIES: readonly AuditPolicyMinSeverity[] = ['critical', 'high', 'medium', 'low'];

/**
 * Default `balanced` policy is an exact match for built-in behavior:
 * tier cutoffs 50/25/10, low minimum issue severity, slice minCount 5, winners minCount 0.
 */
export const AUDIT_POLICIES: Readonly<Record<AuditPolicyProfileId, AuditPolicy>> = {
  balanced: {
    id: 'balanced',
    baseProfile: 'balanced',
    label: 'Balanced (default)',
    description:
      'Current baseline triage: high>=50, medium>=25, watch>=10; issue minSeverity low, no minimum confidence gate; slice minCount 5, winner minCount 0.',
    tierCutoffs: { high: 50, medium: 25, watch: 10 },
    wagerMinSeverity: 'low',
    wagerMinConfidence: 0,
    sliceMinCount: 5,
    winnerMinCount: 0,
  },
  conservative: {
    id: 'conservative',
    baseProfile: 'conservative',
    label: 'Conservative (higher precision)',
    description:
      'Raises false-positive bar: high>=60, medium>=30, watch>=15; issues default to medium severity and >=50 confidence; slice minCount 10, winner minCount 20.',
    tierCutoffs: { high: 60, medium: 30, watch: 15 },
    wagerMinSeverity: 'medium',
    wagerMinConfidence: 50,
    sliceMinCount: 10,
    winnerMinCount: 20,
  },
  aggressive: {
    id: 'aggressive',
    baseProfile: 'aggressive',
    label: 'Aggressive (early-warning sweep)',
    description:
      'Casts a wider net: high>=40, medium>=20, watch>=5; issues stay at low minimum severity; slice minCount 3, winner minCount 0.',
    tierCutoffs: { high: 40, medium: 20, watch: 5 },
    wagerMinSeverity: 'low',
    wagerMinConfidence: 0,
    sliceMinCount: 3,
    winnerMinCount: 0,
  },
};

export function isAuditPolicyProfileId(value: unknown): value is AuditPolicyProfileId {
  return typeof value === 'string' && (AUDIT_POLICY_PROFILES as readonly string[]).includes(value);
}

function boundedNum(raw: unknown, label: string, min: number, max: number): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (typeof raw !== 'number' || !Number.isFinite(n) || n < min || n > max) {
    throw new Error(`${label} must be a number between ${min} and ${max}`);
  }
  return n;
}

export function resolveAuditPolicy(
  profileInput?: string,
  overrides: AuditPolicyOverrides = {},
): AuditPolicy {
  const profileId: AuditPolicyProfileId = isAuditPolicyProfileId(profileInput)
    ? profileInput
    : profileInput === undefined || profileInput === ''
      ? 'balanced'
      : (() => {
          throw new Error(
            `Unknown audit policy profile "${profileInput}". Expected one of: ${AUDIT_POLICY_PROFILES.join(', ')}`,
          );
        })();

  const base = AUDIT_POLICIES[profileId];
  const tierHigh = boundedNum(overrides.tierHigh, 'tierHigh', 1, 100) ?? base.tierCutoffs.high;
  const tierMedium =
    boundedNum(overrides.tierMedium, 'tierMedium', 0, 100) ?? base.tierCutoffs.medium;
  const tierWatch = boundedNum(overrides.tierWatch, 'tierWatch', 0, 100) ?? base.tierCutoffs.watch;
  if (!(tierHigh > tierMedium && tierMedium > tierWatch)) {
    throw new Error('Policy tier cutoffs must be strictly descending: high > medium > watch');
  }

  const wagerMinSeverity = overrides.wagerMinSeverity ?? base.wagerMinSeverity;
  if (!SEVERITIES.includes(wagerMinSeverity)) {
    throw new Error(`wagerMinSeverity must be one of: ${SEVERITIES.join(', ')}`);
  }
  const wagerMinConfidence =
    boundedNum(overrides.wagerMinConfidence, 'wagerMinConfidence', 0, 100) ??
    base.wagerMinConfidence;
  const sliceMinCount =
    boundedNum(overrides.sliceMinCount, 'sliceMinCount', 1, 10_000) ?? base.sliceMinCount;
  const winnerMinCount =
    boundedNum(overrides.winnerMinCount, 'winnerMinCount', 0, 1_000_000) ?? base.winnerMinCount;

  const hasOverrides = Object.values(overrides).some((v) => v !== undefined);
  return {
    id: hasOverrides ? 'custom' : profileId,
    baseProfile: profileId,
    label: hasOverrides ? `Custom (${base.label})` : base.label,
    description: hasOverrides ? base.description + ' With custom overrides.' : base.description,
    tierCutoffs: { high: tierHigh, medium: tierMedium, watch: tierWatch },
    wagerMinSeverity,
    wagerMinConfidence,
    sliceMinCount,
    winnerMinCount,
  };
}

export function tierForScore(
  score: number,
  cutoffs: TierCutoffs,
): Exclude<PlayerSeverity, 'critical' | 'low'> {
  const s = Number.isFinite(score) ? score : 0;
  if (s >= cutoffs.high) return 'high';
  if (s >= cutoffs.medium) return 'medium';
  if (s >= cutoffs.watch) return 'watch';
  return 'none';
}

export function policyFromToolInput(input: Record<string, unknown>): {
  policy: AuditPolicy;
  explicitProfile: boolean;
} {
  const raw = input.policyProfile ?? input.policy;
  if (raw !== undefined && typeof raw !== 'string') {
    throw new Error('"policyProfile" must be a string');
  }
  const profile = raw;
  const overrides: AuditPolicyOverrides = {};
  if (input.policyOverrides !== undefined) {
    const o = input.policyOverrides;
    if (!o || typeof o !== 'object' || Array.isArray(o)) {
      throw new Error('"policyOverrides" must be a plain object');
    }
    const r = o as Record<string, unknown>;
    if (r.tierHigh !== undefined) overrides.tierHigh = r.tierHigh as number;
    if (r.tierMedium !== undefined) overrides.tierMedium = r.tierMedium as number;
    if (r.tierWatch !== undefined) overrides.tierWatch = r.tierWatch as number;
    if (r.wagerMinSeverity !== undefined) {
      overrides.wagerMinSeverity = r.wagerMinSeverity as AuditPolicyMinSeverity;
    }
    if (r.wagerMinConfidence !== undefined) {
      overrides.wagerMinConfidence = r.wagerMinConfidence as number;
    }
    if (r.sliceMinCount !== undefined) overrides.sliceMinCount = r.sliceMinCount as number;
    if (r.winnerMinCount !== undefined) overrides.winnerMinCount = r.winnerMinCount as number;
  }
  const policy = resolveAuditPolicy(profile, overrides);
  return { policy, explicitProfile: profile !== undefined || Object.keys(overrides).length > 0 };
}

export function simulatePolicyOnCustomers(
  rows: ReadonlyArray<{ customerId?: unknown; auditScore?: unknown; tier?: unknown }>,
  policy: AuditPolicy,
): {
  evaluatedRows: number;
  changedTiers: number;
  transitions: Record<string, number>;
  sampleChanges: Array<{
    customerId: string;
    auditScore: number;
    baselineTier: string;
    policyTier: string;
  }>;
} {
  const transitions: Record<string, number> = {};
  const sampleChanges: Array<{
    customerId: string;
    auditScore: number;
    baselineTier: string;
    policyTier: string;
  }> = [];
  let changedTiers = 0;
  for (const r of rows) {
    const score = Number(r.auditScore ?? 0);
    const base = typeof r.tier === 'string' ? r.tier : 'none';
    const next = tierForScore(score, policy.tierCutoffs);
    if (base === next) continue;
    changedTiers += 1;
    const key = `${base}->${next}`;
    transitions[key] = (transitions[key] ?? 0) + 1;
    if (sampleChanges.length < 15) {
      sampleChanges.push({
        customerId:
          typeof r.customerId === 'string' || typeof r.customerId === 'number'
            ? String(r.customerId)
            : '',
        auditScore: Number.isFinite(score) ? score : 0,
        baselineTier: base,
        policyTier: next,
      });
    }
  }
  return { evaluatedRows: rows.length, changedTiers, transitions, sampleChanges };
}
