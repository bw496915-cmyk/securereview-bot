---
name: Wager Integrity, Past-Posting & Feed Audit
description: Investigate wager-level issues across sportsbooks — past posting/courtsiding, sharp wager copying/co-bet syndicates, shared-IP matching (dedicated vs relay), slow feeds/acceptance latency and backend settlement, grading or bridge system errors.
---

# Wager Integrity, Past-Posting & Feed Audit

Use this skill to find and explain:

- **Past posting / courtsiding / late bets**: bets placed near scoring events, accepted faster than configured delay, post-result timestamps.
- **Sharp wager copying**: co-bet follower links, copycats firing after sharps, syndicate firing chains, clone/replay bets on Fantasy402.
- **IP matching**: accounts sharing dedicated IPs vs relay/NAT/CGNAT IPs, shared-IP co-bet plays, shadow peers sharing IPs with flagged players.
- **Slow feeds & acceptance latency**: acceptance latency spikes vs configured hold delay, supplemental confirmation mismatches, non-Omega feed legs, slow profiles/writers, grading lag.
- **Backend system errors**: settlement contradictions, regrades/clawbacks, payout/price math errors, timestamp inversions, settlement oracle mismatches, F402 bridge/reconciliation/R2 failures.

## Primary tool: `wager_issues`

Categories (`category`):

- `past_posting` — `LOW_TIME_UNTIL_SCORE` (timeUntilScore <= 15s), `ACCEPT_DELAY_BYPASS` and `ACCEPT_DELAY_BYPASS_EVIDENCE` from evidence rows, and `BET_LOGGED_AFTER_RESULT` (post-result timestamp check — verify clock skew vs ingestion lag via its caveat).
- `sharp_copy` — `PPM_COBET_FOLLOWER_LINK`, `PPM_FIRING_CHAIN` (`PPM-CHAIN-*`), `GS_LINKAGE_RING`, F402 `clone_bet` and `batch_replay`.
- `ip_match` — `IP_DEDICATED_MATCH`, `IP_RELAY_MATCH`, `IP_CO_BET_EVIDENCE_PLAY` (shared IP on matching plays).
- `slow_feed` — `ACCEPT_LATENCY_SPIKE` (accept latency > delay + 20s), `SUPPLEMENTAL_CONFIRMATION_MISMATCH`, `FEED_PROFILE_LATENCY_PROFILE` (betlog overruns, supplemental rejections, non-Omega legs, median accept >> delay). Response also includes `slowFeedContext` with feed-source latency stats (`medianAcceptSec`, `p90AcceptSec`), top profile outliers and `gradeLagP50ByState`.
- `system_error` — settlement contradictions/mismatches, regrades, manual grading/log interventions, timestamp anomalies, PPM reversed-credit & payout errors, `SETTLEMENT_ORACLE_MISMATCH`, F402 bridge/gate/R2 failures, and critical/high Cloudflare infra findings.
- `other_flags` — velocity bursts, opposite-side hedges, PPM high-EV/rejection signals, extreme odds movement, missing event metadata.
- `all` — all categories combined.

Filters: `playerId`, `ip` (exact or prefix), `eventId`, `agent`, `domain` (`gslive`, `gsbuilder`, `fantasy402`, `cross-domain`, `all`), `minSeverity` (`low` default; `all` includes info), `minConfidence` (0-100, applies to link findings with `confidenceScore`), `code`, `query`, `limit`.

Always use the response's `totalMatched`, `byCategory`, `byCode`, `topPlayers`, `topIps` for aggregate claims — never extrapolate from the truncated `findings` page alone. Quote `signalInfo` caveats alongside findings.

## Companion tools

- `ip_lookup` with `{"ip": "<IPv4>"}` or `{"playerId": "<ID>"}`:
  - Dedicated IP cross-reference across PPM links, gsLive edges, `coBetSharedIpPlays` (with leader/follower timestamps and `deltaSec`), clusters, and player `accountLinkage` (`dedicatedIpPeers`, `sharedIpFlaggedPeers`, etc.).
  - Call with no `ip`/`playerId` to list top dedicated IP pairs.
