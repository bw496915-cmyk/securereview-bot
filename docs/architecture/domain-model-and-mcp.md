# Domain model and MCP: two layers, one customer identity

The audit engine has two deliberately separate layers:

1. **Internal domain model** — each book keeps its own native unit and meaning. No layer
   adds tickets, legs and wagers together.
2. **MCP surfaces** — external tools sit _beside_ the domain loaders as a data-access and
   tool layer. MCP does not replace loading or normalization, and nothing read through an
   MCP tool is merged into the local normalized ticket store unless a workflow explicitly
   does so.

The layers meet through **customer identity and wager/customer audit workflows**.

## 1. Internal domain model

| Domain          | Native unit                     | What it supplies                                                                              |
| --------------- | ------------------------------- | --------------------------------------------------------------------------------------------- |
| gsLive          | tickets / settled legs          | Settled tickets and legs, players, agents, scoring flags and severities                       |
| gsBuilder (PPM) | props / parlay legs and tickets | Prop and parlay legs, +EV legs, qualification channels, sharp candidates                      |
| fantasy402      | wagers                          | Open-ticker wagers, players, alert/blocked writers, F402 rule flags — **no settled W/L data** |

The platform rollup keeps these units separate:

- gsLive = **tickets**
- gsBuilder = **legs/tickets**
- fantasy402 = **wagers** (open liability, `metricScope = 'open_liability'`; see [`fantasy402-agent-manual-audit.md`](fantasy402-agent-manual-audit.md) for why §12 Agent Performance, §13 14-day Closing Line Analysis, and §17 Deleted Wagers remain uningested gaps)

Overlap is computed by **player/customer identity**, never by summing unlike units. This
is why "cross-domain" counts answer "how many players appear in more than one book", not
"how much volume happened".

## 2. Where MCP fits

### 2.1 BookDeskOps MCP → customer-audit enrichment

`src/audit/customer-audit.ts` calls BookDeskOps Ops MCP tools, principally:

- `customer_pattern_search` — backed by R2 `customer-patterns/latest.json`
- `r2_get_json_report` — used for `wagers-by-state/latest.json`
- `wager_query`, `wager_search`, `wager_describe`
- `agent_lookup`
- `f402_pending_summary`
- `gslive_tally_summary`

Those results are joined with internal domain data:

```text
gsLive players ───────┐
gsBuilder PPM players ─┼─ customer-audit join ──> cross-domain customer risk
fantasy402 players ────┘
          ▲
          │ customer-patterns / wagers-by-state / agent lookup
          │
   BookDeskOps MCP (R2 ops reports)
```

The join key is the normalized **uppercase customer/player ID**; agent and other fields
are enrichment and fallbacks, not the primary identity.

Resulting customer rows combine:

- gsLive flags, severity, risk-profile switches and settlement/regrade signals
- gsBuilder +EV and qualification signals
- fantasy402 open wagers, alert/blocked writers, clone/batch-replay and opposite-side flags
- customer-pattern sharpness, CLV, rings/clusters and agent hierarchy

That joined view drives the cross-book rules, for example:

- `book_alert_clean_elsewhere` — F402 ALERT/BLOCKED account that is **present on and
  unflagged at low/medium/high on** gsLive and/or gsBuilder. `watch` is triage context,
  not a flag, and absence is not treated as "clean".
- `f402_alert_only_unlinked` — F402 ALERT/BLOCKED account absent from both gsLive and
  gsBuilder. Scored as 8-point triage context; never claimed as clean elsewhere.
- `cross_domain_flagged`
- `cross_domain_unthrottled`
- `f402_clone_or_replay`
- `settlement_or_profile_anomaly`

Without BookDeskOps MCP auth the audit still runs on local domain data, but the
customer-pattern and wagers-by-state enrichment is unavailable and is surfaced as a
warning (`customer-audit.ts`), not silently skipped.

**Independent-window caveat.** R2 `wagers-by-state/latest.json` is a gsLive state rollup
built over its own window by a separate producer (`kind: "gslive-wagers"`). Compare its
totals with that window (shown as `windowText` / `capturedAt`), not with the local analysis
window. Its coherence and grading-lag fields are review context for basis questions
(cashout, partial allocation, insert timestamp), not proof of misgrades. The same
independent-window treatment applies in `/winners states` and the HTML report.

### 2.2 Our audit MCP server → exposes the joined model

`src/mcp/audit-server.ts` is the opposite direction: it serves our own read-only audit
tools over MCP (stdio via `bun run mcp:audit`, and HTTP via `GET /api/tools` +
`POST /api/tools/call`). External MCP clients query the already-joined domain model
instead of reimplementing the joins.

Relevant tools (16 read-only tools in total; see
[`docs/AUDIT_SKILLS_AND_TOOLS.md`](../AUDIT_SKILLS_AND_TOOLS.md) for inputs and outputs):

