/**
 * Pure reference contract for the Fantasy402 Agent Manual (`v43.0.27 © 2026`).
 *
 * Leaf module: zero I/O and zero runtime imports (AOT-safe, `dependencyCycles = 0`).
 * Source: https://fantasy402.com/doc/manual-agent.pdf (40 pages, 27 sections).
 */

export const FANTASY402_MANUAL_METADATA = {
  softwareVersion: '43.0.27',
  copyrightYear: 2026,
  pageCount: 40,
  sectionCount: 27,
  manualUrl: 'https://fantasy402.com/doc/manual-agent.pdf',
  faqUrl: 'https://fantasy402.com/doc/FAQ.pdf',
  managerUrl: 'https://fantasy402.com/manager.html',
} as const;

export type Fantasy402ProductId =
  | 'sportsbook'
  | 'dynamic_live'
  | 'betbuilder_extprops'
  | 'prop_plus'
  | 'digital_casino'
  | 'live_casino'
  | 'crash'
  | 'racebook';

export type Fantasy402AuditDomainMapping =
  'fantasy402' | 'gslive' | 'gsbuilder' | 'out_of_sportsbook_audit_scope';

export interface Fantasy402ProductSurface {
  readonly id: Fantasy402ProductId;
  readonly label: string;
  readonly auditDomain: Fantasy402AuditDomainMapping;
  readonly writerKey: string | null;
  readonly coveredBySportsbookLimits: boolean;
  readonly agentDefaultPath: string;
  readonly accountOverridePath: string;
  readonly manualRef: string;
  readonly keyControls: readonly string[];
}

export const FANTASY402_PRODUCT_SURFACES: readonly Fantasy402ProductSurface[] = [
  {
    id: 'sportsbook',
    label: 'Standard Sportsbook',
    auditDomain: 'fantasy402',
    writerKey: 'internet',
    coveredBySportsbookLimits: true,
    agentDefaultPath: 'Customer Admin → Max Wager / Vig Setup / Allow Deny',
    accountOverridePath: 'Account Details → Limits (Max Wager) / Risk Management',
    manualRef: '§5 Limits / Risk Management (pp. 15–17, 20–22)',
    keyControls: [
      'Wager Limit / Credit Limit / Settle Limit',
      'Minumum Wager Internet & Call Center',
      'Early Limits (Time of Day EST or Hours Before Game)',
      'Global Max Payout',
      'Global Team Limit',
      'Confirmation Delay',
      'Enable Captcha',
    ],
  },
  {
    id: 'dynamic_live',
    label: 'Dynamic Live (gsLive)',
    auditDomain: 'gslive',
    writerKey: 'gslive',
    coveredBySportsbookLimits: false,
    agentDefaultPath: '3rd Party Limits → Dynamic Live',
    accountOverridePath: 'Account Details → Dynamic Live',
    manualRef: '§5 Dynamic Live (p. 13), §11 Dynamic Live (p. 32)',
    keyControls: [
      'Min/Max Straight Bet',
      'Max Per Offering',
      'Max Bet Per Event',
      'Max Win for Single Bet / Event',
      'Delay (sec) (minimum 5s)',
      'Wager Cool-Off (sec)',
      'Block Wagering Prior To Start',
      'Block Wagering at Halftime',
      'Include Graded Wagers in Limits',
      'Use Risk (not Volume) for Limits',
    ],
  },
  {
    id: 'betbuilder_extprops',
    label: 'BetBuilder / Extended Props (gsBuilder)',
    auditDomain: 'gsbuilder',
    writerKey: 'gsbuilder',
    coveredBySportsbookLimits: false,
    agentDefaultPath: '3rd Party Limits → BetBuilder/ExtProps',
    accountOverridePath: 'Account Details → Ext Props',
    manualRef: '§5 Ext Props (p. 13), §11 BetBuilder/ExtProps (p. 33)',
    keyControls: [
      'Same wagering-limit fields as Dynamic Live (without toggle column)',
      'Min/Max Straight & Parlay Bet',
      'Max Per Offering / Max Bet Per Event',
      'Max Win for Single Bet / Event',
      'Delay (sec) & Wager Cool-Off (sec)',
    ],
  },
  {
    id: 'prop_plus',
    label: 'Prop Plus',
    auditDomain: 'gsbuilder',
    writerKey: 'gsbuilder',
    coveredBySportsbookLimits: false,
    agentDefaultPath: 'Account Details → Send Setting → Prop Plus toggle',
    accountOverridePath: 'Account Details → The Basics → Prop Plus → Limits',
    manualRef: '§5 The Basics (p. 9), §5 Send Setting (p. 26)',
    keyControls: ['Max Wager', 'Parlay Max Wager', 'Max Exposure', 'Parlay Max Exposure'],
  },
  {
    id: 'digital_casino',
    label: 'LV / AC Digital Casino',
    auditDomain: 'out_of_sportsbook_audit_scope',
    writerKey: null,
    coveredBySportsbookLimits: false,
    agentDefaultPath: 'Account Details → The Basics → LV/AC Casino Profile/Override',
    accountOverridePath: 'Account Details → The Basics → LV/AC Casino → Limits',
    manualRef: '§5 The Basics (p. 8)',
    keyControls: [
      'Max Win Per Day / Week',
      'Max Loss Per Day / Week',
      'Per-hand limit changes require Customer Service',
    ],
  },
  {
    id: 'live_casino',
    label: 'Live Casino',
    auditDomain: 'out_of_sportsbook_audit_scope',
    writerKey: null,
    coveredBySportsbookLimits: false,
    agentDefaultPath: '3rd Party Limits → Live Casino (Save or Send)',
    accountOverridePath: 'Account Details → Live Casino',
    manualRef: '§5 Live Casino (p. 13), §11 Live Casino (p. 33)',
    keyControls: ['Max Win Per Day / Week', 'Max Loss Per Day / Week'],
  },
  {
    id: 'crash',
    label: 'Crash',
    auditDomain: 'out_of_sportsbook_audit_scope',
    writerKey: null,
    coveredBySportsbookLimits: false,
    agentDefaultPath: '3rd Party Limits → Crash (Save or Send)',
    accountOverridePath: 'Account Details → Crash',
    manualRef: '§5 Crash (p. 13), §11 Crash (p. 33)',
    keyControls: ['Max Bet (default $100)', 'Max Win/Loss Per Week (default $1,000)'],
  },
  {
    id: 'racebook',
    label: 'Racebook',
    auditDomain: 'out_of_sportsbook_audit_scope',
    writerKey: null,
    coveredBySportsbookLimits: false,
    agentDefaultPath: 'Account Details → The Basics → Racebook → Profiles',
    accountOverridePath: 'Account Details → The Basics → Racebook',
    manualRef: '§5 The Basics (p. 8)',
    keyControls: ['Product toggle', 'Racebook profile selection'],
  },
];

