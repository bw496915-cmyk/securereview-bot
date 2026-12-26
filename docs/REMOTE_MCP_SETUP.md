# Remote MCP Setup Runbook (Windows Tunnel + Cloudflare Worker)

This repo ships **both** remote Streamable HTTP MCP options for teammates and headless remote sandboxes while keeping all existing loopback, API-key, read-only allowlist, and offline-snapshot guards intact.

## Option 1 — Local Windows Streamable HTTP MCP + Named Cloudflare Tunnel + Access

Use this option when authorized teammates or remote sandboxes need live access to snapshots sitting on this Windows machine (only reachable while this PC and `cloudflared` stay online).

### Local files

- Server module: `src/mcp/remote-http-server.ts`
- CLI entrypoint: `audit-mcp-http-server.ts` (`bun run mcp:audit:http`)
- Tunnel template: `deploy/cloudflared/securereview-mcp.config.yml.example`

### Safeguards built in

- Binds strictly to loopback (`127.0.0.1:8791`) and refuses non-loopback hosts unless `allowNonLoopback: true` is passed programmatically.
- Fails closed without Bearer token auth (`REMOTE_MCP_BEARER_TOKENS`, comma-separated for zero-downtime rotation, or persisted `data/remote-mcp-token.txt`). Compares tokens via SHA-256 + `timingSafeEqual` so length differences never leak.
- Forces `AUDIT_TOOLS_LIVE_NETWORK=off` on every remote call so remote sandboxes never trigger upstream sportsbook/Manager Tools probes.
- Restricts exposed tools to `REMOTE_MCP_DEFAULT_TOOL_ALLOWLIST` (excludes `manager_tools_session` and `telegram_command` unless explicitly opted in via `REMOTE_MCP_ALLOWED_TOOLS`; wildcards ignored).
- Edge header gate (`REMOTE_MCP_REQUIRE_CF_ACCESS`, **defaults to `true`** — fail-closed, matching `workers/remote-audit-mcp`) requires `CF-Access-Jwt-Assertion` or `CF-Access-Client-Id` + `CF-Access-Client-Secret`. Set `REMOTE_MCP_REQUIRE_CF_ACCESS=false` only for local loopback testing without Access.
- Limits body size to `64 KiB` (`413`), requires `application/json` (`415`), enforces single-origin CORS (never `*`), and rate-limits per client (`120 req/min` default, `429` + `Retry-After`) in a bounded `10,000`-entry bucket map with expired-first LRU eviction.

### Windows setup steps

1. **Create a named Cloudflare Tunnel** (never commit credentials JSON):
   ```powershell
   cloudflared tunnel login
   cloudflared tunnel create securereview-mcp
   cloudflared tunnel route dns securereview-mcp securereview-mcp.bookdeskops.com
   ```
2. **Copy the tunnel template outside version control** (`%USERPROFILE%\.cloudflared\securereview-mcp.yml`) from `deploy/cloudflared/securereview-mcp.config.yml.example` and fill in your Tunnel UUID, credentials file path, hostname, and Cloudflare Access AUD tag.
3. **Create a reusable Cloudflare Access Service Auth policy** (not an `Allow` policy — per Cloudflare One docs, headless service tokens require **Service Auth**):
   - Create a Service Token (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) for each remote sandbox or team consumer.
   - Attach a reusable `Service Auth` (`non_identity`) policy referencing those tokens to the `securereview-mcp.bookdeskops.com` Access application.
   - If you also add this server as an upstream behind `mcp-portal.bookdeskops.com`, authorize the portal's service token on both the portal Access app and this upstream Access app.
4. **Configure local env vars** in `.env` (never print or commit secret values):
   ```dotenv
   REMOTE_MCP_HOST=127.0.0.1
   REMOTE_MCP_PORT=8791
   REMOTE_MCP_BEARER_TOKENS=<generate-32+-char-random-token>
   REMOTE_MCP_REQUIRE_CF_ACCESS=true
   ```
