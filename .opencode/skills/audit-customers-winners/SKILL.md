---
name: Customer Base & Winners Audit
description: Audit the sportsbook customer base (cross-domain customer triage, sharp/CLV profiles, rings, ALERT/BLOCKED routing blind spots) and analyze winners, win rates, hold and player P&L by domain, channel, bet type, market and sub-sport.
---

# Customer Base & Winners Audit

Use this skill for questions about:

- Auditing our customer base: who is flagged across books, sharp customers, closing-line sharps, syndicate/ring customers, unthrottled sharps, clone/replay accounts, book ALERT/BLOCKED blind spots, agent concentration.
- Winners: which customers, channels, bet types, sub-sports or markets are winning, losing, beating closing line, or generating negative house hold / open liability risk.

## Tools to use

Read-only audit tools (MCP `audit-bot`, CLI `bun audit-tools-cli.ts call <tool> '<json>'`, or HTTP `POST /api/tools/call`):

1. `overview` — check `loadedAt`, `reportGeneratedAt`, `customerPatternsStale` and domain rollups first. Never quote stale customer-patterns as current without noting its age.
2. `customer_base` — customer-level triage from `customer_audit.csv` + `customer_audit_summary.json`:
   - `tier`: `high` | `medium` | `watch` | `none` | `flagged` (high+medium+watch).
   - `rule`: one of `CUSTOMER_RULE_INFO` codes (see `references/customer-rules-and-winners.md`).
   - `agent`, `query` (matches customerId/baseStem/styles/rules/reasons), `minScore`, `minDomains`, `limit`.
   - Response includes `totalMatched` (pre-limit count), `matchedTierCounts`, `topRulesInMatched`, `topAgentsInMatched`, `ruleInfo` and curated `customers` rows.
3. `winners` — winner/hold slices from `winner_breakdowns.csv` + `winner_breakdowns_summary.json`:
   - `dimension`: `domain`, `channel`, `betType`, `subSport`, `marketId`, `subSport_betType`, `channel_betType`, `channel_subSport`, `subSport_marketId`.
   - `domain`, `channel`, `betType`, `subSport`, `marketId`, `sortBy` (`playerNetUsd`, `winRate`, `bookHoldPct`, `count`, `riskUsd`, `openRiskUsd`), `sortOrder` (`desc` default = largest customer wins first), `minCount`, `limit`.
   - Always return `metricScope` and `unitBasis` with each row — never compare `open_liability` rows against `settled` rows as if they were the same metric, or compare `leg` counts to `ticket` counts.
4. Cross-checks and drill-downs:
   - `telegram_command` with `/customers high`, `/customers alerts`, `/winners channel`, `/winners sub`, `/player <ID>`, `/forensics <ID>`, `/actions high`, `/agent <NAME>`, `/clv`.
   - `wager_issues` with `playerId` to check whether a winning customer also has delay-bypass, copy, IP or regrade signals.

## Recommended workflow

1. **Orient**: call `overview`. Note customer-patterns age/staleness and F402 ticker `asOf` timestamps.
2. **Triage customer base**:
   - High-priority cross-book risk: `customer_base` with `tier: "high"`, `minDomains: 2`.
   - Specific rule slices: `rule: "book_alert_clean_elsewhere"` (book-alert blind spot), `closing_line_sharp`, `ring_cluster_member`, `cross_domain_unthrottled`, `f402_clone_or_replay`, `settlement_or_profile_anomaly`.
   - Agent audit: `agent: "<AGENT>"` and inspect `topAgentsInMatched`.
3. **Winner & hold audit**:
   - Biggest winning channels: `winners` with `dimension: "channel"`, `sortBy: "playerNetUsd"`, `sortOrder: "desc"`; then repeat `sortOrder: "asc"` to find house-profitable channels and compare hold %.
   - Drill down into `subSport` or `marketId` slices and `subSport_betType` where small samples are filtered with `minCount` (e.g. `>= 20`).
4. **Explain & verify**: distinguish _statistical/CLV sharp evidence_ from _integrity violations_ (past posting, IP/copy, backend errors). A profitable CLV sharp is a pricing/limits problem (`/actions` collar & delay queue), not automatically fraud.

See `references/customer-rules-and-winners.md` for rule definitions, field meanings and interpretation pitfalls.