export type Fantasy402RiskPitfallId =
  | 'sportsbook_limits_skip_third_party'
  | 'hide_lines_graphical_only'
  | 'dynamic_live_volume_and_ungraded_defaults'
  | 'global_team_limit_and_reverse_wheeling'
  | 'post_off_deletions_and_late_wagers'
  | 'weekly_figures_start_of_week_skew';

export interface Fantasy402RiskPitfall {
  readonly id: Fantasy402RiskPitfallId;
  readonly severity: 'high' | 'medium';
  readonly manualRef: string;
  readonly summary: string;
  readonly controlPath: string;
}

export const FANTASY402_RISK_PITFALLS: readonly Fantasy402RiskPitfall[] = [
  {
    id: 'sportsbook_limits_skip_third_party',
    severity: 'high',
    manualRef: '§5 Limits (p. 15), §5 Risk Management (p. 21), §11 3rd Party Limits (pp. 32–33)',
    summary:
      'Standard Sportsbook Limits (Max Wager) and Global Max Payout do not govern Dynamic Live (gsLive), BetBuilder/Extended Props (gsBuilder), Prop Plus, Live Casino, or Crash.',
    controlPath:
      '3rd Party Limits → Dynamic Live / BetBuilder/ExtProps + Account Details → The Basics → Prop Plus',
  },
  {
    id: 'hide_lines_graphical_only',
    severity: 'high',
    manualRef: '§5 Limits (p. 16)',
    summary:
      'Hide Lines is graphical only — automated betting bots can bypass UI hiding and still submit against underlying lines.',
    controlPath:
      'Use Early Limits, Confirmation Delay (warn >10–15s hurts usability), Enable Captcha, and Dynamic Live Delay + Wager Cool-Off',
  },
  {
    id: 'dynamic_live_volume_and_ungraded_defaults',
    severity: 'high',
    manualRef: '§11 Dynamic Live (p. 32)',
    summary:
      'Measuring limits by Volume instead of Risk or leaving pre-start/halftime live wagering enabled creates conflicting lines and mis-sized exposure across pregame and live books.',
    controlPath:
      '3rd Party Limits → Dynamic Live: enable Use Risk (not Volume), Include Graded Wagers in Limits, Block Wagering Prior To Start, and Block Wagering at Halftime',
  },
  {
    id: 'global_team_limit_and_reverse_wheeling',
    severity: 'medium',
    manualRef: '§5 Parlays (p. 19), §5 Teasers (p. 20), §5 Risk Management (pp. 21–22)',
    summary:
      'Reverse Limit Rule = Standard counts a selection once even in multi-leg birdcages (e.g. $100 3-team birdcage = $400/team under True). Disabling Round Robins only hides the UI dropdown; players can still manually wheel individual parlays.',
    controlPath:
      'Account Details → Risk Management (Global Team Limit + Apply to Whole Game + Include All Quarters/Periods + Reverse Limit Rule: True) and Parlays/Teasers → Max Wager per Team',
  },
  {
    id: 'post_off_deletions_and_late_wagers',
    severity: 'high',
    manualRef: '§5 Permissions (p. 24), §17 Deleted Wagers (p. 36)',
    summary:
      'Agents granted Delete Bets: Anytime or Place Late Wagers can delete wagers up until grading or bypass account limits after event start. Post-start deletions carry a red "i" icon in Deleted Wagers.',
    controlPath:
      'Agent Admin → Account Details → Permissions (Delete Bets: Never or Before Off Time; audit Place Late Wagers) + review §17 Deleted Wagers for red "i" flags',
  },
  {
    id: 'weekly_figures_start_of_week_skew',
    severity: 'medium',
    manualRef: '§3 Weekly Figures (pp. 4–5), §5 Accounting (p. 24), §7 Game Admin (p. 28)',
    summary:
      'Week boundaries close at 6am ET on Monday or Tuesday depending on each agent Start of Week setting, so master and sub-agent windows can diverge. Game Admin also switches between $ Volume, R Risk, and # Count.',
    controlPath:
      'Compare cross-domain windows with UTC record timestamps and keep Risk vs Volume basis explicit (do not mix $ Volume with R Risk)',
  },
];

