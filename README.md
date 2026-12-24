# securereview-bot

![Bun 1.5](https://img.shields.io/badge/bun-1.5.0-black?logo=bun)

Cross-domain sportsbook integrity and pricing audit engine (`gsLive`, `gsBuilder`/PPM, `Fantasy402`) with an interactive Telegram bot (`@securereview_bot`), API-key-protected Mini App, and read-only MCP server and CLI audit tools. Built on Bun 1.5+ and strict ESM TypeScript.

## Quickstart

```bash
bun install

# Put TELEGRAM_BOT_TOKEN and other secrets in .env (see .env.example - never commit .env)
bun run audit -- --data-dir <path-to-gsLive-exports>   # materialize reports/audit/latest
bun run audit:refresh                                  # auto-detect exports + verify PPM preservation
bun run bot                                            # Telegram poller + Mini App server (port 8787)
bun run verify                                         # fmt, lint, typecheck, AOT, coverage tests, build
```

| Command                         | Purpose                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| `bun run bot`                   | Run `bot-cli.ts` (single-instance takeover lock, 57 bot commands, Mini App + tunnel) |
| `bun run bot:automation`        | Input-watcher automation runner and refresh alerts (`bot.ts`)                        |
| `bun run audit -- --help`       | Audit pipeline CLI flags, `new-domain` scaffold, and `mcp` subcommands               |
| `bun run mcp -- status --probe` | Probe configured MCP servers (DeepWiki, Cloudflare, BookDeskOps, custom)             |
| `bun run audit-tools -- --help` | Invoke read-only audit tools directly from the CLI                                   |
| `bun run new-domain -- --help`  | Scaffold and register a domain adapter plus matching test                            |

- **Native Bun 1.5 data/export/runtime paths**: `loadAuditBotStore` fans out 64 report reads via keyed `Promise.allKeyed` (compile-safe named keys) and `Bun.file().text()`; `/export bundle` (aliases `/export zip`, `/export evidence-bundle`) builds a multi-threaded native ZIP of dashboard/CSV/JSON reports via `Bun.Archive` (sent as a Telegram document) and API-key-protected `GET /api/export-bundle` downloads the same `.zip`. Static `/reports/*` responses include `ETag`/`304` caching and `Vary: Accept-Encoding`, compressing text/JSON/CSV on the fly with native Rust `Bun.gzipSync` (cached by mtime/size) when clients send `Accept-Encoding: gzip`. `bun run build` also builds the library entry with `bun build index.ts --library` (JS + full `.d.ts` declarations in `dist/lib`). A native pre-commit hook at `.githooks/pre-commit` runs `bun lint --no-script --max-warnings=0 --staged --fix` (enabled via `git config core.hooksPath .githooks`).

`bun run start` (or `bun run bot`) launches the Telegram bot + Mini App (`bun run dev` runs it with `--watch`). `bun run build` bundles `bot-cli.ts`, `audit-cli.ts`, and `audit-tools-cli.ts` into `dist/`; `bun run compile` builds a standalone executable; `bun run compile:bytecode` enables Bun 1.5 bytecode embedding (`--compile --bytecode --format=esm`) for faster cold startup (profile-guided `--bytecode-order` can be layered on by recording a run with `BUN_BYTECODE_ORDER_OUT`).

- **Bun v1.5 feature showcase (`bun run showcase:bun15`)**: `scripts/bun-v1.5-showcase.ts` exercises `Promise.allKeyed`/`allSettledKeyed`, `Bun.diff.createPatch`/`applyPatch`/`words`, `Bun.Archive` zip round-trip, `Bun.FetchSession` + `node:diagnostics_channel` `undici:request:create` trace header injection, `bun:sqlite` `db.function()`, `Bun.Glob` extglob/brace ranges, and a `structuredClone()` ns/op benchmark. Covered by `scripts/bun-v1.5-showcase.test.ts`.

- **Bun v1.5 import-suffix showcase (`bun run showcase:bun15-imports`)**: `scripts/bun-v1.5-import-suffixes.ts` exercises runtime `?inline` base64 data URLs, `?init` WebAssembly instantiation, `?worker` Worker constructors, and `.module.css` localized class maps. Covered by `scripts/bun-v1.5-import-suffixes.test.ts`.
- **Bun v1.5 build showcase (`bun run showcase:bun15-build`)**: `scripts/bun-v1.5-build-showcase.ts` exercises `binary`/`base64`/`dataurl`/`copy`/`empty`/`local-css`/`global-css` loaders, `dropLabels`, `keepNames`, `legalComments`, JSX `runtime: "preserve"`, glob entrypoints, and plugin `build.resolve()` / `pluginData` / `onDispose()`. Covered by `scripts/bun-v1.5-build-showcase.test.ts`.

## Lookalikes, pattern variants & nominal branded types

- **`lookalikes` MCP tool** and **`lookalikes` read-only command**: requires explicit `domain: 'gslive' | 'gsbuilder'` so cohorts never mix (`/lookalikes` is also on the MCP read-only command allowlist; `playerId` adds a full explanation). Supports `excludeSingleWinDependent`, `minExTopWinRoi`, `maxTopWinShare`, `ringAware`/`excludeSameGroup` (using forensic `userGroupIds`), `anchorUserGroupId`, and `sortBy` (`lookalikeScore`, `exTopWin`, `nextPosProb`, `exactP`). Returns contract `LookalikeMatch[]` (deduped flags, `PatternVariant[]` from `src/audit/pattern-variants.ts` via `classifyPatternVariants`, integer-bps `similarityBps` via `jaccardBps`, `exTopWinUsd`, `topWinShareBps`, `reconDirty`). `playerId`/`buildLookalikeExplanation` returns a 7-factor `FeatureAttribution[]` vector and sample-guarded `ci.ciStatus` (`ok` or `insufficient_sample` with null bounds — never degenerate 0%→0%).
- **Pattern variant catalog** (`src/audit/pattern-variants.ts`): `PATTERN_VARIANT_SPECS` (`durable_grinder`, `high_persistence_streak`, `ring_collar_evasion`, `single_win_spike`, `recon_dirty_candidate`, etc.) with `Set` flag deduplication, `requiresReconClean` gating, optional `sampleSize >= 20` durable guard, and integer bps thresholds.
- **Nominal (branded) TypeScript types** (`src/audit/branded.ts`, re-exported from `index.ts`): zero-runtime-overhead `Brand<T, Name>` types and constructors (`PlayerId`, `CanonicalStem`, `AgentId`, `UsdAmount`, `SlippageBps` vs `EvEdgeBps` vs `ClosingClvBps`, plus `UserGroupId`, `ExactPValue` clamped [0,1], `TopWinShareBps` integer [0,10000] with `shareToTopWinBps`).
- **`player_profile` bridges**: optional `includeLookalikes?: boolean | { limit? (default 5, max 25), excludeSameGroup?, maxTopWinShare?, excludeSingleWinDependent?, domain? }`, an additive `integrity` block on single/batch items (`issuesCount`, `issueCodes`, `reconciliationMismatch`, `reconFlags`, `ciStatus` so triage agents see RMD100-style `Issues=1`), and leaderboard `sortBy` (`netUsd`, `exTopWin`, `nextPosProb`, `exactP`).
- **Dossier data-integrity fixes**: `scoring.ts` computes `topLeague` strictly within `topSport` (and `html.ts` guards legacy persisted rows via `compatibleTopLeague` so EMM102 never renders `BASKETBALL / NFL`); dossier flag pills dedupe via `Set` across pattern + score flags (`single_win_dependent` no longer duplicated); low-sample/collapsed ROI CIs render `insufficient_sample` instead of `0% → 0%`. CLI aliases `bun run profile`, `bun run slices`, `bun run lookalikes` expose profiling and lookalikes from the terminal.

## Audit policy presets & simulation

`src/audit/policy.ts` defines typed `AuditPolicy` presets with explicit-input precedence (explicit per-call arguments always override policy defaults, and policy defaults override built-in defaults):

- `balanced` (default, behavior-preserving): tier cutoffs high>=50 / medium>=25 / watch>=10, wager minSeverity `low` with no minimum-confidence gate, slice minCount 5, winner minCount 0.
- `conservative` (higher precision): cutoffs 60/30/15, default wager minSeverity `medium` and minConfidence 50, slice minCount 10, winner minCount 20.
- `aggressive` (early-warning sweep): cutoffs 40/20/5, minSeverity `low`, slice minCount 3, winner minCount 0.

Per-call `policyProfile` (`balanced|conservative|aggressive`) and `policyOverrides` (`tierHigh`, `tierMedium`, `tierWatch`, `wagerMinSeverity`, `wagerMinConfidence`, `sliceMinCount`, `winnerMinCount`; cutoffs must satisfy `high > medium > watch`) are supported on `customer_base`, `wager_issues`, `slice_analytics`, and `winners`. In `customer_base`, policy cutoffs recompute `policyTier` on `auditScore` for filtering and `matchedTierCounts` and report `baselineTier`/`policyTier` and `reclassifiedCount`. The read-only `audit_policy` MCP tool and API-key-protected `GET /api/policy?profile=conservative` return resolved policies, precedence notes, and a simulation of customer tier transitions over loaded rows. In Telegram: `/policy` renders the active default + inline preset/compare buttons, `/policy <preset>` shows cutoffs, defaults and live tier-change simulation, `/policy compare` renders a monospace preset table, and `/policy <preset> high=70` previews custom cutoffs; `/customers [high|medium|watch|active] policy=<preset>` runs customer triage cards directly under a policy (presets only). HTTP `GET /api/customers` also accepts `policyProfile=<preset>` plus `limit` (up to 5,000) and `offset`. Policy tiers remain triage priorities for manual review, never proof of wrongdoing.

## Automated Betting Audit Pipeline

The betting-integrity and pricing-monitoring pipeline lives in `src/audit/` and is driven by `audit-cli.ts`.

### Input contract

Place exported reporting data in a data directory. The default is `data/raw/`; pass `--data-dir` to use another directory.

Required or preferred files:

- `bets-*.json` — ticket/leg history exports. Supported shapes are `{ "r": { "bets": [...] } }`, `{ "bets": [...] }`, a plain array, or an object whose values are those arrays. Files are merged and deduplicated by leg `id`.
- `gslive-audit-bundle-*.json` — single-file collector bundle containing `metadata`, `events`, `users`, `summary`, and `bets`. Multiple bundles are merged and deduplicated by leg `id`.
- `mt-meta.json` — reporting metadata used for market names and sport fallbacks. Optional if a collector bundle contains metadata.
- `events-wide-118.json` — preferred event metadata (event ID, sport, league, major-league flag). Falls back to `events-all-118.json`. Optional if a collector bundle contains events.

Useful optional exports:

- `users-all-118.json` — player/group report snapshot.
- `summary-all-118.json` — summary report snapshot.
- `price-snapshots-*.json` — optional timestamped price snapshots keyed by bet/ticket or event/market/selection/line, used for CLV and fair-value estimates.

To create a bundle from an authenticated GSLive Manager Tools tab, paste `scripts/gslive-collect.browser.js` into DevTools Console and run:

```js
await window.gsliveCollect({
  from: '2026-12-13T05:00:00Z',
  to: '2026-12-21T04:59:59Z',
  partnerId: 118,
  chunkDays: 7,
  historyLookbackDays: 60,
});
```

Save the downloaded `gslive-audit-bundle-*.json` into the audit data directory. The watcher/CLI can ingest it directly.

The raw bet records should contain at least: `id`, `betGroupId`, `partnerUserID`, `sID`, `lID`, `eID`, `betDetails`, `bet`, `betGroupFinalOdds`, `betGroupToWin`, `betGroupResult`, `state`, `type`, `isWin`, `fVal_new`, and the log/event/calc timestamps.

### Commands

Run a one-off audit against the exported data:

```bash
bun run audit -- --data-dir "C:\Users\bobby\Downloads" --out-dir "reports/audit/latest"
```

Or invoke the CLI directly:

```bash
bun audit-cli.ts --data-dir "C:\Users\bobby\Downloads" --out-dir "reports/audit/latest"
```

Refresh the snapshot with automatic export-directory discovery and a PPM preservation check (previous `ppm_summary.json` is compared against the new one; exits non-zero on hard regressions, or with `--strict-ppm` on any tracked PPM metric change):

```bash
bun run audit:refresh
# or: bun run audit:refresh -- --data-dir "C:\Users\bobby\Downloads" --strict-ppm
```

Watch the export directory and rerun automatically when any `bets-*.json`, metadata, or events file changes:

```bash
bun run audit:watch -- --data-dir "C:\Users\bobby\Downloads" --out-dir "reports/audit/latest"
```

Optional flags:

- `--from <iso|unix>` and `--to <iso|unix>` — restrict analysis to tickets with an event-start or grading time in the window. Omit both to analyze every loaded export.
- `--report-from <iso|unix>` and `--report-to <iso|unix>` — window of the exported report snapshot to reconcile against users-report rows. When a collector bundle contains `source.fromUnix`/`source.toUnix`, those values are used automatically if the flags are omitted.
- `--min-player <n>` — minimum settled tickets for player FDR testing (default: 10).
- `--min-market <n>` — minimum straight tickets for market testing (default: 20).
- `--fail-on-reconciliation` - return exit code 2 when player-level or summary-level reconciliation has mismatches.
- `--help` - show all options, registered domain adapters, and the `new-domain` scaffold command.

Scaffold a new audit domain adapter from the CLI:

```bash
bun run audit -- new-domain gspoker --label "gsPoker" --host poker.sportswidgets.pro --aliases "poker,gs-poker"
# or directly
bun scripts/new-domain.ts gspoker --label "gsPoker" --host poker.sportswidgets.pro --aliases "poker,gs-poker"
bun run new-domain -- --help
```

### MCP integrations

The app includes a reusable MCP subsystem in `src/mcp/` with Streamable HTTP and stdio JSON-RPC clients, an env-driven server registry, CLI tooling, Telegram bot commands, and a read-only Mini App panel.

Built-in servers:

- **DeepWiki** (`https://mcp.deepwiki.com/mcp`) - works without credentials for repository docs and grounded codebase Q&A.
- **GitHub** (`https://api.githubcopilot.com/mcp/`) - set `GITHUB_TOKEN` (or `GH_TOKEN` / `MCP_GITHUB_TOKEN`); optional `MCP_GITHUB_URL`.
- **Cloudflare** (`https://mcp.cloudflare.com/mcp`) - official Cloudflare API MCP (Code Mode `search` + `execute` tools for Workers, D1, R2, KV, DNS, Access, Tunnels). Set `CLOUDFLARE_API_TOKEN` (or `MCP_CLOUDFLARE_TOKEN`); optional `MCP_CLOUDFLARE_URL` and `CLOUDFLARE_ACCOUNT_ID`. OAuth user login is also supported by Cloudflare for interactive clients.
- **Cloudflare Docs** (`https://docs.mcp.cloudflare.com/mcp`) - auth-free documentation search (`search_cloudflare_documentation`); works out of the box without any token.
- **BookDeskOps Ops MCP** (`https://mcp.bookdeskops.com/mcp`) - custom R2 ops MCP over `sportsdesk-ops-reports` (`f402_pending_summary`, `ops_freshness_summary`, `agent_lookup`, `wager_query`, `wager_describe`, `r2_*`, etc.). Protected by Cloudflare Access: set `BOOKDESKOPS_CF_ACCESS_CLIENT_ID` + `BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET` (or shared `CF_ACCESS_CLIENT_ID` + `CF_ACCESS_CLIENT_SECRET`) from an Access service token with a `non_identity` Service Auth policy on `mcp.bookdeskops.com`, or `MCP_BOOKDESKOPS_TOKEN` as a Bearer fallback.
- **BookDeskOps MCP Portal** (`https://mcp-portal.bookdeskops.com/mcp`) - Cloudflare MCP Portal aggregating BookDeskOps Desk/MCP/search/graph servers. Authenticate with `MCP_BOOKDESKOPS_PORTAL_TOKEN` (OAuth bearer) or the CF Access service token env vars above (Service Auth policy on the portal Access app).
- **Custom servers** - set `MCP_SERVERS` to a JSON array or object of `{ id, url, headers, headerEnvs, tokenEnv, capabilities }` for HTTP servers or `{ id, command, args, env }` for stdio servers. `headerEnvs` maps HTTP header names to env var names (e.g. `{"CF-Access-Client-Id":"MY_ID","CF-Access-Client-Secret":"MY_SECRET"}`) so credentials stay in env vars. Invalid, duplicate, or partially configured entries are surfaced in status output. If an MCP URL returns a Cloudflare Access HTML login page, the client reports `needs_token` with a specific CF Access hint instead of a generic JSON parse error.

CLI:

```bash
bun run mcp -- status [--probe] [--json]
bun run mcp -- audit [--json]     # live cross-domain infra/DNS/Access/tunnel audit (exit code 2 on critical findings)
bun run mcp -- docs "Access service token CF-Access-Client-Id"
bun run mcp -- tools deepwiki
bun run mcp -- ask owner/repo "How does authentication work?"
bun run mcp -- wiki owner/repo [structure|contents]
bun run mcp -- call deepwiki read_wiki_structure '{"repoName":"owner/repo"}'
# equivalent through the audit CLI
bun run audit -- mcp status --probe

# read-only Code Mode recipes (portal, cloudflare, customer, audit, domains)
bun run mcp -- codemode list --target=audit --json
bun run mcp -- codemode run audit.overview --include-rules=true
bun run mcp -- codemode run audit.wager_issues --category=past_posting --limit=25 --json
bun run mcp -- codemode run customer.triage --tier=high --domain=gslive --limit=10
bun run mcp -- codemode run customer.management_contract --json
bun run mcp -- codemode run domains.breakdown --domain=gslive --json
bun run mcp -- codemode run domains.winners --domain=gsbuilder --sort-by=playerNetUsd
# advanced params can also be passed as a JSON object
bun run mcp -- codemode run audit.slices '--params={"dimension":"sport_period","scopeDomain":"all","minCount":5}'
```

Telegram bot commands (group usage is restricted to Telegram group admins):

- `/mcp` or `/mcp status` - show configured servers, auth method (CF Access / Bearer) and readiness with tappable action buttons; `/mcp help` shows command help.
- `/mcp audit` - run the live cross-domain connection audit (DNS, HTTP, Cloudflare Access, tunnels, CNAME chains) **plus live R2 Ops SLA keys from `bookdeskops` MCP** (`ops_freshness_summary`) when configured, and save `cloudflare_connection_audit.json`.
- `/mcp docs <query>` - search Cloudflare Docs MCP (no credentials required).
- `/winners [domain|channel [domain]|type [domain]|sub [domain]|market [domain]|sub-type|channel-sub|channel-type|sub-market|net|book|winrate|pending|states|<query>]` - cross-domain winners & P&L breakdowns (settled win rates/house hold for gsLive & gsBuilder; explicit OPEN liability by writer channel/betType for fantasy402, which has no settled feed). HTML explorer at `/reports/winner_breakdowns/index.html` and Mini App `⚡` tab top section.
- `/mcp f402 [freshness|pending [sport]|agents <query>|wagers [customer=ID]|patterns [style|query|customer=ID|ring=ID]|describe]` - query BookDeskOps R2 Ops MCP tools. `freshness` lists stale and missing R2 keys **first** (with ages in days/minutes) so stale snapshots never hide below fresh keys. `patterns` searches `customer-patterns/latest.json` (`customer_pattern_search`, requires `bookdeskops-mcp` v1.2.3+). Cards surface `warnings` (stale snapshots, historical row content windows) at the top and include tappable mode buttons.
- `/mcp tools <server>` - list tools exposed by a server.
- `/mcp ask <owner/repo> <question>` - ask DeepWiki about a repository.
- `/mcp wiki <owner/repo> [structure|contents]` - read DeepWiki repository docs.
- `/mcp call <server> <tool> [json-args]` - invoke any configured MCP tool from the private bot chat.

Mini App API (the `/api/*` and `/reports/*` routes sit behind the optional `MINIAPP_API_KEY` wrapper — `x-api-key` header, `api_key` query parameter or the local `miniapp_session` cookie; `/health`, `/ready`, `/status`, `/` and static brand assets are public):

- `GET /api/mcp` — MCP server catalog and statuses; `GET /api/mcp/portal` and `GET /api/mcp/tools?server=<id>` list portal and per-server tools.
- `GET /api/mcp/f402?op=<op>` and `GET /api/mcp/sportsdesk?op=<op>` — BookDeskOps operational reads (`op` = `freshness`, `gslive`, `pending`, `agents`, `wagers`, `search`, `patterns`, `describe`, `r2`).
- `POST /api/mcp/ask` with `{ "repo": "owner/repo", "question": "..." }` — DeepWiki Q&A. `POST /api/mcp/call` with `{ "server", "tool", "arguments" }` is restricted to a **read-only tool allowlist**: DeepWiki, Cloudflare docs, BookDeskOps ops reads, and `bookdeskops-portal` `portal_list_servers`. GitHub, Cloudflare (Code Mode `execute`), portal toggle/execute and custom `MCP_SERVERS` tools are denied by default (`403`); extend the policy with `MINIAPP_MCP_CALL_ALLOWLIST=server:tool,server:tool` (exact pairs, no wildcard). `POST /api/mcp/docs`, `/api/mcp/audit` and `/api/mcp/portal/toggle` cover docs search, the connection audit and portal toggling.
- `GET /api/tools` and `POST /api/tools/call` — the 16 read-only audit tools (see [docs/AUDIT_SKILLS_AND_TOOLS.md](docs/AUDIT_SKILLS_AND_TOOLS.md)).
- `GET /api/manager-tools` and `GET /api/manager-tools/contract` — LinePros Manager Tools session readiness and verified read-only contract.
- Dashboard data routes: `/api/summary`, `/api/domains`, `/api/customers`, `/api/winners`, `/api/fantasy402`, `/api/slices`, `/api/lookalikes`, `/api/cross-domain`, `/api/profiling`, `/api/actions`, `/api/asymmetry`, `/api/betlogs`, `/api/micro`, `/api/chains`, `/api/cobet`, `/api/plays`, `/api/profiles`, `/api/ip`, `/api/ev`, `/api/issues`, `/api/search`, `/api/watchlist`, `/api/policy`, `/api/brand-coverage`, `/api/connections`, `/api/data-inventory`, `/api/export-bundle`, plus `/api/profile/:id`, `/api/player/:id` and `/reports/*`.

Query enums are strict: an invalid `tier` (`/api/customers`), `dimension`/`domain`/`sort` (`/api/winners`), `scopeDomain`/`sortOrder` (`/api/slices`), `mode`/`domain` (`/api/profiling`), `source` (`/api/issues`, `/api/profiles`), `view`/`filter` (`/api/fantasy402`), `urgency` (`/api/actions`), `filter` (`/api/cobet`) or `domain` (`/api/lookalikes`, **required**: `gslive|gsbuilder`) returns `400 { error }` instead of silently falling back. Non-integer or out-of-range numeric params (`limit`, `offset`, `minCount`, `minTickets`) also return 400. Domain aliases such as `ppm`/`f402` normalize to canonical ids, and enum casing is matched case-insensitively against the canonical value. Known paths with the wrong method return `405` plus an `Allow` header, and `HEAD` mirrors `GET` headers without a body.

The Mini App adds an **MCP** tab showing server readiness, BookDeskOps ops panels, a DeepWiki Q&A form and the Manager Tools panel.

For how the internal domain model and the MCP layers fit together, see [docs/architecture/domain-model-and-mcp.md](docs/architecture/domain-model-and-mcp.md). For the Cloudflare MCP endpoint review, Cloudflare Access requirements, and live cross-domain connection audit findings, see [docs/CLOUDFLARE_MCP_AND_CONNECTIONS.md](docs/CLOUDFLARE_MCP_AND_CONNECTIONS.md).

### Audit skills & read-only audit tool server

The project ships **OpenCode V2 skills** (`.opencode/skills/`) and a **read-only audit MCP server + HTTP/CLI tool surface** for customer-base audits, winners, channel/domain audits, past-posting, sharp wager copying, IP matching, slow feeds and backend errors:

- **Skills**: `telegram-audit-bot`, `audit-customers-winners`, `audit-channels-domains`, `audit-wager-integrity` (each with `SKILL.md` + `references/` playbooks and signal caveats). Open `apps/my-app` in OpenCode to auto-load both skills and the `audit-bot` MCP server configured in `opencode.json`.
- **MCP tools (16, read-only)**: `overview`, `customer_base`, `winners`, `channel_domain`, `wager_issues`, `ip_lookup`, `connection_health`, `slice_analytics`, `player_profile`, `audit_policy`, `lookalikes`, `telegram_command` (allowlisted read-only Telegram bot commands only), `manager_tools_session`, `manager_tools_contract`, `codebase_insights`, `data_inventory`. Served over stdio by `bun run mcp:audit` (`audit-mcp-server.ts`).
- **CLI**: `bun run audit-tools list`, `bun audit-tools-cli.ts call wager_issues '{"category":"slow_feed","limit":10}'` (`audit-tools-cli.ts`).
- **Mini App HTTP (API-key protected)**: `GET /api/tools` and `POST /api/tools/call` (`{"name":"...","arguments":{...}}`). No write-capable tools are exposed.
- **Telegram bot**: `/anomalies [pastpost|copy|ip|slowfeed|errors|all] [player|IP|domain]` (aliases `/anomaly`, `/wagerissues`) with tappable category buttons, plus natural-language group Q&A intents ("past posting on ...", "slow feed spikes", "sharp copycats", "system errors").

Full reference: [docs/AUDIT_SKILLS_AND_TOOLS.md](docs/AUDIT_SKILLS_AND_TOOLS.md).

### Output files

Each run writes to `--out-dir`, default `reports/audit/latest/`:

- `index.html` — dashboard showing summary cards, player candidates, market pricing exceptions, and deterministic issues. Multi-issue event incident clusters list every event with ≥2 flags, expose the top player and rule-code mix, support search/filter/export, inline `Inspect` panels with participating players and sample issues, and exact drilldown controls (`Filter ↓` for event-only; rule-code chips for event + rule code; player filter for event + player) that reset competing filters and pin matching workbench rows.
- `run_summary.json` — counts, input files, analysis window, and issue counts.
- `data_quality_issues.csv` — deterministic payout, odds, settlement, duplicate, odds-movement, field-consistency, metadata, and timestamp issues.
- `player_scores.csv` — every scored player with win/profit Z-scores, q-values, CUSUM persistence metrics, ROI, and flags.
- `winning_player_anomalies.csv` — flagged player candidates only.
- `player_anomaly_evidence.csv` — ticket-level evidence for flagged players, including odds, expected win probability, result, and per-ticket Z contributions.
- `agent_summary.csv` — agent rollup with player/ticket counts, P&L, win/profit Z-scores, flagged-player counts, and top flagged player.
- `report_reconciliation.csv` — player-by-player comparison of ticket-level rollups against `users-report` rows, including profit, risk, bet, toWin, wager-count and leg-count differences.
- `reconciliation_diagnostics.csv` — for each reconciliation mismatch, compares event-start, calc-time, log-time, and result-time bases and suggests a cause hint.
- `player_forensics.csv` — deep player profile metrics: live-bet share, straight/parlay mix, profit excluding largest win, top-win share, win streaks, stake concentration (HHI), median odds, IP count, user groups, and flagged-peer counts.
- `player_odds_buckets.csv` — flagged-player performance split into `<=1.5`, `1.5-2`, `2-3`, `3-5`, and `>5` odds buckets.
- `account_linkage.csv` — flagged-player linkage context from shared IPs and user-group memberships, plus suspected-bot flags.
- `player_statistics.csv` — exact Poisson-binomial win-rate p-values/q-values against the break-even implied-probability null, plus deterministic bootstrap 95% ROI confidence intervals.
- `summary_reconciliation.csv` — sport/market-segment comparison of allocated ticket rollups against `summary-report` rows, including profit and leg differences.
- `replay_snapshots.csv` — chronological player-cutoff dataset with lookback features and realized future-window outcomes for model training and backtesting.
- `replay_events.csv` — cutoff-by-cutoff replay performance: alerts, future profit/ROI, baseline ROI, lift, and precision.
- `replay_alerts.csv` — per-alert replay detail with lookback metrics, pattern flags, and realized future outcomes.
- `pattern_catalog.csv` — frequency, profit, and ROI statistics for every detected behavior pattern.
- `player_patterns.csv` — per-player pattern features and flags.
- `prediction_model.json` / `prediction_backtest.csv` / `prediction_backtest_summary.json` — pattern-lift prediction model and temporal holdout results.
- `snapshot_prediction_model.json` / `snapshot_prediction_backtest.csv` / `snapshot_prediction_backtest_summary.json` — L2 logistic model trained on replay snapshots, with temporal backtest metrics.
- `player_predictions.csv` / `snapshot_player_predictions.csv` — predicted probability of positive next-window ROI, expected lift, and top drivers.
- `dossiers/index.html` and `dossiers/<player>.html` — per-candidate forensic dossiers with profile metrics, odds buckets, linkage context, and largest ticket evidence.
- `market_pricing_scores.csv` — all tested sport/market/period segments.
- `pricing_exceptions.csv` — market segments that pass the pricing-exception thresholds.

### Scoring method

The current scorer is deliberately conservative because historical closing-line snapshots are not yet included in the exports.

- Tickets are grouped by `betGroupId`; each bet group is one ticket and its legs are retained individually for market/sport attribution.
- Only settled binary tickets are scored: `state = 2`, not free, not reversed, and final result equal to either full loss or full win. Pending, partial, cashout, and half-win bets are excluded from Z-score screening.
- The break-even null probability for a ticket is `p = 1 / finalDecimalOdds`. This already includes bookmaker margin, so beating it is stronger evidence than beating a true no-vig price.
- Player metrics:
  - expected wins: `sum(p)`
  - win-rate Z-score: `(wins - expectedWins) / sqrt(sum(p * (1 - p)))`
  - profit Z-score under the zero-EV break-even null: `actualProfit / sqrt(sum(bet^2 * odds^2 * p * (1 - p)))`
  - CUSUM persistence: positive standardized win and profit residuals accumulated chronologically, with peak divided by `sqrt(tickets)` to produce `cusumWinRatio` and `cusumProfitRatio`.
- Benjamini–Hochberg q-values control false discovery across tested players and market segments. Alerts are triage candidates, not proof of wrongdoing.
- Market scoring uses only single-leg straight tickets so that parlay odds do not contaminate an individual market's price statistics. It groups by report sport group, market category, market, and period group, and reports realized hold, win-rate Z, profit Z, and house P&L.

### Report reconciliation

When a users-report snapshot and a report window are available, the pipeline independently rolls up ticket history using the report allocation rules:

- include non-free tickets with any leg `eventStartTime` in the report window;
- `risk = sum(group bet)`;
- `bet = sum(min(group bet, group toWin))`;
- `toWin = sum(group toWin)`;
- `houseProfit = sum(-groupResult)`;
- `wagerCount = sum(n * round(10000 / n) / 10000)`;
- `legCount = sum(n)`.

It compares those totals per `partnerUserId` against the sum of users-report rows. When event-start totals do not match, the reconciler re-rolls the player on calc-time, log-time, and result-time bases; an exact match on one of those bases is recorded as `timing_basis_matched:<basis>` rather than a hard mismatch. Remaining mismatches are written to `report_reconciliation.csv` and summarized in `run_summary.json` and the dashboard. `reconciliation_diagnostics.csv` then re-rolls ticket totals under event-start, calc-time, log-time, and result-time bases to classify likely causes such as settlement-time filtering, extra report legs, missing raw tickets, or mixed time bases.

### Deep forensics and linkage

For flagged candidates the pipeline additionally computes:

- live vs pre-match ticket share;
- straight vs parlay mix;
- profit excluding the single largest win and top-win concentration;
- longest/current win streaks;
- stake concentration (Herfindahl index);
- odds-bucket performance using the break-even implied-probability null;
- account linkage via shared IPs and `userGroupId`, including other flagged players in the same cluster;
- suspected-bot flags from the raw export.

Per-candidate HTML dossiers are written under `reports/audit/latest/dossiers/` with the largest ticket evidence and linkage context.

### Exact statistics

For every scored player the pipeline also computes:

- an exact one-sided Poisson-binomial p-value for observed wins against the break-even probabilities `p_i = 1 / finalOdds`;
- Benjamini–Hochberg q-values over players meeting the minimum ticket threshold;
- a deterministic 500-resample bootstrap 95% ROI confidence interval.

The exact test is especially useful for small samples where normal approximations are weak.

### Summary-level reconciliation

When a summary-report snapshot and report window are available, the pipeline allocates every ticket across its legs using the report formulas and aggregates by sport, market category, and market. It then compares those segment totals with `summary-report` rows and writes differences to `summary_reconciliation.csv`. As with player reconciliation, segments that match on calc-time, log-time, or result-time are recorded as timing matches instead of hard mismatches. This catches market-mapping and segment-aggregation problems that player-level reconciliation can miss.

### Independent settlement oracle

The settlement oracle independently reconstructs expected outcomes from `eventResult`, line, selection key, and market metadata:

- 3-WAY, DOUBLE CHANCE, 2-WAY, DRAW NO BET
- TOTAL and SPREAD
- TEAM 1 TOTAL and TEAM 2 TOTAL
- ODD EVEN, EXACT TOTAL, EXACT TEAM 2 TOTAL
- EXACT MARGIN, EXACT SCORE, WINNING MARGIN (decoded from `k` key encodings)
- HALFTIME FULLTIME (`1/1`, `X/2`, etc.)
- BOTH TO SCORE and WILL THERE BE A DRAW
- SET SPREAD and SET TOTAL
- HIGHEST SCORING PERIOD and TOTAL POINT BANDS

Sport-aware handling includes regulation-time settlement for soccer, set/game or point/round totals for tennis/volleyball/e-sports, signed-score parsing for golf match markets, and final-score parsing for standard team sports. Quarter (`.25`/`.75`) totals and spreads are settled as split lines; half-win and half-loss results map to the exported binary win/loss flag. It compares expected win/loss/push with exported `isWin`, reports coverage by market, and skips unsupported formats (player props, corners/cards where the feed only says `settled directly`, outrights, and unparseable periods).

A central registry (`src/audit/market-registry.ts`) classifies every `marketTemplatesById` entry using domain fields such as `behavior`, `isTotal`, `isSpread`, `isMoneyLine`, `isThreeWay`, `isPlayerProp`, and `hasFigure`. Specific settlement rules override generic behavior rules where needed. Markets that cannot be reconstructed from `eventResult` are explicitly marked with the external feed they require.

Reference run: **46,160 of 48,968 settled legs covered (94.3%) with 0 mismatches across 21 directly reconstructed market kinds**, with **83 observed markets** tracked in the registry (**33** with registered rules; **50** require external stat/period/settlement feeds).

Period-specific markets are resolved from event segment scores with sport-aware aggregation: soccer and college-basketball halves, basketball/football quarters, hockey regulation periods, baseball innings, plus overtime-aware second-half logic. Quarter/integer split lines and signed golf score formats are also reconstructed.

### CLV and price movement

If `price-snapshots-*.json` or bundle `priceSnapshots` are present, the pipeline computes offered-vs-closing CLV and expected value. Without a supplied no-vig probability it falls back to `1 / closingOdds` and labels those rows explicitly. For all legs it also computes an opening-to-accepted odds movement proxy from `fVal` and `fVal_new`; live-bet movement is not equivalent to closing-line value.

### Replay and predictive artifacts

The pipeline runs a chronological replay over daily cutoffs. At each cutoff only tickets settled by then are used for scoring; future tickets placed in the next horizon (default 2 days) are used solely for evaluation. It writes per-cutoff performance, per-alert outcomes, and all observable player-cutoff snapshots.

Two predictive artifacts are produced:

1. A pattern-lift model over binary behavior flags with a temporal 70/30 holdout.
2. An L2-regularized logistic regression trained on replay snapshots using numeric features (ticket count, lookback ROI, win/profit Z, CUSUM ratios, avg odds, live/parlay share, market concentration, stake HHI, win streak) plus pattern flags.

The temporal backtest reports AUC, precision/recall at 0.5, Brier score, and average predicted vs actual. Because the current history is short (roughly two weeks), these metrics are directional and should not be treated as a production-grade forecast; they improve as the observation period grows and closing-line features are added.

### Deterministic checks

The pipeline checks for:

- invalid settled final odds, negative `toWin`, or non-positive stakes;
- `toWin` not matching `stake * (finalDecimalOdds - 1)`;
- ticket final odds not matching the product of leg odds;
- settled profit outside the possible `[-stake, +toWin]` range;
- straight-bet settlement contradictions against `isWin`, allowing full win/loss, half win/loss, and push;
- straight-bet leg `result` differing from the ticket group result;
- parlay settlement contradictions when all legs are binary;
- inconsistent ticket-level fields across legs;
- duplicate ticket numbers across ticket groups;
- duplicate event/market/period legs inside one ticket;
- opening-to-final odds movement greater than 100%;
- missing event metadata and missing settled timestamps.

### Current limitations and next data requirements

- The break-even odds null is not a true no-vig fair-value model. To measure genuine closing-line value, add timestamped pre-bet and closing line snapshots from the pricing feed.
- Settlement checks use the exported outcome flags. To catch grading mistakes independently, ingest official event scores/market definitions and reconstruct expected settlement from the line and market rules.
- The watcher reacts to exported files. `scripts/gslive-collect.browser.js` provides the authenticated browser-side collector; scheduling it requires an authenticated browser session or a server-side credential/session bridge.

### Telegram bot, Mini App & automation

The primary Telegram command center is `bun run bot` (`bot-cli.ts`):

- Interactive Telegram bot for the gsLive + PPM audit engine, with branded command menu and HTML cards.
- Commands include `/start`, `/app`, `/digest`, `/summary`, `/crossdomain` (alias `/connections`), `/customers` (customer audit triage), `/winners` (winner/P&L breakdowns), `/gslive`, `/gsbuilder`, `/fantasy402` (alias `/f402`), `/player [id]`, `/compare A B`, `/dossier [id]`, `/alerts`, `/ppm`, `/chains`, `/cobet`, `/plays`, `/ip`, `/agent`, `/watch`, `/unwatch`, `/watchlist`, `/issues`, `/ev`, `/recon`, `/settlement`, `/patterns`, `/export`, `/runaudit`, `/mcp [status|tools|ask|wiki|call|docs|f402|audit]`, `/profile [ID|multi|clv|ev|latency|exact <id>]`, `/slices [dimension] [filter]`, `/policy [profile|compare]`, `/group`, `/domain`, and `/help`.
- Starts the Telegram Mini App server on `MINIAPP_PORT` (default `8787`). Auto-tunnel provider is selectable via `MINIAPP_TUNNEL_PROVIDER`: `cloudflare` (native `cloudflared` Quick Tunnel `*.trycloudflare.com` first, SSH fallback; default in `.env.example` for up-to-date `cloudflared` binaries) or `ssh` (`localhost.run` `*.lhr.life` first, Quick Tunnel fallback — set in this machine's local `.env` because its installed `cloudflared` `2024.12.2` binary completes QUIC/HTTP2 connector registration but never creates `trycloudflare.com` DNS records, causing public DoH NXDOMAIN). Set `MINIAPP_PUBLIC_URL` / `MINIAPP_AUTO_TUNNEL=false` for a fixed URL or local-only mode.
- Mini App authentication: `bot-cli.ts` always runs with an API key — `MINIAPP_API_KEY` if set, otherwise a persistent random key auto-generated in `data/miniapp-api-key.txt` (gitignored). It automatically appends `api_key=` to Telegram `web_app` deep links and the menu button while the Mini App JS sends `x-api-key` on API requests and appends keys to report links. `/api/*` and `/reports/*` return `401` without a valid key on both the public tunnel and LAN; the static HTML shell `/` loads so Telegram WebApp JS can run. Programmatic handler tests (`createMiniAppFetchHandler`) stay unauthenticated unless `apiKey` or `MINIAPP_API_KEY` is supplied.
- `bun run bot:configure` syncs the bot name, short description, full description, command menu, and menu-button fallback on Telegram. `TELEGRAM_BOT_TOKEN` is read from `.env` (gitignored) or the process environment.
- Optional access control: `TELEGRAM_ALLOWED_CHAT_IDS`. Watchlist is stored in `BOT_WATCHLIST_PATH` (default `data/bot-watchlist.json`).
- Group Q&A: add the bot to a group with `https://t.me/securereview_bot?startgroup=audit_qa` (or `/group` for the setup guide). Connected groups are stored in `BOT_GROUPS_PATH` (default `data/bot-groups.json`). Group admins control settings: `/connect open|mentions` toggles response mode, `/domain all|gslive|gsbuilder|fantasy402` sets the default domain for natural-language questions and `/ask` when no domain is named, `/disconnect` removes group Q&A, and `/subscribe` / `/unsubscribe` toggle refresh alerts. `/group` shows the group's current settings and inline controls; Q&A question counts and last activity are tracked per group. In group chats, connect/disconnect/domain/`/mcp` usage is restricted to Telegram admins/creators via `getChatMember`.
- Domain adapter registry: `src/audit/domains.ts` derives `AUDIT_DOMAINS`, `AUDIT_DOMAIN_LIST`, `AUDIT_DOMAIN_VIEWS`, aliases, host/question detection, host rollups, and bot/Mini App metadata from per-domain adapters in `src/audit/domain-adapters/` (`gslive.ts`, `gsbuilder.ts`, `fantasy402.ts`). Each adapter declares domain metadata, views, rollup keys, bot command hints, Mini App chips/metrics, typed `branding` (`DomainBranding`: `#RRGGBB` template-literal `HexColor` fields `accent`/`surface`/`badgeBg`/`badgeText`/`textOnAccent` plus `shortTag` and `tagline`, validated by `isHexColor`), optional `playerUrl` deep-link hook (for fantasy402 `https://fantasy402.com/manager.html?player=<id>` instead of Manager Tools hash routes), and rollup hooks (`rollup` / `snapshotRollup`). `resolveDomainBranding` / `getDomainBranding` (alias-aware) and `AUDIT_DOMAIN_BRANDING` produce `ResolvedDomainBranding` (adds `cssGradient`, enforces WCAG AA ≥ 4.5:1 contrast, and enforces `mode: 'dark'` until `data-domain` markup lands on `.domain-card`); these are also exported from `index.ts`. A master tri-color icon (`renderAppIconImage`: three ascending domain-colored bars on dark slate) is served at public `GET /brand/icon.png` / `/brand/icon.webp` (ETag/304 cached) and used as the Mini App `<link rel="icon">`, PWA web manifest icons (`GET /manifest.webmanifest`, with `theme-color` and `color-scheme` metadata), and header logo. `bun run bot:avatar` (`scripts/publish-brand-avatar.ts`) renders a 512×512 PNG to `data/brand/app-icon-512.png` and uploads it as the Telegram bot profile photo via `setMyProfilePhoto` (`-- --dry-run` renders locally without calling Telegram). Native `Bun.color` powers RGB channel mixing (`{rgb}`) and truecolor ANSI accents (`ansiPaint` via `'ansi-16m'`, shown on `audit-cli --help` registered domains in TTY terminals); `renderDomainBadgeImage` / `rgbChannels` / `ansiPaint` are also exported from `index.ts`. Bot domain commands, group `/domain` options and buttons, `/api/domains` (`emoji`, `chipLabel`, `branding`, `dossierIndexPath`, `metrics`, `views`), and public cached `GET /brand/domains/<id>.png|.webp|.jpg?size=<32-1024>` domain badge images (procedurally rasterized from brand palettes, encoded through native `Bun.Image` for PNG/WebP/JPEG sizing, served with `ETag`/`304` caching and `Cache-Control`, embeddable in `<img>` without an API key), Mini App domain chips/catalog cards (accent borders, brand tag pills, taglines via validated hex colors), and dashboard domain cards are registry-driven. The Mini App renders a per-domain catalog with live stats and view deep links, and exposes it at `GET /api/domains`; `GET /api/summary` and `GET /api/health` include `updatedAt` from the snapshot `run_summary.json`.
- **Fantasy402 domain & cross-domain connections**:
  - Live bridge: `src/audit/fantasy402.ts` pulls `/api/live-wagers?source=auto`, `/api/live-bets?source=auto`, and `/api/kpis` from `FANTASY402_BRIDGE_URL` (default `https://dashboard.bookdeskops.com`), caches them atomically in `data/fantasy402/live-bundle.json` (`AUDIT_FANTASY402_DIR` / `FANTASY402_DIR` overrides), and normalizes Buckeye **cents to dollars**. If the bridge is placed behind Cloudflare Access later, `FANTASY402_CF_ACCESS_CLIENT_ID` / `_SECRET` (or `CF_ACCESS_CLIENT_ID` / `_SECRET`) are sent automatically.
  - Counted book risk excludes `writer = 'alert'` and `writer = 'blocked'` ticker rows (matching the bridge's `summary.risk` accounting). Cross-domain writer tickets (`writer = 'gslive'` / `'gsbuilder'`) measure direct flow from gsLive/gsBuilder into fantasy402.
  - Cross-domain analysis: computes fantasy402↔gsLive, fantasy402↔gsBuilder, gsLive↔gsBuilder and 3-way account overlaps, agent overlaps, and resolves fantasy402 rule flags (`clone_bet`, `batch_replay`, `opposite_sides_*`, `velocity_*`) back to `customerId` via `wagerNumbers` to find accounts flagged on multiple books. Also surfaces bridge job status, `GATE-*` / `GATE-WL-*` pass/fail/skip counts, R2 SLA feed freshness, and WebLog signals.
  - Bot views: `/fantasy402 [wagers [gslive|gsbuilder|flagged|overlap]|flags [rule|player]|pending|links|bridge|refresh]`, `/crossdomain [infra]` (alias `/connections`), `/crossdomain infra` (with 🔄 Run Live Infra Audit button). In Telegram, `/fantasy402 refresh` and inline buttons refresh live data without re-running the heavy gsLive model pipeline.
  - Outputs (`writeAuditOutputs`): `fantasy402_summary.json`, `fantasy402_wagers.csv`, `fantasy402_players.csv`, `fantasy402_flags.csv`, `cross_domain_audit.json`, `cross_domain_connections.csv`, `fantasy402/index.html`, and `cloudflare_connection_audit.json` (from `/mcp audit` or `bun run mcp -- audit`). Main dashboard `index.html` domain cards and description are registry-driven and include Fantasy402.
  - Sibling sub-account context: fantasy402 customers sharing a base handle stem with differently suffixed IDs on gsLive/gsBuilder (e.g. `ST117_1` vs `ST117_0`) surface `siblingIds` in `/player` and `siblingLinkCustomers` in rollups **as context only** — `_0`/`_1` sub-accounts are never merged into exact overlap counts or P&L.
  - Mini App: domain chips and catalog cards include Fantasy402, Overview shows a Cross-Domain Audit & Connections card, profiles/issues source chips include Fantasy402, player drawer shows Fantasy402 live open risk & tickets, and APIs expose `GET /api/fantasy402` (`view`, `writer`, `filter`, `q`), `GET /api/cross-domain`, and `POST /api/fantasy402/refresh` (protected by `MINIAPP_API_KEY` when set).
- **Cross-domain customer audit (`/customers`, `src/audit/customer-audit.ts`).** Joins five customer-level sources into a single triage table: R2 `customer-patterns/latest.json` (styles, CLV bps, sharpAxis, rings, handle/net), R2 `wagers-by-state/latest.json` (settlement rollup diagnostics), live fantasy402 ticker (`playerId` open risk, ALERT/BLOCKED writer ticket counts, cross-writer tickets, resolved rule flags such as `clone_bet`, `batch_replay`, `opposite_sides_*`), gsLive statistical severity + `player_betlog_meta` (throttle template, `profileSwitched`, `suppRejectedLegs`, `regradeClawbackLegs`, ring cluster), and gsBuilder player severity + `qualificationChannels` (`ev_hunter`).
  - Rules (`CUSTOMER_RULE_INFO`): `book_alert_clean_elsewhere` (F402 ALERT/BLOCKED tickets while **active on and unflagged at low/med/high on gsLive and/or gsBuilder** — cross-book blind spot), `f402_alert_only_unlinked` (F402 ALERT/BLOCKED on accounts **absent from both gsLive & gsBuilder** — 8 pts context weight, never claimed as "clean elsewhere"), `cross_domain_flagged` (2+ domains flagged at low/medium/high or carrying F402 **customer-targeted** rule flags), `closing_line_sharp` (sharp styles or CLV ≥ 300 bps corroborated by sharpAxis ≥ 50), `ring_cluster_member` (R2 `ringClusterId` or gsLive ring — namespaces shown separately), `cross_domain_unthrottled` (sharp/high/med signal with `unthrottled_sharp` gsLive template or ≥2 cross-writer F402 tickets), `f402_opposite_side_flags`, `f402_clone_or_replay`, `settlement_or_profile_anomaly` (`profileSwitched`, ≥8 supp rejections, or ≥12 regrades — top-tail outliers only), `statistical_edge_gslive`, and `ev_hunter_ppm`. Scores sum (cap 100) into tiers `high` (≥50), `medium` (25–49), `watch` (10–24), `none` (<10). **Tiers are triage priority for manual customer review, not proof of wrongdoing.** Risk-weighted volume (`volumeDiffers` / `volumeMismatches`, displayed as `Risk-weighted volume ≠ stake (normal math)`) is normal pricing math and never drives customer or cross-domain flags.
  - Explicit source staleness & data-quality checks: customer-patterns age (`generatedAt` vs `uploaded`) is tracked in `summary.customerPatternsStale` and `sourceWarnings` (older than 60 min raises a stale notice on cards and HTML). **Stale snapshots fail closed**: once older than 60 min (or missing/invalid `generatedAt`), `closing_line_sharp`, the pattern-side `ring_cluster_member`, and the CLV-sharp path into `cross_domain_unthrottled` award no points; historical `cpStyles`/`cpSharpAxis`/`cpClvBps` stay on the row as context and the warning says scoring is suppressed until a fresh snapshot is loaded. A fresh snapshot (`generatedAt` within 60 min) scores normally. `analyzeCustomerPatternsQuality` checks for hard `betCount` ceilings (detected cap 16) and `holdPct` vs `netUsd`/`handleUsd` reconciliation (44/50 non-null rows fail — see `cpPnlConsistent`/`cpBetCountCapped` CSV columns); non-reconciling `netUsd` is never rendered as dollar P&L. Settlement rollup coherence counters (`winResultNonPositive`, `loseResultNonNegative`, `gradeLagMinutes`) are labeled as rollup-basis diagnostics to inspect, not proven misgrades.
  - Bot & Mini App: `/customers [high|medium|watch|all|alerts|f402-only|cross|sharp|rules|agents|agent <NAME>|pipeline|refresh|<customerId>]` with inline buttons (`cmd:customers ...`, `cust:` callbacks), `/player` customer-audit score line and button, group Q&A intents, `customer_audit_summary.json`, `customer_audit.csv`, `customer_audit/index.html` exports (`/export customer-audit`, `customer-audit-summary`, `customer-audit-html`). Mini App Profiles tab has a `🧾 Customer Audit` chip with tier/rule filter chips (incl. `Blind Spots` and `F402-Only`) and player drawer audit card; APIs: `GET /api/customers` (`tier` default `active` — defaults to `all` when `rule` or `agent` is given, plus `rule`, `agent`, `q`), `GET /api/profiles?source=customers&channel=...`, `GET /api/player/:id` (`customerAudit`), `POST /api/customers/refresh` (all protected by the Mini App API key).
- **Pattern & audit scope conventions (corrected in pass 4).**
  - "Flagged" in cross-book and player-flag summaries means gsLive/PPM `low`/`medium`/`high` severity (matching `player_alerts.csv`) plus F402 **customer-targeted** rule flags (`clone_bet`, `batch_replay`, `opposite_sides_*`, `velocity_customer`, `period_order_anomaly`, etc.). `velocity_market` is a market-level flow surge and is counted separately as `contextFlagsCount` / `contextOnlyFlagCustomers`; F402 `flagsCount` remains total linked flags.
  - `watch` (low-sample hot start or soft channel watch) is **context**, never a cross-domain flag: it does not set `isFlagged` in `/player` or Mini App `🚨 Why Flagged`, does not create `gslive_flagged_overlap` in gsBuilder, and does not trigger `high` `crossDomainSeverity` on fantasy402.
  - Behavioral share patterns (`parlay_heavy`, `favorite_bettor`, `longshot_hunter`, `market_concentrated`, `sport_concentrated`, `single_win_dependent`) require ≥5 tickets; `stake_concentrated` requires HHI ≥ 0.34 and ≥1.6× the uniform-stake baseline (`1/tickets`); `scoring.ts` `single_win_dependent` requires ≥5 tickets.
  - gsBuilder `ev_hunter` channel and `positive_ev_hunter` flag require positive net book EV (`evSum > 0`); `low_leg_high_z` bursts (5–9 legs) are capped at `watch`; `stat_edge` maxZ branches require `topWinShare <= 0.75` so single big-odds hits don't create `stat_edge`.
  - `betlog-meta.ts` `unthrottled_sharp` requires `low`/`medium`/`high` severity + profit + ≥5 live legs (no `watch` or ring-only `none` accounts); `microstructure.ts` `collar_evasion_ring` requires ring membership + ≥4 tickets + `maxLimitShare >= 0.4`, and `uncollared_sharp` / `crossPlatformSharpOverlap` exclude `watch`-only severity.
  - Live & batch refresh: batch `runAudit` builds customer audit offline from cached `data/fantasy402/customer-patterns.json` and `wagers-by-state.json` in `fantasy402Dir`. Live `bot-cli.ts` pulls those R2 objects via `bookdeskops` MCP `r2_get_json_report` (`CUSTOMER_AUDIT_REFRESH_MS`, default 10 min) into `fantasy402Dir` and rebuilds customer audit in memory on every fantasy402 live bridge refresh (every `FANTASY402_REFRESH_MS`) so F402 ALERT writer counts stay current without re-downloading R2 snapshots every minute.
- **Single-instance Telegram polling lock (`src/bot/instance-lock.ts`).** Prevents `409 Conflict: terminated by other getUpdates request` when both runners share `TELEGRAM_BOT_TOKEN`. Both write/read a heartbeat lock at `data/telegram-poller.lock.json` (gitignored) and verify PID liveness and process command lines:
  - `bot-cli.ts` runs in **`takeover`** mode: if an older verified `bot-cli.ts`/`bot.ts` poller holds the lock, it stops that verified bot process tree (never touching protected system processes such as system `cloudflared ... tunnel run --token` services or unrelated binaries; stale PIDs reused by non-bot processes are never killed) and takes ownership.
  - `bot.ts` / `src/bot/telegram-bot.ts` (`bot:automation`) runs in **`refuse`** mode: if another live poller holds the lock it logs the reason and exits without polling `getUpdates`. Lock files are removed on clean release/exit and only when still owned by that process instance.
- **Winners & P&L breakdowns (`/winners`, `src/audit/winner-breakdowns.ts`).** Long-format `winner_breakdowns.csv` + `winner_breakdowns_summary.json` + interactive `winner_breakdowns/index.html` across 9 non-duplicative dimensions: `domain`, `channel`, `betType`, `subSport`, `marketId`, `subSport_betType`, `channel_betType`, `channel_subSport`, `subSport_marketId` (every row carries `domain` and coordinate columns so cross-domain merging of channels/marketIds never happens implicitly).
  - **Basis discipline (`metricScope` / `unitBasis`):** `settled` rows have `winRate = wins/(wins+losses)` and `bookHoldPct = -playerNet/risk`. `gsLive` uses `isScorableTicket` (non-free settled win/loss tickets — `ticket` basis for channel/betType; `leg_allocated` even `1/legCount` share of ticket risk & net for marketId/subSport slices so parlay stakes never multiply); `gsBuilder` uses settled `win`/`lose` legs (`leg` basis — `push`/`cancel`/`reject`/`cashout`/`half` excluded from win rate). `sampleFlag = 'small_sample'` when settled `count < 20`.
  - **Channel scoping per domain:** fantasy402 = ticket writer (`internet`, `alert`, `gslive`, `gsbuilder`, `blocked`); gsLive = `in_play` vs `pregame`; gsBuilder = **exclusive primary player qualification channel** (priority `stat_edge` > `ev_hunter` > `high_persistent_profit` > `low_leg_high_z` > `gslive_flagged_overlap` > `near_threshold_z`) so channel slices sum exactly to domain totals.
  - **fantasy402 open liability vs missing settled feed:** no settled F402 win/loss feed is captured upstream (`getBetTicker` live wagers are open; `live-bets` is `/Report/Pending` open liability). F402 rows use `metricScope='open_liability'` with `winRate`/`riskUsd`/`playerNetUsd`/`bookHoldPct` blank (never fabricated) and separate `openTickets`/`openRiskUsd`/`openToWinUsd` columns. F402 open rows are also refreshed in memory on every live 60s bridge pull.
  - **Sub-sport labels:** gsLive `leagueName` and gsBuilder `league` are both league-level (`NFL`, `COLLEGE FOOTBALL`, `NBA`), enabling `subSportComparison` side-by-side; F402 ticker legs only carry sport families (`FOOTBALL`), so F402 NFL/College-level liability comes from the separate `f402PendingBySubSport` table (`/Report/Pending` `bySubSport`, cents→dollars) and is not conflated with league labels. Also surfaces independent R2 `wagers-by-state` state totals (`win`/`lose`/`push`/`pending`/`other`) with its own window labeled.
  - Surfaces: `/winners` subcommands + inline buttons, group Q&A intents, `/export winner-breakdowns|winner-breakdowns-summary|winner-breakdowns-html`, `GET /api/winners` (`dimension`, `domain`, `channel`, `betType`, `subSport`, `marketId`, `q`, `sort=risk|net|winrate|hold|count` with `n>=20` filter on `winrate`, `limit`), and a `🏆 Winners` breakdown explorer at the top of the Mini App `⚡` tab.
- **Cross-domain player profiling & slice analytics (`/profile`, `/slices`).** Joins gsLive (pro-rata ticket stake/P&L), gsBuilder/PPM (leg stake/P&L, model EV, uncorrelated edge), and Fantasy402 (open ticker liability only — settled W/L never fabricated) into canonical handle identities (merging `_0`/`_1` sibling suffixes for context while `/profile exact <id>` keeps accounts separate). Separates gsLive opening-to-accepted slippage bps, PPM model EV bps, pipeline price-snapshot CLV, and R2 `customer-patterns` measured CLV bps.
  - `/slices [dimension] [filter] [limit=…] [offset=…|page=…]` slices by 19 dimensions (`sport`, `subSport`, `period`, `periodGroup`, `market`, `marketKind`, `marketId`, `betType`, `profile`, `agent`, `sport_period`, `subSport_period`, `market_period`, `marketKind_period`, `market_subSport`, `player`, `player_sport`, `player_period`, `subSport_market_period`) with inline sort buttons, CLV/latency views, and Prev/Next page buttons (page size default 12, max 50 per Telegram card).
  - `/profile [ID|top|multi|clv|ev|latency|exact <id>]` renders canonical multi-book player profiles and leaderboards (leaderboards accept `limit=`/`offset=` and show Prev/Next buttons). `/profile compare <A> <B> [C…]` (aliases `vs`, `cmp`, optional `exact` keyword) renders a monospace side-by-side table of legs, win%, net P&L, ROI, open risk, gsLive latency p50/p90 & bypasses, slippage, PPM EV and measured CLV plus shared agents, with per-player drill-down and exact/merged toggle buttons. Group Q&A routes profiling/slice questions here.
  - Outputs: `profiling_summary.json`, `player_profiles.csv`, `slice_breakdowns.csv`, `profiling_legs.json` (cached leg store); exports via `/export slice-breakdowns|player-profiles|profiling-summary`. Read-only MCP/CLI audit tools expose profiling and slice queries (`src/audit/audit-tool-definitions.ts`).
  - HTTP APIs (all Mini App API-key protected): `GET /api/slices` (`dimension`, `domain`/`scopeDomain`, `sortBy`, `sortOrder`, `minCount`, `limit`, `q`, plus `agent`, `sport`, `subSport`, `period`, `market`, `marketKind`, `marketId`, `betType`, `profile`, `playerId`, `includeSiblings` filters), `GET /api/profiling` (`mode`, `domain`, `q`, `limit`, returns summary + canonical profile rows), and `GET /api/profile/:id` (`siblings=false` for exact-only view). Both list endpoints support `offset` with raised `limit` ceilings (up to 5,000 rows), and `GET /api/profiling?ids=A,B,C` (up to 50 IDs) returns full `player_profile` records in batch. The Mini App Profiles view embeds a 19-dimension slice explorer and the main HTML dashboard links to `index.html#profiling`.
- Adding a domain: run `bun run audit -- new-domain <id> --label "Label" --host host --origin https://host --aliases "alias1,alias2" --accent "#38bdf8"` or `bun scripts/new-domain.ts <id> ...` (add `--dry-run` to preview; see `--help`). `--accent` (`#RRGGBB`, validated) derives a full dark-theme `branding` palette (surface/badge tints, contrast-safe `textOnAccent`, `shortTag`/`tagline`) via `buildScaffoldBranding`. The scaffold creates `src/audit/domain-adapters/<id>.ts`, a matching adapter test, and registers the adapter between the marker blocks in `src/audit/domains.ts`. Implement domain-specific rollup/analysis hooks, wire any pipeline input loader/collector metadata, add custom bot sub-view routing if needed, then run `bun run verify`.
- The Mini App server binds loopback by default: `MINIAPP_HOST=127.0.0.1`, `MINIAPP_PORT=8787`. Set `MINIAPP_HOST=0.0.0.0` explicitly if LAN access is needed (and allow the port through the firewall); the public tunnel already reaches the loopback listener. CORS is enabled via `MINIAPP_ALLOWED_ORIGIN` (default `*`). Key auth on `/api/*` and `/reports/*` is always enabled in `bot-cli` via `MINIAPP_API_KEY` or the auto-generated `data/miniapp-api-key.txt`.
- Connection registry: `GET /api/connections` (API-key protected) reports `hostname`, `port`, `localUrl`, discovered `lanUrls`, `publicUrl`, `websocketPath`, active WebSocket client count, API-key requirement, and CORS origin.
- Live event stream: `WS /ws?api_key=<key>` (also accepts `x-api-key`) provides a Bun-native pub/sub channel. On connect it emits `{type:"connected",channel:"audit",clients}`; clients can send `{"type":"ping"}`, `{"type":"status"}`, `{"type":"subscribe","channel":"audit"}`, or `{"type":"unsubscribe",...}`. Audit reloads broadcast `audit_reloaded`, F402 refreshes broadcast `fantasy402_refreshed`, and customer-audit refreshes broadcast `customer_audit_refreshed` with `{loadedAt,serverTime}`.
- On Windows, allow the port through the firewall from an elevated shell if LAN access is needed: `netsh advfirewall firewall add rule name="Betting Audit MiniApp" dir=in action=allow protocol=TCP localport=8787 profile=any`.

For unattended input monitoring and post-refresh alerting, run `bun run bot:automation` (`bot.ts`):

- Every `AUDIT_AUTO_REFRESH_MS` (default `60000`), it fingerprints the audit data directory and PPM files and reruns the audit when inputs change.
- It diffs persisted automation snapshots (`automation_state.json`) and sends HTML alerts to `TELEGRAM_ALERT_CHAT_IDS` (falling back to `TELEGRAM_ALLOWED_CHAT_IDS`) for new issues, alerts, settlement/reconciliation mismatches, pricing exceptions, PPM issues, or a blocked reconciliation gate.
- `TELEGRAM_MINIAPP_URL` / `MINIAPP_URL` and `/miniapp` expose the Audit Mini App from this runner as well.

## Benchmarks & enforced quality baselines

- **Benchmark harness** (`bun run bench` to report, `bun run bench:check` to gate, `bun scripts/benchmark.ts --write-baselines` to ratchet after improvements): uses a deterministic synthetic store (20,000 `ProfileLeg` records + multi-thousand-row CSVs in a temp dir) so it runs identically on developer machines and clean clones. Measures store load, three `aggregateSlices` modes (`player` netUsd sort, `subSport_market_period` composite, `latencyP90` sort), `lookalikes` queries, policy tier simulation, and `Bun.Archive` ZIP creation; budgets and baselines are stored in `benchmarks/baselines.json` and `bench:check` is part of `bun run verify` (exceeding a budget fails verify).
- **Slice engine optimization**: `aggregateSlices` now selects top-N buckets on cheap accumulators first for `netUsd`/`winRate`/`riskUsd`/`legs` sorts before materializing quantile/top-player objects, and computes latency median/p90/max from a single sorted array (removing duplicate `medianOf` and array-spread `Math.max` work). Measured on the deterministic fixture: `player` netUsd p50 **53.47 ms → 32.95 ms (−38%)**, composite **79.58 → 44.62 ms (−44%)**, latency-sort **54.62 → 40.26 ms (−26%)**.
- **Real LCOV coverage gate (replaces decorative config)**: Bun 1.5's `bunfig.toml` `coverageThreshold` was empirically a no-op in this build (`line = 99` still exited 0). It is removed; `test:coverage` now writes `coverage/lcov.info` and runs `scripts/check-coverage.ts`, which parses `LF/LH/FNF/FNH` and fails verify if line coverage drops below `minLinePct` (75%) or function coverage below `minFunctionPct` (77%) — floors that pass both local runs with snapshots (~82%) and clean clones without snapshots (~77–79%).
- **Fail-fast loading & no silent fallbacks**: a corrupt JSON report file present on disk now throws `Corrupt JSON report <path>` (with `cause`) rather than being swallowed into an empty default dashboard (absent optional files still load cleanly). Removed hardcoded `C:/Users/bobby/Downloads` default paths; default input dir is portable `data/raw`, and explicit `AUDIT_DATA_DIR` / `AUDIT_GSBUILDER_DIR` env overrides are honored verbatim instead of being silently ignored when the directory does not exist yet.

## Codebase & naming map artifact

- **Remote image → WebP native transcoding with SSRF/bomb guards** (`src/core/image-webp.ts`): `fetchImageAsWebp(url, options)` runs your Bun pattern (native `const bytes = await res.bytes()` — `Response.bytes()` returning `Uint8Array` directly, no `arrayBuffer()` copy wrapper — then `const webp = await new Bun.Image(bytes, { maxPixels: 4096 * 4096 }).webp().bytes()`) and verifies output via `new Bun.Image(webp).metadata().format === 'webp'`. Hardened defaults (fail loudly, never fall back): HTTPS required unless `allowHttp`, embedded credentials and private/loopback/CGNAT/link-local metadata hosts (`127.*`, `10.*`, `192.168.*`, `172.16-31.*`, `169.254.*`, `100.64-127.*`, `localhost`, `.local`/`.internal`, `::1`, `fc/fd`/`fe80`) rejected before fetch unless `allowPrivateHosts`, `redirect: "error"` prevents public→internal redirect SSRF, `AbortSignal.timeout` (`10s` default, composed via `AbortSignal.any` when caller signal passed), compressed `maxBytes` cap (8 MiB default, checked on both `Content-Length` and buffered bytes), and `new Bun.Image(bytes, { maxPixels })` (`4096*4096` pixels default vs Bun's ~1 GiB default, checked before pixel allocation to block decompression bombs — verified `Error: Image: input exceeds maxPixels limit`). Optional exact pixel resize (`width`/`height`) precedes `.webp({ quality })`. Covered by offline mock-fetch tests including `redirect: "error"` and pre-fetch private-IP blocking. Also exported `fetchImageWebpProxyResponse(url, options)` for HTTP proxy routes: runs the native `.webp({ quality: 80 }).blob()` pattern (default `maxPixels: 2048 * 2048`, `AbortSignal.timeout(5_000)`) and returns a ready `Response` — `Content-Type: image/webp` set explicitly on the `Response` (never relying on implicit Blob header inheritance), `x-content-type-options: nosniff` and `cache-control: public, max-age=3600`; blocked/invalid URLs return `400` before fetch, upstream non-OK cancels the upstream body stream (`res.body?.cancel()`) and returns `502` `Upstream error: <status>` with `no-store`, oversized bodies return `413`, and undecodable/over-`maxPixels` images return `422`. Mount it behind the bot's existing API-key auth if exposed publicly (never as an unauthenticated open proxy). Additional SSRF defense-in-depth: `allowedHosts` (exact host or `.parent` suffix match; empty array denies all; enforced even when `allowPrivateHosts` or mocked fetch is set) and a DNS resolved-IP pre-check (`assertHostAllowedForFetch` via `node:dns/promises` `lookup` `all: true` + `net.isIP` and CIDR-accurate `isPrivateOrSpecialAddress` rejecting `0/8`, `10/8`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, CGNAT `100.64/10`, `::`, `::1`, IPv4-mapped `::ffff:<private-v4>`, `fc00::/7`, and full `fe80::/10` range) that rejects a hostname if **any** returned A/AAAA record is private (runs by default on real `fetch`, or on mocked `fetchImpl` when `resolveAddresses` is explicitly injected; 400 pre-fetch in proxy / rejected promise in `fetchImageAsWebp`). DNS-rebinding/TOCTOU protection: after validating all resolved A/AAAA records, `resolveAllowedFetchTarget` returns the validated IP and `buildPinnedFetchRequest` rewrites the outbound request to that IP while preserving the original `Host` header and HTTPS TLS SNI (`tls: { servername }`); `redirect: "error"` remains enforced and the hostname is never re-resolved on connect. A strict `allowedHosts` allowlist is still enforced first and remains the strongest option for untrusted public URLs. Attribution note: Bun docs explicitly document `Bun.Image` `.blob()` and `AbortSignal.timeout(5_000)`; `redirect: "error"`, `res.body?.cancel()` on non-OK, and the `400`/`413`/`422`/`502` status mapping are **our deliberate proxy policy choices** (not claims from Bun docs).
- **Doc-vs-policy attribution for image fetch SSRF notes (explicit correction)**: Bun-documented and locally verified mechanism: per the Bun v1.4.1 release note ("`fetch()` verifies TLS against the URL, not the `Host` header"), a custom `Host` header **is still sent** to the server (confirmed locally via loopback `Bun.serve` — connecting to `127.0.0.1` with `Host: cdn.example` delivered `host: cdn.example`) but **does not affect TLS verification**; connecting to an IP-literal URL while passing `tls: { servername: "<original-host>" }` makes `fetch()` verify the TLS certificate against `tls.servername` (`bun-types` also notes `serverName`/`servername` alias where `serverName` wins if both set). **Our own policy / assumptions — NOT Bun documentation**: the specific CIDR ranges rejected (private/loopback/link-local/metadata/CGNAT and non-unicast ranges — TEST-NET documentation prefixes are not treated as private), rejecting IPv4-mapped IPv6 forms (`::ffff:*`), NAT64 / 6to4 IPv6 handling, and outbound requests pinned to the validated IP with Host + tls.servername (preventing a second socket DNS lookup on connect), `allowedHosts` suffix semantics, using `redirect: "error"` to mitigate private-IP redirects, body-cancel and `400/413/422/502` mapping, the DNS-rebinding / TOCTOU model itself, and whether connecting by pinned IP eliminates rebinding on `fetch()` — Bun's DNS docs (`dns.lookup()`) give **no SSRF guidance**, and Bun docs **do not describe a DNS rebinding race in `fetch()`, do not confirm an IP pin prevents one, and do not document how `fetch()` handles redirects to private IPs**.
- **Bun 1.5 `?inline` runtime loader, CSS keyword `null` guards & release-note checks** (`src/core/asset-inline.ts`): `loadImageInlineDataUri(absPath, expectedMime?)` loads `.webp`/`.png`/`.jpeg` files at **runtime** via `await import(pathToFileURL(p).href + '?inline')` — verified on Bun 1.5 to return real `data:image/webp;base64,...` base64 URLs (unlike the bundler `dataurl` loader's non-base64 output) for both static and dynamic imports, while **`Bun.build` rejects `?inline` (`Bundle failed`)** — so `loadImageInlineDataUri` is for runtime/immutable badge sets (subject to Bun's per-specifier module cache) and `buildInlineBrandAssetMap` remains our bundler-safe path. Validates existence, extension, returned `;base64,` shape, and expected MIME — fails loudly with no fallbacks; round-trip SHA-256 tested against source bytes. Also verified `Bun.color(kw, 'hex')` and `'(rgb)'`/`'{rgb}'` return **`null`** (no throw) for CSS/system keywords `currentColor`, `ButtonText`, `CanvasText`, and `light-dark(#000, #fff)`, and `rgbChannels` therefore throws cleanly on them (unit-tested). Other release-note checks: `Bun.Image`/gzip codec byte outputs vary by Bun version, which our `manifest.json` / `module-map.json` provenance (`bun` version + `revision` + `bun.lock` SHA-256) already turns into drift-gate mismatches across mixed Bun versions (project pinned on Bun 1.5.0); `casObjectKey` always produces non-slash-terminated `.tar.gz` keys (unaffected by S3 trailing-`/` key preservation); `.githooks/pre-commit` already runs `bun lint --no-script --max-warnings=0 --staged --fix` (`--staged` verified in Bun 1.5 CLI help), and `verify` intentionally keeps full `bun check` / `bun lint` rather than `--no-follow-imports`/`--staged` subsets; opt-in `bun run check:no-codegen` (`--disallow-code-generation-from-strings=strict`) passes on both `build-module-map.ts --check` and `audit-tools-cli.ts list` (kept opt-in rather than in `verify` since the live bot server itself wasn't audited under that flag). `Bun.FetchSession` (per-pool TLS/proxy/keep-alive) and `ws.pause()`/`ws.resume()` remain available for future ticker/poller flow-control needs without speculative rewrites now.
- **Bun 1.5 release-note integrations: `Bun.diff` drift previews & inline `base64` brand maps**: `src/core/diff-summary.ts` (`summarizeTextDrift`) uses native `Bun.diff.lines` (jsdiff-shaped `{ value, added, removed }` entries; native `createPatch`/`applyPatch` round-trip also verified) to print compact, line-truncated (`- on disk` / `+ expected`) diff previews on `map:check` and `brand:map:check` failures without touching passing `verify` output. `buildInlineBrandAssetMap` in `scripts/bundle-brand-assets.ts` uses Bun 1.5's `base64` loader (`with { type: "base64" }`) inside an **in-memory `Bun.build` (no `outdir`, zero bundle files written)** to emit ready-to-embed `data:image/webp;base64,...` / `data:image/png;base64,...` strings for Mini App or standalone HTML, verifying SHA-256 of the base64 round-trip against source bytes. Loader behavior measured on Bun 1.5 (runtime vs bundler differ): `with { type: "bytes" }` works at both runtime and bundler (`Uint8Array`, bundled via `Uint8Array.fromBase64`), whereas `dataurl` and `base64` attributes only apply in the **bundler** (at `bun run` they returned a plain file-path string), and the bundler's `dataurl` loader emitted **non-base64** `data:image/webp,<raw bytes>` strings for binary WebP — hence using the `base64` loader + explicit `data:...;base64,` prefix for browser-safe `<img>` sources.
- **Import-attribute `with { type: "file" }` and media `*.d.ts` declarations**: under our `tsconfig.json` (`"types": ["bun"]`), extension-only `.svg`/`.png`/`.webp` imports fail `bun check` with `TS2307` unless declared — added `src/types/assets.d.ts` ambient `string` declarations for common media/font extensions per Bun's `file` loader docs. Alternatively, explicit import attributes (`import p from './package.json' with { type: 'file' }`) override the default loader (returning a path string instead of parsed JSON), are typed as `string` by `bun check` without needing ambient declarations (Bun 1.5 verified), and in `Bun.build` copy content-hashed `naming.asset` files and honor `publicPath` URL prefixes — covered by runtime subprocess, bundler, and `bun check` tests.
- **`file` loader brand bundles (`bun run brand:bundle`) & asset-aware module map**: Bun's `file` loader resolves `import logo from './logo.svg'` to an **absolute disk path** at runtime (`bun run`) and copies + hashes the asset into `outdir` under `Bun.build`, resolving the import string via `publicPath` + `naming.asset` (verified on Bun 1.5: `publicPath: ""` or omitted → `"./brand/<name>-<hash>.webp"`; `publicPath: "https://cdn.example.com/"` → `"https://cdn.example.com/brand/<name>-<hash>.webp"` — `publicPath` concatenates with the `naming.asset` path and does not affect the content hash). `bun run brand:bundle -- [--out-dir <dir>] [--public-path <base>]` exports domain/icon badges, feeds the image files directly as `Bun.build` entrypoints (each emits `kind: 'asset'` and wrapper `kind: 'entry-point'`), strips wrapper `.js` modules, and writes content-addressed `brand/` files plus a portable `manifest.json` (`fileName` relative to bundle dir with no machine paths, bundler-resolved `urlPath`, `bytes`, SHA-256). Also updated `scripts/build-module-map.ts` `isLocalAssetSpecifier` so relative image/font imports (`./logo.svg`, `../icon.png?url`, `.woff2` — which `Bun.Transpiler.scan` reports as `kind: 'import-statement'`) land in `assetRefs` rather than polluting `externalImports` npm package lists.
- **Audit report HTML deep-link, active-nav & favicon polish** (`src/audit/html.ts`, shared via `pageShell` across dashboard, dossier index, and dossiers): embedded 3-bar brand `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,...">` (zero external favicon requests, eliminates `/favicon.ico` 404s and works in saved offline HTML); dynamic `--topbar-h` CSS variable synced via `ResizeObserver` on the wrapping sticky `.topbar` replacing fixed `scroll-margin-top: 64px` (which hid ~61px of anchored sections like `#forensics` behind the measured 125px topbar); and active nav-link highlight (`IntersectionObserver` + `.nav-active` pill underline) tracking deep links and scroll position.
- **Branding Showcase Map artifact & live `/brand/showcase`**: `bun run brand:map` (`scripts/build-branding-showcase.ts`) renders a deterministic, self-contained HTML showcase (`docs/architecture/branding-showcase.html`, base64-embedded native WebP/PNG/JPEG badges — zero external assets) with the master bot brand map, SVG topology linking `@securereview_bot` → all 3 domain brands (`gslive`, `gsbuilder`/PPM, `fantasy402`) → live badge routes, alias mappings, WCAG contrast ratios, palette swatches, and an interactive WebP/PNG/JPEG format switcher comparing real encoded byte sizes. Served live by the bot at `GET /brand/showcase` (public `text/html` brand asset route alongside `/brand/icon.png`, with HEAD/405 handling; 404 with guidance if not generated). Covered by deterministic/contrast unit tests and route tests; listed in `.prettierignore` like other canonical generator outputs.
- **Bun native hex canonicalization and `.image().resize().webp().write()` badge export**: `normalizeAccentHexInput` (`src/audit/domain-adapters/types.ts`) canonicalizes `#RGB` shorthand and mixed-case `#RRGGBB` through `Bun.color(input, 'hex')` (e.g. `#f00` -> `#ff0000`) for `new-domain --accent` while rejecting non-hex/named strings, and `rgbChannels` in `src/audit/domain-art.ts` now **throws** on invalid colors (`Bun.color` returning `null`) instead of falling back to silent gray `{128,128,128}`. `convertBadgeImageFile` uses the native chain `Bun.file(src).image().resize(size, size).webp({ quality }).write(dest)` (and `.png()` / `.jpeg()`) and self-verifies output dimensions by decoding the written file via `Bun.file(out).image().metadata()` (note `.metadata()` before encoding reports source dimensions, ignoring resize). `bun run brand:export -- [--out-dir <dir>] [--sizes 64,256] [--formats webp,png] [--domains icon,gslive,...]` exports per-domain and master icon badges concurrently (default `dist/brand-assets/`).
- **Codebase branding/conflict/slow-pattern insights & I/O speedups**: read-only `codebase_insights` audit tool (MCP stdio, `POST /api/tools/call`, and `bun audit-tools-cli.ts call codebase_insights '{"section":"slow"}'`), Telegram `/codehealth` command (filter args `branding|collisions|slow`), and CLI `bun run codehealth` (`audit-cli.ts codehealth [all|branding|collisions|slow] [--json]`). `src/audit/codebase-insights.ts` + `src/bot/format-codehealth.ts` pair committed `module-map.json` collisions/duplications with a live source scan for duplicate `BOT_*` branding constants and slow loops, hashing map bytes with `Bun.CryptoHasher` SHA-256 and failing loudly on missing/corrupt map files (no silent fallbacks). The slow scanner separates intentional sequential loops (Telegram `sendMessage` order, poller update offsets, lock backoff) from parallelizable loops, skips string `toLowerCase().includes` substring searches for the O(n²) hint, and tracks brace depth so braceless single-line `for` loops never create false windows. Conflict cleanup: canonical safe optional-superset types in `src/bot/telegram-types.ts` (`InlineButton` now carries optional `web_app` everywhere), automation branding constants renamed `AUTOMATION_BOT_DESCRIPTION`/`AUTOMATION_BOT_SHORT_DESCRIPTION` in `src/bot/handlers.ts` (plus stray-space profile copy fix), and `newDomainHelpText` rename — dropping exact-definition collisions from 12 to 3 (only intentionally transport-specific `TelegramMessage`/`TelegramCallbackQuery`/`TelegramUpdate` envelopes remain). Order-preserving `Promise.all` file I/O applied to PPM bet CSV text prefetch (`src/audit/ppm.ts`, merge order unchanged), gsLive fingerprint `stat` batching (`src/audit/load.ts`), profiling fingerprints (`src/audit/profiling-data.ts`), and automation PPM fingerprint stats (`src/bot/automation.ts`).
- **Static module discovery with `import.meta.glob` vs `Bun.Glob`** (`src/core/static-glob.ts`): typed contracts `EagerGlobOptions` / `LazyGlobOptions` (`Bun.ImportMetaGlobOptions & { eager: ... }`) and post-glob helpers (`sortGlobRecord`, `sortedGlobKeys`, `loadLazyGlobModules` with key-context error wrapping and `cause` preserved, plus `validateGlobBase`). Verified Bun 1.5 `ImportMetaGlobOptions` behavior: both pattern and options **must be inline literals** (identifiers throw at transpile time; patterns must start with `/`, `./`, `../`, `**` or a path alias); `eager?: false` yields `() => Promise<TModule>` loaders while `eager: true` yields `Record<string, TModule>`; `import: "name"` compiles to ESM named imports (any matched module missing that export throws `SyntaxError`); `base` rebases **both** relative patterns and result keys (`base: "./sub"` + `"./*.ts"` -> keys `"./..."`); `exhaustive: true` includes dotfiles/`node_modules` (dotfiles skipped by default); `query` accepts strings or `Record<string, string | number | boolean>`. Keep `Bun.Glob` for arbitrary runtime `rootDir` scans or raw source reads (like `scripts/build-module-map.ts`) — `import.meta.glob` is a compile-time import transform relative to the importing module. Additional verified `import.meta.glob` rules: array patterns support `!` exclusions; `Object.keys(import.meta.glob(...))` evaluates **zero** modules even with `eager: true` (Bun eliminates unused value loaders — verified via side-effect counter); `query: "?raw"` / `"?url"` with `import: "default"` yield raw file text / absolute path; `eager: true` throws `TypeError: The "import.meta.glob" option "eager" needs import statements...` inside a true CommonJS module (detected via `require`/`module.exports`, e.g. `.cjs` — tested in a subprocess; `eager: false` works in CJS); parentheses in patterns are literal (`{a,b}` alternation, not `(a|b)`). In `scripts/build-module-map.ts`, we deliberately keep `Bun.Glob` (no custom glob-pattern parser) for scanning arbitrary runtime `rootDir` trees and read `import.meta.glob` expansions from the bundler instead: the existing in-memory `Bun.build({ metafile: true })` pass resolves `import.meta.glob` into `Bun.BuildMetafile.inputs` edges (`eager: true` → `import-statement`, `eager: false` → `dynamic-import`, with `base`/`exhaustive`/`query` already resolved). `collectMetafileLocalEdges` extracts per-module `metafileStaticDeps`/`metafileDynamicDeps` and surfaces `bundleOverlay.metafileEdgeSummary` (plus edges missed by source-level `Transpiler.scan`) in `module-map.{json,html}`.
- **Provenance, zero-drift gate, bundle overlay, and archives**: `bun run map:modules` writes deterministic `module-map.{json,md,html}` plus a separate `manifest.json` (SHA-256 of each artifact via `Bun.CryptoHasher`, `bun.lock` SHA-256, and `{ bun: Bun.version, revision: Bun.revision }` — deliberately no wall-clock timestamp or git commit inside committed files so fresh clones match). `bun run map:check` regenerates in memory (`Bun.file().bytes()` hash comparison) and fails if any artifact diverges **without writing or touching mtimes**; `map:check` runs inside `bun run verify`, so run `bun run map:modules` after code-graph edits before `bun run verify`. Each module also carries `bundledBytes` (`bytesInOutput` summed across an in-memory `Bun.build({ metafile: true })` over `bot-cli`, `audit-cli`, `audit-tools-cli`, filtered to executable JS `BuildArtifact.kind` (`entry-point` or `chunk` — `asset`, `sourcemap`, `bytecode`, `declaration`, `aot-source` excluded from code weights) — no `outdir` so nothing writes to disk), visualized as a **Bundle byte-weight overlay** bar chart in `module-map.html`. `bun run map:pack` packs the four committed files into a native multi-threaded `Bun.Archive` `{ compress: "gzip" }` release `.tar.gz` under `dist/` with a `release-manifest.json` adding `commit` and `generatedAt` at pack time. Opt-in R2 content-addressed publish (`bun run map:publish-r2 [--if-match <etag>]`, never run in `verify`) uploads via `Bun.S3Client.presign({ method: "PUT" })` with `If-None-Match: *` by default (or `If-Match` when supplied) and `x-amz-meta-write-id` metadata; requires `R2_ENDPOINT`/`S3_ENDPOINT` and R2/AWS access key env vars and targets bucket `sportsdesk-ops-reports` (`artifacts/module-map/...` immutable keys). Presigned URLs are never logged.
- Run `bun run map:modules` (`scripts/build-module-map.ts`, using Bun native `Bun.Transpiler.scan` plus type-only declaration scanning) to regenerate three artifacts in `docs/architecture/`: **`module-map.html`** (interactive dashboard: overview/layers, collisions & hygiene, branding & brand tags, searchable module explorer, organization plan), **`module-map.md`** (full tabular report), and **`module-map.json`** (machine-readable module/import/export graph).
- **Bun `Transpiler` usage per official reference**: authoritative map uses `transpiler.scan()` (`loader: "ts"`) for exact imports/exports (per docs, `.scan()` ignores type-only imports/exports — supplemented by `extractTypeOnlyExportNames` on source files); import edges are classified by typed `Import["kind"]` (typed `Bun.ImportKind` exhaustive switch with `never` guard over all 11 members in Bun 1.5 types — `import-statement`/`require-call`/`require-resolve` static edges, `dynamic-import` lazy edges, `url-token`/`import-rule`/`composes-from` CSS assets, `internal`/`entry-point-*` ignored). Shared typed wrapper `src/core/transpile.ts` (`createTranspiler`/`transpileSync`) centralizes `Bun.TranspilerOptions` defaults (`target: "bun"`, `loader: "ts"`, `trimUnusedImports: false`) and documents JSON-string `define` values and thread/erasure contracts. `scanImportsFast()` wraps faster `transpiler.scanImports()` for import-only fan-out checks with the documented "marginally less accurate" caveat. `transformSync()` is deliberately not used for refactoring extraction because transpiling to JS erases generic type arguments (`readJsonIfExists<T>` -> `readJsonIfExists`), which broke type inference earlier.
- Maps every module's layer, exported functions, classes, interfaces, type aliases, consts and re-exports, fan-in/fan-out, nominal `Brand<T, Tag>` types & tag literals, and domain/visual branding palettes; inspects exact/case/multi-module export collisions, brand-tag collisions, barrel star-export overlaps, duplicated private helpers, near-name pairs and circular import chains; and proposes a non-destructive target folder/naming layout.

## Phase 1 code organization cleanup

- **Shared bot response types (`src/bot/bot-types.ts`)**: `InlineButton`, `InlineKeyboardMarkup`, `BotDocument`, `BotRouteContext`, and `BotResponse` live in a small standalone types module; `audit-handlers.ts` re-exports them for compatibility while formatters and `mcp-commands.ts` / `audit-telegram.ts` import types from `bot-types.ts` instead of the giant router module.
- **Exact-semantics shared coercion (`src/core/coerce.ts`)**: `toFiniteNumber`, `isPlainRecord`, and `escapeHtmlBasic` replace 27 private copies that were verified byte-equivalent in behavior (`num` numeric conversion in 10 modules, `isRecord` in 10, bot `esc` in 7). String-formatting `num` in `html.ts`/`ppm-html.ts`/`branding.ts` and trimming `esc` in `customer-audit.ts`/`winner-breakdowns.ts` intentionally stay local because their behavior differs. On the module map, duplicate private helper groups dropped **20 → 17** with `num`/`isRecord`/`esc` eliminated.
- **Static vs lazy-dynamic cycles on the map**: `findCycles` now separates static module-initialization imports (excluding type-only and `dynamic import()`) from lazy dynamic back-edges. Current repo: **0 static module-init cycles**, with **2 lazy dynamic back-edge loops** (`audit-tools` ↔ `audit-handlers` via dynamic import for `/runtelegram_command` routing — safe at init, listed as refactoring candidates, no longer conflated with init-blocking cycles). Test-file fixture strings are excluded from type-declaration scanning so fake example types don't cause false brand-tag collisions.

## Phase 2 stack unification

- **`AutomationBotResponse` rename**: `src/bot/bot-ui.ts` exported a separate automation response union also named `BotResponse`; renamed to `AutomationBotResponse` (consumers `audit-commands.ts` and `telegram-bot.ts` updated) so it no longer collides with canonical `bot-types.ts` `BotResponse` without forcing two different shapes together.
- **Single canonical `BOT_COMMANDS` manifest (`src/bot/commands.ts`)**: moved the 59-command main menu verbatim (imports `AUDIT_DOMAIN_ADAPTER_LIST`/`AUDIT_DOMAIN_LIST` for domain-generated entries). `audit-handlers.ts` re-exports it for compatibility. Drift audit found `branding.ts` had a **dead unimported 31-item** `BOT_COMMANDS` (removed) and `handlers.ts` had a **separate 26-item automation menu** (renamed `AUTOMATION_BOT_COMMANDS` since its commands — `menu`, `rings`, `predict` — intentionally differ). Result: **1 definition of `BOT_COMMANDS`**.
- **One Telegram HTTP transport (`src/bot/telegram-transport.ts`)**: `TelegramTransport` centralizes JSON and multipart FormData POSTs, token redaction on network/API errors, network error `cause`, and canonical `TelegramApiError` carrying `code` and `retryAfter` (previously only one client exposed `retryAfter`). Canonical `TelegramClient` lives once in `src/bot/telegram-client.ts` (`audit-telegram.ts` re-exports it and `chunkMessage` — removing duplicate `TelegramClient` and `chunkMessage` definitions). The automation runner's distinct snake_case client is now `AutomationTelegramClient` in `src/bot/automation-telegram-client.ts` on the same transport (preserving its return contracts and `instanceof TelegramApiError` `retryAfter` handling), and `telegram.ts` replaced its never-instantiated class with a structural `TelegramAdminClient` interface consumed by `handlers.ts`.
- **Router dependency injection (0 lazy import() loops)**: `runTelegramCommand(store, input, routeBot)` now receives the bot router via `AuditToolContext.routeBot` (wired by MCP `audit-server.ts`, Mini App `webapp.ts`, and tests) instead of a dynamic `await import('../bot/audit-handlers.ts')` back-edge. Allowlist validation still runs before router use; missing router on an allowed command throws an explicit `AuditToolInputError` (no hidden fallback). Module map impact: exact-definition collisions **15 → 11**, static cycles **0**, lazy dynamic back-edge loops **2 → 0**.

## Testing and continuous integration

- `bun run verify` runs format check, zero-warning lint, typecheck, AOT check, coverage tests, and build. CI (`.github/workflows/ci.yml`) runs this on every push and pull request with Bun 1.5.0 on Ubuntu.
- Unit and hermetic integration tests run on a clean clone with no local data. Tests that assert specific records from a materialized local snapshot (`reports/audit/latest/run_summary.json`) automatically skip when that snapshot is absent (see `HAS_AUDIT_SNAPSHOT` and `loadTestStore()` in `src/test-support/test-store.ts`).
- After running `bun run audit -- --data-dir <exports>` locally to generate `reports/audit/latest`, `bun test` runs the full snapshot-backed integration suite as well.
