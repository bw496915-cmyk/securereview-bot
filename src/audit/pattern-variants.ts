export const PATTERN_VARIANT_IDS = [
  'durable_grinder',
  'high_persistence_streak',
  'market_concentration_specialist',
  'ring_collar_evasion',
  'sync_cobettor_cluster',
  'dedicated_ip_ring_peer',
  'limit_max_burst',
  'to_win_flat_grinder',
  'high_velocity_prop_grinder',
  'alt_line_specialist_sharp',
  'single_win_spike',
  'longshot_variance_outlier',
  'low_sample_escalation',
  'recon_dirty_candidate',
] as const;

export type PatternVariant = (typeof PATTERN_VARIANT_IDS)[number];

export type PatternVariantCategory =
  'durable' | 'ring_evasion' | 'sizing_velocity' | 'variance_guard' | 'recon_guard';

export interface PatternVariantSpec {
  readonly variant: PatternVariant;
  readonly category: PatternVariantCategory;
  readonly requireAll: readonly string[];
  readonly requireAny?: readonly string[];
  readonly excludeAny?: readonly string[];
  readonly maxTopWinShareBps?: number;
  readonly minTopWinShareBps?: number;
  readonly maxExactP?: number;
  readonly minNextPosProbBps?: number;
  readonly requiresReconClean: boolean;
}

export const PATTERN_VARIANT_SPECS: Record<PatternVariant, PatternVariantSpec> = {
  durable_grinder: {
    variant: 'durable_grinder',
    category: 'durable',
    requireAll: ['flat_staker', 'profit_above_break_even'],
    requireAny: ['persistent_win_streak', 'persistent_profit_streak', 'hot_streak'],
    excludeAny: ['single_win_dependent', 'low_sample_hot_start'],
    maxTopWinShareBps: 2500,
    maxExactP: 0.01,
    requiresReconClean: true,
  },
  high_persistence_streak: {
    variant: 'high_persistence_streak',
    category: 'durable',
    requireAll: ['hot_streak'],
    maxExactP: 0.01,
    minNextPosProbBps: 4000,
    requiresReconClean: false,
  },
  market_concentration_specialist: {
    variant: 'market_concentration_specialist',
    category: 'durable',
    requireAll: ['market_concentrated', 'live_only'],
    requireAny: ['sport_concentrated', 'league_concentrated'],
    excludeAny: ['single_win_dependent'],
    requiresReconClean: false,
  },
  ring_collar_evasion: {
    variant: 'ring_collar_evasion',
    category: 'ring_evasion',
    requireAll: ['ring_member', 'collar_circumvention'],
    requireAny: ['group_linked', 'dedicated_ip_linked'],
    requiresReconClean: false,
  },
  sync_cobettor_cluster: {
    variant: 'sync_cobettor_cluster',
    category: 'ring_evasion',
    requireAll: ['sync_cobettor', 'ring_member', 'group_linked'],
    requiresReconClean: false,
  },
  dedicated_ip_ring_peer: {
    variant: 'dedicated_ip_ring_peer',
    category: 'ring_evasion',
    requireAll: ['dedicated_ip_linked', 'ring_member'],
    excludeAny: ['sync_cobettor'],
    requiresReconClean: false,
  },
  limit_max_burst: {
    variant: 'limit_max_burst',
    category: 'sizing_velocity',
    requireAll: ['limit_maxer', 'burst_bettor', 'same_event_stacker'],
    requiresReconClean: false,
  },
  to_win_flat_grinder: {
    variant: 'to_win_flat_grinder',
    category: 'sizing_velocity',
    requireAll: ['to_win_sizer', 'flat_staker', 'live_only'],
    requiresReconClean: false,
  },
  high_velocity_prop_grinder: {
    variant: 'high_velocity_prop_grinder',
    category: 'sizing_velocity',
    requireAll: ['high_velocity', 'burst_bettor', 'sport_concentrated'],
    requiresReconClean: false,
  },
  alt_line_specialist_sharp: {
    variant: 'alt_line_specialist_sharp',
    category: 'sizing_velocity',
    requireAll: ['alt_line_specialist', 'live_only', 'market_concentrated'],
    requiresReconClean: false,
  },
  single_win_spike: {
    variant: 'single_win_spike',
    category: 'variance_guard',
    requireAll: [],
    requireAny: ['single_win_dependent'],
    minTopWinShareBps: 5000,
    requiresReconClean: false,
  },
  longshot_variance_outlier: {
    variant: 'longshot_variance_outlier',
    category: 'variance_guard',
    requireAll: ['longshot_hunter'],
    minTopWinShareBps: 2500,
    requiresReconClean: false,
  },
  low_sample_escalation: {
    variant: 'low_sample_escalation',
    category: 'variance_guard',
    requireAll: ['stake_escalation', 'low_sample_hot_start'],
    requiresReconClean: false,
  },
  recon_dirty_candidate: {
    variant: 'recon_dirty_candidate',
    category: 'recon_guard',
    requireAll: [],
    requiresReconClean: false,
  },
};

export interface PatternMetrics {
  readonly topWinShareBps: number; // integer 0..10000
  readonly exactP: number; // [0, 1]
  readonly nextPosProbBps: number; // integer 0..10000
  readonly issuesCount: number;
  readonly exTopWinUsd: number;
  readonly groupPeers: number;
  /** Optional settled/ticket sample size used for the <20 durable-grinder sample guard. */
  readonly sampleSize?: number;
}

export function classifyPatternVariants(
  rawFlags: readonly string[],
  metrics: PatternMetrics,
): PatternVariant[] {
  const flags = new Set(rawFlags.filter((f) => f && f.trim().length > 0).map((f) => f.trim()));
  const out: PatternVariant[] = [];

  for (const spec of Object.values(PATTERN_VARIANT_SPECS)) {
    if (spec.variant === 'recon_dirty_candidate') {
      if (metrics.issuesCount > 0) out.push(spec.variant);
      continue;
    }
    if (spec.requiresReconClean && metrics.issuesCount > 0) continue;
    if (
      spec.variant === 'durable_grinder' &&
      metrics.sampleSize !== undefined &&
      metrics.sampleSize < 20
    )
      continue;
    if (spec.requireAll.length > 0 && !spec.requireAll.every((f) => flags.has(f))) continue;
    if (spec.requireAny && spec.requireAny.length > 0 && !spec.requireAny.some((f) => flags.has(f)))
      continue;
    if (spec.excludeAny && spec.excludeAny.some((f) => flags.has(f))) continue;
    if (spec.maxTopWinShareBps !== undefined && metrics.topWinShareBps > spec.maxTopWinShareBps)
      continue;
    if (spec.minTopWinShareBps !== undefined && metrics.topWinShareBps < spec.minTopWinShareBps)
      continue;
    if (spec.maxExactP !== undefined && metrics.exactP > spec.maxExactP) continue;
    if (spec.minNextPosProbBps !== undefined && metrics.nextPosProbBps < spec.minNextPosProbBps)
      continue;
    out.push(spec.variant);
  }
  return out;
}

export function jaccardBps(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersect = 0;
  for (const item of a) if (b.has(item)) intersect++;
  const union = a.size + b.size - intersect;
  return union === 0 ? 0 : Math.round((intersect * 10000) / union);
}
