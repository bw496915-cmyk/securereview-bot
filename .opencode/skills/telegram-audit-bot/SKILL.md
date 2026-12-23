---
name: Telegram Audit Bot Operations
description: Operate, query, troubleshoot and safely extend the @securereview_bot Telegram audit bot, its group Q&A, Mini App API, MCP integrations and read-only audit tool surface.
---

# Telegram Audit Bot (`@securereview_bot`)

Use this skill when the user wants to query the Telegram audit bot, run bot commands programmatically, inspect group Q&A, check bot/Mini App/MCP health, restart or troubleshoot the bot, or add new bot commands/tools.

## Ground rules

- **Never print secrets**: `TELEGRAM_BOT_TOKEN`, `MINIAPP_API_KEY`, `BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET` and CF Access tokens stay in `.env` or `data/miniapp-api-key.txt`. Never echo them into output or commit them.
- **Never edit `~/.dsh`**.
- **Read-only by default**: query bot commands via tools or HTTP GET. Confirm with the user before `/runaudit`, `/export`, changing group domains, or restarting the live bot.
- **Verify with `bun run verify`** from `C:\Users\bobby\dev\apps\my-app` before claiming code changes are done.

## How to call the bot's audit tools

Tools are defined in `src/audit/audit-tool-definitions.ts` and executed by `src/audit/audit-tools.ts`. All 8 are strictly read-only.

### 1. Via MCP server `audit-bot` (preferred in OpenCode)

Project config `opencode.json` registers local stdio MCP server `audit-bot` (`bun audit-mcp-server.ts`).

- Code Mode (`execute`): `await tools.audit_bot.overview({})`, `await tools.audit_bot.telegram_command({ command: '/anomalies pastpost' })`
- Tool names if `codemode: false`: `audit_bot_overview`, `audit_bot_customer_base`, `audit_bot_winners`, `audit_bot_channel_domain`, `audit_bot_wager_issues`, `audit_bot_ip_lookup`, `audit_bot_connection_health`, `audit_bot_slice_analytics`, `audit_bot_player_profile`, `audit_bot_audit_policy`, `audit_bot_lookalikes`, `audit_bot_telegram_command`.
- Check connection with `opencode mcp list` (from `apps/my-app`). If running OpenCode from a parent folder, open `apps/my-app` as the workspace or run `opencode mcp add audit-bot -- bun audit-mcp-server.ts`.

### 2. Via CLI fallback (works even when the bot is offline)

Run from `apps/my-app` (uses `AUDIT_OUT_DIR` or `reports/audit/latest`):

```powershell
bun audit-tools-cli.ts list
bun audit-tools-cli.ts call overview
bun audit-tools-cli.ts call telegram_command '{"command":"/winners channel"}'
```

### 3. Via running bot HTTP API

- Local base URL: `http://127.0.0.1:8787` (port from bot logs if overridden).
- Key file: `data/miniapp-api-key.txt` (send as `x-api-key` header or `api_key` query param; never print the key).
- Endpoints:
  - `GET /api/health`, `GET /api/summary`, `GET /api/domains`, `GET /api/mcp`
  - `GET /api/tools` -> all tool schemas
  - `POST /api/tools/call` body `{"name":"wager_issues","arguments":{"category":"slow_feed"}}`

PowerShell example that never leaks the key:

```powershell
$key = (Get-Content data/miniapp-api-key.txt -Raw).Trim()
Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/tools/call' -Method Post `
  -Headers @{ 'x-api-key' = $key } -ContentType 'application/json' `
  -Body '{"name":"customer_base","arguments":{"tier":"high","limit":10}}'
```

## Telegram surfaces inside Telegram

- Read `references/bot-operations.md` for command map, group admin rules, restart/tunnel procedure and file layout.
- Key commands:
  - `/anomalies [pastpost|copy|ip|slowfeed|errors|all] [player|IP|domain]` — wager integrity & feed audit.
  - `/customers [high|alerts|cross|sharp|agent <name>]` — customer-base audit.
  - `/winners [channel|market|type|sub|pending]` — winners/hold breakdowns.
  - `/gslive ...`, `/ppm` (`/gsbuilder`), `/fantasy402 ...` — domain views.
  - `/issues [code|domain]`, `/clusters`, `/cobet`, `/chains`, `/ip [IP|player]`, `/crossdomain [infra]` — deeper pivots.
  - `/mcp status|audit|docs|f402 freshness|call` — MCP hub (group-admin gated in groups).
  - Natural language in connected groups (or `/ask ...`): e.g. "any past posting on S1520?", "show slow feed spikes", "who is copying sharp wagers?".

## When modifying bot code

1. Commands route through `src/bot/audit-handlers.ts` (`routeBotMessage`, `routeBotCallback`, `BOT_COMMANDS`); async `/mcp` and `mcp:` callbacks are handled in `bot-cli.ts` via `src/bot/mcp-commands.ts`.
2. Natural-language group Q&A classification lives in `src/bot/group-qa.ts` (`classifyAuditQuestion`, `shouldHandleGroupMessage`).
3. Group admin gating is enforced for `GROUP_ADMIN_COMMANDS` (`connect`, `disconnect`, `domain`, `groupdomain`, `mcp`, `start`, `menu`) in `bot-cli.ts`. Do not weaken admin checks in group chats.
4. Keep `bun run verify` green, add tests with mocked `fetch`/temp dirs (never write tests into real `reports/audit/latest` or real `.bot.pid`).
