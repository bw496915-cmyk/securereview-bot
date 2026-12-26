/**
 * Declarative tool definitions and signal catalog for sportsbook & Telegram audit.
 *
 * Shared by:
 * - Local MCP stdio server (`audit-mcp-server.ts` / `src/mcp/audit-server.ts`)
 * - Mini App / API HTTP tool endpoints (`GET /api/tools`, `POST /api/tools/call`)
 * - Standalone CLI (`audit-tools-cli.ts`) and OpenCode skills under `.opencode/skills/`
 *
 * Audit/data tools are read-only against sportsbook state. Two operational tools perform
 * local/auth side effects and therefore advertise readOnlyHint:false:
 * - connection_health { live:true } probes infrastructure and writes its cached inventory file.
 * - manager_tools_session { check|probe|prune } signs in, rotates, prunes and persists local session state.
 * None of these tools place/modify bets, change bot configuration, send Telegram messages,
 * or mutate watchlists.
 */

export type JsonSchemaObject = Record<string, unknown>;

export interface AuditToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: false;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  /**
   * Present only when an explicit argument can perform live network I/O
   * (e.g. `connection_health { live: true }`). Absent = local snapshot/file
   * reads only. Enforcement lives in `src/tools/live-network-policy.ts`.
   */
  networkAccess?: 'live-opt-in';
}

export type WagerIssueCategory =
  'past_posting' | 'sharp_copy' | 'ip_match' | 'slow_feed' | 'system_error' | 'other_flags';

export const WAGER_ISSUE_CATEGORIES: readonly WagerIssueCategory[] = [
  'past_posting',
  'sharp_copy',
  'ip_match',
  'slow_feed',
  'system_error',
  'other_flags',
];

export interface WagerSignalInfo {
  label: string;
  meaning: string;
  recommendation: string;
  caveat?: string;
}

