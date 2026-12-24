---
name: Channel & Domain Audit
description: Audit each sportsbook domain (LinePros Live [internal id gslive/plive], LinePros Props & SGP [internal id gsbuilder/ppm], Fantasy402) and each betting channel (writers, alert/blocked routing, qualification channels, risk profiles and delay templates), plus cross-domain overlaps and Cloudflare/DNS/Access infrastructure connections.
---

# Channel & Domain Audit

Use this skill when auditing:

- A specific book/domain: **LinePros Live** (internal id `gslive`/alias `plive`; live in-play, host `plive.sportswidgets.pro`), **LinePros Props & SGP** (internal id `gsbuilder`/alias `ppm`; prematch props + SGP, host `ppm.sportswidgets.pro`), `fantasy402` / F402 / Buckeye (book & writer bridge, host `fantasy402.com`).
- Channels within or across domains: winner-breakdown channels (`channel` = writer / stage / primary player qualification channel), Fantasy402 writers (`internet`, `gslive`, `gsbuilder`, `alert`), gsBuilder qualification channels (`stat_edge`, `ev_hunter`, `near_threshold_z`, `high_persistent_profit`, `syndicate_linked_peer`, `gslive_flagged_overlap`, `low_leg_high_z`, etc.), gsLive risk-profile templates and delay profiles.
- Cross-domain overlap and infrastructure: shared customers, writer bridges, Cloudflare Access, DNS/CNAME/tunnel health and public ops exposure.

## Tools and workflow

1. **Domain overview**: call `overview` and `channel_domain` with `{"domain": "all"}` (or `domain: "gslive"` etc.).
   - Returns per-domain `stats` (`domains_summary`), `winnerChannels`, `views` and `botSubviewsHint`.
   - Domain-specific channel blocks:
     - `fantasy402`: `writers` (aggregated from loaded `fantasy402_wagers.csv` by `writer` with wagers, riskUsd, customers, volumeMismatches) and `summary`.
     - `gsbuilder`: `ppmQualificationChannels` (players, flaggedPlayers, totalLegs, totalProfitUsd, posEvLegs per qualification channel).
     - `gslive`: `profileTemplates` (risk profile, avg/max delay, maxLimitShare, houseHold, top winning player) and `betlogSlices` (special bet slices like SGP/correlated legs, alt lines, supplemental trigger rates and avg delays).
2. **Channel drill-down**:
   - Pass `channel` filter to `channel_domain` (substring, case-insensitive) to narrow writers, channels or profile names (e.g. `channel: "alert"`, `channel: "ev_hunter"`, `channel: "AGENT_"`).
   - Use `winners` with `dimension: "channel"`, `"channel_betType"` or `"channel_subSport"` to see which channels are winning vs losing money and what their hold is (`winners` skill for deep interpretation).
3. **Telegram bot native domain/channel views via `telegram_command`** (or directly in Telegram):
   - gsLive: `/gslive`, `/gslive alerts`, `/gslive issues`, `/gslive recon`, `/gslive settlement`, `/gslive pricing`
   - gsBuilder / PPM: `/gsbuilder` (alias `/ppm` for sharp profiles), `/ppm`, `/micro`, `/chains`
   - Fantasy402: `/fantasy402`, `/fantasy402 wagers`, `/fantasy402 flags`, `/fantasy402 pending`, `/fantasy402 links`, `/fantasy402 bridge` (alias `/f402 ...`)
   - Cross-domain & infra: `/crossdomain`, `/crossdomain infra` (live infra re-audit in bot), `/mcp audit`, `/mcp f402 freshness`
   - Betlog/channel delays & templates: `/betlogs`, `/betlogs profiles`, `/betlogs delays`, `/betlogs slices`, `/asymmetry`
4. **Infrastructure & feed connection audit**:
   - Call `connection_health` (`{"live": false}` uses cached report; `{"live": true}` runs fresh DNS/HTTP/Access/tunnel/R2 probes).
   - Report `verdict` (`healthy` / `degraded` / `critical`), `verdictReasons`, `bridge` job/gate/R2 counters, and specific findings (`open-ops-*`, CNAME, tunnel/Access mismatches).
   - Use Cloudflare Docs MCP (`/mcp docs <query>` or `searchCloudflareDocs`) when checking Cloudflare Access/tunnel configuration semantics, and DeepWiki for open-source library behavior.

5. **LinePros Manager Tools session & verified contract (MCP tools)**:
   - `manager_tools_contract` returns the verified platform contract (topics `channels`,
     `session`, `headers`, `permissions`, `routes`, `components`, `id_lookup`,
     `player_signals`, `customer_management`, `lp_data_service`, `versioning`, `provenance`):
     canonical channel labels, signin/session schema (nested kebab-case permissions,
     partner, FLAVOR, lineSetObfuscated, marketsFilterBySport), header seams, nested
     permission path evaluation (`permissionKey`), wager/bet ID lookup rules
     (`/^\d{4,15}$/`, > 2,147,483,647 => betGroupId only) and latest bundle provenance.
   - `manager_tools_session` inspects auth readiness (`status`), validates sessions
     (`check` posts `{checkSession:true}`), probes partnerConfig (`probe`), reads live
     metadata (`live_meta`), evaluates stored permissions (`permissions`), and serves local
     registry/profiles/apply_plan. Domain accepts `plive`/`live`/`gslive` (LinePros Live)
     and `ppm`/`prematch`/`gsbuilder` (LinePros Props & SGP).
   - Header rule: frontend bundle has no `x-gsid`; host requestor sends `x-gs-session`.
     MCP rotates `x-gs-session`/`x-pfeed` and never sends `x-gsid` with a `GSID` cookie
     (live plive returns HTTP 401 when echoed together). Sessions persist to gitignored
     `data/mt-sessions.json` without passwords.

See `references/domain-channel-map.md` for exact domain mappings, field names and common cross-channel failure patterns.
