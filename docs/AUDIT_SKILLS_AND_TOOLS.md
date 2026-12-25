# Audit Skills & Tool Definitions

This document describes the **skills** and **tool definitions** for operating `@securereview_bot` and auditing customers, winners, channels, domains, wager anomalies (past posting, sharp copying, IP matching), slow feeds and backend system errors.

All tool surfaces share one typed implementation:

- **Tool schemas & catalog**: `src/audit/audit-tool-definitions.ts` (`AUDIT_TOOL_DEFINITIONS`, `WAGER_SIGNAL_CATALOG`).
- **Tool executors**: `src/audit/audit-tools.ts` (`callAuditTool`, plus sync query helpers for the bot formatter).
- **MCP stdio server**: `audit-mcp-server.ts` (`src/mcp/audit-server.ts`).
- **Standalone CLI**: `audit-tools-cli.ts` (`bun run audit-tools`).
- **HTTP API (Mini App server, API-key protected)**: `GET /api/tools` and `POST /api/tools/call`.
- **Telegram bot**: `/anomalies` (+ aliases `/anomaly`, `/wagerissues`), natural-language group Q&A routing, and existing `/customers`, `/winners`, `/issues`, `/cobet`, `/chains`, `/ip`, `/gslive`, `/ppm`, `/fantasy402`, `/crossdomain` views.

Every tool is **read-only**. None of them run the audit pipeline, modify watchlists, change group config, send Telegram messages, place bets or invoke write-capable external MCP tools. Two operations can still perform explicit live network I/O when asked: `connection_health { live: true }` and `manager_tools_session { action: check|probe|live_meta }`; their definitions carry `networkAccess: 'live-opt-in'` and `annotations.readOnlyHint: false`. Set `AUDIT_TOOLS_LIVE_NETWORK=off` to make `callAuditTool` reject those live invocations with a validation error while cached/local reads keep working.

---

## 1. OpenCode skills (`.opencode/skills/`)

Skills follow the OpenCode V2 skill spec (`SKILL.md` with `name` and `description` frontmatter plus bundled `references/*.md` files).

| Skill ID (directory)      | Purpose                                                                                                                                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `telegram-audit-bot`      | Operate, query, troubleshoot and safely extend `@securereview_bot`, group Q&A, Mini App API keys/endpoints, tunnels and MCP servers.                                                                                                                                  |
| `audit-customers-winners` | Customer-base triage (tiers, rules, cross-domain flags, sharp CLV, rings, ALERT/BLOCKED blind spots) and winner/hold breakdowns by channel, bet type, sub-sport, market.                                                                                              |
| `audit-channels-domains`  | Per-domain audits (`gslive`, `gsbuilder`, `fantasy402`) and per-channel audits (F402 writers `internet`/`gslive`/`gsbuilder`/`alert`, PPM qualification channels, gsLive profile templates/delays/slices), cross-domain overlaps and Cloudflare/Access/tunnel health. |
| `audit-wager-integrity`   | Past posting/courtsiding, sharp wager copying/co-bet chains, dedicated vs relay IP matching, slow feeds/acceptance latency spikes, and backend settlement/bridge/oracle errors.                                                                                       |

### How OpenCode discovers them

OpenCode searches `.opencode/skills` (and `.claude/skills` / `.agents/skills`) from the current working directory up to the filesystem root.

- Open `C:\Users\bobby\dev\apps\my-app` as your OpenCode workspace: both the 4 skills and the `audit-bot` MCP server in `opencode.json` are loaded automatically.
- If you run OpenCode from a parent directory instead, add the skills directory to `skills` in `opencode.json` (paths in `skills` resolve from active working directory):
  ```jsonc
  {
    "skills": ["./apps/my-app/.opencode/skills"],
    "mcp": {
      "servers": {
        "audit-bot": {
          "type": "local",
          "command": ["bun", "audit-mcp-server.ts"],
          "cwd": "apps/my-app",
          "protocol": "legacy",
        },
      },
    },
  }
  ```

---

## 2. MCP server (`audit-bot`)

`opencode.json` in `my-app` defines:

