# Manager Tools RBAC Matrix

Reference for operators and collectors working against `plive.sportswidgets.pro` (LinePros Live / `gslive`) and `ppm.sportswidgets.pro` (LinePros Props & SGP / `gsbuilder`). Mirrors `MANAGER_TOOLS_RBAC_ENDPOINTS` in `src/audit/data-completeness.ts` and `UPSTREAM_CONTRACT_REGISTRY` in `src/audit/upstream-contracts.ts`.

## Cached session posture (verified 2026-12-24)

- **`gslive` (`plive.sportswidgets.pro`)**: agent-scoped session (`11/41` known permission keys granted; `line_history: false`, `view_old_lines: false`, `partner_rating_tranches: false`, `fixed_odds_parlays: false`, `free_bets: false`, `live_events: false`, `finished_events: false`, `weekly_players_report: false`, `wager_ticker: false`, `partner_preferences: false`, `partner_preference_config: false`, `line_sets: false`).
- **`gsbuilder` (`ppm.sportswidgets.pro`)**: credentials configured; no cached session permissions captured yet.
- **Canonical 403 error envelope**: `{ "e": 1, "r": [], "d": "<message>" }` detected by `detectManagerToolsErrorEnvelope()`.

## Endpoint matrix

### Agent-OK (live 200 / bundle-confirmed)

| ID              | Endpoint                                      | Collector key   | Wired consumer                                                   | Notes                                                                 |
| --------------- | --------------------------------------------- | --------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| `partnerConfig` | `/manager-tools/partnerConfig/`               | `partnerConfig` | `load.ts -> agentSupplement.partnerConfig`                       | Live 200 `array[1]` (`{ id, name, allow }`).                          |
| `groupSettings` | `/manager-tools/groups/settings/`             | `groupSettings` | `load.ts -> agentSupplement.groupSettings / groupSettingSchemas` | Live 200 `array[51]` setting schemas; group rows parsed separately.   |
| `reportPeriods` | `/manager-tools/reports/periods/index.php`    | `reportPeriods` | `load.ts -> agentSupplement.reportPeriods`                       | Live 200 `array[20]` of period labels.                                |
| `vigs`          | `/manager-tools/vigs/`                        | `vigsReport`    | `load.ts -> agentSupplement.vigs`                                | Preserves `"*"` / `"BLOCKED"` sentinel and `bJt` vig-to-price metric. |
| `getBetsByIds`  | `/manager-tools/ajax.php?action=getBetsByIds` | `bets`          | `load.ts -> rawBets`                                             | Batch 500, concurrency 4.                                             |
| `usersReport`   | `/manager-tools/reports/users/`               | `users`         | `load.ts -> usersReport / reconcile.ts`                          | Core player P&L reconciliation rollup.                                |
| `summaryReport` | `/manager-tools/reports/summary/`             | `summary`       | `load.ts -> summaryReport`                                       | Core segment reconciliation rollup.                                   |
| `eventsReport`  | `/manager-tools/reports/events/`              | `events`        | `load.ts -> eventMap`                                            | Core event/sport/league metadata.                                     |
| `openBets`      | `/manager-tools/reports/openBets/`            | `openBets`      | `mt-reports.ts -> betlog-meta.ts / customer-audit.ts`            | Unsettled open exposure; never mixed into calibration triplet.        |
| `bettorReport`  | `/manager-tools/reports/bettor/`              | `bettorReport`  | `mt-reports.ts -> bettor_pnl_crosscheck.csv`                     | Unscored house-profit integrity cross-check.                          |
| `usersEv`       | `/manager-tools/reports/usersEv/`             | `usersEv`       | `mt-reports.ts -> ev_report_reconciliation.csv`                  | Per-player platform EV vs local gsLive + gsBuilder EV.                |
| `eventsEv`      | `/manager-tools/reports/eventsEv/`            | `eventsEv`      | `mt-reports.ts -> evReconciliation.events`                       | Event-level platform EV rollup.                                       |
| `summaryEv`     | `/manager-tools/reports/summaryEv/`           | `summaryEv`     | `mt-reports.ts -> evReconciliation.summary`                      | Summary-level platform EV rollup.                                     |
| `betLogs`       | `/manager-tools/events/lastBets/betLog`       | `betLogs`       | `load.ts -> betlog-meta.ts deepEvents`                           | Per-ticket audit log entries (bundle-delivered).                      |
| `eventLogs`     | `/manager-tools/events/lastBets/eventLog`     | `eventLogs`     | `load.ts -> betlog-meta.ts / priceSnapshots fallback`            | Per-ticket live event feed ticks (bundle-delivered).                  |

### Agent-403 (do not chase on agent credentials)

| ID                      | Endpoint                                      | Collector key           | Wired consumer              | Local fallback / notes                                                              |
| ----------------------- | --------------------------------------------- | ----------------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| `warehouseLines`        | `/manager-tools/eventsWarehouse/getLines.php` | `warehouseLines`        | Deferred (staff-gated CLV)  | Requires staff `line_history` session or future `LpDataService` WebSocket consumer. |
| `botDelay`              | `/manager-tools/groups/botDelay/index.php`    | `botDelay`              | Deferred (normalizer ready) | Use per-leg `delay` telemetry in `betlog-meta.ts`.                                  |
| `playerRatings`         | `/manager-tools/playerRatings/`               | `playerRatings`         | Deferred (normalizer ready) | Use `scoring.ts` / `customer-audit.ts` statistical screens.                         |
| `partnerRatingTranches` | `/manager-tools/partnerRatingTranches/`       | `partnerRatingTranches` | Deferred (normalizer ready) | Use `scoring.ts` thresholds.                                                        |
| `fixedOddsParlays`      | `/manager-tools/fixedOddsParlays/index.php`   | `fixedOddsParlays`      | Deferred (payout audit)     | Separate concern tied to `checks.ts` payout audit.                                  |
| `systemPlayers`         | `/manager-tools/reports/systemPlayers/`       | `systemPlayers`         | Optional + local fallback   | Local `JZ` bot detector in `system-players.ts` runs on raw bets.                    |
| `freeBets`              | `/manager-tools/freeBets/users/index.php`     | `freeBets`              | Deferred (normalizer ready) | Use per-leg `freeBetDetails` flag in `betlog-meta.ts`.                              |
| `activityLog`           | `/manager-tools/reports/activityLog/`         | `activityLog`           | Optional                    | Use bet-row `manualLogExists` / `profileSwitched` synthetic deep events.            |

### Staff-only

| ID           | Endpoint                       | Collector key | Wired consumer                      | Notes                                                                      |
| ------------ | ------------------------------ | ------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| `liveEvents` | `liveEvents-2f8bec425e.min.js` | `n/a`         | `live-events.ts` enum contract only | DevTools / staff-only event lifecycle `0..3`, isolated from P0 `betState`. |

## Operator guidance

1. Do **not** retry `agent-403` endpoints with agent credentials; failed calls waste sessions and produce misleading unavailability notes.
2. When `canViewLineHistory` is `false`, `clv_coverage` stays `0%` unless `price-snapshots*.json`, `eventLogs`, or a future `LpDataService` WebSocket stream supplies closing lines.
3. For PR 3 validation, `agentSupplement` consumes only `groupSettings`, `partnerConfig`, `reportPeriods`, and `vigs`. PR 1 (`gsBuilder` JSON loader) and PR 2 (`usersEv` / `eventsEv` / `summaryEv` / `openBets` / `bettorReport`) remain observation-pending until a fresh collector bundle pull.