5. **Start the server and tunnel** (run manually when you want remote access live):
   ```powershell
   bun run mcp:audit:http
   cloudflared tunnel --config "$env:USERPROFILE\.cloudflared\securereview-mcp.yml" run securereview-mcp
   ```

### Remote client / sandbox JSON configuration

```json
{
  "mcpServers": {
    "securereview-windows": {
      "url": "https://securereview-mcp.bookdeskops.com/mcp",
      "headers": {
        "Authorization": "Bearer ${REMOTE_MCP_BEARER_TOKEN}",
        "CF-Access-Client-Id": "${CF_ACCESS_CLIENT_ID}",
        "CF-Access-Client-Secret": "${CF_ACCESS_CLIENT_SECRET}"
      }
    }
  }
}
```

---

## Option 2 — Always-On Cloudflare Worker Remote MCP + Sanitized R2 Snapshots

Use this option when remote sandboxes need 24/7 uptime even when your Windows PC is asleep/offline, with zero raw customer rows stored at the edge.

### Local files

- Worker config: `workers/remote-audit-mcp/wrangler.jsonc` (`compatibility_date: "2026-12-26"`, Logs + Traces enabled)
- Worker source: `workers/remote-audit-mcp/src/index.ts`
- PII/secret-stripping exporter: `scripts/export-sanitized-remote-snapshot.ts` (`bun run mcp:remote:export`)

### Exposed read-only R2 tools

- `remote_overview` (`overview.json` — aggregate KPIs with `gslive`, `gsbuilder`, `fantasy402` kept separate)
- `remote_freshness` (`freshness.json` — `sourceCoverage` sole freshness authority, `sourceWindowShortfalls`, `scoring.suppressedRules`)
- `remote_data_inventory` (`data_inventory.json` — metadata presence flags only)
- `remote_contract_summary` (`contract_summary.json` — static Manager Tools channel contract)
- `remote_list_snapshots` (R2 object listing under `SNAPSHOT_PREFIX`)

### Deploy & refresh steps

1. **Export sanitized aggregate JSON locally** (fails closed if any forbidden PII key or secret-shaped token survives):
   ```powershell
   bun run mcp:remote:export -- --source reports/audit/latest --out dist/remote-mcp-snapshot
   ```
2. **Create the R2 bucket and upload the sanitized bundle**:
   ```powershell
   wrangler r2 bucket create securereview-sanitized-snapshots
   wrangler r2 object put securereview-sanitized-snapshots/latest/overview.json --file dist/remote-mcp-snapshot/overview.json
   wrangler r2 object put securereview-sanitized-snapshots/latest/freshness.json --file dist/remote-mcp-snapshot/freshness.json
   wrangler r2 object put securereview-sanitized-snapshots/latest/data_inventory.json --file dist/remote-mcp-snapshot/data_inventory.json
   wrangler r2 object put securereview-sanitized-snapshots/latest/contract_summary.json --file dist/remote-mcp-snapshot/contract_summary.json
   wrangler r2 object put securereview-sanitized-snapshots/latest/manifest.json --file dist/remote-mcp-snapshot/manifest.json
   ```
3. **Generate Worker binding types, set the Bearer secret, and deploy**:
   ```powershell
   Set-Location workers\remote-audit-mcp
   wrangler types
   wrangler secret put REMOTE_MCP_BEARER_TOKEN
   wrangler deploy
   ```
4. **Put a custom domain behind Cloudflare Access** with a reusable **Service Auth** policy (`CF-Access-Client-Id` / `CF-Access-Client-Secret`). Keep `REQUIRE_CF_ACCESS` set to `"true"` in `wrangler.jsonc`.

---

## Verification (offline)

```powershell
bun run mcp:remote:test
bun test src/mcp/audit-server.test.ts src/mcp/web-allowlist.test.ts
bun run secret:scan
```
