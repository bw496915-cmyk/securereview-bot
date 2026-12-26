# Cold-Start Architecture & SQLite Index Decision Record

This document records the measured cold-start investigation, candidate comparison, and final architecture decision for SecureBot's read path (`audit-mcp-server.ts`, `audit-mcp-http-server.ts`, `audit-cli.ts`, `bot-cli.ts`).

## 1. Invariants

An MCP query for `winners` on a cold process must:

- **(a)** not parse any file whose schema is not needed to answer that query;
- **(b)** complete with wall-clock dominated by process startup and the answer's own I/O, not by unrelated bytes on disk;
- **(c)** remain correct under the existing freshness authority (`run_summary.json.sourceCoverage` + `.writer-guard.json`);
- **(d)** remain correct under the existing fail-closed live-network policy (`AUDIT_TOOLS_LIVE_NETWORK=1` opt-in).

## 2. Measured Baseline (`reports/audit/latest`)

All snapshot benchmarks ran read-only against `reports/audit/latest` (92 files, `140.70 MB`; temporary SQLite DBs were created in `os.tmpdir()` and deleted in `finally`).

- **Pre-change `loadAuditBotStore(outDir)`:** parsed 64 files (`110,473,388` bytes = `105.4 MB`) in **`846.87 ms`** wall-clock (`688.8 ms` sequential parse sum, `12.53 ms` building all 22 `Map`s, ~`145 ms` allocation/GC).
- **Single largest file:** `profiling_legs.json` = **`91,047,089` bytes (`86.8 MiB` / `91.05 MB`, `121,087` legs, `4,850` distinct `playerId`s)**, taking **`325.06 ms`** (this run) / **`328.48 ms`** (prior baseline) to `JSON.parse()`. Used only by `slice_analytics`, `player_profile`, and `manager_tools_session:apply_plan`.
- **Actual `winners` inputs:** 2 files (`winner_breakdowns.csv` = `830,405` bytes + `winner_breakdowns_summary.json` = `28,801` bytes = **`859,206` bytes / `839.07 KB`**) and **0 of the 22 `Map`s**.
- **Pre-change `build:audit`:** `323` modules, `audit-cli.js = 2.90 MB` (with `@effect/sql-sqlite-bun` + `snapshot-index.ts`; pre-SQLite baseline was `2.55 MB`).

### Upstream Import Wall (Before Split)

Cold `bun -e "await import(...)"` (`p50` of 3 runs) showed that the dominant cost was **not** storage — it was `src/mcp/cloudflare-audit.ts` statically pulling `effect` + `@effect/platform-bun/BunDns` into the entire tool graph:

| Module                                  | Pre-split cold import (`p50`) | Notes                                                     |
| --------------------------------------- | ----------------------------: | --------------------------------------------------------- |
| `./src/audit/audit-tool-definitions.ts` |                    `35.03 ms` | Bun process floor                                         |
| `./src/audit/policy.ts`                 |                    `33.13 ms` | Pure JS                                                   |
| `./src/tools/types.ts`                  |                    `35.92 ms` | Type-only + error class                                   |
| `./src/tools/shared.ts`                 |                    `38.62 ms` | Pure JS                                                   |
| `./src/audit/domains.ts`                |                    `53.71 ms` | Pure JS                                                   |
| `./src/audit/manager-tools-contract.ts` |                    `53.69 ms` | Static contract                                           |
| `./src/audit/profiling-engine.ts`       |                    `72.99 ms` | Profiling logic                                           |
| `./src/mcp/manager-tools-session.ts`    |                    `81.06 ms` | Session helpers                                           |
| `./src/bot/store.ts`                    |                    `85.77 ms` | Store loaders                                             |
| `./src/mcp/cloudflare-audit.ts`         |               **`160.35 ms`** | Pulls `effect` + `BunDns`                                 |
| `./src/tools/registry.ts`               |               **`186.52 ms`** | Pulls `network-tools.ts` → `cloudflare-audit.ts`          |
| `./src/audit/audit-tools.ts`            |               **`191.13 ms`** | Pulls `registry.ts` + monolith                            |
| `./src/bot/audit-handlers.ts`           |               **`200.14 ms`** | Pulls `audit-tools.ts`                                    |
| `./src/mcp/audit-server.ts`             |               **`233.00 ms`** | Pulls `audit-tools.ts` + `audit-handlers.ts` + `store.ts` |

