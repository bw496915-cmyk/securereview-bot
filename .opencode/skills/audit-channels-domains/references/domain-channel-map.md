# Domain and channel map

Canonical domain adapters: `src/audit/domain-adapters/{gslive,gsbuilder,fantasy402}.ts`, exported through `src/audit/domains.ts`.

| Domain ID    | Aliases                    | Label                         | Manager Tools / host                             | Bundle prefix              | Subviews / commands                                                        |
| ------------ | -------------------------- | ----------------------------- | ------------------------------------------------ | -------------------------- | -------------------------------------------------------------------------- |
| `gslive`     | `gs-live`, `live`, `plive` | gsLive (Live / In-Play)       | `https://plive.sportswidgets.pro/manager-tools/` | `gslive-audit-bundle-`     | `/gslive`, `/gslive alerts\|issues\|recon\|settlement\|pricing`            |
| `gsbuilder`  | `gs-builder`, `ppm`        | gsBuilder / PPM               | `https://ppm.sportswidgets.pro`                  | `ppm-` / gsbuilder bundles | `/gsbuilder` (adapter views), `/ppm` (sharp profiles), `/cobet`, `/chains` |
| `fantasy402` | `f402`, `buckeye`          | Fantasy402 (Buckeye PPH Book) | `https://fantasy402.com/manager.html`            | `fantasy402-bundle-`       | `/fantasy402 wagers\|flags\|pending\|links\|bridge`                        |

## Meaning of "channel" across datasets (do not mix these up!)

1. **Winner breakdown `channel` (`winner_breakdowns.csv` where `dimension='channel'`)**
   - Label in code: `By Channel (writer / stage / primary player channel)`.
   - For gsLive: stage/channel buckets like `in_play`, `pregame`.
   - For gsBuilder: primary player qualification channel (`stat_edge`, `near_threshold_z`, `high_persistent_profit`, `ev_hunter`, `low_leg_high_z`, `syndicate_linked_peer`, `gslive_flagged_overlap`, plus `unflagged`, `other_flagged`).
   - Combined dimensions `channel_betType` and `channel_subSport` show which channel x bet type or channel x sport combinations are leaking hold.
2. **Fantasy402 writer channels (`fantasy402_wagers.csv` `writer` field)**
   - Observed values include `internet`, `gslive`, `gsbuilder`, `alert` (and potentially blocked/other writer names in future snapshots).
   - `fantasy402_summary.json` tracks `gsliveWriterWagers`, `gsbuilderWriterWagers`, `internetWriterWagers`, `crossWriterWagers` (customers appearing across multiple writers), `volumeMismatches`, and bridge health (`bridgeJobsOk`/`bridgeJobsTotal`, `gatesPass`/`gatesFail`, `r2Fresh`/`r2Total`).
3. **PPM qualification channels (`ppm_player_scores.csv` `qualificationChannels`)**
   - Semicolon/comma separated list of channels a player matched. A player can belong to several — sum of channel `players` exceeds total unique players. State this when quoting channel player counts.
4. **gsLive risk-profile templates (`profile_template_audit.csv`, `player_betlog_meta.csv`)**
   - Profiles like `AGENT_*`, `PLAYER_*`, custom overrides (`profileKind`: `agent_template`, `custom_player_override`, `mixed_switched`, `unassigned`).
   - Delay fields: `avgDelaySec`, `maxDelaySec` (template), `minDelaySec`/`avgDelaySec`/`medianAcceptLatencySec`/`maxAcceptLatencySec` (player betlog meta).

## Cross-domain and infrastructure checks

- `cross_domain_audit.json` (`crossDomainSummary`) has `overlap` (f402Customers, threeWay, unionPlayers, multiDomainPlayers, gsLiveWithGsBuilder, etc.), `flags`, and `agents`.
- `cloudflare_connection_audit.json` (`store.connectionAudit`) is produced by `src/mcp/cloudflare-audit.ts`:
  - Checks zones, DNS records, CNAME targets, worker domains, tunnels & ingress (missing tunnels, AUD tag mismatches), Access applications & policies, Pages projects, and live HTTP/CF Access reachability of ops hosts (`OPS_HOST_PREFIX_RE` — publicly reachable ops hosts without Access are **critical** `open-ops-*` findings).
  - Merges R2 `ops_freshness_summary` SLA findings when BookDeskOps MCP is reachable.
- `audit_connection_health` / `connection_health` also surfaces independent settlement oracle mismatches, F402 bridge job/gate failures and `reconciliation_diagnostics.csv` top profit differences (`causeHint` like `report_has_extra_legs_or_raw_missing`).
