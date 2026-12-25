# SecureBot agent guide

Read `AGENTS.md` first; consult only the relevant section of `README.md` or
`docs/` when changing that subsystem (do not load the full 109 KB `README.md`
for small edits). SecureBot is a Bun-native sportsbook audit engine with a
Telegram bot, an API-key-protected Mini App, live-data integrations, and
read-only MCP/CLI audit tools. It handles customer wager data, so routine checks
must stay local and metadata-only.

## Safety boundaries

- Never run `bun run bot`, `bun run dev`, `bun run start`, `bun run bot:automation`,
  `bun run bot:configure`, `bun run bot:avatar`, or another server/tunnel command
  during routine checks. They can poll Telegram, start the Mini App/tunnel, take
  locks, write runtime data, or make live network calls.
- Never print `.env` secret values or read/print `data/miniapp-api-key.txt`,
  `data/mt-sessions.json`, or other credential/session/secret files.
  `.env.example` is the default file for inspecting variable names and
  placeholders; targeted, non-echoing updates to non-secret `.env` config
  keys (e.g., `AUDIT_*`, `MINIAPP_HOST`, `MINIAPP_PORT`) are allowed only
  when explicitly requested by the user and without printing secret values.
- Do not read `data/` or `reports/` or run `bun run audit` against real
  customer data during routine checks. Only inspect `data/` or `reports/` (or
  run offline `bun run audit`) when the user explicitly asks, and report
  anonymized/aggregate summaries rather than dumping raw customer records.
- Do not call live audit, MCP probe, refresh, publish, or export paths unless the
  user explicitly asks. "Read-only" tools can still contact upstream services.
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