- `telegram_command` for native bot views:
  - `/anomalies [pastpost|copy|ip|slowfeed|errors|all] [filter]`
  - `/issues LOW_TIME_UNTIL_SCORE`, `/issues ACCEPT_LATENCY_SPIKE`, `/issues <code>`
  - `/ip <IP>` or `/ip <PLAYER_ID>`, `/cobet after`, `/cobet before`, `/plays <PLAYER>`, `/chains`, `/clusters`, `/tickets <PLAYER>`, `/forensics <PLAYER>`, `/recon`, `/settlement`
- `connection_health` for backend/infra correlation (see below).

## Investigation playbooks

### A. Past-posting investigation

1. `wager_issues` `category: "past_posting"` (optionally `playerId` or `agent`).
2. For each candidate, verify:
   - `timeUntilScoreSec` vs configured `delay` and feed source (courtsiding signal vs feed clock skew).
   - `acceptLatencySec` vs `delay` (`ACCEPT_DELAY_BYPASS`) — check whether siblings on the same profile also bypass delay (backend config issue) or only the specific customer (targeted exploit).
3. Cross-check player profile: `/player <ID>` and `/tickets <ID>` via `telegram_command`.

### B. Sharp copying / co-bet syndicate investigation

1. `wager_issues` `category: "sharp_copy"`, `minConfidence: 60` for higher-confidence pairs; include `ip_match` overlap via `ip_lookup` on shared `dedicatedSharedIps`.
2. Determine **leader vs follower**:
   - `timingRole` `peer_after_follower` = peer bets after sharp (potential mirror); `peer_before_leader` = peer often leads.
   - Check `medianDeltaSec`, `peerBeforeCount`/`peerAfterCount`, `worseForFollowerCount` and `oddsMove` in `/plays <ID>` — a follower getting worse odds is consistent with copying.
3. For chains (`PPM_FIRING_CHAIN`), prioritize **chain leaders** (early names in `firingSummary`/`membersOrdered`) before cutting mirrors.

### C. IP matching investigation

1. `ip_lookup` `{"ip": "..."}` to get exact accounts, agents, co-bet timing and `ipClassification` (`dedicated` vs `relay_or_nat`).
2. **Never equate relay/NAT IP overlap with account collusion.** `IP_RELAY_MATCH` and high `ipCount` need co-bet timing (`syncCoBets`, small `deltaSec`), same `agent`/userGroup or handle stem to be actionable.
3. Dedicated IP overlap (`dedicated_ip_match`, `GS_DEDICATED` edges) is much stronger — cross-check whether the shared IP appears alongside matching plays on `coBetSharedIpPlays`.

### D. Slow feeds & backend errors triage

1. `wager_issues` `category: "slow_feed"` for latency spikes, supplemental mismatches and profile latency outliers; inspect `slowFeedContext.feedSourcesFromEvidence` and `gradeLagP50ByState`.
2. Distinguish **systemic backend/feed incidents** from **individual player exploits**:
   - Many unrelated accounts on different agents spiking at similar times or on non-`omega` `feedSource` -> feed/provider/engine stall (infra ticket, not customer ban).
   - Single account/profile consistently getting `ACCEPT_DELAY_BYPASS` or favorable A2 (`acceptMode === '2'`, accepted any odds movement) while feeds are normal -> player/profile config or latency-arbitrage exploit.
   - `SUPPLEMENTAL_CONFIRMATION_MISMATCH` -> backend confirmation state bug; escalate to engineering with ticket/bet IDs.
3. `wager_issues` `category: "system_error"` and `connection_health` (`live: true` if infra suspected) for settlement oracle mismatches, payout math errors, `recon` basis discrepancies and F402 bridge/R2 gate failures.

See `references/signal-catalog.md` for exact thresholds and code meanings.