export const WAGER_SIGNAL_CATALOG: Record<string, WagerSignalInfo> = {
  LOW_TIME_UNTIL_SCORE: {
    label: 'Bet near scoring play (past-posting / courtsiding)',
    meaning:
      'timeUntilScore is between 0 and 15 seconds on a live leg — placed right before a scoring event.',
    recommendation:
      'Review video/scoreboard timestamps vs book logTime and acceptTime; check delay profile, account peers and prior low-time legs.',
    caveat:
      'Scoreboard clocks can run ahead of official feeds; corroborate with the official feed timestamp before voiding.',
  },
  ACCEPT_DELAY_BYPASS: {
    label: 'Acceptance delay bypass',
    meaning:
      'Configured live delay >= 3s, but acceptLatency was >2s faster than configured (and >= -1s).',
    recommendation:
      'Inspect account risk profile, supplemental confirmation config and backend accept queue; check sibling accounts on same profile.',
    caveat:
      'Client clock vs server clock skew or cached delay config can create apparent bypasses.',
  },
  ACCEPT_DELAY_BYPASS_EVIDENCE: {
    label: 'Evidence-level acceptance faster than configured delay',
    meaning:
      'Player anomaly evidence row has acceptLatencySec at least 2s below configuredDelay (delay > 0).',
    recommendation:
      'Pull full ticket legs via /tickets and cross-check acceptMode, supplementalState and feedSource.',
  },
  PPM_COBET_FOLLOWER_LINK: {
    label: 'PPM sharp co-bet link',
    meaning:
      'Repeated matching plays between a sharp account and a peer with measurable lead/lag timing (syncWithin60s/300s).',
    recommendation:
      'Check timingRole (peer_after_follower vs peer_before_leader), worseForFollowerCount and oddsMove; copy leaders first, then delay-cut followers.',
    caveat:
      'Public steam moves can synchronize unrelated bettors; confidence rises when dedicated IPs, handle stems, agents or same-price splits align.',
  },
  PPM_FIRING_CHAIN: {
    label: 'Directed syndicate firing-order chain',
    meaning: 'Multi-account chain ordered by who fires bets first (PPM-CHAIN-*).',
    recommendation:
      'Prioritize limiting/collaring chain leaders (early members in firingSummary) before downstream mirrors.',
  },
  GS_LINKAGE_RING: {
    label: 'gsLive multi-account linkage ring',
    meaning:
      'Cluster of accounts linked by shared IPs, user groups, handle families, same agent and/or co-bets.',
    recommendation:
      'Compare combined cluster profit, shadow (unflagged) member profits and profile collars; set group-level limits.',
  },
  clone_bet: {
    label: 'F402 clone bet flag',
    meaning:
      'Fantasy402 clone_bet rule matched near-duplicate wager structure/selections across accounts.',
    recommendation:
      'Cross-reference playerIds with gsLive/PPM co-bet and IP links before applying book-wide blocks.',
  },
  batch_replay: {
    label: 'F402 batch replay flag',
    meaning: 'Fantasy402 batch_replay rule matched repeated/replayed wager submissions.',
    recommendation:
      'Check agent routing, writer bridge logs and whether replays were client retries vs coordinated multi-account batches.',
  },
  IP_DEDICATED_MATCH: {
    label: 'Dedicated IP match',
    meaning: 'Two accounts share non-relay IP(s) with other corroborating signals.',
    recommendation:
      'Cross-check IP geolocation/ASN against customer location, userGroups and bet timing; verify household/shared office plausibility.',
  },
  IP_RELAY_MATCH: {
    label: 'Relay / NAT IP match',
    meaning:
      'Accounts share an IP classified as relay, carrier NAT or high-account-degree shared egress.',
    recommendation:
      'Treat relay IP overlap alone as weak evidence; require co-bet timing, handle stem, group or device correlation.',
  },
  IP_CO_BET_EVIDENCE_PLAY: {
    label: 'Co-bet matching play with shared IP',
    meaning: 'A specific PPM matching play pair recorded sharedIp between leader and follower.',
    recommendation:
      'Compare leaderBetTimeIso, followerBetTimeIso, deltaSec and oddsMove on this event to separate origin from copy.',
  },
  ACCEPT_LATENCY_SPIKE: {
    label: 'Acceptance latency spike (slow feed / engine stall)',
    meaning: 'acceptLatencySeconds exceeded configured delay by more than 20 seconds.',
    recommendation:
      'Correlate by feedSource and time window; if many accounts spike together, suspect feed/provider lag or acceptance engine saturation.',
    caveat:
      'A cluster of simultaneous spikes across unrelated accounts points to infra/feed lag, not customer skill.',
  },
  SUPPLEMENTAL_CONFIRMATION_MISMATCH: {
    label: 'Supplemental confirmation state mismatch',
    meaning:
      'Supplemental confirmation was REJECTED or PENDING, yet leg/ticket settled with non-zero result or complete state.',
    recommendation:
      'Escalate to backend settlement engineering with ticketId, betId, confirmationState and acceptTime; verify supplemental reject queue.',
  },
  SGP_STALE_CORRELATION: {
    label: 'Confirm/correlation window expired before acceptance',
    meaning:
      'supplementalConfirmation.windowEndTime was earlier than the derived acceptTime (supplementalMarginSeconds < 0), so the wager was accepted after its confirmation/correlation window.',
    recommendation:
      'Verify backend acceptTime, windowEndTime and coefficient refresh timestamps; review whether the leg should have been rejected or repriced using refreshed correlation data.',
    caveat:
      'Client/server clock skew or local-time normalization can produce a false negative margin; corroborate with server timestamps before voiding.',
  },
  FEED_PROFILE_LATENCY_PROFILE: {
    label: 'Account/profile latency & feed profile outlier',
    meaning:
      'player_betlog_meta shows accept overruns (accept > delay + 5s), supplemental rejections, non-omega feed legs, or median accept latency well above configured minDelaySec.',
    recommendation:
      'Inspect throttleStatus, min/max/avgDelaySec, medianAcceptLatencySec, nonOmegaFeedLegs and suppRejectedLegs; compare with profile_template_audit peers.',
  },
  MANUAL_LINE_WAGER: {
    label: 'Manual / trader-adjusted line wager',
    meaning:
      'Leg matched upstream checkForManualLine (hasManualLine=true or wagertype=1155), indicating a wager placed on a human-adjusted line.',
    recommendation:
      'Audit player hit rate and closing-line delta across manual-line bets to detect bad-line hunting or stale trader overrides.',
  },
  STRAIGHT_RESULT_MISMATCH: {
    label: 'Straight result contradicts leg outcome',
    meaning: 'Straight ticket groupResult does not match its single leg result.',
    recommendation: 'Quarantine for manual settlement review and check settlement oracle row.',
  },
  DUPLICATE_TICKET_NUMBER: {
    label: 'Duplicate ticket number',
    meaning: 'Multiple rows share the same human ticket number.',
    recommendation:
      'Deduplicate by canonical ticketId/legId and verify backend ticket-number generator or export overlap.',
  },
  DUPLICATE_LEG_IN_TICKET: {
    label: 'Duplicate leg inside ticket',
    meaning: 'Ticket contains duplicate leg selections/markets.',
    recommendation:
      'Verify whether this is a correlated/SGP construct or a backend leg duplication bug.',
  },
  INCONSISTENT_TICKET_FIELDS: {
    label: 'Inconsistent ticket-level fields',
    meaning: 'Ticket fields (toWin, risk, odds, group size) disagree with leg-level values.',
    recommendation: 'Check raw betGroup fields vs summed legs and normalization fallback paths.',
  },
  INVALID_PRICE_OR_PAYOUT: {
    label: 'Invalid price or payout math',
    meaning: 'Ticket price, odds or toWin payout fails expected numeric bounds.',
    recommendation: 'Inspect raw fVal/fVal_new/betGroupToWin and void/free-bet flags.',
  },
  ODDS_PRODUCT_MISMATCH: {
    label: 'Parlay odds product mismatch',
    meaning: 'Parlay finalOdds differs materially from product of leg odds.',
    recommendation:
      'Check for partial cashout, leg voids, re-grades or stale odds-product caching.',
  },
  RESULT_OUT_OF_RANGE: {
    label: 'Settlement result out of expected range',
    meaning: 'groupResult falls outside plausible win/push/loss bounds for stake and odds.',
    recommendation: 'Inspect raw result, reversedCredit and payout fields.',
  },
  SETTLEMENT_CONTRADICTION: {
    label: 'Parlay settlement contradiction',
    meaning: 'Parlay groupResult contradicts binary leg win/loss outcomes.',
    recommendation:
      'High-priority backend settlement investigation; check leg grading timestamps and manual overrides.',
  },
  WIN_TO_LOSS_REGRADE: {
    label: 'Win-to-loss regrade / clawback',
    meaning: 'Leg flipped from win to loss after initial grade (or reversed credit).',
    recommendation:
      'Review official stat correction vs feed/provider grade error and customer notification log.',
  },
  PARTIAL_WIN_TO_LOSS_REGRADE: {
    label: 'Partial win-to-loss regrade',
    meaning: 'Partial leg result flipped toward loss on regrade.',
    recommendation: 'Confirm partial-grade rule basis and settlement oracle reconstruction.',
  },
  BET_LOGGED_AFTER_RESULT: {
    label: 'Bet logged after result time (post-result / clock-skew check)',
    meaning:
      'logTime occurs after recorded resultTime/grade timestamp — flagged in past_posting review as a timing integrity signal.',
    recommendation:
      'Distinguish clock skew / late log ingestion from genuine post-result bet acceptance; check acceptTime and server ingestion logs.',
    caveat:
      'Grouped under past_posting for timing review, but often caused by ingestion lag or clock skew rather than bettor action.',
  },
  SETTLED_BEFORE_EVENT_START: {
    label: 'Settled before scheduled event start',
    meaning: 'calcTime occurs before eventStartTime on a binary leg.',
    recommendation:
      'Check eventStartTime metadata accuracy (live-start edits) and backend grading trigger.',
  },
  PENDING_WITH_SETTLEMENT_DATA: {
    label: 'Pending ticket has settlement data',
    meaning: 'Ticket state is pending but calcTime/result fields are populated.',
    recommendation: 'Inspect backend state-machine transition log for stuck state=0 tickets.',
  },
  MANUALLY_GRADED_SETTLEMENT: {
    label: 'Manually graded settlement',
    meaning: 'Leg/ticket was graded by manual admin intervention.',
    recommendation:
      'Cross-check adminUser, official result and whether manual grade matches independent oracle.',
  },
  MANUAL_LOG_INTERVENTION: {
    label: 'Manual log / balance intervention',
    meaning: 'manualLogExists or manual balance log entry is present on ticket.',
    recommendation: 'Review admin audit trail and balance ledger entries.',
  },
  ADMIN_MANUAL_INTERVENTION: {
    label: 'Admin user recorded on leg',
    meaning: 'Non-empty adminUser on leg indicates manual trader/admin action.',
    recommendation: 'Confirm who edited the ticket and whether action matches trader policy.',
  },
  CONFIRMATION_FAILED_VOID: {
    label: 'Confirmation-failed void',
    meaning: 'Ticket was voided/canceled following confirmation failure.',
    recommendation:
      'Aggregate by time bucket and feedSource — bursts indicate feed/confirmation service outage.',
  },
  CASHOUT_RESULT_OUT_OF_RANGE: {
    label: 'Cashout result out of range',
    meaning: 'Cashout value exceeds allowed bounds.',
    recommendation: 'Inspect cashout pricing snapshot and backend cashout bounds.',
  },
  MISSING_SETTLEMENT_TIMESTAMP: {
    label: 'Missing settlement timestamp',
    meaning: 'Settled ticket lacks logTime or calcTime.',
    recommendation: 'Check ingestion pipeline completeness and export truncation.',
  },
  MISSING_EVENT_METADATA: {
    label: 'Missing event metadata',
    meaning: 'Ticket references an eventId absent from loaded event metadata.',
    recommendation:
      'Low severity: verify event-feed retention window before treating as backend fault.',
  },
  PPM_REVERSED_CREDIT_REGRADE: {
    label: 'PPM reversed-credit / bad-credit regrade',
    meaning: 'PPM leg flagged under reversed-credit (bad-credit) post-grading clawback state.',
    recommendation: 'Review agent bad-credit ledger and reversedCreditTime timing.',
  },
  PPM_PAYOUT_EXCEEDS_TO_WIN: {
    label: 'PPM payout exceeds to-win',
    meaning: 'PPM leg result exceeds expected toWin payout bounds.',
    recommendation: 'Escalate to payout math / odds format handling with legId and betGroup.',
  },
  SETTLEMENT_ORACLE_MISMATCH: {
    label: 'Independent settlement oracle mismatch',
    meaning: 'Independent score/settlement reconstruction disagrees with book-graded leg results.',
    recommendation:
      'Investigate market-scoped mismatch patterns in settlement_oracle_market_summary.csv.',
  },
  F402_BRIDGE_JOBS_FAILING: {
    label: 'Fantasy402 bridge jobs failing',
    meaning: 'bridgeJobsOk < bridgeJobsTotal in latest Fantasy402 summary.',
    recommendation:
      'Run /fantasy402 bridge and check writer bridge worker logs and R2 upload steps.',
  },
  F402_RECON_GATES_FAILING: {
    label: 'Fantasy402 reconciliation gates failing',
    meaning: 'gatesFail > 0 in latest Fantasy402 bridge summary.',
    recommendation: 'Stop trusting stale F402 cross-book rollups until reconciliation gates pass.',
  },
  F402_R2_SNAPSHOTS_STALE: {
    label: 'Fantasy402 R2 snapshots stale',
    meaning: 'r2Fresh < r2Total — one or more R2 ops snapshots exceeded freshness SLA.',
    recommendation:
      'Run /mcp f402 freshness or bookdeskops ops_freshness_summary to identify missing/stale keys.',
  },
  INFRA_CONNECTION_AUDIT: {
    label: 'Cloudflare / domain connection finding',
    meaning: 'Cross-domain DNS, HTTP, tunnel, CNAME, Access or origin exposure finding.',
    recommendation:
      'Review recommendation text and run /crossdomain infra or bun mcp-cli.ts audit.',
  },
  EXTREME_ODDS_MOVEMENT: {
    label: 'Extreme odds movement',
    meaning: 'Large move between opening odds (fVal) and final odds (fVal_new).',
    recommendation: 'Check market line-movement feed vs manual shade / feed provider switch.',
  },
  PPM_HIGH_POSITIVE_EV_LEG: {
    label: 'PPM high positive-EV leg',
    meaning: 'PPM leg priced with large book EV deficit (player advantage).',
    recommendation: 'Combine with market +EV share and player +EV persistence before limiting.',
  },
  PPM_CANCELED_POSITIVE_EV: {
    label: 'PPM canceled positive-EV leg',
    meaning: 'Positive-EV PPM leg ended in canceled/void state.',
    recommendation:
      'Check cancellation reason distribution — venue postponements vs selective voids.',
  },
  PPM_REJECTED_HIGH_EV_OR_STAKE: {
    label: 'PPM risk-engine rejected high-EV / large-stake bet',
    meaning: 'Bet was rejected by book risk/stake limits on a high-EV or high-stake selection.',
    recommendation:
      'Review rejection timestamps and limits; high rejection rates confirm risk engine is intercepting flow.',
  },
  PPM_REJECTED_PLAYER_BURST: {
    label: 'PPM player burst rejection',
    meaning: 'Burst of rapid submissions from a player triggered rejection.',
    recommendation: 'Cross-check F402 velocity flags and bot-delay profiles for automation.',
  },
  PPM_CORRELATED_ODDS_DIVERGENCE: {
    label: 'Correlated odds divergence',
    meaning: 'Correlated PPM legs priced inconsistently with each other.',
    recommendation: 'Inspect parlay correlation pricing rules on the market pair.',
  },
  velocity_customer: {
    label: 'F402 customer wager velocity spike',
    meaning: 'Customer placed wagers at unusually high frequency in a short window.',
    recommendation:
      'Check timing against line moves / scoring windows to separate bot automation from steam chasing.',
  },
  velocity_market: {
    label: 'F402 market wager velocity spike (context)',
    meaning: 'Market-level burst of wagers across bettors.',
    recommendation:
      'Context-only signal — indicates market-wide steam, not necessarily an individual customer violation.',
  },
  opposite_sides_same_customer: {
    label: 'Opposite sides within same customer',
    meaning: 'Same customer holds opposing positions on the same market.',
    recommendation: 'Check for middle hunting, cashout hedging or promo abuse.',
  },
  opposite_sides_across_customers: {
    label: 'Opposite sides across linked customers',
    meaning: 'Multiple customer IDs take opposing sides of the same market.',
    recommendation:
      'Cross-reference with IP/handle/co-bet linkage to detect arbitrage between house-favorable accounts.',
  },
};

