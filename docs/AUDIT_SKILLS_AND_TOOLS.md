# Audit Skills & Tool Definitions

This document describes the **skills** and **tool definitions** for operating `@securereview_bot` and auditing customers, winners, channels, domains, wager anomalies (past posting, sharp copying, IP matching), slow feeds and backend system errors.

All tool surfaces share one typed implementation:

- **Tool schemas & catalog**: `src/audit/audit-tool-definitions.ts` (`AUDIT_TOOL_DEFINITIONS`, `WAGER_SIGNAL_CATALOG`).
- **Tool executors**: `src/audit/audit-tools.ts` (`callAuditTool`, plus sync query helpers for the bot formatter).
- **MCP stdio server**: `audit-mcp-server.ts` (`src/mcp/audit-server.ts`).
- **Standalone CLI**: `audit-tools-cli.ts` (`bun run audit-tools`).
- **HTTP API (Mini App server, API-key protected)**: `GET /api/tools` and `POST /api/tools/call`.
- **Telegram bot**: `/anomalies` (+ aliases `/anomaly`, `/wagerissues`), natural-language group Q&A routing, and existing `/customers`, `/winners`, `/issues`, `/cobet`, `/chains`, `/ip`, `/gslive`, `/ppm`, `/fantasy402`, `/crossdomain` views.

Every tool is **read-only**. None of them run the audit pipeline, modify watchlists, change group config, send Telegram messages, place bets or invoke write-capable external MCP tools.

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

## 3. Tool definitions (12 read-only tools)