- Local stdio server: `command: ["bun", "audit-mcp-server.ts"]`, `cwd: "."`.
- `"protocol": "legacy"` avoids the extra 2026-07-28 `server/discover` probe process on startup (the server also answers `server/discover` with `-32601` so auto-probe falls back cleanly if configured manually).
- Initialize response includes `instructions` summarizing how to use the tools.
- Store loading: lazy-loaded `loadAuditBotStore(outDir)` from `AUDIT_OUT_DIR` (or `reports/audit/latest` relative to the project directory, never dependent on `process.cwd()`), cached for 15 seconds with in-flight deduplication so concurrent tool calls stay fresh after `/runaudit` and don't race.

In Code Mode (`execute`), tools are reachable as `tools.audit_bot.<tool>(args)` because OpenCode normalizes server `audit-bot` to `audit_bot`. With `codemode: false`, OpenCode exposes them as `audit_bot_<tool>`.

Manual registration from another directory:

```powershell
opencode mcp add audit-bot -- bun C:\Users\bobby\dev\apps\my-app\audit-mcp-server.ts
```

MCP responses return both `content` (pretty-printed JSON text for `StdioMcpClient`/text-based clients) and `structuredContent` (typed object for Code Mode composition), and `isError: true` with a clean message for bad inputs or unknown tools (never stack traces).

---

## 3. Tool definitions (16 read-only tools)

Every tool is available over stdio (`bun run mcp:audit`), over the Mini App HTTP API
(`GET /api/tools`, `POST /api/tools/call`) and through the CLI (`bun run audit-tools`).
Inputs are validated strictly: unknown enum values, non-numeric limits, out-of-range
numbers and over-length strings are rejected with `AuditToolInputError`.

