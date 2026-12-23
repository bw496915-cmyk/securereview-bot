# Customer audit rules and winner-breakdown interpretation

## Customer audit rules (`CUSTOMER_RULE_INFO` in `src/audit/customer-audit.ts`)

| Rule code                       | Meaning                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `book_alert_clean_elsewhere`    | Routed to F402 ALERT/BLOCKED writer, active on gsLive and/or gsBuilder, and NOT flagged on either — true cross-book blind spot. |
| `f402_alert_only_unlinked`      | On F402 ALERT/BLOCKED writer only, absent from gsLive and gsBuilder — NOT verified clean on other books.                        |
| `cross_domain_flagged`          | Flagged (low/med/high) or customer-targeted F402 rule flags across 2+ of gsLive, gsBuilder, Fantasy402.                         |
| `closing_line_sharp`            | `closing_line_sharp` / key-number style, or CLV >= 300 bps corroborated by sharpAxis >= 50 in customer-patterns.                |
| `ring_cluster_member`           | Member of customer-patterns `ringClusterId` or gsLive linkage ring cluster.                                                     |
| `cross_domain_unthrottled`      | Flagged/sharp customer on unthrottled gsLive template or >=2 cross-writer tickets into F402.                                    |
| `f402_opposite_side_flags`      | Resolved F402 opposite-side rule flag (same or across customers).                                                               |
| `f402_clone_or_replay`          | Resolved F402 `clone_bet` or `batch_replay` flag on open wager patterns.                                                        |
| `settlement_or_profile_anomaly` | gsLive custom risk profile switch, >=8 supplemental rejections, or >=12 regrade/clawback legs (top-tail outliers).              |
| `statistical_edge_gslive`       | gsLive severity screen triggered at low/medium/high statistical or CUSUM screen.                                                |
| `ev_hunter_ppm`                 | Matches gsBuilder `ev_hunter` qualification channel (positive book EV sum / edge profile).                                      |

Note tiers: `high`, `medium`, `watch`, `none` come from `auditScore` + rule weights. `book_alert_clean_elsewhere` has special routing priority in `/customers alerts`.

## Key customer fields

- `cpClvBps`: closing-line value in basis points (positive = beat closing price; sharp signal, not rule violation).
- `gsThrottle`: throttle/delay status on gsLive (e.g. `standard_5s`, `elevated_delay`, `unthrottled_*`).
- `gsMaxDelaySec`, `gsSuppRejected`, `gsRegrades`, `gsProfileSwitched`: live execution & settlement anomalies.
- `f402AlertWagers`, `f402BlockedWagers`, `f402CrossWriterWagers`: writer routing counts on Fantasy402.
- `f402Flags` vs `f402ContextFlags`: customer-targeted flags vs context-only flags (`velocity_market` is context-only — do not treat `velocity_market` alone as customer guilt).

## Winner breakdown basis rules

From `src/audit/winner-breakdowns.ts`:

- `metricScope` values distinguish `settled` vs `open_liability` (and domain-specific scopes). `unitBasis` distinguishes `ticket`, `leg`, etc.
  - gsLive settled slices use tickets; gsBuilder/PPM slices use settled legs; Fantasy402 domain card is open liability (not settled win/loss).
- `playerNetUsd`: net customer P&L (positive = customers winning money from house; negative = house ahead).
- `bookHoldPct`: house hold percentage (negative hold = book losing money on settled basis). Compare only within same `metricScope` and `unitBasis`.
- `winRate`: wins/(wins+losses) basis — exclude pushes as defined in row (`wins` and `losses` columns).
- `sampleFlag`: flags small or cautionary sample sizes; check `count` and set `minCount` before drawing strong conclusions.
- `r2StateRollup` in `winner_breakdowns_summary.json` is an independent gsLive R2 rollup over its own `windowText` — never reconcile its counts directly to the local analysis window without checking window text.
- `sourceWarnings` and `basisNotes` are authoritative caveats returned by the pipeline — surface them in user-facing summaries when non-empty.

## Best Telegram / Mini App cross-checks

- `/customers high`, `/customers alerts`, `/customers cross`, `/customers sharp`, `/customers agent <NAME>`
- `/winners`, `/winners channel`, `/winners market`, `/winners type`, `/winners sub`, `/winners pending`
- `/actions` (trader collar & hold-delay remediation queue), `/clv`, `/micro`, `/betlogs profiles`