- `customer_base` — prioritized customer triage across domains
- `player_profile` — canonical cross-domain/sibling player profile
- `winners` — domain/channel winner and hold breakdown
- `channel_domain` — gsLive / gsBuilder / fantasy402 domain rollup
- `wager_issues` — integrity issues across wagers/tickets
- `slice_analytics` — cross-domain slice metrics
- `lookalikes` — sharp-lookalike accounts (requires an explicit `domain`)
- `overview`, `audit_policy`, `ip_lookup`, `connection_health`, …

Code Mode recipes map onto those tools:

| Recipe                | Tool             |
| --------------------- | ---------------- |
| `customer.triage`     | `customer_base`  |
| `customer.profile`    | `player_profile` |
| `customer.lookalikes` | `lookalikes`     |
| `audit.wager_issues`  | `wager_issues`   |
| `audit.overview`      | `overview`       |
| `domains.breakdown`   | `channel_domain` |
| `domains.winners`     | `winners`        |

### 2.3 Mini App MCP surfaces

The Mini App exposes the MCP layer through API-key-guarded endpoints:

- `/api/mcp` — server catalog and statuses
- `/api/mcp/tools?server=<id>` — tool list for a configured server
- `/api/mcp/f402?op=…` and `/api/mcp/sportsdesk?op=…` — BookDeskOps operational reads
  (`freshness`, `gslive`, `pending`, `agents`, `wagers`, `search`, `patterns`, `describe`,
  `r2`)
- `/api/mcp/call` — call any configured server/tool (the bot's own MCP routing; no
  implicit domain join)
- `/api/mcp/portal`, `/api/mcp/portal/toggle`, `/api/mcp/audit`, `/api/mcp/docs`,
  `/api/mcp/ask` — portal, connection audit, docs and DeepWiki Q&A
- Plus the MCP status panel in the browser UI.

**Manager Tools surface.** The Mini App also exposes the LinePros Manager Tools
session/contract read-only view, which is neither a BookDeskOps ops query nor part of the
customer join:

- `/api/manager-tools` and `/api/manager-tools/contract` on the HTTP server
- `manager_tools_session` and `manager_tools_contract` among the audit MCP tools
  (read-only session readiness, permissions, registry and contract metadata; never echoes
  `x-gsid` when a GSID cookie is present)
- The corresponding Manager Tools panel in the Mini App

All `/api/*` and `/reports/*` routes sit behind the `MINIAPP_API_KEY` wrapper (`x-api-key`
header, `api_key` query parameter or the local `miniapp_session` cookie). `/health`,
`/ready`, `/status`, `/` and the static brand assets are public. The dev server
(`scripts/dev-server.ts`) intentionally auto-issues a local session cookie for local
report navigation; the production bot only does that for loopback requests that did not
arrive through a proxy header.

## 3. Wager-specific integration

There are two wager paths:

1. **Local normalized wagers/tickets** — loaded from gsLive / gsBuilder / fantasy402 domain
   sources and audited locally through tools such as `wager_issues`, `slice_analytics`,
   `winners` and settlement checks.
2. **Live BookDeskOps wager tools** — `wager_query`, `wager_search`, `wager_describe` and
   `f402_pending_summary` are called directly through MCP for operational lookups, bot
   commands and Mini App panels. They are **live external queries**: they are not
   automatically merged into the local normalized ticket store.

## 4. Boundaries

- **Cloudflare MCP** is used for infrastructure / DNS / Access / tunnel / R2 audit, not
  customer or wager scoring.
- **DeepWiki / GitHub MCP** are documentation and developer integrations.
- **BookDeskOps Ops/Portal MCP** is the only built-in MCP path that supplies
  wager/customer operational data to our audits.
- **Custom MCP servers** (`MCP_SERVERS`) are discoverable and callable, but they do not
  participate in domain normalization or customer joins unless explicitly wired into a
  workflow.
- **Customer and wager totals remain domain-scoped**: tickets, legs and wagers are
  deliberately not blindly summed.

## 5. Source anchors

| Concern                                                     | Code                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Customer join, rule scoring, enrichment fetch/warning       | `src/audit/customer-audit.ts`                                                          |
| BookDeskOps MCP client and wrappers                         | `src/mcp/client.ts`                                                                    |
| Audit MCP server + tool definitions                         | `src/mcp/audit-server.ts`, `src/audit/audit-tool-definitions.ts`                       |
| Code Mode recipes                                           | `src/mcp/codemode.ts`                                                                  |
| Mini App HTTP routes, auth gate, MCP/Manager Tools handlers | `src/bot/webapp.ts`                                                                    |
| Bot MCP commands and Mini App panels                        | `src/bot/mcp-commands.ts`, `src/bot/miniapp-html.ts`                                   |
| Wagers-by-state independent-window labelling                | `src/audit/winner-breakdowns.ts`, `src/audit/customer-audit.ts`                        |
| Manager Tools contract/session                              | `src/audit/manager-tools-contract.ts`, `src/mcp/manager-tools-session.ts`              |
| Fantasy402 v43.0.27 platform contract & remediation map     | `src/audit/fantasy402-manual.ts`, `docs/architecture/fantasy402-agent-manual-audit.md` |