| Tool name                | Inputs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Output highlights                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview`               | `includeRules?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Snapshot timestamps/freshness, per-domain rollups, Buckeye `platformRollup` (`settledDataScope`, leg counts, `legsPerWager`, deduplicated flagged overlap), 8-check `dataCompleteness` (`traderActionsCoverage`), customer-audit tiers & staleness, winner domain cards, wager signal totals, backend bridge/oracle/Cloudflare headline health.                                                               |
| `customer_base`          | `tier` (`high\|medium\|watch\|none\|flagged`), `rule`, `agent`, `query`, `minScore`, `minDomains`, `limit`, `policyProfile`, `policyOverrides`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `totalMatched` (pre-limit), tier/rule/agent summaries, `ruleInfo` descriptions, prioritized rows with cross-book severities, CLV and F402 writer/risk fields.                                                                                                                                                                                                                                                 |
| `winners`                | `dimension` (9 dimensions), `domain`, `channel`, `betType`, `subSport`, `marketId`, `sortBy` (`playerNetUsd\|winRate\|bookHoldPct\|count\|riskUsd\|openRiskUsd`), `sortOrder`, `minCount`, `limit`, `policyProfile`, `policyOverrides`                                                                                                                                                                                                                                                                                                                                                                                                                                       | Typed slice rows with explicit `metricScope` & `unitBasis` (settled vs open liability, ticket vs leg), domain cards, sub-sport comparison, basis notes & source warnings.                                                                                                                                                                                                                                     |
| `channel_domain`         | `domain` (`all\|gslive\|gsbuilder\|fantasy402`), `channel`, `limit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Per-domain stats, winner channels, F402 `writers` aggregate & `manualReference` ([v43.0.27 manual audit](architecture/fantasy402-agent-manual-audit.md) / [PDF](https://fantasy402.com/doc/manual-agent.pdf)), PPM `ppmQualificationChannels`, gsLive `profileTemplates` & `betlogSlices`, cross-domain overlap.                                                                                              |
| `wager_issues`           | `category` (`all\|past_posting\|sharp_copy\|ip_match\|slow_feed\|system_error\|other_flags`), `playerId`, `ip`, `eventId`, `agent`, `domain`, `minSeverity`, `minConfidence`, `code`, `query`, `limit`, `policyProfile`, `policyOverrides`                                                                                                                                                                                                                                                                                                                                                                                                                                   | Normalized findings across gsLive, PPM and F402 with `byCategory`, `categoryTotals`, `severityCounts`, `byCode`, `topPlayers`, `topIps`, `signalInfo` and `slowFeedContext`.                                                                                                                                                                                                                                  |
| `ip_lookup`              | `ip` (or prefix), `playerId`, `limit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `ipClassification` (`dedicated`/`relay_or_nat`), PPM links, gsLive edges, `coBetSharedIpPlays` with leader/follower timing, clusters and `playerContext` peers.                                                                                                                                                                                                                                               |
| `connection_health`      | `live` (default false), `severity`, `limit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `healthy`/`degraded`/`critical` verdict with reasons, F402 bridge/gates/R2 counters, settlement oracle coverage/mismatches, grading-lag states, top reconciliation discrepancies, source warnings and cached/live Cloudflare connection findings.                                                                                                                                                             |
| `slice_analytics`        | `dimension` (19 slice dimensions: `sport`, `subSport`, `period`, `periodGroup`, `market`, `marketKind`, `marketId`, `betType`, `profile`, `agent`, `sport_period`, `subSport_period`, `market_period`, `marketKind_period`, `market_subSport`, `player`, `player_sport`, `player_period`, `subSport_market_period`), `scopeDomain`, `playerId`/`playerIds`, `includeSiblings`, `agent`, `sport`, `subSport`, `period`, `market`, `marketKind`, `marketId`, `betType`, `profile`, `minCount`, `sortBy` (`netUsd\|winRate\|riskUsd\|legs\|latencyP90\|latencyMedian\|slippageBps\|evBps\|clvBps\|holdPct`), `sortOrder`, `limit`, `offset`, `policyProfile`, `policyOverrides` | Cross-domain leg/slice metrics with explicit `metricScope` and unit basis: gsLive pro-rata ticket stake/P&L, gsBuilder leg stake/P&L + model EV + uncorrelated parlay edge, fantasy402 OPEN liability only. Keeps gsLive slippage, PPM model EV, pipeline price-snapshot CLV and R2 customer-pattern measured CLV separate; surfaces `warnings`.                                                              |
| `player_profile`         | `playerId`, `playerIds` (up to 50), `mode` (`top\|multi\|clv\|ev\|latency\|slippage`), `q`, `limit` (max 200), `offset`, `includeLookalikes`, `sortBy` (`netUsd\|exTopWin\|nextPosProb\|exactP`), `includeSiblings`                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Three modes: (1) single 360° profile — per-domain W-L/Net/Open Risk, latency p50/p90/max and delay bypasses, slippage vs PPM EV vs measured CLV separation, Why-Flagged verdict, trader action; (2) batch up to 50 full profiles; (3) ranked leaderboard when no ID is given.                                                                                                                                 |
| `audit_policy`           | `profile` (`balanced\|conservative\|aggressive`), `overrides` (`tierHigh`, `tierMedium`, `tierWatch`, `wagerMinSeverity`, `wagerMinConfidence`, `sliceMinCount`, `winnerMinCount`), `simulate` (default true)                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Resolved `AuditPolicy`, all presets, precedence rules (`explicit args > policy defaults > built-in defaults`), and customer tier-transition simulation. Apply policies via `policyProfile` / `policyOverrides` on `customer_base`, `wager_issues`, `slice_analytics` and `winners`.                                                                                                                           |
| `lookalikes`             | **`domain` (required: `gslive\|gsbuilder`)**, `anchorPlayerId`, `playerId`, `unflaggedOnly`, `minTickets`, `minProfit`, `maxTopWinShare`, `minExTopWinRoi`, `minZOrCusum`, `excludeSingleWinDependent`, `ringAware`, `excludeSameGroup`, `anchorUserGroupId`, `sortBy` (`lookalikeScore\|exTopWin\|nextPosProb\|exactP`), `limit` (max 500)                                                                                                                                                                                                                                                                                                                                  | Domain-separated `LookalikeMatch[]` (`playerId`, `agentId`, `variants`, `similarityBps`, `sharedFlags`, `exTopWinUsd`, `topWinShareBps`, `reconDirty`); optional `playerId` adds a `LookalikeExplanation` (7-factor `attributions`, deduped `patternFlags`, guarded `ci`).                                                                                                                                    |
| `telegram_command`       | `command` (required, max 500 chars)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Runs an allowlisted **read-only** slash command through the real bot message router and returns `text` (Telegram HTML), `plainText`, `buttons` (URLs stripped of `api_key`) and document filenames. State-changing commands return an input error; read-only `/export` returns report document metadata.                                                                                                      |
| `manager_tools_session`  | `action` (`status\|check\|probe\|live_meta\|permissions\|registry\|profiles\|apply_plan`), `domain`, `permissionKey`/`permissionKeys`, `limit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | LinePros Manager Tools session auth readiness for LinePros Live (gslive) and Props & SGP (gsbuilder): check/refresh sessions, probe `partnerConfig/`, read-only metadata, evaluate stored permissions, inspect the local market registry/profile templates, or produce a dry-run Apply Settings plan. Never echoes `x-gsid` when a GSID cookie is present.                                                    |
| `manager_tools_contract` | `topic` (`all\|channels\|session\|headers\|permissions\|routes\|components\|id_lookup\|player_signals\|customer_management\|lp_data_service\|versioning\|inventory\|provenance`), `domain`, `permissionKey`/`permissionKeys`, `wagerId`/`wagerIds`                                                                                                                                                                                                                                                                                                                                                                                                                           | Verified static contract: channel/domain mapping, session schema, header seams, nested permissions + 32 feature gates, 39-route permission matrix, 21-component inventory, wager/bet ID lookup rules, player/risk signal semantics, customer management & SLE, LpDataService Socket.IO/room/envelope/gsLiveCfg contract (`lp_data_service`), API versioning and bundle provenance.                            |
| `codebase_insights`      | `section` (`all\|branding\|collisions\|slow`), `maxFindings?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Read-only hygiene report from `docs/architecture/module-map.json` plus a live source scan: exact/near-name collisions, helper duplications, brand-tag collisions, duplicate `BOT_*` constants, serial-await loops, O(n*m) `includes` predicates and blocking sync-fs on bot paths, with intentional-sequential exclusions and SHA-256 map provenance.                                                         |
| `data_inventory`         | `includeRollup?`, `includeSessions?`, `staleAfterHours?`, `maxDepth?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Intake/report inventory across `data/*` and `reports/audit/latest`, snapshot freshness and skew, optional Buckeye platform rollup (`settledDataScope`, legs, deduplicated flagged overlap), enriched 8-check `dataCompleteness` audit (`traderActionsCoverage`, CLV/reconciliation/bridge/pattern gaps), and safe Manager Tools session-readiness metadata (never cookies, tokens, session IDs or passwords). |