export type Fantasy402ReportIngestionStatus = 'ingested' | 'partial' | 'gap_not_ingested';

export interface Fantasy402ReportSurface {
  readonly id:
    | 'pending'
    | 'bet_ticker'
    | 'ip_tracker'
    | 'agent_performance'
    | 'closing_line_analysis'
    | 'deleted_wagers'
    | 'account_system_flags';
  readonly section: string;
  readonly pages: string;
  readonly title: string;
  readonly ingestionStatus: Fantasy402ReportIngestionStatus;
  readonly secureBotPath: string;
  readonly keySignals: readonly string[];
}

export const FANTASY402_REPORT_SURFACES: readonly Fantasy402ReportSurface[] = [
  {
    id: 'pending',
    section: '§4',
    pages: '6–7, 11',
    title: 'Pending (Open Wagers)',
    ingestionStatus: 'ingested',
    secureBotPath: 'fantasy402.ts (/api/live-bets, f402_pending_summary; open liability only)',
    keySignals: ['Ticket #', 'Status (Pending vs Open [O])', 'Free Play [FP]', 'Risk / To Win'],
  },
  {
    id: 'bet_ticker',
    section: '§19',
    pages: '37',
    title: 'Bet Ticker (Live Incoming Wagers)',
    ingestionStatus: 'ingested',
    secureBotPath: 'fantasy402.ts (/api/live-wagers, f402-bet-ticker)',
    keySignals: ['writer (internet/gslive/gsbuilder/alert/blocked)', 'volumeDiffers', 'live flag'],
  },
  {
    id: 'ip_tracker',
    section: '§14',
    pages: '35',
    title: 'IP Tracker (Web Access Log & IP Match)',
    ingestionStatus: 'partial',
    secureBotPath: 'f402-weblog summary signals only (kpis.weblog.flags)',
    keySignals: [
      'Web Access Log',
      'User by IP',
      'Global IP Match',
      'Acct IP Match',
      'Attempted & blocked wagers (changed line, over limit)',
    ],
  },
  {
    id: 'agent_performance',
    section: '§12',
    pages: '33–34',
    title: 'Agent Performance (Settled W/L & Hold)',
    ingestionStatus: 'gap_not_ingested',
    secureBotPath: 'Not ingested (explains fantasy402 settledDataAvailable: false)',
    keySignals: [
      'Customer Performance (Sports / Live Betting Only / Casino)',
      'Graded Wagers',
      'hold percentage',
      'Sport Performance',
      'Customer Volume (Excel export)',
    ],
  },
  {
    id: 'closing_line_analysis',
    section: '§13',
    pages: '34–35',
    title: 'Analysis (14-Day Closing Line Value)',
    ingestionStatus: 'gap_not_ingested',
    secureBotPath: 'Not ingested (complements CLV when priceSnapshots === 0)',
    keySignals: [
      '14-day window',
      'Points',
      'Price',
      'Beat Line',
      'Total Bets',
      'Percentage',
      'Win/Loss',
    ],
  },
  {
    id: 'deleted_wagers',
    section: '§17',
    pages: '36',
    title: 'Deleted Wagers (Audit & Post-Off Deletions)',
    ingestionStatus: 'gap_not_ingested',
    secureBotPath: 'Not ingested',
    keySignals: [
      'Agent / CS / parlay-buyout deletions',
      'Show Buyouts filter',
      'Red "i" icon for wagers deleted after scheduled event start',
    ],
  },
  {
    id: 'account_system_flags',
    section: '§5',
    pages: '7',
    title: 'Account Details Native Status Tags',
    ingestionStatus: 'gap_not_ingested',
    secureBotPath: 'Not ingested (complements customer-audit statistical tiers)',
    keySignals: ['Sharp Player (purple)', 'Bot/Syndicate (red)'],
  },
];

