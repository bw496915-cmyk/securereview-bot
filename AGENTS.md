# SecureBot agent guide

Read `AGENTS.md` first; consult only the relevant section of `README.md` or
`docs/` when changing that subsystem (do not load the full 109 KB `README.md`
for small edits). SecureBot is a Bun-native sportsbook audit engine with a
Telegram bot, an API-key-protected Mini App, live-data integrations, and
read-only MCP/CLI audit tools. It handles customer wager data, so routine checks
must stay local and metadata-only.

## Safety boundaries

- **No secret leakage (metadata-only diagnostics allowed):** Never print or echo
  `.env` / `.env.local` secret values, API keys (`data/miniapp-api-key.txt`), or
  session cookies/tokens (`data/mt-sessions.json`) to stdout, logs, or chat.
  Non-echoing, secret-free metadata checks **are** allowed when troubleshooting
  (e.g., checking env var presence, character length, whitespace/CR/quoting
  issues, inspecting domain keys, timestamps, and role/flavor metadata in
  `data/mt-sessions.json`, or clearing a stale domain entry). Use `.env.example`
  for routine variable lookup; targeted, non-echoing edits to `.env` /
  `.env.local` are allowed when requested or needed for a fix.
- **Customer data & live calls:** During routine/unprompted checks, stay local
  and metadata-only (never run `bun run bot`, `bun run dev`, `bun run start`,
  `bun run bot:automation`, `bun run bot:configure`, `bun run bot:avatar`, or
  other server/tunnel commands, and skip live upstream calls or `bun run audit`).
  When the user asks to inspect, refresh, or troubleshoot auth/feeds/snapshots,
  non-echoing local metadata checks, aggregate/anonymized `data/` and `reports/`
  summaries, offline `bun run audit`, and targeted safe diagnostics (HTTP status,
  headers, cookie _names_ only) are allowed — still never dumping raw customer
  records or secret values, and never starting long-running bots/servers/tunnels
  unless explicitly requested.
- Keep the API auth guard, Mini App MCP read-only allowlist, loopback host
  default, remote-image SSRF helper guards, and dotenv ignore rules intact. The
  default workspace `project_status` performs only static, in-memory marker
  checks for these; they are guardrails, not runtime proof.
- Verification ladder:
  1. Local edits: `bun run check:changed` + targeted `bun test <file>`.
  2. Push gate (auto via `.githooks/pre-push`): `bun run verify:1.5` (typecheck,
     type-aware lint, `deps:check`, full `bun test --check`, and `build:audit`).
  3. Explicit release gate: `bun run verify` (adds coverage, bench, and full
     builds — never call it from routine status, report, panel refresh, or
     scheduled preflight).

## Toolchain and workspace

- Bun is pinned at `1.5.0` in `.bun-version`; typechecking uses Bun's built-in
  `bun check` without a `typescript` devDependency. Keep `bunfig.toml`'s `[install] exact = true`.
- When running inside the parent `dsh` workspace, `@local/dsh-project-ops`
  provides `project_status`/`project_report` (and `verify_project` on explicit
  request). In standalone `my-app` sessions where that plugin is not installed,
  use `securebot-data-ops` (metadata-only freshness/hygiene checks) plus
  `bun run check:changed` / `bun run verify:1.5`.
- The project-specific change runbook is
  `.dsh/skills/securebot-safe-change/SKILL.md`.

## Delivery and execution discipline

- Never fabricate command output or verification results; label any unobserved
  claim `[INFERENCE]` and report only checks actually run.
- Solve the root cause wherever it lives—no symptom patches, suppressed errors,
  special-cased workarounds, stubs, placeholders, or no-ops.
- When replacing or renaming existing code, do a clean cutover: migrate every
  directly affected caller, remove obsolete code/throwaway scripts, and update
  tests asserting on changed return values or printed output (delete tests that
  only pin obsolete mutable contracts).
- Add new tests on request or for plausible consumer-visible edge cases; keep
  them deterministic and isolated.
- Batch related edits before running checks, and never yield a code change
  unverified: after the final edit, run fast targeted checks on the changed
  code (`bun test <file>`, `bun check`, `bun lint`—still honoring the Safety
  boundaries above, reserving full `bun run verify` for explicit gates).
- Keep working until every requested behavior is complete end to end; a
  finished phase or failed check is not a stop (only missing tool access is a
  blocker). Do not narrate token budgets, session limits, or effort estimates,
  and do not run redundant `git` checks just to re-audit edits you already made.