---

## 4. Standalone CLI

```powershell
bun run audit-tools list
bun run audit-tools list --json
bun audit-tools-cli.ts call overview
bun audit-tools-cli.ts call customer_base '{"tier":"high","rule":"closing_line_sharp","limit":10}'
bun audit-tools-cli.ts call winners '{"dimension":"channel","sortBy":"playerNetUsd","sortOrder":"desc","limit":10}'
bun audit-tools-cli.ts call channel_domain '{"domain":"fantasy402","limit":10}'
bun audit-tools-cli.ts call wager_issues '{"category":"past_posting","limit":10}'
bun audit-tools-cli.ts call wager_issues '{"category":"slow_feed","limit":10}'
bun audit-tools-cli.ts call wager_issues '{"category":"sharp_copy","minConfidence":60,"limit":10}'
bun audit-tools-cli.ts call ip_lookup '{"ip":"66.56.60.67"}'
bun audit-tools-cli.ts call connection_health '{"live":false}'
bun audit-tools-cli.ts call audit_policy '{"profile":"conservative"}'
bun audit-tools-cli.ts call slice_analytics '{"dimension":"market_period","sortBy":"netUsd","limit":10}'
bun audit-tools-cli.ts call player_profile '{"playerId":"TOWN111","includeSiblings":true}'
bun audit-tools-cli.ts call data_inventory '{}'
bun audit-tools-cli.ts call telegram_command '{"command":"/anomalies copy"}'
```

`runAuditToolsCli(argv, io)` is exported for programmatic/test usage (`io.out`, `io.err`, `io.store`, `io.env`, `io.fetch`) and returns exit code `0` or `1`.

---

## 5. HTTP API (Mini App server)

All endpoints below sit inside the existing `/api/*` API-key wrapper (`x-api-key` header, `api_key` query parameter or the local `miniapp_session` cookie):

- `GET /api/tools` -> `{ tools: AUDIT_TOOL_DEFINITIONS }`
- `POST /api/tools/call` with JSON body `{ "name": "wager_issues", "arguments": { "category": "slow_feed", "limit": 10 } }`
  - `200`: `{ ok: true, tool, result, loadedAt }`
  - `400`: missing `name`, non-object `arguments`, unknown tool name, or invalid tool input (`AuditToolInputError`).
  - `500`: unexpected tool failure.