export interface Fantasy402RuleRemediation {
  readonly id: string;
  readonly rules: readonly string[];
  readonly action: string;
  readonly controlPaths: readonly string[];
  readonly pitfallIds: readonly Fantasy402RiskPitfallId[];
  readonly manualRef: string;
}

export const FANTASY402_RULE_REMEDIATION_MAP: readonly Fantasy402RuleRemediation[] = [
  {
    id: 'cross_product_limit_isolation',
    rules: ['book_alert_clean_elsewhere', 'cross_domain_unthrottled', 'unthrottled_open_liability'],
    action:
      'Audit and align 3rd-party product limits separately from standard Sportsbook limits; enable delay, cool-off, risk-based limits, and pre-start/halftime blocks.',
    controlPaths: [
      '3rd Party Limits → Dynamic Live',
      '3rd Party Limits → BetBuilder/ExtProps',
      'Account Details → The Basics → Prop Plus → Limits',
    ],
    pitfallIds: ['sportsbook_limits_skip_third_party', 'dynamic_live_volume_and_ungraded_defaults'],
    manualRef: '§5 (pp. 9, 13, 15, 21), §11 (pp. 32–33)',
  },
  {
    id: 'bot_steam_and_replay_controls',
    rules: ['f402_clone_or_replay', 'clone_bet', 'batch_replay'],
    action:
      'Apply non-graphical anti-bot controls (do not rely on Hide Lines alone), inspect blocked wager attempts in IP Tracker, and verify Dynamic Live cool-off.',
    controlPaths: [
      'Account Details → The Basics → Confirmation Delay / Enable Captcha',
      '3rd Party Limits → Dynamic Live → Delay (sec) & Wager Cool-Off (sec)',
      'IP Tracker → Global IP Match / Acct IP Match',
    ],
    pitfallIds: ['hide_lines_graphical_only', 'dynamic_live_volume_and_ungraded_defaults'],
    manualRef: '§5 (pp. 9–10, 14, 16), §11 (p. 32), §14 (p. 35)',
  },
  {
    id: 'exposure_and_wheeling_caps',
    rules: [
      'f402_opposite_side_flags',
      'opposite_sides_across_customers',
      'opposite_sides_same_customer',
      'opposite_sides',
      'f402_alert_only_unlinked',
    ],
    action:
      'Enforce cumulative selection limits including graded wagers and True reverse counting, plus Max Wager per Team on parlays/teasers.',
    controlPaths: [
      'Account Details → Risk Management → Global Team Limit (Apply to Whole Game, Include All Quarters/Periods, Reverse Limit Rule: True)',
      'Account Details → Parlays / Teasers → Max Wager per Team',
    ],
    pitfallIds: ['global_team_limit_and_reverse_wheeling'],
    manualRef: '§5 Parlays (p. 19), §5 Teasers (p. 20), §5 Risk Management (pp. 21–22)',
  },
  {
    id: 'sharp_clv_shading_and_circles',
    rules: ['closing_line_sharp'],
    action:
      'Cross-check 14-day Closing Line Analysis, verify Respect Circle Limits is enabled (Full Wager Limit On All Wagers off), and review Smart Bookie Player Grade weight.',
    controlPaths: [
      'Analysis (14-day Closing Line Analysis)',
      'Account Details → Limits / Risk Management → Respect Circle Limits',
      'Account Details → Smart Bookie → Player Grade / Max Move',
    ],
    pitfallIds: ['sportsbook_limits_skip_third_party'],
    manualRef: '§5 (pp. 16, 20–22), §13 (pp. 34–35)',
  },
  {
    id: 'ring_and_ip_audit',
    rules: ['ring_cluster_member'],
    action:
      'Run IP Tracker Global IP Match / Acct IP Match across linked accounts and verify agent-level Delete Bets / Place Late Wagers permissions.',
    controlPaths: [
      'IP Tracker → Global IP Match / Acct IP Match',
      'Deleted Wagers (check red "i" post-start deletions)',
      'Agent Admin → Account Details → Permissions',
    ],
    pitfallIds: ['post_off_deletions_and_late_wagers'],
    manualRef: '§5 Permissions (p. 24), §14 (p. 35), §17 (p. 36)',
  },
];

