# Cloudflare MCP Integration Points & Cross-Domain Connection Audit

Generated: 2026-12-22 · Scope: Cloudflare account `Utahj4754@gmail.com's Account` (`7a470541a704caaf91e71efccc78fd36`), `my-app` Telegram audit bot, Fantasy402 / Buckeye PPH, gsLive (`plive.sportswidgets.pro`), gsBuilder/PPM (`ppm.sportswidgets.pro`).

Initial review and probing were 100% read-only. After the review, the user explicitly approved and we applied the changes documented in [Section 5 — Applied changes](#5-applied-changes-2026-12-22-approved-follow-ups).

---

## 1. MCP integration map (what we reviewed)

| Server                                           | Endpoint                                                                                                                    | Auth on wire (verified)                                                                                                                                                                                                                                                                                                         | Tools / role                                                                                                                                                                                                                                                            | Bot / CLI integration in `my-app`                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Official Cloudflare API MCP (`cloudflare`)       | `https://mcp.cloudflare.com/mcp`                                                                                            | `401` + `WWW-Authenticate: Bearer realm="OAuth"` without token. Accepts `Authorization: Bearer <CLOUDFLARE_API_TOKEN>` for CI/automation per Cloudflare docs, or OAuth login for interactive clients                                                                                                                            | Code Mode `search` (OpenAPI spec) + `execute` (`cloudflare.request`) covering Workers, R2, D1, KV, DNS, Access, Tunnels                                                                                                                                                 | Built-in `cloudflare` server. Used by `runCloudflareConnectionAudit` (`fetchCloudflareInventoryViaMcp`) via `execute` when `CLOUDFLARE_API_TOKEN` / `MCP_CLOUDFLARE_TOKEN` is set                                                                                                                                                                  |
| Official Cloudflare Docs MCP (`cloudflare-docs`) | `https://docs.mcp.cloudflare.com/mcp`                                                                                       | **None — works anonymously** (verified `tools/list` and `tools/call` HTTP 200)                                                                                                                                                                                                                                                  | `search_cloudflare_documentation` (`{query}`), `migrate_pages_to_workers_guide`                                                                                                                                                                                         | **New built-in `cloudflare-docs` server** (ready by default). `/mcp docs <query>` and `bun run mcp -- docs "<query>"`                                                                                                                                                                                                                              |
| Other official Cloudflare MCPs                   | `https://bindings.mcp.cloudflare.com/mcp`, `https://observability.mcp.cloudflare.com/mcp`                                   | Both return `401` OAuth `WWW-Authenticate` on probe                                                                                                                                                                                                                                                                             | Workers bindings config; Workers observability/logs/traces                                                                                                                                                                                                              | Not built in by default; can be added via `MCP_SERVERS` with `tokenEnv` / `headerEnvs` if a compatible token/OAuth flow is used                                                                                                                                                                                                                    |
| BookDeskOps Ops MCP (`bookdeskops`)              | `https://mcp.bookdeskops.com/mcp` (`bookdeskops-mcp` Worker v1.2.1, R2 binding `REPORTS_BUCKET` → `sportsdesk-ops-reports`) | **Cloudflare Access enforced at edge** — `302` to `bookdeskops.cloudflareaccess.com` even on `/healthz` and `/`. Service-token (`non_identity`) policies exist for `Control Center Health Monitor`, `Antigravity BookDeskOps MCP`, `BookDeskOps MCP Portal Backend`, `BookDeskOps MCP Portal Shared Backend`, plus owner emails | 12 R2-backed tools: `r2_list_reports`, `r2_head_object`, `r2_get_json_report`, `r2_feed_freshness`, `wager_search`, `wager_query`, `wager_describe`, `customer_pattern_search`, `ops_freshness_summary`, `gslive_tally_summary`, `f402_pending_summary`, `agent_lookup` | **New built-in `bookdeskops` server** supporting `CF-Access-Client-Id` / `CF-Access-Client-Secret` from `BOOKDESKOPS_CF_ACCESS_CLIENT_ID`/`_SECRET` (or `CF_ACCESS_CLIENT_ID`/`_SECRET`), or Bearer `MCP_BOOKDESKOPS_TOKEN`. Bot `/mcp f402 [freshness\|pending\|agents\|wagers\|describe]`, `/mcp tools bookdeskops`, `/mcp call bookdeskops ...` |
| BookDeskOps MCP Portal (`bookdeskops-portal`)    | `https://mcp-portal.bookdeskops.com/mcp` (CNAME `gateway.agents.cloudflare.com`)                                            | `401` JSON `invalid_token` with OAuth `WWW-Authenticate` resource metadata on `/mcp` and `/sse` (Access Managed OAuth). Portal Access app `BookDeskOps MCP Portal` has a `non_identity` service-token policy for `Antigravity BookDeskOps MCP`                                                                                  | Cloudflare MCP Portal aggregating 4 `type: mcp` portal upstreams: `BookDeskOps MCP`, `BookDeskOps Desk MCP`, `BookDeskOps Search Graph`, `BookDeskOps Graph Search`. Portal supports Code Mode search/execute collapsing                                                | **New built-in `bookdeskops-portal` server** supporting `MCP_BOOKDESKOPS_PORTAL_TOKEN` or CF Access service token envs                                                                                                                                                                                                                             |
| Custom `MCP_SERVERS`                             | Any HTTP/stdio                                                                                                              | `tokenEnv` (Bearer), literal `headers`, or **`headerEnvs`** (header → env var name)                                                                                                                                                                                                                                             | Any MCP server                                                                                                                                                                                                                                                          | `headerEnvs` added to `normalizeCustomServer`; secrets stay in `.env`, never in JSON config strings                                                                                                                                                                                                                                                |

### Client hardening applied (`src/mcp/client.ts`, `registry.ts`)

- Previously, probing `https://mcp.bookdeskops.com/mcp` without Access credentials followed the `302` redirect, received a `200 text/html` Cloudflare Access login page, and failed with `MCP initialize returned invalid JSON` → reported as `unreachable`.
- Now `HttpMcpClient` detects HTML login pages and `Cloudflare-Access` / OAuth `WWW-Authenticate` challenges and raises `unauthorized` → `probeMcpServer` reports `needs_token` with an actionable message (`CF-Access-Client-Id/Secret` vs OAuth token).

### Important MCP Portal behavior (from Cloudflare Docs MCP)

- Cloudflare MCP Portals authenticate **twice** for service tokens: once at the portal Access app, and again for each upstream server it calls if that upstream also sits behind Access. Sending `CF-Access-Client-Id`/`CF-Access-Client-Secret` from a service token authorized on both the portal and the upstream Access policies is required for headless MCP Portal calls.

---

## 2. Domain ↔ data ↔ Cloudflare connections

### Fantasy402 live data path (live and working)

- Fantasy402 (`fantasy402.com`, Buckeye PPH) is the master PPH book backing cross-platform flow: its live bet ticker includes `writer` values **`gslive` and `gsbuilder`** and its WebLog records `WAGER_ACCEPTED:GSLIVE` and `WAGER_ACCEPTED:GSBUILDER`.
- The Telegram bot's new `fantasy402` domain adapter reads live snapshots from the bridge endpoints (`/api/live-wagers`, `/api/live-bets`, `/api/kpis`), caches them in `data/fantasy402/live-bundle.json`, and normalizes **cents → dollars**:
  - **Counted book risk** sums only non-excluded writers (`internet`, `gslive`, `gsbuilder`, etc.) and matches `summary.risk` exactly; `alert` and `blocked` writers are reported separately as `excludedRisk` / `excludedWagers`.
  - **Flags are resolved to customer IDs** via `flag.wagerNumbers` → `wagers[].wagerNumber` → `customerId`/`agentLogin` (100% resolution in live data), then cross-referenced with gsLive (`player_scores.csv`) and gsBuilder (`ppm_player_scores.csv`) flagged accounts.
  - Real overlap on first live pull: ~260 fantasy402 customers, **90 three-way (`fantasy402 ∩ gsLive ∩ gsBuilder`) accounts** in the seeded audit run, ~144 cross-writer wagers, and live bridge gates (`GATE-WL-01..04`, `GATE-01..06`) plus R2 pipeline feeds (`f402-bet-ticker`, `f402-weblog`, `wagers-by-state`, `gslive-tally`).

### Other Cloudflare resources in account (context)

- Workers: `bookdeskops` (`bookdeskops.com`, `www.bookdeskops.com`), `bookdeskops-mcp` (`mcp.bookdeskops.com`), `fantasy402-bet-ingest` (`fantasy402-bet-ingest.utahj4754.workers.dev`, R2 `f402-bets` + Analytics Engine `fantasy402_bet_ingest` — currently only `/health` is implemented in its deployed code), `cf-demo-hello` (`cf-demo-hello.bookdeskops.com`).
- R2 buckets: `sportsdesk-ops-reports`, `f402-bets`, `f402-backups`, `bet-ticker-cache`, `demo-files`.
- Pages: only `bet-ticker-ui` (`bet-ticker-ui.pages.dev`, returns HTTP 200) exists in this account.
- D1 / KV: only demo resources (`demo-db`, `cf-demo-hello-*` namespaces).

---

## 3. Connection & security audit findings (live)

Findings below are reproducible in the bot via `/mcp audit` or `/crossdomain infra`, and in CLI via `bun run mcp -- audit` (writes `reports/audit/latest/cloudflare_connection_audit.json`).

### 🔴 Critical (1)

1. **`dashboard.bookdeskops.com` (and its `/api/*` endpoints) is publicly reachable without Cloudflare Access.**
   - `GET /` returns HTTP 200: _"SportsDesk & Fantasy402 Bettor Churn Simulation & Real-Time Intelligence Dashboard"_ (a Telegram Web App dashboard loading `telegram-web-app.js`).
   - `GET /api/live-wagers?source=auto` returns live fantasy402 wagers (customer IDs, agent logins, stake/to-win amounts, tickets) and rule flags; `/api/live-bets` and `/api/kpis` also return HTTP 200 unauthenticated.
   - Root cause: DNS CNAME `dashboard.bookdeskops.com` → tunnel `sportsdesk-dashboard` (`925b7c1a-...`) → `http://127.0.0.1:4020` (no `originRequest.access`), and **no Cloudflare Access application exists for `dashboard.bookdeskops.com` at all**.
   - Bonus config bug on that origin: `/api/telegram/status` returns `503` (`SPORTSDESK_ADMIN_TOKEN is not set on the server`).

### 🟠 High (6)

2. **Duplicate tunnel ingress for `dashboard.bookdeskops.com` + stale Access `audTag`:**
   - `sportsdesk-dashboard` (`925b7c1a-...`, healthy) → `http://127.0.0.1:4020` (this is the tunnel DNS CNAME points to).
   - `sportsdesk-dashboard-vps` (`0b2474c8-...`, healthy) → `http://127.0.0.1:3387` with `originRequest.access.audTag = 28cec3e3...` (`required: true`). That `audTag` matches **no Access application**, and its ingress is shadowed by DNS anyway — looks like an attempted Access/VPS cutover that was never pointed at by DNS or completed in Access.
3. **`dsh-web` tunnel (`3b081e1e-...`) is `down`, but two DNS CNAMEs point to it:**
   - `dsh.bookdeskops.com` → tunnel down (Access 302 works at edge, origin `http://127.0.0.1:3080` unreachable after login).
   - `dsh.misson-control.com` → same down tunnel (fails DNS resolution from local resolver).
4. **Dangling Pages CNAME: `dashboards.misson-control.com` → `fantasy402-dashboards.pages.dev`.**
   - `fantasy402-dashboards` Pages project does not exist in this account and `fantasy402-dashboards.pages.dev` does not resolve (NXDOMAIN). Broken **fantasy402 dashboard** domain + subdomain-takeover risk if another account claims that Pages name.
5. **Dangling Pages CNAME: `reader.misson-control.com` → `7c249ba2.omni-reader.pages.dev`.**
   - `omni-reader.pages.dev` does not resolve (NXDOMAIN) and is not in this account's Pages projects.
6. **Broken internal CNAME chain: `www.misson-control.com` → `miniapp.misson-control.com`.**
   - `miniapp.misson-control.com` has no DNS record in zone → NXDOMAIN.
   - Also note `misson-control.com` apex has no A/AAAA record, and the zone name itself is spelled `misson-control.com` (single `i`) — confirm whether `mission-control.com` was intended.

### 🟡 Medium (10) — Missing DNS for referenced hosts

- **Access-protected hosts with no DNS record in `bookdeskops.com`:**
  `ticker.bookdeskops.com` (also breaks `BookDeskOps Ticker — Public Status & RSS` `/status` bypass app), `feeds.bookdeskops.com` (8 RSS/feed/rooms Access apps & bypass policies unreachable without DNS), `ticks.bookdeskops.com`, `search.bookdeskops.com`, `staging.bookdeskops.com`, `design-preview.bookdeskops.com`.
- **CORS / Worker-code referenced origins with no DNS record:**
  `app.bookdeskops.com` and `ops.bookdeskops.com` (in `bookdeskops` Worker `CORS_ORIGINS` binding and code allowlist), `staging.bookdeskops.com` (code allowlist), `api.bookdeskops.com` (referenced in `bookdeskops` Worker code, fails DNS).
- **Tunnel ingress hostname with no DNS record:**
  `terminal.factory-wager.com` — tunnel `st-production` (`293ba37a-...`, healthy) ingress routes it to `http://proxy:3000`, and SportTerminal `deploy/cli/cli.ts` references it, but `factory-wager.com` zone has **no `terminal` DNS record**.
  - Related local mismatch: `C:\Users\bobby\.cloudflared\config.yml` references tunnel `e353b933-b037-4bce-ba23-ca10abb2cb70` (`terminal.factory-wager.com` → `http://localhost:3000`), which is **not in the account's tunnels list**.

### Reviewed and verified healthy / consistent

- `bookdeskops.com/health` → 200 (`bookdeskops` Worker). `www.bookdeskops.com` → Worker custom domain.
- `mcp.bookdeskops.com` → `bookdeskops-mcp` Worker behind Access. `mcp-portal.bookdeskops.com/mcp` → OAuth challenge working.
- `desk-sidecar` tunnel `audTag`s for `desk-ws.bookdeskops.com`, `doc-proxy.bookdeskops.com`, `portal.bookdeskops.com` all **match** their Access app AUD tags. `collector-owner-access` `audTag`s for `keys` / `keys-staging` also match (origin is macOS unix sockets on `/Users/nolarose/...`).
- `ads.bookdeskops.com` → `adspower-vps` tunnel (healthy).
- `bet-ticker-ui.pages.dev` Pages site is live (HTTP 200).
- `mcp.bookdeskops.com` Access apps for `/_internal/ledger/*` and RSS paths have `bypass` policies that expect Worker-level token enforcement, but the currently deployed `bookdeskops-mcp` v1.2.1 script only implements GET `/`/`/health`/`/healthz` and POST JSON-RPC — those bypassed paths will hit `405` until/unless implemented by that Worker.

### `my-app` bot tunnel note

- `bot-cli.ts`'s `startCloudflareTunnel` tries an SSH reverse tunnel to `localhost.run` (`*.lhr.life`) **before** `cloudflared` Quick Tunnel. `logs/bot-stderr.log` shows the SSH tunnel failed health check and fell back. `MINIAPP_API_KEY` is unset in `.env`, so the public Mini App tunnel URL serves `/api/*` without an API key (URL randomness is the only barrier; Mini App MCP writes are not exposed).

---

## 4. Recommended next actions (require your approval before changing Cloudflare)

1. **Lock down `dashboard.bookdeskops.com` with Cloudflare Access** (and decide whether `my-app` bot pulls via CF Access service token headers — our bridge client already supports `FANTASY402_CF_ACCESS_CLIENT_ID`/`_SECRET`):
   - Create a `self_hosted` Access app covering `dashboard.bookdeskops.com` (and `dashboard.bookdeskops.com/api/*`) with your owner-email policy + a Service Auth policy for the bot.
   - Remove the duplicate `dashboard.bookdeskops.com` ingress from whichever tunnel you do not use (`sportsdesk-dashboard` vs `sportsdesk-dashboard-vps`) and remove/fix the stale `audTag` `28cec3e3...` `originRequest.access` block so `cloudflared` origin validation cannot reject legitimate Access JWTs.
2. **Enable authenticated `bookdeskops` MCP tools in the bot:**
   - Mint a least-privilege Cloudflare Access service token (e.g. `Audit Telegram Bot`) and add a `non_identity` Service Auth policy for it on `BookDeskOps MCP` (`mcp.bookdeskops.com`).
   - Put `BOOKDESKOPS_CF_ACCESS_CLIENT_ID` and `BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET` in `.env` (gitignored). Then `/mcp f402 freshness`, `/mcp f402 pending`, `/mcp tools bookdeskops` and `bun run mcp -- tools bookdeskops` go live against R2 `sportsdesk-ops-reports`.
   - For `CLOUDFLARE_API_TOKEN` on `cloudflare` MCP (`mcp.cloudflare.com`): create a read-only API token (Zones Read, DNS Read, Workers Read, Tunnels Read, Access: Apps Read, Access: Service Tokens Read) to enable live MCP `execute` inventory refreshes instead of cached `data/cloudflare-inventory.json`.
3. **Fix `misson-control.com` / Pages routing:** remove or repoint dangling CNAMEs `dashboards` (`fantasy402-dashboards.pages.dev`), `reader` (`omni-reader.pages.dev`), and `www` (`miniapp.misson-control.com`) — or deploy/re-create those Pages projects; decide whether `mission-control.com` (with `i`) is the intended domain.
4. **Resolve `dsh-web`:** restart its cloudflared connector on `127.0.0.1:3080` host or delete the `dsh.bookdeskops.com` / `dsh.misson-control.com` CNAMEs if decommissioned.
5. **Clean up stale Access apps / CORS origins** on `bookdeskops.com` (`ticker`, `feeds`, `ticks`, `search`, `staging`, `design-preview`, `app`, `ops`, `api`) — add DNS/routes only for hosts you still operate.
6. **SportTerminal public tunnel:** if `terminal.factory-wager.com` should resolve, point its CNAME in `factory-wager.com` at `st-production` (`293ba37a-...cfargotunnel.com`) and align local `.cloudflared/config.yml` tunnel ID with an existing tunnel.

---

## 5. Applied changes (2026-12-22 approved follow-ups)

The user approved three follow-ups: mint bot MCP service token, lock down public dashboard, and fix broken CNAMEs & DNS.

### A. Service token & MCP Service Auth (applied, verified live)

- Created Cloudflare Access service token **`Audit Telegram Bot (my-app)`**:
  - Token ID: `507b8847-db6c-43db-848c-a2b4a834d6d0`
  - Client ID: `daf184651c40ffa736872221647c80c8.access`
  - Expires: `2027-12-22T19:15:26Z`
  - `client_secret` is stored **only** in `my-app/.env` (`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, gitignored) — never in code, docs, or `MCP_SERVERS` JSON.
- Added additive `non_identity` Service Auth policy **`Service auth: Audit Telegram Bot`** (all pre-existing policies untouched):
  - On `BookDeskOps MCP` (`8043374a-b62c-433f-be09-eb1dd423fd22`): policy ID `77e5bd59-adba-4295-8ef3-7581373172d1` (precedence 6).
  - On `BookDeskOps MCP Portal` (`abfe822b-221d-41be-827e-4bceebd1b6f2`): policy ID `b5c7fbd9-bd1e-4adb-8e94-684da50539d8` (precedence 3).
- **Verified live results:**
  - `/api/mcp` now shows `bookdeskops` `ready` (`authMethod: cf-access`), `bookdeskops-portal` `ready` (`cf-access`), and `cloudflare-docs` `ready`.
  - `/mcp f402 freshness` (`ops_freshness_summary`) returns real R2 SLA data: 15 keys checked — **10 fresh, 4 stale, 1 missing** (note: this is broader than the dashboard's 4-key `pipeline.r2` card, which showed 4/4 fresh; also earlier bridge telemetry showed `Wagers by State Publish` job timing out around ~102s before recovering, and `wagers-by-state/latest.json` subsequently reported fresh again).
  - `/mcp f402 pending` (`f402_pending_summary`) returns real full-day pending R2 rollups (e.g. ~5,063 tickets / 10,826 legs from `f402_pending_bridge3b`), much richer than the live `/api/live-bets` 25-customer sample window.
  - `/mcp docs` works without credentials via `cloudflare-docs`.
  - `bookdeskops-portal` MCP authenticates and lists 5 portal tools (`portal_list_servers`, `portal_codemode_search`, `portal_codemode_execute`, `portal_toggle_servers`, `portal_toggle_single_server`). However, read-only `portal_list_servers` returned **0 available upstream servers** right now — the 4 `type: mcp` Access apps (`BookDeskOps MCP (Portal Server)`, `Desk MCP`, `Search Graph`, `Graph Search`) exist as portal server registrations, but no upstream servers are currently enabled/configured inside the portal (or upstream enablement is user/OAuth-scoped). Use the direct `bookdeskops` MCP for working R2 tools today; configure/enable upstreams in the Cloudflare MCP Portal dashboard if portal Code Mode aggregation is desired. Note `portal_toggle_*` are mutating tools — only use `/mcp call bookdeskops-portal ...` in private chat.

### B. `dashboard.bookdeskops.com` locked down behind Cloudflare Access (applied, verified live)

- Created self-hosted Access app **`BookDeskOps Dashboard`**:
  - App ID: `070cdf87-1103-47d1-8d9d-f7b411abf2e5` · AUD: `f896601fd6c2bc2fc5b9763cd8e1d6c88085337c1f644b87bff3a6fd9b548061`
  - Domain: `dashboard.bookdeskops.com` (covers all sub-paths including `/api/*`) · `session_duration: 24h`
  - Policy 1 (`507835ac-81e1-472a-b23f-d74dbe44a130`, `allow`, precedence 1): **Allow owner emails** — same 5 owner emails as `BookDeskOps MCP` (`utahj4754@gmail.com`, `brendawill2233@gmail.com`, `nolarose@factory-wager.com`, `inmikehuntglobal@gmail.com`, `bw496915@gmail.com`).
  - Policy 2 (`4b7fbd16-7d9f-48f2-ac71-b87079ce4008`, `non_identity`, precedence 2): **Service auth** allowing service tokens for:
    - `Audit Telegram Bot` (`507b8847-...`, this bot)
    - `Control Center Health Monitor` (`ffad82ce-...`)
    - `VPS Bet-Ticker Poller` (`4bc259d4-...`)
    - `Antigravity BookDeskOps MCP` (`655b1bc1-...`)
- Cleaned duplicate ingress + stale `audTag` on `sportsdesk-dashboard-vps` (`0b2474c8-bb24-40e3-ad1a-da8441ebd59d`):
  - Removed ingress rule `dashboard.bookdeskops.com -> http://127.0.0.1:3387` with stale `originRequest.access.audTag = 28cec3e3...`. Tunnel now has only its catch-all `http_status:404` rule; `warp-routing` and `__configuration_flags` preserved. (Re-adding the old rule is possible via `PUT /configurations` if ever needed, though it was shadowed and invalid.)
- Left active DNS target tunnel `sportsdesk-dashboard` (`925b7c1a-...`, `http://127.0.0.1:4020`) untouched and healthy.
- **Verified live:**
  - Anonymous `GET https://dashboard.bookdeskops.com/api/live-wagers?source=auto` → **`302` redirect to Cloudflare Access login** (no longer public HTTP 200 JSON).
  - Bot bridge fetch (`fetchFantasy402Bundle`) with `CF-Access-Client-Id`/`CF-Access-Client-Secret` from `.env` → **HTTP 200 `success: true`** with live wagers; restarted bot (`bot-cli.ts`) performs its own `/api/fantasy402/refresh` and periodic refresh through Access successfully.

### C. Broken CNAMEs & DNS cleanup (applied, with rollback info)

Deleted these CNAME records after strict name + exact-target verification:

1. `dashboards.misson-control.com` → `fantasy402-dashboards.pages.dev` (record ID `bb78b29c04906a7278f86416b0689f08`, dangling Pages project)
2. `reader.misson-control.com` → `7c249ba2.omni-reader.pages.dev` (record ID `e2119b07a22887f6284ecae610860b4b`, dangling Pages target)
3. `www.misson-control.com` → `miniapp.misson-control.com` (record ID `715a547f3192fa2b593afd4511066757`, non-existent target host)
4. `dsh.misson-control.com` → `3b081e1e-9bd7-4f6e-b953-084940fa0503.cfargotunnel.com` (record ID `4b8d9903c2b0abeb7c91192f7d6428d8`, down tunnel `dsh-web`)
5. `dsh.bookdeskops.com` → `3b081e1e-9bd7-4f6e-b953-084940fa0503.cfargotunnel.com` (record ID `65312931fbc1107077b7d011caa81981`, down tunnel `dsh-web`)

(All were `proxied: true`, `ttl: 1` Auto. To restore any later once a live target exists, recreate `CNAME <subdomain> <oldTarget>` in its zone. Removed retired `dsh`/`misson-control` hosts from the audit's default probe list so intentional removals don't report as probe failures; residual missing-DNS references from their still-existing Access apps / tunnel config appear as informational/medium items.)

**`terminal.factory-wager.com` note (not left in broken state):**

- We created a plain proxied CNAME to `293ba37a-...cfargotunnel.com` via `POST /dns_records`, then tested it: Cloudflare authoritative DNS returned only the CNAME to `cfargotunnel.com`'s private ULA marker `fd10:aec2:5dae::` (no public proxy `A` records → `getaddrinfo ENOTFOUND` on A queries).
- Root cause: `st-production` is a locally-managed tunnel (`config_src: local`), and public tunnel CNAMEs only get Cloudflare proxy edge bindings when created through the tunnel route binding flow (`cloudflared tunnel route dns`), not plain DNS API CNAME creation.
- `cloudflared tunnel route dns` on this Windows machine failed `Authentication error (code 10000)` because the local `C:\Users\bobby\.cloudflared\cert.pem` belongs to a **different** Cloudflare account (consistent with local `config.yml` tunnel `e353b933-...` not existing in this account).
- Therefore we **deleted the non-working plain CNAME** (leaving `factory-wager.com` clean, with zero `terminal` records rather than a broken CNAME).
- To make `terminal.factory-wager.com` public, run **on the host running `st-production`** (the VPS with connector IP `2.24.96.9` and this account's `cert.pem`):
  ```bash
  cloudflared tunnel route dns 293ba37a-844f-413d-8b40-b9a9f8ae1c2a terminal.factory-wager.com
  ```
  Its remote ingress (`http://proxy:3000`) is already configured on `st-production`. (Or run `cloudflared login` locally for `Utahj4754@gmail.com`, then run that same command.) Note: verify `proxy:3000` is reachable on that Docker network once bound.

### Post-fix audit score

Re-running `runCloudflareConnectionAudit` after the approved changes yields **0 critical, 0 high** (previously **1 critical, 6 high**). Remaining **11 medium** items are informational/missing-DNS cross-references for stale Access apps / CORS entries not in the approved cleanup scope (`ticker`, `feeds`, `ticks`, `search`, `staging`, `design-preview`, `app`, `ops`, `api` on `bookdeskops.com`, `dsh.bookdeskops.com` referenced by remaining Access app/tunnel config, and `terminal.factory-wager.com` referenced by `st-production` ingress).

---

## 6. Follow-up gap fills & enhancements (2026-12-22 second pass)

1. **Mini App API authentication gap closed on real bot (`bot-cli.ts`).** Previously `bot-cli.ts` ran Mini App on `0.0.0.0:8787` and a public tunnel URL with `MINIAPP_API_KEY` unset — exposing `/api/player/*`, `/api/summary`, `POST /api/runaudit`, watchlist writes, and `/reports/*` to anyone with the URL or LAN access. Now:
   - `bot-cli.ts` always configures an API key (`MINIAPP_API_KEY` env or a persistent random key generated at `data/miniapp-api-key.txt`, mode-local file, gitignored).
   - `bot-cli.ts` appends `api_key=` to all Telegram `web_app` buttons and the chat menu button; Mini App JS sends `x-api-key` on API calls and appends `api_key` to `/reports/*` links; `bot-cli.ts` health checks send `x-api-key`.
   - `/api/*` and `/reports/*` return `401` without a key on both public tunnel and LAN; static `/` HTML loads so Telegram WebApp JS runs. Unit tests calling `createMiniAppFetchHandler` directly without `apiKey` are unaffected unless explicitly tested with a key.
2. **Tunnel provider selection (`MINIAPP_TUNNEL_PROVIDER`) + `cloudflared` version finding.** `bot-cli.ts` previously tried third-party SSH `localhost.run` first inside a function named `startCloudflareTunnel`. We made provider order explicit and observable:
   - `MINIAPP_TUNNEL_PROVIDER=cloudflare`: native `cloudflared` Quick Tunnel first (default in `.env.example`), with clear stderr logging and fallback to SSH `localhost.run` if unreachable.
   - `MINIAPP_TUNNEL_PROVIDER=ssh`: SSH `localhost.run` first, native Cloudflare fallback — **set in this machine's local `.env`** because we verified its installed `cloudflared` binary (`C:\Program Files (x86)\cloudflared\cloudflared.exe`, version **`2024.12.2`**) fails Quick Tunnel DNS provisioning: it logs `Registered tunnel connection connIndex=0` and prints a `https://*.trycloudflare.com` banner, but public DoH (`https://cloudflare-dns.com/dns-query`) returns **NXDOMAIN (Status 3)** even while the tunnel is connected (tested both `quic` and `http2` protocols; not a local router/Portmaster DNS issue). Health checks therefore fall back to `localhost.run`, which is healthy. Upgrading `cloudflared` to a current release (not performed — shared system binary in Program Files) or keeping `MINIAPP_TUNNEL_PROVIDER=ssh` both work.
3. **R2 Ops SLA pipeline gaps discovered via live `bookdeskops` MCP and bridged into cross-domain audit.** Live `ops_freshness_summary` (15 tracked R2 keys, 60-min SLA) reports **10 fresh / 4 stale / 1 missing**:
   - STALE `manifests/ops-supervisor/latest` (~4.9 days old)
   - STALE `customer-patterns/latest.json` (~6.9 days old — **consumed by `customer_pattern_search` MCP tool**, which currently returns week-old patterns without warning callers)
   - STALE `grading/status.json` (~8.1 days old)
   - STALE `_audit/latest-freshness/latest.json` (~8.1 days old)
   - MISSING `ppm-live-ticks/latest.json` (never written or deleted from R2)
     These are upstream **producer** gaps (the consumer MCP server reads R2 faithfully and reports status correctly, and the dashboard's 4-key `pipeline.r2` widget only checks 4 live keys so it looked 100% healthy). Fixes/enhancements on our side:
   - `/mcp f402 freshness` now lists **all non-fresh/missing keys first** with ages (previously sliced first 10 items, which were all `FRESH`, hiding stale items in Telegram!).
   - `runCloudflareConnectionAudit` now merges live `ops_freshness_summary` findings (`category: 'r2'`) and `r2SlaSummary` counts when `bookdeskops` MCP is `ready` — surfaced in `/mcp audit`, `/crossdomain infra`, and `cloudflare_connection_audit.json`.
   - Upstream producer jobs for those 5 R2 keys still need fixing on the collector/VPS side (outside bot code).
4. **Interactive MCP inline buttons in Telegram.** `/mcp` status card and `/mcp f402` cards now include inline keyboards (`mcp:<subcommand>` callbacks handled asynchronously in `bot-cli.ts` with group-admin gating for MCP actions).
5. **Connection-audit correctness hardening.**
   - `runCloudflareConnectionAudit` distinguishes `inventory: null` (force probes/R2 only, skip cache load) from `inventory: undefined` (auto-load cache/fetch).
   - Missing-DNS claims (`noteMissing`) now require verified zone inventory (prevents false "has no DNS record" findings for CORS hosts in inventory-less probe-only mode).
   - Finding dedupe keys by specific finding `id` instead of `category:domain`, so an unmatched tunnel `audTag` finding isn't collapsed behind an open-endpoint finding on the same host.
6. **Sibling sub-account context without false identity merging.** Live data shows `_0`/`_1` suffixed IDs are distinct sub-accounts (exact ID matching gives 59 three-way overlaps on current live pull, stem-only matching would add ~1 overlap). We now expose `siblingIds` / `siblingLinkCustomers` as context on player cards and rollups while leaving exact overlap metrics untouched.

---

## 7. Worker `bookdeskops-mcp` v1.2.3 patch & cross-domain customer audit (2026-12-22 third pass)

### 7.1 `bookdeskops-mcp` Worker bugs fixed (v1.2.1 -> v1.2.3)

**Bug 1 - `customer_pattern_search` always returned `totalRows: 0`.**
The R2 object `customer-patterns/latest.json` stores rows under top-level key **`rows`** (2,470 rows, 1,033,689 bytes), but the Worker handler looked up `raw.customers || raw.patterns || raw.items || raw.data`, never `raw.rows`. Consequently the MCP tool returned 0 rows for every query even though `r2_get_json_report` returned data.

**Bug 2 - R2 wrapper freshness != row content freshness.**

- `ops_freshness_summary` checks only R2 `uploaded` age. `live-wagers/latest.json` uploads frequently and is marked `FRESH`, yet all 8,707 rows inside have `InsertDateTime` between **`2026-12-13T18:56:30` and `2026-12-15T17:25:16`** (the upstream `getBetTicker` source itself returns a frozen/historical window; `capture-health/latest.json` confirms `live_positions_cron` captured 8,707 rows from `getBetTicker`).
- `customer-patterns/latest.json` is uploaded/stored with `generatedAt: "2026-12-15T22:15:18.796Z"` (~6.9 days old, 60-min SLA), but tools returned it without any staleness signal.

**Changes deployed in v1.2.3 (all additive - existing response keys preserved):**

- `customer_pattern_search`:
  - Reads row arrays via shared `snapshotRows` (includes `rows`, `wagers`, `tickets`, `items`, `LIST`, `data`, etc.).
  - Filters: exact case-insensitive `customerId`, `style` (matches `styles` array, e.g. `closing_line_sharp`), exact `ringClusterId`, and substring `query` (searches `customerId`, `agentId`, `masterAgentId`, `ringClusterId`, `styles`). `limit` integer 1-200 (default 50).
  - Returns `rowsKey`, `uploaded`, `generatedAt`, `windowDays`, `filter`, `totalRows`, **`matchedCount`** (all matching rows before cap), **`returnedCount`**, `truncated`, `matched` (capped slice), plus `freshness` and `warnings`.
- Freshness helper `buildFreshnessMeta` / `withFreshness`:
  - Computes `uploadedAgeMinutes`, `generatedAgeMinutes` (`uploadStale` when best upload/generated age > `slaMinutes`), and `contentMaxDate` vs today's UTC date (`contentStale` when row dates end before today).
  - Attached additively to `wager_query` and `wager_describe` (top-level `freshness` + `warnings`, SLA 1440m for row window; flags Dec 13-15 row dates as historical window), `wager_search` (per-source `out[src].freshness` and `warnings`, keeping top-level filename keys unchanged), and `customer_pattern_search` (SLA 60m on `generatedAt`/`uploaded`).
  - Tool descriptions updated to describe new filters and additive `freshness`/`warnings`; `ops_freshness_summary` description notes it checks R2 upload age (pair with `wager_describe` for row content windows). `version` = `1.2.3` in `/health` and `initialize.serverInfo.version`; 12 tools total.

**Source & tests:**

- Source saved in repo: `scripts/cloudflare/bookdeskops-mcp.worker.js` (ESM JS, `main_module: worker.js`).
- Unit tests with mock R2 bucket: `scripts/cloudflare/bookdeskops-mcp.worker.test.ts` (version/health/tools count, `customer_pattern_search` `rows` key + all filters + limit/truncation + stale vs fresh warnings, `wager_query`/`wager_describe`/`wager_search` content-stale detection on fresh upload). Run: `bun test scripts/cloudflare/bookdeskops-mcp.worker.test.ts`.

**Deployment record (account `7a470541a704caaf91e71efccc78fd36`):**

- Bindings unchanged and verified after deploy: `REPORTS_BUCKET` -> R2 bucket `sportsdesk-ops-reports`, `compatibility_date: "2025-05-01"`, `compatibility_flags: []`.
- New version ID: **`4174fda0-bd04-4673-83c9-77f2ffe6c88f`** (deployment `5cbc4553-5984-440b-8518-3ee8ae6d0d0a`, 100%, uploaded `2026-12-22T19:56:04Z`).
- Previous version ID (rollback target): **`29d5299d-3f2f-4850-b35c-63701a895e58`** (deployment `c02d58d6-45cb-4cda-b74c-e60394cabb76`, version label v1.2.1). Rollback via Cloudflare Workers Versions UI or `POST /accounts/{accountId}/workers/scripts/bookdeskops-mcp/deployments` with `strategy: "percentage"` and versions `[{ percentage: 100, version_id: "29d5299d-3f2f-4850-b35c-63701a895e58" }]`.

**Live verification (through Cloudflare Access using bot service token):**

- `tools/list`: version `1.2.3`, 12 tools.
- `customer_pattern_search({ customerId: "AL1183" })`: `totalRows: 2470`, `matchedCount: 1`, returns real row (`styles: ["closing_line_sharp"]`, `clvBps: 136`, `sharpAxisScore: 61`, `agentId: "BRENTA"`, `masterAgentId: "NOLAWOLF"`) with `freshness.stale: true` and stale warning.
- `customer_pattern_search({ style: "closing_line_sharp", limit: 5 })`: `matchedCount: 26`, `returnedCount: 5`, `truncated: true`.
- `wager_describe({})`: `freshness.contentStale: true`, `contentMaxDate: "2026-12-15"`, warning that row window ends `2026-12-15` despite fresh R2 upload.

### 7.2 Cross-domain customer audit (`/customers`)

Implemented `src/audit/customer-audit.ts` + bot/UI/service wiring (see README "Cross-domain customer audit" section for rule codes, weights and tiers).

**Data observations on live snapshots (2026-12-22):**

- `customer-patterns/latest.json`: 2,470 customers, `venues` all `FANTASY_402`, `generatedAt` Dec 15 (stale). Styles: `recreational` 2,433, `closing_line_sharp` 26, `square` 10, `key_number_buyer` 1, `football_key_number_discipline` 1. `clvBps` non-null for 45, `ringClusterId` non-null for 40 (e.g. `ring-NOLAWOLF`). `delaySec` and `ipSubnets` fields empty across rows. Because `generatedAt` is 7 days old, customer-patterns sharp/CLV/ring signals are labeled **historical window, NOT live today** everywhere.
- Live fantasy402 bridge (`data/fantasy402/live-bundle.json` refreshed every 60s from `dashboard.bookdeskops.com` via our CF Access bot service token): currently ~498 live tickets with **102 routed to `alert` writer** (0 blocked at sample time), 76 resolved flags (`clone_bet` 43, `velocity_market` 18, `batch_replay` 10, `velocity_customer` 4, `opposite_sides_same_customer` 1). `book_alert_clean_elsewhere` cross-checks those ALERT/BLOCKED customers against gsLive and gsBuilder severity (`low`/`medium`/`high` only; `watch` is triage context, not a flag).
- `dashboard.bookdeskops.com` has no `/api/customers*` endpoints (all 404). `kpis.customerBook` (`customers: 2629`, `tickets: 6325`, `customerNetCents: -291166800`) comes from `enriched_customers_full.json` which is not exposed via an API route; Customer Performance filters (`CP`/`CPV`/`CPS`/`G` in `/api/analysis/filters`) require uncaptured `POST /cloud/api/Manager/getAgentPerformance` responses. These remain upstream dashboard collector gaps.
- `wagers-by-state/latest.json` (fresh R2, 168h window, 21,164 distinct wagers, `kind: "gslive-wagers"`): reports `quality.coherenceViolations` `winResultNonPositive: 55` and `loseResultNonNegative: 1278`, and `gradeLagMinutes` `p50: -63`, `p90: 48`, `p99: 97`. Surfaced under `/customers pipeline` and summary `sourceWarnings` as **rollup quality/basis signals to inspect** (likely result/cashout/partial-allocation basis vs insert timestamp), never asserted as proven misgrades.

### 7.3 Poller conflict fix (Telegram 409)

Two runners were polling `getUpdates` on the same bot token: `bot-cli.ts` and `bot.ts` -> `src/bot/telegram-bot.ts` (`bot:automation`, whose `start()` polls `getUpdates` despite the script name). Added shared heartbeat lock `data/telegram-poller.lock.json` (`src/bot/instance-lock.ts`): `bot-cli.ts` uses verified-process `takeover`, `bot.ts` uses `refuse` (exits without polling if another poller is live). Protected system processes (e.g. system `cloudflared tunnel run --token`) are never terminated during takeover.

---

## 8. Pattern & audit mis-scope audit (2026-12-22 fourth pass) — issues found & fixed

We audited our own pattern detectors, cross-domain joins, FDR thresholds and upstream R2 aggregates against live snapshots (before touching rules). Several real mis-scoped rules and upstream data-quality bugs were confirmed with real-data counts.

### 8.1 Wrong / mis-scoped rules found & fixed (with measured real-data impact)

| Area                                                           | What was wrong                                                                                                                                                                                                                                                                                                                                                                                                | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Real-data before -> after                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `patterns.ts` behavioral share tags                            | `parlay_heavy`, `favorite_bettor`, `longshot_hunter`, `market_concentrated`, `sport_concentrated`, `single_win_dependent` had NO minimum ticket floor — a single parlay became `parlay_heavy`, 1 ticket gave HHI=1.0 `stake_concentrated`                                                                                                                                                                     | Require `tickets >= 5` for share tags; `stake_concentrated` also requires HHI >= 0.34 and >= 1.6x uniform baseline (`1/tickets`)                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `parlay_heavy` 99 -> 39 (46 -> 0 under 3 tickets); `market_concentrated` 2,695 -> 1,031 (1,209 -> 0 <3); `sport_concentrated` 2,563 -> 1,002; `stake_concentrated` **1,961 -> 16** (1,211 -> 0 <3); `longshot_hunter` 851 -> 331; `favorite_bettor` 108 -> 43; `single_win_dependent` 701 -> 223 |
| `scoring.ts` `single_win_dependent` flag                       | Fired on 1-ticket winners outside the min-ticket branch                                                                                                                                                                                                                                                                                                                                                       | Require `score.tickets >= 5`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Eliminates 1-ticket `single_win_dependent` flags                                                                                                                                                                                                                                                 |
| `ppm.ts` `ev_hunter` & `positive_ev_hunter`                    | Second `ev_hunter` branch (`positiveEvLegs >= 8 && positiveEvShare >= 0.2`) and flag branches (`positiveEvShare >= 0.1` or `positiveEvLegs >= 5`) allowed NEGATIVE total `evSum` — net -EV bettors labeled "+EV hunters"                                                                                                                                                                                      | Require `evSum > 0` on both `ev_hunter` branches and on `positive_ev_hunter` (plus >=3 legs at >=15% share or >=8 legs)                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `ev_hunter` with `evSum <= 0`: **10 of 17 -> 0 of 7**; `positive_ev_hunter` flag with `evSum <= 0`: **211 of 255 -> 0 of 6**                                                                                                                                                                     |
| `ppm.ts` `gslive_flagged_overlap` circular watch escalation    | `gsliveSev !== 'none'` included gsLive `'watch'` -> bumped PPM severity to `watch` and labeled channel `gslive_flagged_overlap` even when PPM had zero edge                                                                                                                                                                                                                                                   | Only `gsliveSev` in `low/medium/high` triggers channel & PPM `watch` overlap bump                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Circular `watch -> watch` PPM overlaps eliminated (all remaining `gslive_flagged_overlap` channels have gsLive low–high flag)                                                                                                                                                                    |
| `ppm.ts` `low_leg_high_z` & `stat_edge` outlier dominance      | 5–9 leg bursts reached `medium` at Z>=3.5; `stat_edge` medium/low `maxZ` branches had no `topWinShare` guard (e.g. `RIP146` winZ=0.22, profitZ=4.75, 83% of profit from 1 leg was `medium stat_edge`)                                                                                                                                                                                                         | `low_leg_high_z` capped at `watch`; `stat_edge` maxZ branches require `topWinShare <= 0.75` (or ex-top >= $500 path)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Small-sample bursts no longer rated `medium`; single big-odds hit no longer triggers `stat_edge` on Z alone                                                                                                                                                                                      |
| `betlog-meta.ts` `unthrottled_sharp`                           | Fired for `severity !== 'none'` (incl. `watch`) OR mere `ringClusterId !== ''` with only >=3 live legs — 4 of 9 rows were `none`/`watch`                                                                                                                                                                                                                                                                      | Require `severity` in `low/medium/high` + `profit > 0` + `liveLegs >= 5`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `unthrottled_sharp` 9 -> 5, all low/med/high (0 `none`/`watch`)                                                                                                                                                                                                                                  |
| `microstructure.ts` `collar_evasion_ring` & `uncollared_sharp` | A too-broad ring condition (`ringClusterId !== '' && (maxLimitShare >= 0.5 \|\| score.profit > 0)`) labeled non-max-limit bettors as `collar_evasion_ring` (`link_collar_across_ring_accounts`); `uncollared_sharp` included `watch`-only                                                                                                                                                                     | `collar_evasion_ring` requires `tickets >= 4 && maxLimitShare >= 0.4`; `uncollared_sharp` & `crossPlatformSharpOverlap` exclude `watch`-only                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `collar_evasion_ring` 11 -> 7; with `maxLimitShare < 0.4`: **3 -> 0**                                                                                                                                                                                                                            |
| `fantasy402.ts` `crossDomainSeverity` & `isPeerFlagged`        | (a) `volumeMismatches > 0` (normal risk-weighted volume) and bare `domainsActive >= 2` gave `crossDomainSeverity: 'watch'`; (b) `isPeerFlagged` treated `watch` as flagged; (c) `velocity_market` market-surge notice flags counted same as `clone_bet`, and any `flagsCount > 0` gave `medium`. Result: the ONLY live `high` cross-domain account (`LEOS890`) had `gs=none, ppm=watch, flag=velocity_market` | Added `customerFlagsCount` vs `contextFlagsCount` on player rows (`velocity_market` = context-only via `F402_CONTEXT_ONLY_RULES`); `flaggedCustomers` counts customer-targeted flags and new `contextOnlyFlagCustomers` counts context-only; `isPeerFlagged` = `low/medium/high`; `crossDomainSeverity` high = customer-targeted F402 flag + peer low–high flag, medium = customer-targeted flag (or >=3 cross-writer + peer flag), watch = peer low–high flag or >=3 cross-writer on multi-domain; `connections` `kind` separates `flag_overlap` / `f402_pattern_overlap` / `player_overlap` | F402 `high` from notice+watch: **1 -> 0** (real clone+low flag reaches high when present); `watch` 153 -> 8 (volume-only false `watch` eliminated); `contextOnlyFlagCustomers` reported explicitly (~20 accounts)                                                                                |
| `player-explainer.ts` (`/player` & Mini App `whyFlagged`)      | `gsSev !== 'none'` / `ppmSev !== 'none'` treated `watch` as flagged (`isFlagged=true` -> red `🚨 Why Flagged` banner); any `flagsCount > 0` (incl. `velocity_market`) set `f402Flagged`; `unflaggedNotes` hardcoded `<10 tickets`, `<3.50` and `<2.50` even when wrong for `watch` players                                                                                                                    | `gsFlagged`/`ppmFlagged` require `low/medium/high`; `f402Flagged` uses `customerFlagsCount` via `getF402FlagCounts`; `watch` shown as explicit context in `headline` (`Unflagged (gsLive WATCH context only)`) and notes without fake thresholds                                                                                                                                                                                                                                                                                                                                              | Watch-only and market-velocity-only accounts now get `isFlagged: false` and `ℹ️ Screening Verdict`                                                                                                                                                                                               |
| `customer-audit.ts` `book_alert_clean_elsewhere` scope         | Treated F402 ALERT/BLOCKED accounts ABSENT from gsLive/gsBuilder as "clean elsewhere" — absence is not verified cleanliness                                                                                                                                                                                                                                                                                   | Split into `book_alert_clean_elsewhere` (requires gsLive/gsBuilder presence + neither flagged at low/med/high) and `f402_alert_only_unlinked` (absent from both, 8-pt context weight). New `/customers f402-only` command/button and Mini App `F402-Only` chip / `channel=f402only`                                                                                                                                                                                                                                                                                                           | Cleanly separates cross-book blind spots (48 on batch snapshot, ~50 live) from F402-only ALERT accounts (~32)                                                                                                                                                                                    |

### 8.2 New upstream data-quality issues found in `customer-patterns/latest.json` (R2)

1. **`betCount` is hard-capped at 16.** Across 2,470 rows the distribution decays smoothly from 882 rows at `betCount=1` to 190 at `10`, then 1, 2, 3, 2, 2 at 11..15 and **jumps to 33 at 16 with ZERO rows above 16** (and all 50 `netUsd` non-null rows have `betCount` 8..16, mostly 16). `betCount` is a capped sample size, not the customer's 30-day ticket count — average-stake or per-ticket ratios computed from it would be wrong.
2. **`holdPct`, `netUsd`, and `handleUsd` do not reconcile.** Of the 50 rows where all three are present (`handleUsd > 0`), **44 (88%)** fail reconciliation under **both** unit interpretations (`netUsd` as dollars or cents) and both sign conventions (customer return vs book hold) beyond tolerance, e.g. `BB687` (`handleUsd=502.05`, `netUsd=-21979`, `holdPct=25`) and `AL1183` (`handleUsd=625`, `netUsd=15726`, `holdPct=-25`). `holdPct` also clusters at exact `+25` / `-25` (apparent ±25 clamp). Likely upstream unit mismatch + different bet sample windows/clamps in the `customer-patterns` producer.
   - Previously we rendered `Net $15,726` from raw `netUsd` in customer detail cards. Now `customer-audit` runs `analyzeCustomerPatternsQuality` on every build: summary exposes `customerPatternsMaxBetCount`, `customerPatternsCappedBetCountRows`, `customerPatternsPnlCheckedRows`, `customerPatternsPnlInconsistentRows`; rows expose `cpPnlConsistent` and `cpBetCountCapped` (and `cpHoldPct`); `sourceWarnings`, `/customers` overview, `/customers pipeline`, and HTML warn explicitly, and cards show `holdPct` + handle and omit non-reconciling `netUsd` instead of misreporting dollars.
3. **`clvBps` coverage is very sparse:** only 45 of 2,470 rows have non-null `clvBps`, and all 17 with `clvBps >= 300` are already `closing_line_sharp` (`sharpAxis` 84–90). Our `closing_line_sharp` rule's CLV-only fallback now also requires `sharpAxisScore >= 50` so a noisy small-sample CLV on a low-axis recreational account cannot trigger it by itself.

### 8.3 API filter scoping fix

`GET /api/customers` previously defaulted `tier=active` even when an explicit `rule=` filter was passed, which hid context rules scoring below watch (`f402_alert_only_unlinked` = 8 pts -> `tier: 'none'`). Default `tier` is now `all` whenever `rule` or `agent` query params are supplied.

### 8.4 Regression coverage

Added `src/audit/pattern-scope-regression.test.ts` (all source-rule fixes) plus expanded `src/audit/customer-audit.test.ts` and `src/bot/customer-audit-bot.test.ts` (cross-book vs F402-only split, quality analyzer, Mini App filters). All pre-existing tests passed unchanged after the source fixes.

---

## 9. Cross-domain Winners & P&L breakdowns (2026-12-22 fifth pass)

Added `src/audit/winner-breakdowns.ts` (`buildWinnerBreakdowns`, `writeWinnerBreakdownOutputs`, `refreshF402OpenWinnerSlicesInStore`) and `/winners` bot command, `GET /api/winners`, Mini App explorer and HTML report.

### What already existed vs what was missing

- Already existed: `market_pricing_scores.csv` (gsLive straight-only segments by sport/category/market/period), `ppm_market_ev.csv` (gsBuilder by sport+league+marketId+market), `agent_summary.csv` (by agent), `player_odds_buckets.csv` / `ppm_odds_buckets.csv` (player odds distributions — not winner P&L slices), and `market_registry.csv` / `settlement_oracle.csv` (settlement oracle coverage/mismatches — not win rates/ROI).
- Missing and now added: unified cross-domain winner/P&L/open-risk breakdowns across **domain, channel, betType, subSport, marketId** plus **2-way cross-tabs** (`subSport_betType`, `channel_betType`, `channel_subSport`, `subSport_marketId`) with domain and basis attached to every row.

### Upstream settled-data availability findings

- **gsLive settled tickets:** fully available locally (`NormalizedTicket[]` from window-filtered ledger). Ticket-level channel/betType slices use `unitBasis='ticket'`; marketId and subSport slices use `unitBasis='leg_allocated'` (even `1/legCount` share of ticket risk and net per leg — sums reconcile to exact ticket risk & net; win/loss counts are leg counts).
- **gsBuilder settled legs:** `loadPpmLegs` (`49,838` leg rows in current CSV set) has per-leg allocated `risk`/`result` (verified on parlay groups: legs settle independently per row, e.g. ticket with 4 legs each `risk=38` and leg results `+42.32 / -38 / -38 / -38`). Non-decisive/non-settled states excluded from win rate: `cancel` (359), `reject` (314), `push` (98), `pending` (17), `half lose` (15), `half win` (2), `cashout` (2). Raw `leg.marketKind` is null on all rows — breakdown reuses `resolveMarketKind()` from `market-registry.ts` so marketKind labels are populated.
- **fantasy402 settled winners: NOT CAPTURED upstream.** `liveWagers` (`getBetTicker`) are open tickets (`wagerStatus` empty); `live-bets/latest.json` and bridge `liveBets` are `/cloud/api/Report/Pending` open liability (note two different windows: R2 `live-bets/latest.json` reports 3,974 pending from `f402-bets.jsonl (24h open window)` while bridge `/api/live-bets` reports 172 from `/Report/Pending`); `live-bets/enriched.json` is Dec 15 (`complete: false`, `status: "P"`); bridge job `wagers-by-state` is timing out (`timeout after 120000ms` in `kpis.bridge.jobs`). Therefore fantasy402 settled `winRate`/`playerNet` are never invented — F402 is reported as `metricScope='open_liability'` by writer channel (`internet`/`alert`/`gslive`/`gsbuilder`/`blocked`), wagerType code + leg structure (`M (1-leg)` etc., codes reported raw without guessing meanings), and sport family, plus separate `f402PendingBySubSport` (`/Report/Pending` `bySubSport`, cents→USD) for `NFL`/`College`/`NCAA`-level pending liability.
- **Sub-sport cross-domain naming trap avoided:** gsLive `leagueName` and gsBuilder `league` share league strings (`NFL`, `COLLEGE FOOTBALL`, `NBA`), so `subSportComparison` compares those two settled domains side-by-side. F402 ticker legs carry sport family (`Football`) rather than league — kept separate from league labels. Also avoided mixing independent `topSport` and `topLeague` maxima (player rows can show `topSport=BASKETBALL, topLeague=NFL` on multi-sport bettors) by pairing subSport from the same leg.
- **R2 `wagers-by-state/latest.json`** (kind `gslive-wagers`) provides an independent 168h gsLive state cross-check (`win` 9,731 legs legResult +$1.48M, `lose` 13,425 legs legResult -$1.69M, `push` 226 legs 0, `pending` 45 legs 0, net `legResult` -$205,917.64 → ~5.5% house hold on $3.71M leg risk) — surfaced in `/winners states`, `/winners domain`, and HTML with its capturedAt/window explicitly labeled. Note bridge `wagers-by-state` job timeout explains why this R2 object is a cached gsLive build.
