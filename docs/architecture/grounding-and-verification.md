# Grounding Necessity & D/C/M Verification Accounting

> A grounded readout answers _"these values were observed in these sources, with these suppressions and these caveats"_ and _"these signals were observed non-zero, left as unmeasured placeholders, or absent in this domain."_ It does not answer _"this is the truth about the account"_ or _"the source has everything there is to know."_

**Related — claims vs. artifact integrity:** The D/C/M framing here answers _"what does the readout owe"_ — a witness for each Determination claim, a voucher for each Certifiability claim, and a watcher for each Monotonicity guarantee. A complementary pattern — cryptographic or named-section receipts (such as SecureBot's SHA-256 `DeterministicManifest` in `src/core/artifact-provenance.ts`) — answers _"is this file still intact, and where did these fields come from."_ D/C/M states what the claim owes; receipts state what the artifact owes. Neither substitutes for the other.

SecureBot applies the formal framing from [`nrdxp/grounding-necessity`](https://github.com/nrdxp/grounding-necessity) (the **Three-Source Accounting Law** and **Refinery vs. External Channel $E$**) together with its companion [`factoring-trust`](https://github.com/Cyphrme/factoring-trust) (the three orthogonal verification faces: **Determination ($\mathsf{D}$)**, **Certifiability ($\mathsf{C}$)**, and **Monotonicity ($\mathsf{M}$)** — explicitly _not_ Data / Coverage / Measurement).

The core operational rule is strict separation between **closed refinement** over already-ingested records ($Y$) and **fresh empirical signal** crossing an external channel ($E$). A rebuild over stale inputs can look freshly built while adding zero new empirical bits about live reality.

## 1. Three-Source Accounting Law

| Source                         | Role in SecureBot                                               | Examples                                                                                                                                                                                                          | Bound / Caveat                                                                                                          |
| :----------------------------- | :-------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| **1. Closed inputs ($Y$)**     | Empirical state already ingested into the run                   | `gsLive.bets`, `gsBuilder.bets`, `customerPatterns`, `customerProfiles`, `fantasy402.live`, `wagersByState`                                                                                                       | Tracked in `sourceCoverage` using raw record timestamps, never file mtimes.                                             |
| **2. Closed refineries**       | Deterministic recombination and statistical extraction over $Y$ | `checks.ts`, `reconcile.ts`, `summary-reconciliation.ts`, `scoring.ts`, `statistics.ts`, `linkage.ts`, `ppm.ts`, `settlement-oracle.ts`, `replay.ts`                                                              | Unlocks buried structure (rings, reconciliation mismatches, streaks) without originating new empirical bits beyond $Y$. |
| **3. External channels ($E$)** | Fresh empirical coupling required whenever $H(X \mid Y) > 0$    | Timestamped CLV `priceSnapshots`/`eventLogs`, R2 `customer-patterns/latest.json`, harvested lifetime profiles, Fantasy402 §12/§13/§17 settled exports, Manager Tools staff RBAC endpoints, human analyst judgment | Missing or stale $E$ forces fail-closed suppression rather than plausible guesswork.                                    |

## 2. Orthogonal Verification Faces (Determination / Certifiability / Monotonicity)

`src/audit/grounding.ts` emits `run_summary.json`'s additive `groundingAccounting` (`schemaVersion: 1`):

| Face             | Full Name          | Owes      | Status Rule in `grounding.ts`                                                                                                                                                                                                                                                                       | SecureBot Authorities                                                                                                                                             |
| :--------------- | :----------------- | :-------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **$\mathsf{D}$** | **Determination**  | `witness` | `blocked` if `sourceCoverage` is absent or any core feed is missing; `degraded` if CLV is unmeasured, profile match/lifetime fill is below threshold, Fantasy402 is open-liability only, or `agent-only` RBAC blocks 403 endpoints; `discharged` otherwise.                                         | `source-coverage.ts`, `data-completeness.ts` (`MANAGER_TOOLS_RBAC_ENDPOINTS`), `fantasy402.ts` (`metricScope = 'open_liability'`)                                 |
| **$\mathsf{C}$** | **Certifiability** | `voucher` | `blocked` if `reconciliationGatePassed` is absent (`reconciliation gate not recorded in run_summary`), `false`, `settlementMismatches > 0`, or `reportErrors` is non-empty; `degraded` if settlement coverage `< 100%`, `deterministicIssues > 0`, or `droppedBetRows > 0`; `discharged` otherwise. | `reconcile.ts`, `summary-reconciliation.ts`, `settlement-oracle.ts`, `checks.ts`, `writer-guard.ts` (`AUDIT_OUTPUT_SCHEMA_VERSION = 3`), `artifact-provenance.ts` |
| **$\mathsf{M}$** | **Monotonicity**   | `watcher` | `blocked` if `sourceCoverage` is absent, any feed is `stale`, or `sourceWindowShortfalls` is non-empty; `degraded` if present feeds are fresh but some feeds are `missing`; `discharged` otherwise.                                                                                                 | `source-coverage.ts` (raw record timestamps only — never `artifactCoherence` mtimes)                                                                              |

Each rule in `sourceCoverage.scoring.suppressedRules` is attributed in `failClosedScoring.attributedSuppressions` to either:

- **`M` (Monotonicity / staleness):** stale feeds and `window-shortfall:*` truncations.
- **`D` (Determination / missing witness):** missing feeds, unavailable CLV, `profile_derived_signals`, and `lifetime_profitability_signals`.

### Observed vs. Unmeasured vs. Absent (`LifetimeFieldsObservation`)

Per-player grounding (`buildPlayerGroundingContext`) never turns harvest-profile presence into a boolean "measured" claim. It emits an explicit three-state `lifetimeFieldsObservation`:

- **`observed_nonzero`** — a harvest profile record exists and at least one of `lifetimeNetUsd`, `lifetimeVolumeUsd`, or `measuredClvBps` is non-zero.
- **`unmeasured_placeholder`** — a harvest profile record exists, but those lifetime fields are all zero (unmeasured placeholders, never `$0` or `0` activity).
- **`absent`** — no harvest profile record was found for that player.

**Why there is no `observed_zero` state:** The upstream `customer-profiles` harvest schema encodes unmeasured lifetime metrics as `0` with no separate `measured` flag (`src/audit/profiling-data.ts`, `lifetimeFieldsAreUnmeasuredPlaceholders: true`), making a genuine `$0` indistinguishable from an unmeasured placeholder in $Y$. Failing closed to `'unmeasured_placeholder'` on `0` is therefore complete for the current upstream contract; an `'observed_zero'` state would only become valid if the upstream exporter distinguishes `null` (unmeasured) from `0` (measured zero).

**Where `unmeasured_placeholder` vs. `absent` appear:** Per-player MCP `player_profile` distinguishes them directly in `grounding.lifetimeFieldsObservation`, `grounding.unmeasuredSignals`, and `grounding.caveats`. Run-level surfaces (HTML dashboard, Mini App, CLI, `/summary`) surface the same split in aggregate via `profilesMatched/auditUniverse` (presence vs. `absent`) alongside `lifetimeNetNonZero/harvestProfiles` (non-zero vs. `unmeasured_placeholder`).

### Per-Surface Certifiability (`C`) Availability

| Surface                                                                               | Has `runSummary`?             | `C` Behavior                                                                                                                                                         |
| :------------------------------------------------------------------------------------ | :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run_summary.json` (`src/audit/run.ts`) & HTML dashboard (`src/audit/html.ts`)        | Always (`AuditRunSummary`)    | Evaluates all three faces: `Determination (D · witness)`, `Certifiability (C · voucher)`, `Monotonicity (M · watcher)`.                                              |
| `/api/health`, `/api/summary`, MCP `overview` / `player_profile`, Telegram `/summary` | Loaded via `store.runSummary` | Evaluates `C` directly from `store.runSummary`; if `reconciliationGatePassed` is absent, fails closed with `reconciliation gate not recorded in run_summary`.        |
| Standalone CLI `formatCoverageLines(report)` without `runSummary` (`src/cli/data.ts`) | No                            | Omits `C` explicitly (``Grounding (D/M; pass runSummary or run `securereview data status` with run_summary.json for C)``) rather than fabricating a voucher verdict. |

`securereview data status` loads `run_summary.json` automatically and renders full `D/C/M`; only standalone programmatic calls to `formatCoverageLines(report)` without `{ runSummary }` omit `C` and print the remediation hint.

## 3. Scope Honesty & Defeasibility Rules

- **Freshness authority:** `sourceCoverage` inside `run_summary.json` is the sole freshness authority. `artifactCoherence` measures rebuild mtime skew across outputs only and never upgrades `M` to `discharged` or `/api/health` `dataStatus` to `'fresh'`.
- **CLV honesty:** When `priceSnapshots === 0 && eventLogs === 0`, CLV is **unavailable** (opening→accepted price-movement proxy only), never `0% CLV`. `isClvMeasured()` guards `formatSummary`, `formatClv`, and `handleClv`.
- **Generator–verifier separation:** Deterministic verification (`reconciliationGatePassed`, `settlement-oracle.ts`, `writer-guard.ts`) runs independently of narrative summaries, and `human_analyst_boundary` stays explicitly `unmeasured` (excluded from missing external-channel gaps) so model adequacy and policy/enforcement decisions remain with human reviewers.
- **Domain unit isolation:** `gslive` (tickets/legs), `gsbuilder` (props/parlay legs and tickets), and `fantasy402` (open-liability wagers only) are never summed across unlike units; cross-domain joins use normalized uppercase customer/player ID only.

## 4. Source Anchors

| Concern                                                                              | File                                                                                 |
| :----------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| Grounding & D/C/M accounting model, `buildPlayerGroundingContext`, & `isClvMeasured` | `src/audit/grounding.ts`                                                             |
| Source coverage (sole freshness authority & fail-closed rules)                       | `src/audit/source-coverage.ts`                                                       |
| Manager Tools RBAC boundary & completeness checks                                    | `src/audit/data-completeness.ts`                                                     |
| Stale-writer guard (`AUDIT_OUTPUT_SCHEMA_VERSION = 3`)                               | `src/audit/writer-guard.ts`                                                          |
| Artifact SHA-256 provenance manifests                                                | `src/core/artifact-provenance.ts`                                                    |
| Run summary wiring                                                                   | `src/audit/types.ts`, `src/audit/run.ts`                                             |
| Read-only MCP `overview` & per-player `player_profile` grounding context             | `src/audit/audit-tools.ts`, `src/audit/audit-tool-definitions.ts`                    |
| Mini App `/api/health` (fail-closed) & `/api/summary` + banner UI                    | `src/bot/webapp.ts`, `src/bot/miniapp-html.ts`                                       |
| HTML audit dashboard D/C/M banner                                                    | `src/audit/html.ts`                                                                  |
| CLI `securereview data status` grounding summary                                     | `src/cli/data.ts`                                                                    |
| Bot summary & CLV honesty formatters                                                 | `src/bot/format-summary.ts`, `src/bot/format-models.ts`, `src/bot/audit-handlers.ts` |
| Companion one-pager pairing claims (D/C/M) & receipts                                | [grounding-and-receipts.md](grounding-and-receipts.md)                               |