const REMEDIATION_BY_RULE = new Map<string, Fantasy402RuleRemediation>();
for (const entry of FANTASY402_RULE_REMEDIATION_MAP) {
  for (const rule of entry.rules) {
    REMEDIATION_BY_RULE.set(rule.toLowerCase(), entry);
  }
}

/** Resolves deduplicated Fantasy402 v43.0.27 remediation playbooks for SecureBot rule codes. */
export function getFantasy402RemediationForRules(
  rules: readonly string[],
): Fantasy402RuleRemediation[] {
  const seen = new Set<string>();
  const matched: Fantasy402RuleRemediation[] = [];
  for (const raw of rules) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const entry = REMEDIATION_BY_RULE.get(key);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    matched.push(entry);
  }
  return matched;
}

const PITFALL_BY_ID = new Map<Fantasy402RiskPitfallId, Fantasy402RiskPitfall>(
  FANTASY402_RISK_PITFALLS.map((p) => [p.id, p]),
);

/** Resolves and deduplicates risk pitfalls referenced by a list of remediation playbooks. */
export function getFantasy402PitfallsForRemediations(
  remediations: readonly Fantasy402RuleRemediation[],
): Fantasy402RiskPitfall[] {
  const seen = new Set<Fantasy402RiskPitfallId>();
  const matched: Fantasy402RiskPitfall[] = [];
  for (const remediation of remediations) {
    for (const pitfallId of remediation.pitfallIds) {
      if (seen.has(pitfallId)) continue;
      const pitfall = PITFALL_BY_ID.get(pitfallId);
      if (!pitfall) continue;
      seen.add(pitfallId);
      matched.push(pitfall);
    }
  }
  return matched;
}

export interface Fantasy402ManualSummary {
  readonly softwareVersion: string;
  readonly copyrightYear: number;
  readonly manualUrl: string;
  readonly faqUrl: string;
  readonly separateLimitProducts: readonly Fantasy402ProductId[];
  readonly uningestedReports: readonly Fantasy402ReportSurface['id'][];
  readonly partialReports: readonly Fantasy402ReportSurface['id'][];
  readonly pitfallIds: readonly Fantasy402RiskPitfallId[];
}

/** Compact metadata summary for tool outputs (e.g., `channel_domain { domain: "fantasy402" }`). */
export function buildFantasy402ManualSummary(): Fantasy402ManualSummary {
  return {
    softwareVersion: FANTASY402_MANUAL_METADATA.softwareVersion,
    copyrightYear: FANTASY402_MANUAL_METADATA.copyrightYear,
    manualUrl: FANTASY402_MANUAL_METADATA.manualUrl,
    faqUrl: FANTASY402_MANUAL_METADATA.faqUrl,
    separateLimitProducts: FANTASY402_PRODUCT_SURFACES.filter(
      (p) => !p.coveredBySportsbookLimits,
    ).map((p) => p.id),
    uningestedReports: FANTASY402_REPORT_SURFACES.filter(
      (r) => r.ingestionStatus === 'gap_not_ingested',
    ).map((r) => r.id),
    partialReports: FANTASY402_REPORT_SURFACES.filter((r) => r.ingestionStatus === 'partial').map(
      (r) => r.id,
    ),
    pitfallIds: FANTASY402_RISK_PITFALLS.map((p) => p.id),
  };
}
