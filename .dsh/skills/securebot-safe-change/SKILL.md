---
name: securebot-safe-change
description: Use when changing, reviewing, or checking SecureBot in its own workspace. Covers safety boundaries for the audit bot, Mini App, MCP tools, and sensitive customer data; routine status stays static and local.
---

# SecureBot safe change

Read `README.md` and `AGENTS.md` first. SecureBot is a Bun-native sportsbook
audit engine with a Telegram poller, Mini App, live-data integrations, and
read-only audit tools. It handles sensitive customer and wager data.

## Before editing

1. Check `git status` and preserve existing local changes.
2. Identify whether the change touches auth, route registration, MCP tools,
   live-network refreshes, report/export data, or persisted customer state.
3. Never read or print `.env` or secret/key/session files (`data/miniapp-api-key.txt`,
   `data/mt-sessions.json`). Inspect `.env.example` only for variable names or
   placeholders. Keep raw customer records from `data/` and `reports/` out of
   output; only inspect them on explicit user request using anonymized aggregates.

## Safety

- Do not start the bot, poller, Mini App, or tunnel during checks. Avoid
  `bun run bot`, `start`, `dev`, `bot:automation`, `bot:configure`, and
  `bot:avatar`.
- Do not call live audit/probe/refresh/publish/MCP paths or read customer data
  unless the user explicitly authorizes that operation.
- Keep API key authentication, the Mini App MCP read-only allowlist, loopback
  default, SSRF helper guards, and dotenv ignore rules intact. They can be
  removed accidentally by a refactor.
- Routine status uses the default workspace's `project_status` static checks:
  no network, no service startup, no `.env` value reads.
- Do not run `bun run verify` from routine status or preflight. Run it only on
  explicit request; it writes gitignored coverage/dist artifacts and executes
  the full test/build gate.

## Validation

- Batch related edits first instead of running checks between every edit, and
  never leave a code change unverified after the final edit.
- Report only verification you actually observed; tag unobserved claims
  `[INFERENCE]` and never fabricate output.
- Focused safe checks on the changed code: `bun test <specific-test-file>` (some
  tests can start loopback fixtures; avoid if that is not desired), plus
  `bun check` / `bun lint` on changed files. When changing what a function
  returns or prints, verify callers and their tests too.
- Explicit full gate: `bun run verify` from this directory (or the default
  workspace's explicit `verify_project` for `securebot`).
- Clean up throwaway scripts after proving a fix, and never delete a recorded
  verification/probe history file as part of validation.