| Tool name           | Inputs                                                                                                                                                                                                           | Output highlights                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview`          | `includeRules?`                                                                                                                                                                                                  | Snapshot timestamps/freshness, per-domain rollups, customer-audit tiers & staleness, winner domain cards, wager signal totals, backend bridge/oracle/Cloudflare headline health.                                                                                                                                                                                    |
| `customer_base`     | `tier` (`high\|medium\|watch\|none\|flagged`), `rule`, `agent`, `query`, `minScore`, `minDomains`, `limit`                                                                                                       | `totalMatched` (pre-limit), matched tier/rule/agent summaries, `ruleInfo` descriptions, curated prioritized customer rows with cross-book severities, CLV and F402 writer/risk fields.                                                                                                                                                                              |
| `winners`           | `dimension` (9 dimensions), `domain`, `channel`, `betType`, `subSport`, `marketId`, `sortBy` (`playerNetUsd\|winRate\|bookHoldPct\|count\|riskUsd\|openRiskUsd`), `sortOrder` (`desc\|asc`), `minCount`, `limit` | Typed slice rows with explicit `metricScope` & `unitBasis` (settled vs open liability, ticket vs leg), domain cards, sub-sport comparison, basis notes & source warnings.                                                                                                                                                                                           |
| `channel_domain`    | `domain` (`all\|gslive\|gsbuilder\|fantasy402`), `channel`, `limit`                                                                                                                                              | Per-domain stats, bot subview commands, `winnerChannels`, F402 `writers` aggregate (wagers, risk, customers, volume mismatches), PPM `ppmQualificationChannels`, gsLive `profileTemplates` & `betlogSlices`, cross-domain overlap.                                                                                                                                  |
| `wager_issues`      | `category` (`all\|past_posting\|sharp_copy\|ip_match\|slow_feed\|system_error\|other_flags`), `playerId`, `ip`, `eventId`, `agent`, `domain`, `minSeverity`, `minConfidence`, `code`, `query`, `limit`           | Normalized findings across gsLive, PPM and F402 with `byCategory` (selected slice), `categoryTotals` (all categories under non-category filters), `severityCounts`, `byCode`, `topPlayers`, `topIps`, `signalInfo` (meaning/recommendation/caveat per code) and `slowFeedContext` (feed-source median/p90 latency, profile outliers, grade lag p50, betlog totals). |
| `ip_lookup`         | `ip` (or prefix), `playerId`, `limit`                                                                                                                                                                            | `ipClassification` (`dedicated`/`relay_or_nat` via `classifySharedIp`), `isKnownRelayOrCgnat`, PPM links, gsLive edges, `coBetSharedIpPlays` with leader/follower timestamps & `deltaSec`, clusters, `playerContext` (`accountLinkage` peers).                                                                                                                      |
| `connection_health` | `live` (default false), `severity`, `limit`                                                                                                                                                                      | `healthy`/`degraded`/`critical` `verdict` + `verdictReasons`, F402 bridge/gates/R2 counters, settlement oracle coverage/mismatches, `gradeLagStates`, top reconciliation discrepancies with `causeHint`, source warnings, cached or live Cloudflare connection audit findings.                                                                                      |
|                     |

`s
l
i
c
e
_
a
n
a
l
y
t
i
c
s`

|

`d
i
m
e
n
s
i
o
n`

(
1
9

s
l
i
c
e

d
i
m
e
n
s
i
o
n
s
,

d
e
f
a
u
l
t

`s
p
o
r
t
_
p
e
r
i
o
d`
)
,

`s
c
o
p
e
D
o
m
a
i
n`

(
`a
l
l
\
|
g
s
l
i
v
e
\
|
g
s
b
u
i
l
d
e
r
\
|
f
a
n
t
a
s
y
4
0
2`
)
,

`s
o
r
t
B
y`

(
`n
e
t
U
s
d
\
|
w
i
n
R
a
t
e
\
|
r
i
s
k
U
s
d
\
|
l
e
g
s
\
|
l
a
t
e
n
c
y
P
9
0
\
|
l
a
t
e
n
c
y
M
e
d
i
a
n
\
|
s
l
i
p
p
a
g
e
B
p
s
\
|
e
v
B
p
s
\
|
c
l
v
B
p
s
\
|
h
o
l
d
P
c
t`
)
,

`s
o
r
t
O
r
d
e
r`
,

`m
i
n
C
o
u
n
t`
,

`l
i
m
i
t`
,

`p
l
a
y
e
r
I
d`
,

`i
n
c
l
u
d
e
S
i
b
l
i
n
g
s`
,

`a
g
e
n
t`
,

`s
p
o
r
t`
,

`s
u
b
S
p
o
r
t`
,

`p
e
r
i
o
d`
,

`m
a
r
k
e
t`
,

`m
a
r
k
e
t
K
i
n
d`
,

`m
a
r
k
e
t
I
d`
,

`b
e
t
T
y
p
e`
,

`p
r
o
f
i
l
e`

|

A
g
g
r
e
g
a
t
e
d

c
r
o
s
s
-

d
o
m
a
i
n

l
e
g
/
s
l
i
c
e

r
o
w
s

a
c
r
o
s
s

g
s
L
i
v
e

(
p
r
o
-

r
a
t
a

t
i
c
k
e
t

s
t
a
k
e
/
P
&
L
)
,

g
s
B
u
i
l
d
e
r
/
P
P
M

(
l
e
g

b
a
s
i
s

-

m
o
d
e
l

E
V
)
,

a
n
d

F
a
n
t
a
s
y
4
0
2

(
o
p
e
n

l
i
a
b
i
l
i
t
y

o
n
l
y
)
;

k
e
e
p
s

g
s
L
i
v
e

s
l
i
p
p
a
g
e

b
p
s
,

P
P
M

E
V

b
p
s
,

p
i
p
e
l
i
n
e

C
L
V

b
p
s
,

a
n
d

R
2

m
e
a
s
u
r
e
d

c
u
s
t
o
m
e
r

C
L
V

b
p
s

s
e
p
a
r
a
t
e
.

|

|

`p
l
a
y
e
r
_
p
r
o
f
i
l
e`

|

`p
l
a
y
e
r
I
d`

(
r
e
q
u
i
r
e
d
,

I
D

o
r

h
a
n
d
l
e

s
t
e
m
)
,

`i
n
c
l
u
d
e
S
i
b
l
i
n
g
s`

(
d
e
f
a
u
l
t

t
r
u
e
)

|

C
a
n
o
n
i
c
a
l

c
r
o
s
s
-

d
o
m
a
i
n

&

s
i
b
l
i
n
g
-

s
t
e
m

3
6
0
°

p
r
o
f
i
l
e
:

s
i
b
l
i
n
g

i
d
e
n
t
i
t
i
e
s
,

p
e
r
-

d
o
m
a
i
n

W
-

L

/

N
e
t

P
&
L

/

O
p
e
n

R
i
s
k
,

a
c
c
e
p
t
a
n
c
e

&

g
r
a
d
i
n
g

l
a
t
e
n
c
y

(
p
5
0
/
p
9
0
/
m
a
x
,

o
v
e
r
r
u
n
s
,

d
e
l
a
y

b
y
p
a
s
s
e
s
)
,

v
a
l
u
e
/
p
r
i
c
e

s
e
p
a
r
a
t
i
o
n

(
s
l
i
p
p
a
g
e

v
s

P
P
M

E
V

v
s

m
e
a
s
u
r
e
d

C
L
V
)
,

t
o
p

s
l
i
c
e
s
,

W
h
y
-

F
l
a
g
g
e
d

v
e
r
d
i
c
t

a
n
d

r
e
m
e
d
i
a
t
i
o
n

a
c
t
i
o
n
.

|
| `audit_policy` | `profile` (`balanced\|conservative\|aggressive`), `overrides` (`tierHigh`, `tierMedium`, `tierWatch`, `wagerMinSeverity`, `wagerMinConfidence`, `sliceMinCount`, `winnerMinCount`), `simulate` (default true) | Resolved `AuditPolicy`, all preset definitions, precedence rules (`explicit args > policy defaults > built-in defaults`), and customer tier-transition simulation (`evaluatedRows`, `changedTiers`, `transitions`, `sampleChanges`). Apply policies via `policyProfile` / `policyOverrides` on `customer_base`, `wager_issues`, `slice_analytics`, `winners`. |
| `lookalikes` | **`domain` (required: `gslive\|gsbuilder`)**, `anchorPlayerId`, `playerId`, `unflaggedOnly`, `minTickets`, `minProfit`, `maxTopWinShare`, `minExTopWinRoi`, `excludeSingleWinDependent`, `ringAware`, `excludeSameGroup`, `anchorUserGroupId`, `sortBy` (`lookalikeScore\|exTopWin\|nextPosProb\|exactP`), `limit` (max 500) | Domain-separated `LookalikeMatch[]` (`playerId`, `agentId`, `variants`, `similarityBps`, `sharedFlags`, `exTopWinUsd`, `topWinShareBps`, `reconDirty`); optional `playerId` includes `LookalikeExplanation` (7-factor `attributions`, deduped `patternFlags`, guarded `ci`). |
| `telegram_command` | `command` (required, max 500 chars) | Runs a command from the explicit read-only allowlist through the real `routeBotMessage` router (with `chatType: 'private'`, `groupAdmin: false`, no API key in context) and returns `text` (Telegram HTML), `plainText`, `buttons` (URLs stripped of `api_key`), and document filenames. Read-only `/export` is also allowed (returns report document metadata); state-changing commands return an input error. |

Input validation is strict and rejects unknown enum values, non-numeric limits, out-of-range numbers and strings over length caps with `AuditToolInputError`.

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
bun audit-tools-cli.ts call telegram_command '{"command":"/anomalies copy"}'
```

`runAuditToolsCli(argv, io)` is exported for programmatic/test usage (`io.out`, `io.err`, `io.store`, `io.env`, `io.fetch`) and returns exit code `0` or `1`.

---

## 5. HTTP API (Mini App server)

All endpoints below sit inside the existing `/api/*` API-key wrapper (`x-api-key` header or `api_key` query parameter):

- `GET /api/tools` -> `{ tools: AUDIT_TOOL_DEFINITIONS }`
- `POST /api/tools/call` with JSON body `{ "name": "wager_issues", "arguments": { "category": "slow_feed", "limit": 10 } }`
  - `200`: `{ ok: true, tool, result, loadedAt }`
  - `400`: missing `name`, non-object `arguments`, unknown tool name, or invalid tool input (`AuditToolInputError`).
  - `500`: unexpected tool failure.

Use `options.getStore()` per request so calls always read the bot's currently loaded in-memory store (including live-refreshed F402 and customer audit data).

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