Use `options.getStore()` per request so calls always read the bot's currently loaded in-memory store (including live-refreshed F402 and customer audit data).

The full Mini App API (dashboard data routes, `/api/mcp/*`, `/api/manager-tools*`) is listed in [README — MCP integrations](../README.md#mcp-integrations) and mapped in [docs/architecture/domain-model-and-mcp.md](architecture/domain-model-and-mcp.md).

---

## 6. Telegram bot & group Q&A

### `/anomalies` command

Aliases: `/anomaly`, `/wagerissues`, `/wager_issues`.

Grammar:

```
/anomalies [category] [playerId | IPv4 | domain | severity]
```

Categories and keywords:

- `all` (default) — cross-category summary with per-category counts and top findings from each category.
- `pastpost` (`past_posting`) — `LOW_TIME_UNTIL_SCORE`, `ACCEPT_DELAY_BYPASS`, `ACCEPT_DELAY_BYPASS_EVIDENCE`, `BET_LOGGED_AFTER_RESULT`.
- `copy` (`sharp_copy`) — PPM co-bet follower links, firing chains, gsLive linkage rings, F402 clone/replay flags.
- `ip` (`ip_match`) — dedicated vs relay shared IP links, edges, shadow peer IPs, shared-IP co-bet plays.
- `slowfeed` (`slow_feed`) — acceptance latency spikes, supplemental confirmation mismatches, betlog profile latency/overrun outliers, plus feed/betlog summary footer.
- `errors` (`system_error`) — settlement contradictions, regrades/clawbacks, payout math, oracle mismatches, F402 bridge/gate/R2 failures, critical/high Cloudflare infra findings.
- `other` (`other_flags`) — velocity, opposite-side, high-EV and pricing movement flags.

Examples in Telegram:

- `/anomalies`
- `/anomalies pastpost`
- `/anomalies copy S1520`
- `/anomalies ip 66.56.60.67`
- `/anomalies slowfeed gsbuilder` (note: `slow_feed` signals are primarily gsLive, domain filter works for any domain)
- `/anomalies errors fantasy402`

Natural-language group Q&A (`/ask ...` or group mention) routes automatically via `classifyAuditQuestion` to `/anomalies`:

- "any past posting on S1520?", "show courtsiding or delay bypass"
- "is P123 copying sharp wagers?", "show sharp copycats"
- "slow feed spikes on S1520?", "show feed latency spikes"
- "backend errors / settlement errors on f402"

Group admin rules are unchanged: `/connect`, `/disconnect`, `/domain`, `/mcp` and group settings remain admin-only; read-only audit queries remain available to group members per group Q&A mode.

---

## 7. Signal interpretation guardrails

1. **Past-posting vs clock skew**: `BET_LOGGED_AFTER_RESULT` and `SETTLED_BEFORE_EVENT_START` often stem from timestamp basis or event-start metadata edits — check `acceptTime`, `calcTime` and feed ingestion logs before concluding a bettor past-posted. `LOW_TIME_UNTIL_SCORE` (<=15s to score) should be corroborated with official scoreboard timing.
2. **Sharp copy leader vs follower**: `timingRole = peer_after_follower` indicates the peer usually bets _after_ the reference sharp (potential mirror). Limit/collar chain leaders (`PPM-CHAIN-*` early members) before mirrors; compare `worseForFollowerCount` and `oddsMove` so you don't cut a profitable origin account by mistake.
3. **Dedicated vs relay IP**: `IP_DEDICATED_MATCH` / `dedicated_ip_match` is strong linkage evidence when combined with co-bets or userGroups. `IP_RELAY_MATCH` / `relay_or_nat` can be carrier NAT or shared office egress — never act on relay IP overlap alone.
4. **Slow feeds vs sharp play**: simultaneous `ACCEPT_LATENCY_SPIKE` clusters across unrelated accounts or non-`omega` `feedSource` points to feed/engine lag (infrastructure ticket), whereas isolated `ACCEPT_DELAY_BYPASS` on one profile/customer points to config gaps or targeted exploitation. `slowFeedContext` provides feed-source medians/p90s (computed on the evidence sample — `betlog_meta_summary` holds full-stream totals).
5. **Winner bases**: never mix `open_liability` with `settled`, or `leg` counts with `ticket` counts; always surface `sourceWarnings` and `customerPatternsStale`.