## 3. Candidate Comparison

All `A`/`C`/`E` monolith timings below are **interleaved `n=20`** subprocess runs (`Bun.spawnSync` against `reports/audit/latest`, querying `domain='gslive', dimension='subSport', limit=20` → `455` matched rows out of `4,343`). `A_slim`/`E_slim` are sequential `n=20` runs without importing `audit-tools.ts`.

| Candidate                                                | Cold `winners` `p50` (IQR) |    Range (min–max) | Disk bytes read / DB size                                                                                                          |                      Bundle delta (`build:audit`) | Verdict                                  |
| -------------------------------------------------------- | -------------------------: | -----------------: | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------: | ---------------------------------------- |
| **D.** Full `loadAuditBotStore` (prior baseline)         |        `1,286.52 ms` (n=5) |                  — | `105.4 MB` read                                                                                                                    |                                             `0 B` | Disqualified: violates (a), (b)          |
| **A.** Lazy `Bun.file` CSV+JSON (with monolith)          |      `201.03 ms` (`52.44`) | `180.63–303.42 ms` | **`839.07 KB`** read                                                                                                               |                                         **`0 B`** | Beats D by `6.4×`                        |
| **C.** Effect SQLite `snapshot-index.ts` (with monolith) |      `155.53 ms` (`21.61`) | `135.01–239.76 ms` | `10.32 MB` DB (`2,643` pages); `winner_breakdown_rows` = `3.12 MB` (`798` pages), `idx_winners_dim_domain` = `156 KB` (`39` pages) | `+0.30 MB` (`+12` modules measured after removal) | **Deleted**                              |
| **E.** Direct `bun:sqlite` (with monolith)               |      `143.50 ms` (`30.96`) | `124.32–238.97 ms` | Same `10.32 MB` DB as C                                                                                                            |                                  `0 B` (built-in) | Rejected on lifecycle cost, not latency  |
| **A_slim.** Lazy `Bun.file` CSV+JSON (no monolith)       |        `96.10 ms` (`8.96`) |  `83.66–117.81 ms` | **`839.07 KB`** read                                                                                                               |                                         **`0 B`** | **Selected for `winners`**               |
| **E_slim.** Direct `bun:sqlite` (no monolith)            |       `38.25 ms` (`10.12`) |   `30.47–55.33 ms` | Indexed scan of `455/4,343` rows (`idx_winners_dim_domain`)                                                                        |                                  `0 B` (built-in) | Rejected for `winners` on lifecycle cost |

### Measured SQLite `dbstat` & Query Plan for C/E

Using Bun 1.5.0's built-in `dbstat` virtual table on the `10,825,728`-byte (`2,643` × `4,096`-byte page) `snapshot-index.ts` database (`5,226` `customer_audit_rows`, `4,343` `winner_breakdown_rows`):

| B-tree object                                                           | Pages (`4 KB`) |          Allocated bytes | Payload bytes |
| ----------------------------------------------------------------------- | -------------: | -----------------------: | ------------: |
| `customer_audit_rows`                                                   |        `1,704` | `6,979,584` (`6.66 MiB`) |   `5,445,806` |
| `winner_breakdown_rows`                                                 |          `798` | `3,268,608` (`3.12 MiB`) |   `2,927,490` |
| `idx_winners_dim_domain`                                                |           `39` |    `159,744` (`156 KiB`) |     `119,970` |
| `idx_customer_audit_tier_score`                                         |           `32` |    `131,072` (`128 KiB`) |      `94,227` |
| `idx_winners_domain_channel`                                            |           `22` |      `90,112` (`88 KiB`) |      `58,620` |
| `idx_customer_audit_agent`                                              |           `22` |      `90,112` (`88 KiB`) |      `61,478` |
| `sqlite_autoindex_customer_audit_rows_1`                                |           `21` |      `86,016` (`84 KiB`) |      `58,308` |
| metadata (`index_meta`, `effect_sql_migrations`, `sqlite_schema`, etc.) |            `5` |      `20,480` (`20 KiB`) |       `2,371` |

`EXPLAIN QUERY PLAN` for `WHERE domain = 'gslive' AND dimension = 'subSport' ORDER BY player_net_usd DESC LIMIT 20`:

- `SEARCH winner_breakdown_rows USING INDEX idx_winners_dim_domain (dimension=? AND domain=?)`
- `USE TEMP B-TREE FOR ORDER BY`
- Matches `455 / 4,343` rows (`10.5%` of `winner_breakdown_rows`, so table-page reads are proportional to the matched fraction of the `3.12 MiB` table plus the `156 KiB` index, rather than an unfiltered full scan).

### Methodological Notes

1. **Candidate E rejection is a lifecycle policy call, not a latency claim.** Candidate E (direct `bun:sqlite`) satisfies invariants (a)–(d) and is genuinely ~`58 ms` faster than A without the monolith (`38.25 ms` vs `96.10 ms`) because cold JS CSV parsing of `830 KB` costs ~`55 ms`. Rejecting E for `winners` is an explicit trade-off: we avoid derived-DB rebuild/WAL/staleness/Windows-handle lifecycle complexity for an endpoint that already finishes in `< 100 ms` from raw source files.
2. **Telemetry (`sqlite.db.query`) verified as silent.** In Bun 1.5.0, both `@effect/sql-sqlite-bun` `SqliteClient` (`syncFromStore` + `queryWinners`) and direct `new Database(':memory:')` (`db.run` + `db.query().all()`) emitted **`0` events** on Node's `diagnostics_channel` `'sqlite.db.query'`.
3. **SQLite `LOWER()` drift.** Bun 1.5.0's SQLite `LOWER()` is ASCII-only (`'CAFÉ'` does not match `'café'`), unlike JS `.toLowerCase()`.

## 4. Candidate F — Hybrid (`profiling_legs.json` Only)

Interleaved `n=10` comparison on `reports/audit/latest/profiling_legs.json` (`91,047,089` bytes, `121,087` legs, `4,850` distinct `playerId`s; typical active player = `174` legs; `group by (domain, subSport)` = `485` groups):

| Workload (`profiling_legs.json`)                    | Raw `Bun.file().json()` `p50` (IQR) | Direct `bun:sqlite` `p50` (IQR) |            Speedup |
| --------------------------------------------------- | ----------------------------------: | ------------------------------: | -----------------: |
| Point lookup (174 legs by `playerId`)               |               `412.20 ms` (`68.38`) |        **`31.75 ms`** (`20.98`) | **`13.0×` faster** |
| Aggregate `GROUP BY domain, sub_sport` (485 groups) |               `446.05 ms` (`56.35`) |       **`236.24 ms`** (`61.52`) | **`1.89×` faster** |

Index build cost (one-time per snapshot rebuild, `tmpdir()`): **`1,117.15 ms`**, DB size **`107,597,824` bytes (`102.6 MiB`)**, **`0 B`** bundle delta.

**Principled threshold rule:** use lazy raw `Bun.file` when cold single-file parse is `< 100 ms` (e.g., `winner_breakdowns.csv`, `customer_audit.csv`, summary JSONs). Reach for direct `bun:sqlite` (no Effect SQL wrapper) **only** when a single-file cold parse exceeds `100 ms` on a hot cold-process MCP path whose caller is not already warming `AuditBotStore` (currently only `profiling_legs.json`, where the `13.0×` point-lookup speedup justifies the `107.6 MB` derived DB and `1.12 s` build cost).

## 5. Implemented Changes & Post-Change Measurements

