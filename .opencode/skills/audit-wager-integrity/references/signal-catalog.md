# Signal & threshold reference

Authoritative runtime catalog: `WAGER_SIGNAL_CATALOG` in `src/audit/audit-tool-definitions.ts` (returned in `wager_issues` responses as `signalInfo`).

## Where each signal is computed

### Deterministic & extended gsLive audits (`src/audit/checks.ts`, `src/audit/extra-checks.ts`)

Written to `data_quality_issues.csv` (`store.issues`):

- `LOW_TIME_UNTIL_SCORE` (high): `leg.timeUntilScore` between 0 and 15 seconds inclusive. Message notes "potential past-posting / courtsiding signal".
- `ACCEPT_DELAY_BYPASS` (high): `leg.delay >= 3` and `acceptLatencySeconds - delay < -2` and `acceptLatencySeconds >= -1`.
- `ACCEPT_LATENCY_SPIKE` (medium): `acceptLatencySeconds - delay > 20` — message: "engine stall or delayed confirmation".
- `SUPPLEMENTAL_CONFIRMATION_MISMATCH` (high):
  - `supplementalConfirmationState === 'REJECTED'` and leg not cleanly voided with zero result; or
  - `supplementalConfirmationState === 'PENDING'` while ticket `state === '2'` (settled complete).
- `BET_LOGGED_AFTER_RESULT`, `SETTLED_BEFORE_EVENT_START` (`calcTime < eventStartTime` on binary leg): timestamp anomalies — often clock skew or event-start metadata edits, not necessarily customer past-posting.
- `WIN_TO_LOSS_REGRADE`, `PARTIAL_WIN_TO_LOSS_REGRADE`: post-grade outcome flips / clawbacks.
- `MANUALLY_GRADED_SETTLEMENT`, `MANUAL_LOG_INTERVENTION`, `ADMIN_MANUAL_INTERVENTION`, `CONFIRMATION_FAILED_VOID`.
- `SETTLEMENT_CONTRADICTION`, `STRAIGHT_RESULT_MISMATCH`, `ODDS_PRODUCT_MISMATCH`, `RESULT_OUT_OF_RANGE`, `INVALID_PRICE_OR_PAYOUT`, `DUPLICATE_TICKET_NUMBER`, `DUPLICATE_LEG_IN_TICKET`, `INCONSISTENT_TICKET_FIELDS`, `CASHOUT_RESULT_OUT_OF_RANGE`, `PENDING_WITH_SETTLEMENT_DATA`, `MISSING_SETTLEMENT_TIMESTAMP`.

### Evidence sample (`player_anomaly_evidence.csv`, `store.gsEvidence`)

- Sample of top evidence rows per flagged player (not all 45k tickets — do not quote sample medians as whole-book latency).
- `acceptMode` = `accept` field on leg: `'1'` normal, `'2'` = **accept any odds movement (`A2`)** (can accept worse line movement without re-confirmation).
- `feedSource`: `'omega'` is primary feed; non-`omega` values are flagged in HTML as non-omega pricing feed (`nonOmegaFeedLegs` in betlog meta).
- `supplementalState`: e.g. `ACCEPTED` or empty/PENDING/REJECTED.

### Player betlog metadata (`player_betlog_meta.csv`, `src/audit/betlog-meta.ts`)

- `acceptOverrunLegs`: legs where `acceptLatencySeconds > delay + 5` (threshold +5s here vs +20s for `ACCEPT_LATENCY_SPIKE`).
- `throttleStatus`: `unthrottled_sharp`, `elevated_delay`, `standard_5s`, etc.
- `betlog_meta_summary.json` (`store.betlogSummary`) headline totals: `supplementalConfirmLegs`, `supplementalRejectedLegs`, `nonOmegaFeedLegs`, `elevatedBotDelayPlayers`, `heavyBotDelayPlayers`, `unthrottledSharpWinners`.

### gsBuilder / PPM issues (`ppm_issues.csv`, `store.ppmIssues`)

- System/backend: `PPM_REVERSED_CREDIT_REGRADE` (bad-credit clawback), `PPM_PAYOUT_EXCEEDS_TO_WIN`.
- Other/sharp-context: `PPM_HIGH_POSITIVE_EV_LEG`, `PPM_CANCELED_POSITIVE_EV`, `PPM_REJECTED_HIGH_EV_OR_STAKE`, `PPM_REJECTED_PLAYER_BURST`, `PPM_CORRELATED_ODDS_DIVERGENCE`.

### Sharp copy / linkage sources

- `ppm_cobet_linkage.csv` (`store.ppmCoBetLinks`): `sharpPlayerId`, `peerPlayerId`, `matchingPlays`, `syncWithin60s`, `syncWithin300s`, `peerBeforeCount`, `peerAfterCount`, `medianDeltaSec`, `timingRole`, `mechanism` (e.g. `same_price_collar_split`, `delayed_copycat` etc.), `signals`, `confidenceScore` (0-100), `ipCrossRefStatus` (`dedicated_ip_match`, `relay_ip_match`, etc.), `dedicatedSharedIps`, `relaySharedIps`.
- `ppm_cobet_evidence.csv` (`store.ppmCoBetEvidence`): play-by-play pairs with `leaderBetTimeIso`, `followerBetTimeIso`, `deltaSec`, `leaderOdds`, `followerOdds`, `oddsMove`, `priceImpact`, `sharedIp`.
- `ppm_cobet_chains.csv` (`store.ppmCoBetChains`): `chainId` (`PPM-CHAIN-*`), `firingSummary` (`A → B → C`), `membersOrdered`, `dedicatedIps`, `relayIps`.
- `linkage_edges.csv` & `linkage_clusters.csv` & `linkage_shadow_peers.csv`: gsLive account linkage (`classifySharedIp`, `isKnownRelayOrCgnatIp` in `src/audit/linkage.ts`).

### Fantasy402 flags (`fantasy402_flags.csv`, `store.fantasy402Flags`)

- `clone_bet`, `batch_replay` -> `sharp_copy` category.
- `opposite_sides_same_customer`, `opposite_sides_across_customers`, `velocity_customer`, `velocity_market` -> `other_flags` category (`velocity_market` is context-only, see `isCustomerTargetedF402Rule` in `src/audit/fantasy402.ts`).

### Backend bridge / oracle / infra

- `fantasy402_summary.json`: `bridgeJobsOk`/`bridgeJobsTotal`, `gatesPass`/`gatesFail`/`gatesSkipped`, `r2Fresh`/`r2Total`, `asOf`, `source`.
- `settlement_oracle_summary.json`: `coverageRate`, `mismatches`, `skippedByReason` (`manually_graded`, `settled_directly`, `missing_result`, `non_main_period`). Non-zero skipped due to `manually_graded` is a review list, not an oracle mismatch.
- `reconciliation_diagnostics.csv`: `profitDiff`, `legDiff`, `bestMatchingBasis`, `causeHint` (e.g. `report_has_extra_legs_or_raw_missing`, `report_has_fewer_legs`) — often due to mixing `eventStart` vs `calcTime` vs `logTime` bases. Always check `reconciliation-basis` before declaring a backend loss bug.