const TIER_ENUM = ['high', 'medium', 'watch', 'none', 'flagged'] as const;
const SEVERITY_ENUM = ['all', 'critical', 'high', 'medium', 'low', 'info'] as const;

function objSchema(
  properties: Record<string, JsonSchemaObject>,
  required: readonly string[] = [],
): JsonSchemaObject {
  return {
    type: 'object',
    properties,
    required: [...required],
    additionalProperties: false,
  };
}

const LIMIT_PROP = (fallback: number, max = 200): JsonSchemaObject => ({
  type: 'integer',
  minimum: 1,
  maximum: max,
  default: fallback,
  description: `Maximum rows/items to return (default ${fallback}, max ${max}).`,
});

export const AUDIT_TOOL_DEFINITIONS: readonly AuditToolDefinition[] = [
  {
    name: 'overview',
    description:
      'Summarize the loaded sportsbook audit snapshot: freshness timestamps, per-domain KPIs (gsLive, gsBuilder/PPM, Fantasy402), Buckeye platformRollup (with settledDataScope, leg counts, legsPerWager, and deduplicated flagged overlap), 8-check dataCompleteness audit (with traderActionsCoverage), groundingAccounting (D/C/M verification faces, fail-closed suppressions, and external-channel status), customer-audit tiers and top rules, winner-breakdown domain cards, signal counts by category, and backend bridge/oracle/R2 health flags. Start here to orient an investigation.',
    inputSchema: objSchema({
      includeRules: {
        type: 'boolean',
        description:
          'Include full CUSTOMER_RULE_INFO rule explanations in the response (default false).',
      },
    }),
    annotations: {
      title: 'Audit Snapshot Overview',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'customer_base',
    description:
      'Audit our customer base across gsLive, gsBuilder (PPM), Fantasy402 and customer-patterns. Filter by tier (high|medium|watch|none|flagged), audit rule code (e.g. closing_line_sharp, cross_domain_flagged, book_alert_clean_elsewhere, f402_clone_or_replay, cross_domain_unthrottled, ring_cluster_member, settlement_or_profile_anomaly), agent, query text, minScore or minDomains. Returns prioritized customers plus tier/rule/agent summaries.',
    inputSchema: objSchema({
      tier: {
        type: 'string',
        enum: [...TIER_ENUM],
        description: 'Filter by audit tier; flagged = high + medium + watch.',
      },
      rule: {
        type: 'string',
        description:
          'Audit rule code to filter on (exact code from rules column or CUSTOMER_RULE_INFO).',
      },
      agent: { type: 'string', description: 'Agent name substring (case-insensitive).' },
      query: {
        type: 'string',
        description:
          'Free-text match across customerId, baseStem, agent, styles, rules and reasons.',
      },
      minScore: { type: 'number', minimum: 0, description: 'Minimum auditScore.' },
      minDomains: {
        type: 'integer',
        minimum: 1,
        maximum: 4,
        description: 'Minimum number of books/sources the customer appears in.',
      },
      limit: LIMIT_PROP(25),
      policyProfile: {
        type: 'string',
        enum: ['balanced', 'conservative', 'aggressive'],
        default: 'balanced',
        description:
          'Audit policy preset for default thresholds (balanced matches built-in behavior). Explicit tool arguments override policy defaults.',
      },
      policyOverrides: {
        type: 'object',
        description:
          'Optional custom overrides: tierHigh, tierMedium, tierWatch, wagerMinSeverity, wagerMinConfidence, sliceMinCount, winnerMinCount.',
      },
    }),
    annotations: {
      title: 'Customer Base Audit',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'winners',
    description:
      'Audit winners, win rate, hold and player net P&L by dimension (domain, channel, betType, subSport, marketId and combined slices). channel means writer / stage / primary player qualification channel. Filter by domain, channel, betType, subSport, marketId and sort by playerNetUsd, winRate, bookHoldPct, count or riskUsd. Watch metricScope/unitBasis so open liability is not mixed with settled results.',
    inputSchema: objSchema({
      dimension: {
        type: 'string',
        enum: [
          'domain',
          'channel',
          'betType',
          'subSport',
          'marketId',
          'subSport_betType',
          'channel_betType',
          'channel_subSport',
          'subSport_marketId',
        ],
        description: 'Slice dimension (default: all dimensions).',
      },
      domain: { type: 'string', description: 'Domain filter: gslive, gsbuilder or fantasy402.' },
      channel: {
        type: 'string',
        description: 'Channel/writer/qualification-channel substring filter.',
      },
      betType: { type: 'string', description: 'Bet type filter (straight, parlay, etc.).' },
      subSport: { type: 'string', description: 'Sub-sport or league substring filter.' },
      marketId: { type: 'string', description: 'Exact market ID filter.' },
      sortBy: {
        type: 'string',
        enum: ['playerNetUsd', 'winRate', 'bookHoldPct', 'count', 'riskUsd', 'openRiskUsd'],
        description: 'Sort metric (default playerNetUsd — largest customer wins first).',
      },
      sortOrder: {
        type: 'string',
        enum: ['desc', 'asc'],
        description: 'Sort direction (default desc).',
      },
      minCount: { type: 'number', minimum: 0, description: 'Minimum sample count.' },
      limit: LIMIT_PROP(25),
      policyProfile: {
        type: 'string',
        enum: ['balanced', 'conservative', 'aggressive'],
        default: 'balanced',
        description:
          'Audit policy preset for default thresholds (balanced matches built-in behavior). Explicit tool arguments override policy defaults.',
      },
      policyOverrides: {
        type: 'object',
        description:
          'Optional custom overrides: tierHigh, tierMedium, tierWatch, wagerMinSeverity, wagerMinConfidence, sliceMinCount, winnerMinCount.',
      },
    }),
    annotations: {
      title: 'Winners & Hold Breakdown',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'channel_domain',
    description:
      'Audit each sportsbook domain (gslive, gsbuilder, fantasy402 or all) and its channels together: domain rollup KPIs and bot subcommands, winner-breakdown channels, Fantasy402 writer channels (internet, gslive, gsbuilder, alert), PPM qualification channels (stat_edge, ev_hunter, near_threshold_z, etc.), gsLive risk-profile templates and betlog special slices.',
    inputSchema: objSchema({
      domain: {
        type: 'string',
        enum: ['all', 'gslive', 'gsbuilder', 'fantasy402'],
        default: 'all',
        description: 'Domain to inspect (default all).',
      },
      channel: {
        type: 'string',
        description:
          'Optional channel, writer or profile substring filter (e.g. alert, gslive, internet, ev_hunter, AGENT_).',
      },
      limit: LIMIT_PROP(20),
    }),
    annotations: {
      title: 'Channel & Domain Audit',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'wager_issues',
    description:
      'Find wager issues across all books by category: past_posting (LOW_TIME_UNTIL_SCORE, ACCEPT_DELAY_BYPASS, evidence-level delay bypass, BET_LOGGED_AFTER_RESULT post-result timing check), sharp_copy (PPM co-bet follower links, firing chains, linkage rings, F402 clone_bet/batch_replay), ip_match (dedicated vs relay shared IPs and co-bet shared IP plays), slow_feed (ACCEPT_LATENCY_SPIKE, supplemental mismatches, profile feed latency outliers + feed-source latency summary), system_error (settlement contradictions, regrades, payout bugs, oracle/bridge/gate failures), or other_flags (velocity, opposite-side, high-EV). Includes code explanations, counts before truncation and filters by playerId, ip, eventId, agent, query, code, domain and minSeverity.',
    inputSchema: objSchema({
      category: {
        type: 'string',
        enum: ['all', ...WAGER_ISSUE_CATEGORIES],
        default: 'all',
        description: 'Wager issue category to investigate (default all).',
      },
      playerId: { type: 'string', description: 'Exact customer/player ID (case-insensitive).' },
      ip: { type: 'string', description: 'IPv4 address or prefix to match against finding IPs.' },
      eventId: { type: 'string', description: 'Event ID filter.' },
      agent: { type: 'string', description: 'Agent name (case-insensitive substring).' },
      domain: {
        type: 'string',
        enum: ['all', 'gslive', 'gsbuilder', 'fantasy402', 'cross-domain'],
        default: 'all',
      },
      minSeverity: {
        type: 'string',
        enum: [...SEVERITY_ENUM],
        default: 'low',
        description:
          'Minimum severity rank (default low; use info or all to include info-level findings).',
      },
      minConfidence: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description:
          'Minimum confidenceScore (0-100) for link/edge findings that carry a confidence score.',
      },
      code: {
        type: 'string',
        description: 'Rule/signal code filter (case-insensitive substring).',
      },
      query: {
        type: 'string',
        description:
          'General substring filter over codes, messages, playerIds, ticketIds, eventIds and agents.',
      },
      limit: LIMIT_PROP(25),
      policyProfile: {
        type: 'string',
        enum: ['balanced', 'conservative', 'aggressive'],
        default: 'balanced',
        description:
          'Audit policy preset for default thresholds (balanced matches built-in behavior). Explicit tool arguments override policy defaults.',
      },
      policyOverrides: {
        type: 'object',
        description:
          'Optional custom overrides: tierHigh, tierMedium, tierWatch, wagerMinSeverity, wagerMinConfidence, sliceMinCount, winnerMinCount.',
      },
    }),
    annotations: {
      title: 'Wager Issues, Past-Posting, Copy & Feed Audit',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'ip_lookup',
    description:
      'Cross-reference an IPv4 address or player ID across shared-IP co-bet links, gsLive IP edges, co-bet matching plays with a shared IP, dedicated/relay IP peer lists and ring clusters. Separates dedicated IP matches from relay/CGNAT matches and shows timing deltas and counterparty agents/profits. Call without ip/playerId for a top shared-IP summary.',
    inputSchema: objSchema({
      ip: { type: 'string', description: 'IPv4 address or prefix (e.g. 66.56.60.67).' },
      playerId: { type: 'string', description: 'Player ID to look up IP relationships for.' },
      limit: LIMIT_PROP(50),
    }),
    annotations: {
      title: 'IP Cross-Reference Lookup',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'connection_health',
    description:
      'Audit backend infrastructure and feed/bridge health: Cloudflare cross-domain connection findings (cached by default, or live=true to probe DNS/HTTP/Access/tunnels), Fantasy402 bridge job, reconciliation gate and R2 freshness counters, independent settlement oracle coverage/mismatches, grading lag states, top reconciliation discrepancies and source freshness warnings. Returns an overall healthy/degraded/critical verdict.',
    inputSchema: objSchema({
      live: {
        type: 'boolean',
        default: false,
        description: 'Run a fresh live Cloudflare connection probe/audit instead of cached report.',
      },
      severity: {
        type: 'string',
        enum: ['all', 'critical', 'high', 'medium', 'info'],
        default: 'all',
        description: 'Minimum connection finding severity.',
      },
      limit: LIMIT_PROP(25),
    }),
    networkAccess: 'live-opt-in',
    annotations: {
      title: 'Backend, Bridge & Cloudflare Health',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'slice_analytics',
    description:
      'Multi-dimensional cross-domain leg/slice profiling across gsLive (pro-rata ticket stake/P&L), gsBuilder/PPM (leg stake/P&L + model EV + uncorrelated parlay edge), and Fantasy402 (OPEN ticker liability only — settled W/L never fabricated). Slice by 19 dimensions (sport, subSport, period [FULL_GAME, 1H, 2H, Q1..Q4, OT, PERIOD_n], periodGroup, market, marketKind, marketId, betType, profile, agent, sport_period, subSport_period, market_period, marketKind_period, market_subSport, player, player_sport, player_period, subSport_market_period) with arbitrary filters and sort by netUsd, winRate, riskUsd, legs, latencyP90, latencyMedian, slippageBps, evBps, clvBps, or holdPct. Explicitly separates gsLive opening→accepted slippage bps, PPM model EV bps, pipeline price-snapshot CLV bps, and R2 customer-patterns measured CLV bps.',
    inputSchema: objSchema({
      dimension: {
        type: 'string',
        enum: [
          'sport',
          'subSport',
          'period',
          'periodGroup',
          'market',
          'marketKind',
          'marketId',
          'betType',
          'profile',
          'agent',
          'sport_period',
          'subSport_period',
          'market_period',
          'marketKind_period',
          'market_subSport',
          'player',
          'player_sport',
          'player_period',
          'subSport_market_period',
        ],
        default: 'sport_period',
        description: 'Slice grouping dimension (default sport_period).',
      },
      scopeDomain: {
        type: 'string',
        enum: ['all', 'gslive', 'gsbuilder', 'fantasy402'],
        default: 'all',
        description: 'Domain scope filter (default all).',
      },
      playerIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional list of exact player IDs to restrict slice aggregation to.',
      },
      playerId: {
        type: 'string',
        description: 'Optional single player ID (or canonical stem when includeSiblings=true).',
      },
      includeSiblings: {
        type: 'boolean',
        default: true,
        description:
          'When playerId is set, include canonical _0/_1/_2 sibling handles (default true).',
      },
      agent: { type: 'string', description: 'Agent substring filter.' },
      sport: { type: 'string', description: 'Sport filter (e.g. BASKETBALL, FOOTBALL, SOCCER).' },
      subSport: {
        type: 'string',
        description: 'League / sub-sport filter (e.g. NBA, NFL, NCAAB).',
      },
      period: {
        type: 'string',
        description: 'Canonical period filter (FULL_GAME, 1H, 2H, Q1, Q2, Q3, Q4, OT).',
      },
      market: {
        type: 'string',
        description:
          'Canonical market filter (SPREAD, TOTAL, MONEYLINE, PLAYER_PROP, TEAM_TOTAL, GAME_PROP).',
      },
      marketKind: { type: 'string', description: 'Exact marketKind filter.' },
      marketId: { type: 'string', description: 'Exact marketId filter.' },
      betType: {
        type: 'string',
        description: 'Exact betType filter (straight, parlay, teaser, etc.).',
      },
      profile: {
        type: 'string',
        description: 'Risk profile template substring filter (e.g. AGENT_UNITED, PLAYER_).',
      },
      minCount: {
        type: 'integer',
        minimum: 1,
        maximum: 10000,
        default: 5,
        description:
          'Minimum settled legs (or total legs when sorting by legs/latency) per slice (default 5).',
      },
      sortBy: {
        type: 'string',
        enum: [
          'netUsd',
          'winRate',
          'riskUsd',
          'legs',
          'latencyP90',
          'latencyMedian',
          'slippageBps',
          'evBps',
          'clvBps',
          'holdPct',
        ],
        default: 'netUsd',
        description: 'Sort metric (default netUsd).',
      },
      sortOrder: {
        type: 'string',
        enum: ['desc', 'asc'],
        default: 'desc',
      },
      limit: LIMIT_PROP(25, 5000),
      offset: {
        type: 'integer',
        minimum: 0,
        default: 0,
        description: 'Rows to skip for pagination (default 0).',
      },
      policyProfile: {
        type: 'string',
        enum: ['balanced', 'conservative', 'aggressive'],
        default: 'balanced',
        description:
          'Audit policy preset for default thresholds (balanced matches built-in behavior). Explicit tool arguments override policy defaults.',
      },
      policyOverrides: {
        type: 'object',
        description:
          'Optional custom overrides: tierHigh, tierMedium, tierWatch, wagerMinSeverity, wagerMinConfidence, sliceMinCount, winnerMinCount.',
      },
    }),
    annotations: {
      title: 'Multi-Dimensional Slice, Latency & Value Analytics',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'player_profile',
    description:
      'Canonical cross-domain & sibling-stem (_0, _1, ...) 360° player profiling in three modes: (1) single: pass playerId for a full 360 profile (per-domain W-L/Net/Open Risk, latency p50/p90/max and delay bypasses, slippage vs PPM EV vs measured CLV separation, Why-Flagged verdict and trader action); (2) batch: pass playerIds (up to 50 unique IDs) to fetch many full profiles in one call; (3) leaderboard: omit playerId/playerIds and pass mode (top|multi|clv|ev|latency|slippage), optional q search, limit (max 200) and offset for ranked canonical profiles. Set includeSiblings=false for exact-handle-only profiles.',
    inputSchema: objSchema({
      playerId: {
        type: 'string',
        minLength: 1,
        maxLength: 80,
        description:
          'Player ID or canonical handle stem for single-profile mode (e.g. "EMM102", "TOWN111"). Omit with playerIds for batch mode.',
      },
      playerIds: {
        type: 'array',
        maxItems: 50,
        items: { type: 'string', maxLength: 80 },
        description: 'Batch mode: list of 1-50 player IDs/stems to return full profiles for.',
      },
      mode: {
        type: 'string',
        enum: ['top', 'multi', 'clv', 'ev', 'latency', 'slippage'],
        default: 'top',
        description: 'Leaderboard ranking mode when neither playerId nor playerIds is given.',
      },
      q: {
        type: 'string',
        description:
          'Optional playerId / canonical stem / agent substring filter for leaderboard mode.',
      },
      limit: LIMIT_PROP(25, 200),
      offset: {
        type: 'integer',
        minimum: 0,
        default: 0,
        description: 'Leaderboard rows to skip for pagination (default 0).',
      },
      includeLookalikes: {
        anyOf: [
          { type: 'boolean' },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              limit: { type: 'integer', minimum: 1, maximum: 25, default: 5 },
              excludeSameGroup: { type: 'boolean', default: false },
              maxTopWinShare: { type: 'number', minimum: 0, maximum: 1 },
              excludeSingleWinDependent: { type: 'boolean', default: false },
              domain: { type: 'string', enum: ['gslive', 'gsbuilder'], default: 'gslive' },
            },
          },
        ],
        description:
          'Attach bounded sharp lookalikes (default limit 5, max 25) anchored on this player. Object form customizes limit/filters. Omit or false to leave response unchanged.',
      },
      sortBy: {
        type: 'string',
        enum: ['netUsd', 'exTopWin', 'nextPosProb', 'exactP'],
        default: 'netUsd',
        description:
          'Leaderboard ranking metric (exTopWin = retained profit ex-largest win, nextPosProb = model next+ probability, exactP = lowest exact binomial p first).',
      },
      includeSiblings: {
        type: 'boolean',
        default: true,
        description:
          'Merge canonical _0/_1/_2 sibling handles into unified profile (default true). Set false for exact accounts.',
      },
    }),
    annotations: {
      title: 'Canonical Cross-Domain & Sibling Player Profile (Single / Batch / Leaderboard)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'audit_policy',
    description:
      'Inspect and simulate audit policy presets and custom tier/signal/sample thresholds before applying them. Returns the resolved AuditPolicy (tierCutoffs high/medium/watch, default wager minSeverity & minConfidence, slice minCount, winner minCount), all 3 presets (balanced = baseline behavior, conservative = higher precision, aggressive = early-warning sweep), precedence rules, and a simulation over loaded customer audit rows showing how many customers change triage tier and the sample transitions. Use policyProfile/policyOverrides parameters on customer_base, wager_issues, slice_analytics, and winners to query under that policy.',
    inputSchema: objSchema({
      profile: {
        type: 'string',
        enum: ['balanced', 'conservative', 'aggressive'],
        default: 'balanced',
        description: 'Policy preset to resolve and simulate (default balanced).',
      },
      overrides: {
        type: 'object',
        description:
          'Custom overrides to apply on top of the preset (tierHigh, tierMedium, tierWatch, wagerMinSeverity, wagerMinConfidence, sliceMinCount, winnerMinCount). Cutoffs must satisfy high > medium > watch.',
      },
      simulate: {
        type: 'boolean',
        default: true,
        description:
          'Include customer tier-change simulation over the loaded snapshot (default true).',
      },
    }),
    annotations: {
      title: 'Audit Policy Inspector & Tier Simulation',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'lookalikes',
    description:
      'Domain-separated sharp lookalike cross-reference engine (required domain: gslive or gsbuilder — cohorts never mix). Uses Set-deduplicated pattern flags, integer-basis pattern variant classification (durable_grinder, single_win_spike, ring_collar_evasion, recon_dirty_candidate, etc.), integer-bps Jaccard similarity against anchor flags, ring/group exclusion (excludeSameGroup with ringAware groupIds), single-win exclusion and retained ex-top ROI gating. Supports sortBy lookalikeScore, exTopWin, nextPosProb, or exactP, and optional playerId to include a full LookalikeExplanation with 7-factor attribution vector and sample-guarded CI status.',
    inputSchema: objSchema(
      {
        domain: {
          type: 'string',
          enum: ['gslive', 'gsbuilder'],
          description: 'Required cohort domain — gsLive and gsBuilder pools are never mixed.',
        },
        anchorPlayerId: {
          type: 'string',
          description:
            'Anchor player ID for Jaccard similarity and excludeSameGroup group context.',
        },
        playerId: {
          type: 'string',
          description:
            'Focus account: also returns full LookalikeExplanation with attributions and CI guard (implies anchor when anchorPlayerId omitted).',
        },
        unflaggedOnly: {
          type: 'boolean',
          description: 'Only unflagged candidates (default true on gslive, false on gsbuilder).',
        },
        minTickets: { type: 'number', minimum: 0, description: 'Minimum tickets/legs.' },
        minProfit: { type: 'number', description: 'Minimum profit.' },
        maxTopWinShare: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: 'Maximum top-win share ratio [0,1].',
        },
        minExTopWinRoi: {
          type: 'number',
          description: 'Minimum retained ROI excluding largest win (ratio, e.g. 0.05 = 5%).',
        },
        minZOrCusum: {
          type: 'number',
          description: 'Minimum winZ/profitZ or CUSUM gate override.',
        },
        excludeSingleWinDependent: {
          type: 'boolean',
          default: false,
          description: 'Exclude single_win_dependent candidates.',
        },
        ringAware: { type: 'boolean', default: false, description: 'Compute ring group context.' },
        excludeSameGroup: {
          type: 'boolean',
          default: false,
          description: 'Exclude candidates sharing userGroupIds with anchor.',
        },
        anchorUserGroupId: {
          type: 'string',
          description: 'Explicit userGroup ID to exclude even without an anchor player.',
        },
        sortBy: {
          type: 'string',
          enum: ['lookalikeScore', 'exTopWin', 'nextPosProb', 'exactP'],
          default: 'lookalikeScore',
        },
        limit: LIMIT_PROP(25, 500),
      },
      ['domain'],
    ),
    annotations: {
      title: 'Domain-Separated Sharp Lookalikes & Pattern Variants',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'telegram_command',
    description:
      'Execute a READ-ONLY @securereview_bot slash command through the real bot message router and return its Telegram HTML text, plain text, inline buttons and document metadata. Supports /customers, /winners, /profile, /slices, /compare, /export, /anomalies, /issues, /clusters, /cobet, /chains, /ip, /plays, /ppm, /gslive, /gsbuilder, /fantasy402, /betlogs, /micro, /actions, /crossdomain, /agent, /player, /ask and more. State-changing commands (/runaudit, /watch, /subscribe, /connect, /mcp, etc.) are rejected; read-only /export returns report document metadata.',
    inputSchema: objSchema(
      {
        command: {
          type: 'string',
          minLength: 1,
          maxLength: 500,
          description:
            'Bot command string, e.g. "/winners channel" or "anomalies pastpost" or "/ask past posting".',
        },
      },
      ['command'],
    ),
    annotations: {
      title: 'Run Read-Only Telegram Bot Command',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'manager_tools_session',
    description:
      'Inspect LinePros Manager Tools session auth readiness for LinePros Live (plive.sportswidgets.pro, alias gslive) and LinePros Props & SGP (ppm.sportswidgets.pro, alias gsbuilder), check/refresh live sessions via upstream { checkSession: true }, probe partnerConfig/, pull live read-only metadata (partnerConfig, group setting schemas, periods), evaluate stored session permissions, inspect local market registry & profile templates, or generate a dry-run Apply Settings plan from trader_action_queue + lookalikes. Never echoes x-gsid when a GSID cookie is present.',
    inputSchema: objSchema(
      {
        action: {
          type: 'string',
          enum: [
            'status',
            'diagnose',
            'check',
            'probe',
            'prune',
            'live_meta',
            'permissions',
            'registry',
            'profiles',
            'apply_plan',
          ],
          default: 'status',
          description:
            'status (auth readiness incl. stored session/permissions summary), diagnose (offline status + secret-free env metadata), check (POST signin { checkSession: true } and persist session contract fields), probe (verify /manager-tools/partnerConfig/), prune (check stored sessions and remove expired ones; supports dryRun), live_meta (read-only partnerConfig/settings/periods snapshot), permissions (evaluate nested permissions or list allowed keys), registry (market registry), profiles (AGENT_*/PLAYER_* templates), or apply_plan (dry-run remediation plan).',
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description:
            'For action=prune: report expired sessions without deleting them from data/mt-sessions.json.',
        },
        domain: {
          type: 'string',
          enum: ['all', 'gslive', 'gsbuilder', 'plive', 'ppm', 'live', 'prematch'],
          default: 'all',
          description:
            'Manager Tools domain scope. gslive/plive/live = LinePros Live; gsbuilder/ppm/prematch = LinePros Props & SGP.',
        },
        permissionKey: {
          type: 'string',
          maxLength: 200,
          description:
            'Optional permission path for action=permissions, e.g. "users/find-user" (split on "/" and traversed as a nested object).',
        },
        permissionKeys: {
          type: 'array',
          maxItems: 50,
          items: { type: 'string', maxLength: 200 },
          description:
            'Optional batch permission paths for action=permissions; returns per-key evaluations plus featureAccess capability presets.',
        },
        limit: LIMIT_PROP(25, 200),
      },
      [],
    ),
    networkAccess: 'live-opt-in',
    annotations: {
      title: 'LinePros Manager Tools Session, Permissions, Live Metadata & Dry-Run Apply Plan',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'manager_tools_contract',
    description:
      'Read-only verified contract for LinePros Manager Tools (LinePros Live plive.sportswidgets.pro / LinePros Props & SGP ppm.sportswidgets.pro): channel/domain mapping (canonical labels + legacy internal ids), signin/session response schema (ganchrowSessionId, nested kebab-case permissions, partner, FLAVOR, lineSetObfuscated, marketsFilterBySport, tickerUrl, agentName), header seams (frontend bundle has no x-gsid; host requestor sends x-gs-session; MCP rotates x-gs-session/x-pfeed and must never echo x-gsid with a GSID cookie), nested permission path evaluation + 32 admin feature gates, 39-route permission matrix, 21-component inventory, wager/bet ID lookup rules (/^\\d{4,15}$/, > 2147483647 => betGroupId only) with batch digit-length distribution, player/risk signal semantics (fVal/fVal_new, ev/evRisk, marketStyleId, behavior, isSuspectedBot, ipAddress, delay, ticker/real-time, branding, platform-rollup), customer management & SLE semantics (usersList profile fields groupName/kind, profile kinds agent|custom|line-type|player, manual groupId playerRatings, groupSle flags enableParlays/blockBetBuilder/sgpLiveBetMaxParlay/maxSpreadTotalParlayRatio/blockEventBeforeStartTime/allowHalftimeOnly, eventCoefficients room + rfc6902 patches, plus the lp_data_service topic with the Socket.IO event list, 18 room templates, LpTopicEnvelope/RFC6902 cache policy and gsLiveCfg key map), API versioning layers, and latest static bundle provenance. Optionally evaluates permissionKey/permissionKeys against cached session permissions or classifies wagerId/wagerIds.',
    inputSchema: objSchema(
      {
        topic: {
          type: 'string',
          enum: [
            'all',
            'channels',
            'session',
            'headers',
            'permissions',
            'routes',
            'components',
            'id_lookup',
            'player_signals',
            'customer_management',
            'lp_data_service',
            'versioning',
            'inventory',
            'provenance',
          ],
          default: 'all',
          description: 'Contract section to return (default all).',
        },
        domain: {
          type: 'string',
          enum: ['all', 'gslive', 'gsbuilder', 'plive', 'ppm', 'live', 'prematch'],
          default: 'all',
          description:
            'Channel scope: gslive/plive/live = LinePros Live; gsbuilder/ppm/prematch = LinePros Props & SGP.',
        },
        permissionKey: {
          type: 'string',
          maxLength: 200,
          description:
            'Optional permission path to evaluate against stored session permissions, e.g. "users/find-user".',
        },
        permissionKeys: {
          type: 'array',
          maxItems: 50,
          items: { type: 'string', maxLength: 200 },
          description:
            'Optional batch of permission paths to evaluate against stored session permissions.',
        },
        wagerId: {
          type: 'string',
          maxLength: 60,
          description: 'Optional wager/bet ID to classify under Find Player (beta) lookup rules.',
        },
        wagerIds: {
          type: 'array',
          maxItems: 100,
          items: { type: 'string', maxLength: 60 },
          description:
            'Optional batch of wager/bet IDs to classify with digit-length and INT32-threshold distribution.',
        },
      },
      [],
    ),
    annotations: {
      title: 'LinePros Manager Tools Contract, Session Schema & ID Lookup Rules',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'codebase_insights',
    description:
      'Read-only codebase hygiene, branding drift, function collision, slow-pattern, and Bun dependency diagnostics. Combines docs/architecture/module-map.json (exact-name definition collisions, near-name confusable pairs, helper duplications, brand-tag collisions) with a live source scan over src/bot and src/audit plus a static Bun.JSONC bun.lock, bunfig.toml, Bun workspaces, and catalog/catalogs audit. Separates intentional sequential loops (Telegram sendMessage ordering, poller update offsets, lock backoff) from parallelizable I/O candidates and includes SHA-256 module-map provenance.',
    inputSchema: objSchema({
      section: {
        type: 'string',
        enum: ['all', 'branding', 'collisions', 'slow', 'deps'],
        default: 'all',
        description: 'Diagnostic section to focus on (default all).',
      },
      maxFindings: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        default: 20,
        description: 'Maximum findings listed per category (default 20, range 1-100).',
      },
    }),
    annotations: {
      title: 'Codebase Branding, Function Conflict & Slow-Pattern Insights',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'data_inventory',
    description:
      'Read-only data management & report inventory across intake directories (data/gslive, data/ppm, data/fantasy402, data/brand), latest report artifacts (reports/audit/latest), snapshot freshness/skew, optional Buckeye platform rollup (settledDataScope, per-domain legs, legsPerWager, deduplicated flagged overlap), 8-check dataCompleteness audit (traderActionsCoverage, CLV/reconciliation/bridge/pattern gaps), and safe Manager Tools session readiness metadata (never exposes cookies, tokens, session IDs, or passwords).',
    inputSchema: objSchema(
      {
        includeRollup: {
          type: 'boolean',
          default: true,
          description:
            'Include Buckeye platform rollup derived from run_summary.json (default true).',
        },
        includeSessions: {
          type: 'boolean',
          default: true,
          description: 'Include safe Manager Tools session readiness summaries (default true).',
        },
        staleAfterHours: {
          type: 'number',
          minimum: 0.1,
          maximum: 720,
          default: 24,
          description:
            'Mark directories stale when newest file exceeds this age in hours (default 24).',
        },
        maxDepth: {
          type: 'integer',
          minimum: 1,
          maximum: 8,
          default: 4,
          description: 'Maximum recursive scan depth inside each directory (default 4, range 1-8).',
        },
      },
      [],
    ),
    annotations: {
      title: 'Data Intake & Report Snapshot Inventory',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

export function getAuditToolDefinition(name: string): AuditToolDefinition | undefined {
  return AUDIT_TOOL_DEFINITIONS.find((tool) => tool.name === name);
}

/** Network capability for a catalog tool (`local` unless explicitly marked). */
export function getAuditToolNetworkAccess(name: string): 'local' | 'live-opt-in' {
  return getAuditToolDefinition(name)?.networkAccess ?? 'local';
}
