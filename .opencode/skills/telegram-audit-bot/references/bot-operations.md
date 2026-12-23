# Bot runtime, commands and troubleshooting reference

## Runtime layout (`C:\Users\bobby\dev\apps\my-app`)

- Entry point for live bot: `bot-cli.ts` (`bun bot-cli.ts`). `bot.ts` and `index.ts` are older/alternate entrypoints.
- Mini App HTTP server: `src/bot/webapp.ts` (`createMiniAppFetchHandler`, `startMiniAppServer`).
  - `/api/*` and `/reports/*` require `x-api-key` (or `api_key` query) when an API key is configured (`MINIAPP_API_KEY` or persisted `data/miniapp-api-key.txt`).
  - Mini App HTML: `src/bot/miniapp-html.ts`.
- Store snapshot: `loadAuditBotStore(outDir)` in `src/bot/store.ts` reads `reports/audit/latest/*.csv` and `*.json` (`AUDIT_OUT_DIR` overrides `outDir`).
- Bot refresh: `/runaudit` (sets `triggerAuditRun` in `BotResponse`; `bot-cli.ts` re-runs `runAudit`, refreshes F402 and customer audit, reloads `store`).
- Logs: `logs/bot-stdout.log`, `logs/bot-stderr.log`, `logs/telegram-bot.log`. PID file `.bot.pid`. Single-instance poller lock in `src/bot/instance-lock.ts` (acquire before polling Telegram to avoid 409 conflicts).
- Tunnel providers: `MINIAPP_TUNNEL_PROVIDER` (`cloudflare` native quick tunnel by default, `ssh` for localhost.run). Tunnel URLs rotate; check `Mini App tunnel reconnected:` lines in `logs/bot-stdout.log`.

## Restart checklist (only with user approval)

1. Check current PID from `.bot.pid` and verify it is a `bun` process running `bot-cli.ts` (do not kill unrelated bun/node processes on the machine).
2. Stop the old bot PID and its child `ssh` tunnel process if any; wait briefly for the poller lock to release.
3. Start with the same tunnel provider environment the user expects, e.g.:
   - Cloudflare: default (`MINIAPP_TUNNEL_PROVIDER` unset or `cloudflare`).
   - SSH localhost.run: `$env:MINIAPP_TUNNEL_PROVIDER = 'ssh'`.
4. Confirm `Bot @securereview_bot online | commands=...` in `logs/bot-stdout.log`.
5. Confirm `GET http://127.0.0.1:8787/api/health` and `/api/mcp` with `x-api-key`.
6. Confirm public tunnel `GET <publicUrl>/api/health` with `x-api-key` and unauthenticated `/api/mcp` returns `401`.

## Group Q&A rules

- `/connect open` or `/connect mentions` — group admins only. Stores entry in connected groups (`data/` JSON path managed by bot).
- `/domain all|gslive|gsbuilder|fantasy402` — sets default domain for group Q&A (group admins only).
- `/mcp` and `mcp:` inline callbacks — group admins only.
- `shouldHandleGroupMessage`: in `mentions` mode responds only to bot mentions, replies to bot messages, or slash commands addressed to this bot. In `open` mode also responds to question starters / `?` / known player IDs / IPs / ring IDs / agent names.
- `classifyAuditQuestion` routes natural language to bot commands including `anomalies`, `customers`, `winners`, `issues`, `ip`, `cobet`, `chains`, etc.

## MCP integrations status interpretation

Built-ins in `src/mcp/registry.ts`:

- `deepwiki`: public (`https://mcp.deepwiki.com/mcp`) — repo Q&A and wiki structure.
- `cloudflare-docs`: public (`https://docs.mcp.cloudflare.com/mcp`) — Cloudflare docs search (`/mcp docs <query>`).
- `github`: needs `MCP_GITHUB_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` (`needs_token` until set).
- `cloudflare`: needs `MCP_CLOUDFLARE_TOKEN` / `CLOUDFLARE_API_TOKEN` (`needs_token` until set; REST fallback also uses `CLOUDFLARE_ACCOUNT_ID`).
- `bookdeskops`: `https://mcp.bookdeskops.com/mcp` — CF Access service token (`BOOKDESKOPS_CF_ACCESS_CLIENT_ID` + `_SECRET`, or shared `CF_ACCESS_CLIENT_ID` + `_SECRET`) or bearer `MCP_BOOKDESKOPS_TOKEN`.
- `bookdeskops-portal`: `https://mcp-portal.bookdeskops.com/mcp` — same auth pattern.

Never expose write-capable external MCP tools on unauthenticated public routes. Mini App `/api/mcp/ask` is limited to safe read-only DeepWiki Q&A; `/api/tools` and `/api/tools/call` only expose read-only audit tools.