1. **Deleted `@effect/sql-sqlite-bun` and `src/audit/snapshot-index.{ts,test.ts}`**, removing all SQLite wiring and disposal hooks from `audit-cli.ts`, `bot-cli.ts`, `audit-mcp-server.ts`, `src/mcp/audit-server.ts`, `src/mcp/remote-http-server.ts`, `src/audit/audit-tools.ts`, `src/tools/types.ts`, and `scripts/benchmark.ts`.
2. **Fixed the `audit-mcp-server.ts` stdin EOF race:** previously, `process.stdin.on('end'|'close', shutdown)` called `process.exit(0)` immediately before queued `tools/call` responses flushed to `stdout` (returning only `1/2` responses for piped clients). It now waits on `server.done` for normal EOF and reserves immediate `server.close()` for `SIGINT`/`SIGTERM`.
3. **Split the eager import graph:**
   - Moved `CsvRecord` / `parseCsvRecords` to `src/core/csv.ts` (re-exported from `src/bot/store.ts`).
   - Extracted `queryWinners`, `mapWinnerRow`, and `loadWinnersFromOutDir` into `src/tools/winners.ts` (re-exported from `src/audit/audit-tools.ts`).
   - Extracted `validateAuditToolCall` into `src/tools/validate-call.ts` so both the cold `winners` fast path and `callAuditTool` share one exact validation + `assertLiveNetworkAllowed` implementation (no duplicated schema/network checks).
   - `src/tools/network-tools.ts` initially switched to dynamic `import('../mcp/cloudflare-audit.ts')` (dropping `audit-tools.ts` to `68.12 ms` and `registry.ts` to `65.48 ms`), **but was reverted to a static import** because Bun 1.5.0's `--library --dts` `.aot.ts` emitter fails with `TS1005: ';' expected` when bundling that dynamic import (`scripts/build.test.ts` `--strict-aot`). That leaves a known **`76.69 ms` residue** (`144.81 ms - 68.12 ms`) on cold imports of `audit-tools.ts` (tracked with a `TODO(bun-1.5)` comment in `src/tools/network-tools.ts`). Unblocking options: (1) wait for the Bun 1.5 `.aot.ts` fix and re-enable dynamic `import()`, or (2) decouple `cloudflare-audit.ts` behind an injected function boundary.
   - Changed `src/mcp/audit-server.ts` to lazily import `store.ts`, `audit-tools.ts`, `audit-handlers.ts`, and `manager-tools-contract.ts`, and added a cold `winners` fast path importing `queryWinners` / `loadWinnersFromOutDir` **directly** from `src/tools/winners.ts` and `validateAuditToolCall` from `src/tools/validate-call.ts` (never via `src/audit/audit-tools.ts`'s re-export). That direct edge is what lets `audit-mcp-server.ts` avoid the monolith and `cloudflare-audit.ts` completely.
4. **Lazy-loaded `profiling_legs.json` in `src/bot/store.ts`:** `loadAuditBotStore` now records `profilingLegsPath` without parsing the `91.05 MB` JSON file. `ensureStoreProfileLegsLoaded` / `getOrBuildStoreProfilingDataset` loads it on first profiling access; `hasStoreProfilingLegs` covers existence checks in `src/bot/audit-handlers.ts` and `src/bot/webapp.ts`.

### Bundle Module Reconciliation (`dist/audit-meta.json`)

The `311` number printed by `bun build` is Bun's internal bundler module counter, **not** `meta.inputs` file count. Comparing `dist/audit-meta.json` directly against the pre-SQLite baseline:

- Pre-SQLite baseline: **`174` input files** (`38` `node_modules` files: `36` `effect@4.2.2`, `1` `@effect/platform-bun`, `1` `@effect/platform-node-shared`), `audit-cli.js = 2.55 MB`.
- With `@effect/sql-sqlite-bun` + `snapshot-index.ts`: `323` internal bundler modules, `audit-cli.js = 2.90 MB`.
- After SQLite removal + split (`csv.ts`, `winners.ts`, `validate-call.ts`): **`177` input files** (**`38` `node_modules` files** — zero `@effect/sql-sqlite-bun`, zero `BunFileSystem`), `311`–`312` internal bundler modules, `audit-cli.js = 2.60 MB`. The exact residual vs. the `174`-file baseline is `+3` small source files (`src/core/csv.ts`, `src/tools/winners.ts`, `src/tools/validate-call.ts`), not leaked Effect SQLite dependencies.

### Post-Change Measured Numbers (`reports/audit/latest`)

| Metric                                                        |                                               Before |                                                                                                                                                                              After |                                    Change |
| ------------------------------------------------------------- | ---------------------------------------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | ----------------------------------------: |
| `audit-mcp-server.ts` piped `initialize` + `winners` (`n=10`) | `1/2` responses (EOF bug); full store `~1,286.52 ms` | **`86.81 ms` p50** (prior idle run) / **`100.51 ms` p50** (final run, concurrent with `verify:1.5`, IQR `15.22`, min `84.95`, max `115.86`), **`10/10` returning `2/2` responses** |      Bug fixed + **`~12.8–14.8×` faster** |
| `import('./src/mcp/audit-server.ts')`                         |                                          `233.00 ms` |                                                                                                                  **`48.92 ms`** idle / **`63.13 ms`** under load (n=5, IQR `5.86`) |                     **`3.7–4.8×` faster** |
| `import('./src/audit/audit-tools.ts')`                        |                                          `191.13 ms` |                                                                 **`144.81 ms`** final (static `network-tools.ts` kept for `--strict-aot`; `68.12 ms` measured with dynamic import) | Follow-up: decouple `cloudflare-audit.ts` |
| `import('./src/tools/registry.ts')`                           |                                          `186.52 ms` |                                                                                                                    **`136.82 ms`** final (`65.48 ms` measured with dynamic import) | Follow-up: decouple `cloudflare-audit.ts` |
| `import('./src/tools/winners.ts')`                            |                                                    — |                                                                                                                                    **`37.66 ms`** idle / **`54.18 ms`** under load |                              At Bun floor |
| `loadAuditBotStore('reports/audit/latest')`                   |                                          `846.87 ms` |                                                                                                              **`441.93 ms` p50** (n=5, min `226.23`, `legsLoadedAfterLoad: false`) |                         **`1.9×` faster** |
| `bun run bench` `storeLoadMs` (synthetic fixture)             |                                 `120.52 ms` baseline |                                                                                                                                   **`8.02 ms`** (`winnersInMemoryP50Ms = 0.06 ms`) |                        **`15.0×` faster** |
| `build:audit` (`audit-cli.js`)                                |                            `2.90 MB` / `323` modules |                                                                                                                                                      **`2.60 MB` / `311` modules** |            **`-0.30 MB` / `-12` modules** |

## 6. Named Failure Modes

- **Lazy `winners` (selected design):** _This breaks if_ `winner_breakdowns.csv` grows past ~10–20 MB (making cold JS CSV parsing exceed `100 ms`), in which case a direct `bun:sqlite` read-only table for that file alone becomes justified.
- **Lazy `profiling_legs.json`:** _This breaks if_ a cold caller invokes `player_profile` or `slice_analytics` repeatedly across fresh processes (paying `~325 ms` per call to `JSON.parse()`), in which case Candidate F (direct `bun:sqlite` index of `profiling_legs.json` only) should be implemented.
- **Deleted Effect SQLite index (`snapshot-index.ts`):** _Broke_ by paying `+0.30 MB` bundle size, `221.56 ms` sync cost, `10.32 MB` derived DB state, and Windows WAL handle disposal hazards without removing the upstream import wall or beating lazy `Bun.file` on total simplicity.

## 7. Direction A (Commit 1): `customer_base` + `audit_policy`

Extracted `readCustomerAuditRows` (with `assertCustomerAuditColumns` schema check and canonical `customer-audit-summary.json` → legacy `customer_audit_summary.json` precedence) into `src/tools/customer-audit-rows.ts`, `queryCustomerBase` / `loadAndQueryCustomerBase` into `src/tools/customer-base.ts`, and `queryAuditPolicy` / `loadAndQueryAuditPolicy` into `src/tools/audit-policy.ts`. Both cold fast paths in `src/mcp/audit-server.ts` reuse `validateAuditToolCall`, lazily import their standalone modules (never `audit-tools.ts`), and are covered by fast-vs-full parity matrices in `src/mcp/audit-server.test.ts`.

| Tool (piped `audit-mcp-server.ts`, `n=10`) | Baseline (`p50`) |     Fast path `p50` (IQR) |    Range (min–max) | Files read                                     |    Speedup |
| ------------------------------------------ | ---------------: | ------------------------: | -----------------: | ---------------------------------------------- | ---------: |
| `audit_policy` (`simulate: false`)         |      `687.67 ms` |   **`89.52 ms`** (`6.40`) |  `75.94–139.41 ms` | **0 files / `0 B`**                            | **`7.7×`** |
| `audit_policy` (`simulate: true`)          |      `687.67 ms` | **`122.87 ms`** (`22.57`) | `115.50–147.66 ms` | `customer_audit.csv` (`942.0 KB`)              | **`5.6×`** |
| `customer_base` (`limit: 20`)              |      `660.51 ms` | **`135.09 ms`** (`33.15`) | `115.41–164.19 ms` | `customer_audit.{csv,summary}` (`963.7 KB`)    | **`4.9×`** |
| `winners` (control)                        |      `122.09 ms` | **`118.84 ms`** (`24.21`) | `105.64–147.69 ms` | `winner_breakdowns.{csv,summary}` (`839.1 KB`) |  Unchanged |

## 8. Direction A (Commit 2): `manager_tools_contract` + `data_inventory`

Both tools already lived in standalone modules (`src/tools/manager-tools-contract.ts`, `src/tools/data-inventory.ts`) with no `store.ts` / `audit-tools.ts` / `cloudflare-audit.ts` imports. Narrowed `queryDataInventory`'s `store` type to `DataInventoryStoreSlice` and added `loadDataInventoryStoreSlice(outDir)` (reads only the 7 JSON summaries, zero CSVs). Wired both cold fast paths in `src/mcp/audit-server.ts` reusing `validateAuditToolCall`, with parity matrices in `src/mcp/audit-server.test.ts`.

| Tool (piped `audit-mcp-server.ts`, `n=10`) | Baseline (`p50`) |     Fast path `p50` (IQR) |    Range (min–max) | Files read                                    |    Speedup |
| ------------------------------------------ | ---------------: | ------------------------: | -----------------: | --------------------------------------------- | ---------: |
| `manager_tools_contract` (`channels`)      |      `652.74 ms` |   **`83.49 ms`** (`3.55`) |  `79.22–118.92 ms` | **0 files / `0 B`**                           | **`7.8×`** |
| `data_inventory`                           |      `620.70 ms` | **`117.29 ms`** (`18.01`) | `101.45–131.38 ms` | 7 JSON summaries (`111.4 KB`) + `stat()` walk | **`5.3×`** |

## 9. Phase 3 — D1: Structural `cloudflare-audit` → Native `Bun.dns.lookup` Split (`98f211d`)

Moved the sole remaining Effect usage (`lookupHostWithBunDns` using `@effect/platform-bun/BunDns`, `effect/Effect`, `effect/net/Dns`) into test-only `src/mcp/bun-dns.ts` and switched `src/mcp/cloudflare-audit.ts` to native `Bun.dns.lookup` (`lookupHostDirect`, preserving the `isIP(bare) !== 0` literal passthrough). Removed the obsolete `TODO(bun-1.5)` comment from `src/tools/network-tools.ts` (no dynamic `import()`, so `--strict-aot` stays clean).

- `rg -n "from 'effect|from '@effect" src/ scripts/ index.ts`: matches **only** `src/mcp/bun-dns.ts` (test-only post-split; Effect 4.2.2 pins remain in `package.json` pending an explicit removal decision).
- `import('./src/audit/audit-tools.ts')` cold (`n=10`): `141.12 ms` → **`75.78 ms` p50** (IQR `6.58`, min `71.85`, max `88.86`).
- `build:audit` (`dist/audit-meta.json`): Bun had already tree-shaken most unused Effect code bodies (`~140 KB` runtime remained), so `audit-cli.js` byte size fell modestly (`2.60 MB` → **`2.45 MB` decimal / `2.34 MiB` (`2,454,458 B`)** after D1; **`2.46 MB` decimal / `2.35 MiB` (`2,461,574 B`)** final, `-0.14 MB`). The three primary wins of isolating Effect are:
  1. **Latency:** `-65 ms` on `audit-tools.ts` cold import (`141.12 ms` → **`75.78 ms` p50**; `-69 ms` vs. `144.81 ms` post-SQLite baseline).
  2. **Supply chain:** **`38 → 0`** third-party `node_modules` files in `dist/audit-cli.js`.
  3. **Build/graph:** **`315 → 142`** internal bundler modules after D1 (`143` final after adding `src/tools/overview.ts`; `180 → 143` `meta.inputs`).

## 10. Phase 3 — D3 (Commit 3): `overview` Cold Fast Path

Moved `normalizeDomainsRollup` from `src/bot/store.ts` into `src/audit/domains.ts` (re-exported from `store.ts` for compatibility), extracted `queryOverview` + `loadOverviewStoreSlice` (17 files: 11 JSON summaries + 6 small CSVs, `0` Maps, legacy `ppm_player_scores.csv` fallback only when pre-computed domain rollups are absent) into `src/tools/overview.ts`, and wired the cold fast path in `src/mcp/audit-server.ts` reusing `validateAuditToolCall`.

| Tool (piped `audit-mcp-server.ts`, `n=10`) | Baseline (`p50`) |     Fast path `p50` (IQR) |   Range (min–max) | Files read                                           |    Speedup |
| ------------------------------------------ | ---------------: | ------------------------: | ----------------: | ---------------------------------------------------- | ---------: |
| `overview`                                 |      `684.13 ms` | **`102.91 ms`** (`10.35`) | `95.79–143.22 ms` | 17 files (`11` JSON + `6` CSV, `556.7 KB`, `0` Maps) | **`6.6×`** |

## 11. Phase 3 — D3 (Commit 4): `ip_lookup` Cold Fast Path & Closing Direction A2

Narrowed `queryIpLookup` to `IpLookupStoreSlice` and added `loadIpLookupStoreSlice` / `loadAndQueryIpLookup` in `src/tools/network-tools.ts` (now zero-Effect after D1). Wired the cold fast path in `src/mcp/audit-server.ts` reusing `validateAuditToolCall`, with a 12-case labeled parity matrix covering both the 4-file and 7-file branches plus custom-store override in `src/mcp/audit-server.test.ts`.

| Tool (piped `audit-mcp-server.ts`, `n=10`) | Baseline (`p50`) |     Fast path `p50` (IQR) |    Range (min–max) | Files read                                                    |    Speedup |
| ------------------------------------------ | ---------------: | ------------------------: | -----------------: | ------------------------------------------------------------- | ---------: |
| `ip_lookup` (no `playerId`, 4-file branch) |      `669.27 ms` |  **`107.81 ms`** (`5.09`) |  `90.83–185.20 ms` | 4 CSVs (`233 KB`, `0` Maps)                                   | **`6.2×`** |
| `ip_lookup` (with `playerId`, 7-file)      |      `669.27 ms` | **`170.51 ms`** (`34.31`) | `135.56–201.07 ms` | 7 CSVs (`1.43 MB`, `2` Maps: `gsLinkageById`, `gsPlayerById`) | **`3.9×`** |

### Closed / Parked Follow-Ups

- **Direction A2 — CLOSED for remaining 3 tools:** `lookalikes` (`8` CSVs, `4.21 MB`, `227.37 ms` CSV floor), `channel_domain` (`10` files, `3.88 MB`, `232.66 ms` CSV floor), and `wager_issues` (`21` files, `3.98 MB`, `235.50 ms` CSV floor) remain on full `loadAuditBotStore` due to their fundamental CSV parse floors; all three automatically gained `~65–74 ms` from D1's Effect split (`audit-tools.ts` cold import `141.12 → 75.78 ms`).
- **Direction D2 (lazy per-Map `loadAuditBotStore`):** permanently parked.
- **Candidate F (`profiling_legs.json` direct `bun:sqlite`):** parked until single-player cold queries (`player_profile` single-player, `1,020.24 ms`) become hot in production.
- **Effect 4.2.2 pins (deferred packaging cleanup):** Effect 4.2.2 (`effect`, `@effect/platform-bun`) is test-only post-D1 (`src/mcp/bun-dns.ts` only); removal is a packaging cleanup with zero runtime effect, deferred for a packaging-only commit after running the D1–D3–D4 state in use.
- **Closing verification polish (`bda038b`, no production behavior change):** added M1 concurrent batch atomicity test (only new observable guarantee), extracted shared `IP_LOOKUP_PLAYER_ID_MAX_LEN = 60` constant, and added two clarifying comments (`-32600` alignment and `'local'` loopback assumption).

## 12. Cold-Start Arc — Final State

From the initial `1,286.52 ms` cold `winners` baseline (full `loadAuditBotStore` + `105.4 MB` of unrelated files) to `~87–119 ms` after fast-path extraction and **`75.78 ms`** `audit-tools.ts` cold import after isolating Effect out of the production bundle. `7` tools now run cold under `150 ms` on their primary paths (`winners`, `manager_tools_contract`, `audit_policy` × 2 modes, `data_inventory`, `customer_base`, `overview`, and `ip_lookup` 4-file at `107.81 ms`; `ip_lookup` 7-file with `playerId` runs at `170.51 ms`). The remaining `5` tools keep the full store load with measured reasons (`lookalikes`, `channel_domain`, `wager_issues` parse `3.88–4.21 MB` of CSVs; `player_profile` and `slice_analytics` are parked on the `profiling_legs.json` SQLite trigger). Final bundle: **`315 → 143` internal modules**, **`38 → 0` third-party files**, **`2.60 MB → 2.46 MB` decimal / `2.35 MiB` (`2,461,574 B`)**, **`144.81 → 75.78 ms`** `audit-tools.ts` cold import. Effect 4.2.2 is test-only post-D1; removal is a deferred packaging-only cleanup.
