# SecureBot agent guide

Read `README.md` before changing this project. SecureBot is a Bun-native
sportsbook audit engine with a Telegram bot, an API-key-protected Mini App,
live-data integrations, and read-only MCP/CLI audit tools. It handles customer
wager data, so routine checks must stay local and metadata-only.

## Safety boundaries

- Never run `bun run bot`, `bun run dev`, `bun run start`, `bun run bot:automation`,
  `bun run bot:configure`, `bun run bot:avatar`, or another server/tunnel command
  during routine checks. They can poll Telegram, start the Mini App/tunnel, take
  locks, write runtime data, or make live network calls.
- Never read or print `.env` values, `data/`, `reports/`, `data/miniapp-api-key.txt`,
  or other credential/session/customer files. `.env.example` is the only env file
  suitable for inspecting variable names and placeholders.
- Do not call live audit, MCP probe, refresh, publish, or export paths unless the
  user explicitly asks. "Read-only" tools can still contact upstream services.
- Keep the API auth guard, Mini App MCP read-only allowlist, loopback host
  default, remote-image SSRF helper guards, and dotenv ignore rules intact. The
  default workspace `project_status` performs only static, in-memory marker
  checks for these; they are guardrails, not runtime proof.
- `bun run verify` is the explicit verification gate. It writes gitignored
  coverage/dist artifacts and runs tests/builds; never call it from routine
  status, report, panel refresh, or scheduled preflight.

## Toolchain and workspace

- Bun is pinned at `1.5.0` in `.bun-version`; TypeScript is pinned exact at
  `7.1.2` in `package.json`. Keep `bunfig.toml`'s `[install] exact = true`.
- This project is managed read-only by the default workspace's
  `@local/dsh-project-ops` plugin. Use its `project_status`/`project_report`
  checks for local health, and `verify_project` only on explicit request.
- The project-specific change runbook is
  `.dsh/skills/securebot-safe-change/SKILL.md`.
