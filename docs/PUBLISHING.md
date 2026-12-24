# Publishing the `securereview` CLI

Package: `@brendadeeznuts1111/securereview-audit` (private, GitHub Packages registry).

## Verified Bun 1.5.0 auth behaviour (local mock registry)

The mock registry was a local HTTP server that logged every request's `method`, path and raw
`Authorization` header. Dummy token: `dummy-token`. No real credential was used.

| Scenario                                                                                                    | Config / command                                                    | Observed                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun pm whoami`, scoped config only                                                                         | `[install.scopes]` token + URL, `GITHUB_TOKEN=dummy-token`          | **No request**, `error: missing authentication` — whoami uses the default registry, not the scoped registry                                 |
| `bun pm whoami`, global registry + scopes                                                                   | `[install] registry = { url, token = "$GITHUB_TOKEN" }` plus scopes | `GET /-/whoami`, `Authorization: Bearer dummy-token`, `mock-user`                                                                           |
| `bun add @scope/nonexistent`                                                                                | scoped bunfig token, `GITHUB_TOKEN=dummy-token`                     | `GET /@scope%2fnonexistent`, `Authorization: Bearer dummy-token` (then expected 404)                                                        |
| `bun publish ./pkg.tgz --registry <mock>`                                                                   | scoped bunfig token, `GITHUB_TOKEN=dummy-token`                     | **No request**, `missing authentication` — the `--registry` flag overrides bunfig including its credentials                                 |
| `bun publish ./pkg.tgz` (no `--registry`)                                                                   | scoped bunfig token, `GITHUB_TOKEN=dummy-token`                     | `PUT /@scope%2fsecurereview-audit`, `Authorization: Bearer dummy-token`, exit 0                                                             |
| `bun publish` with `BUN_AUTH_TOKEN`                                                                         | scoped URL, no bunfig token                                         | No request, `missing authentication` — not a usable publish fallback in Bun 1.5.0                                                           |
| `bun pm whoami` with documented `BUN_CONFIG_REGISTRY` + `BUN_CONFIG_TOKEN`                                  | env-only default registry                                           | `GET /-/whoami`, `Authorization: Bearer dummy-token`                                                                                        |
| `bun publish` with `BUN_CONFIG_TOKEN` (with or without `BUN_CONFIG_REGISTRY`, with or without `--registry`) | no bunfig token                                                     | No request, `missing authentication` — the install-page env vars do not authenticate publish in Bun 1.5.0                                   |
| `bun add @scope/nonexistent` with `BUN_CONFIG_REGISTRY` + `BUN_CONFIG_TOKEN` and a scoped bunfig URL        | scoped URL from bunfig                                              | Request logged with `auth=null`; do not rely on this env pair when a scoped bunfig registry is also configured                              |
| `bun publish --registry <mock>` with `NPM_CONFIG_TOKEN`                                                     | scoped URL, no bunfig token                                         | `PUT ...`, `Authorization: Bearer dummy-token`, exit 0                                                                                      |
| `bun publish` without `--registry` with `NPM_CONFIG_TOKEN` only                                             | scoped URL, no bunfig token                                         | No request, `missing authentication`                                                                                                        |
| unset `$GITHUB_TOKEN`                                                                                       | bunfig `token = "$GITHUB_TOKEN"`, env unset                         | Bun warns `registry token references unset variable $GITHUB_TOKEN, ignoring credential`; no literal credential is sent; command still fails |
| `bun pm whoami` with `NPM_CONFIG_REGISTRY` + `NPM_CONFIG_TOKEN`                                             | env-only default registry                                           | `GET /-/whoami`, `Authorization: Bearer dummy-token`                                                                                        |

| `.npmrc`: `@scope:registry=<mock>` + `//127.0.0.1:<port>/:_authToken=dummy-token`, no bunfig | `bun publish ./pkg.tgz` | `PUT ...`, `Authorization: Bearer dummy-token`, exit 0 |
| `.npmrc` `_authToken` + `bun publish --registry <mock>` | no bunfig token | `PUT ...`, `Authorization: Bearer dummy-token`, exit 0 — `.npmrc` credentials survive a `--registry` override |
| bunfig scoped URL with no token + `.npmrc` `_authToken` for that registry | `bun publish ./pkg.tgz` | `PUT ...`, `Authorization: Bearer dummy-token`, exit 0 |
| bunfig `token = "$GITHUB_TOKEN"` with env unset + `.npmrc` `_authToken` | `bun publish ./pkg.tgz` | Bun warns about the unset variable, then falls back to `.npmrc` and publishes (`Bearer dummy-token`) |
| `.npmrc` with default `registry=<mock>` + `_authToken`, `bun pm whoami` | no bunfig | `GET /-/whoami`, `Authorization: Bearer dummy-token` |

| scoped bunfig `username = "alice", password = "s3cret"` | `bun add @scope/nonexistent` and `bun publish ./pkg.tgz` | `Authorization: Basic YWxpY2U6czNjcmV0` (`alice:s3cret`), exit 0 for publish |
| scoped bunfig URL `"http://alice:p%40ss@127.0.0.1:<port>/"` | `bun add` and `bun publish` | `Authorization: Basic YWxpY2U6cEBzcw==` (`alice:p@ss`, percent-encoding decoded before Basic auth), exit 0 for publish |

| no bunfig / no .npmrc, `NPM_CONFIG_TOKEN=dummy-token` + `bun publish --registry <mock>` | env-only publish | `PUT ...`, `Authorization: Bearer dummy-token`, exit 0 — this is the path used by the GitHub Actions workflow |
| `.npmrc` `//127.0.0.1:<port>/:_authToken=${GITHUB_TOKEN}` with `GITHUB_TOKEN=dummy-token` | `bun pm whoami` and `bun publish` | Both sent `Authorization: Bearer dummy-token`; publish exit 0 |

## Repository topology and GitHub Actions

This repo is a **single package at the repository root** (`workspaces` absent from `package.json`;
`bun.lock` has only the root workspace). It has no runtime `dependencies` and no `workspace:`,
`file:` or `link:` protocol deps. There is no workspace-member filter/cwd step to apply.

`.github/workflows/publish-cli.yml` publishes from the root on `v*` tags or manual dispatch with
`packages: write` and `contents: read`. It:

1. runs `bun install --frozen-lockfile` (Bun 1.5.0);
2. asserts no `file:`/`link:`/`workspace:` dependency protocols;
3. on a tag, asserts `package.json` version == tag without the leading `v`;
4. runs the token preflight with `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}`;
5. publishes with `NPM_CONFIG_TOKEN: ${{ secrets.GITHUB_TOKEN }}` and
   `bun publish --registry "$PUBLISH_REGISTRY" --access restricted --tag <dist-tag>`, where the
   `PUBLISH_REGISTRY` repo variable defaults to `https://npm.pkg.github.com/` (verified env-only
   path W; do not substitute `BUN_CONFIG_TOKEN`, which failed for publish).

`workflow_dispatch` takes `dist_tag` (`alpha` or `latest`); tag runs derive `alpha` when the
version contains `-` and `latest` otherwise. The tag/version check requires bumping
`package.json` to `0.1.0-alpha.0` before pushing `v0.1.0-alpha.0`.

## Lifecycle gate and registry-agnostic publish

- `package.json` has `prepublishOnly: "bun run scripts/preflight-publish.ts && bun run typecheck"`.
  When Bun packs the package itself (`bun publish` from the repo root), that gate runs before the
  upload: no token / no `.npmrc` and no type errors stops the publish.
- **`bun publish ./pkg.tgz` skips `prepublishOnly`** (Bun only runs lifecycle scripts when it
  packs the package itself). A pre-built tarball is the “already gated” path — gate it yourself
  before uploading.
- The preflight accepts `GITHUB_TOKEN` or `NPM_CONFIG_TOKEN`, an `.npmrc` credential file, or
  `PUBLISH_AUTH_MODE=basic|npmrc` for explicit alternate auth.
- Target is data, not code: set repo variable `PUBLISH_REGISTRY` (workflow) or shell env
  `PUBLISH_REGISTRY` (local). Local target-agnostic publish:

  ```bash
  export PUBLISH_REGISTRY="${PUBLISH_REGISTRY:-https://npm.pkg.github.com/}"
  NPM_CONFIG_TOKEN="$GITHUB_TOKEN" \
    bun publish --registry "$PUBLISH_REGISTRY" --access restricted \
      --tag alpha --tolerate-republish
  ```

  `--access` is still a per-registry choice (GitHub Packages uses `restricted`; public npmjs
  needs `public` for a public scoped package). The verified common denominator is Bearer-token
  auth via `NPM_CONFIG_TOKEN` + `--registry`; `.npmrc` credentials or scoped bunfig tokens are
  alternative transports measured earlier.

## Runbook when `write:packages` is available

1. Add the scope (interactive, token owner only):

   ```bash
   gh auth refresh -h github.com -s write:packages
   gh auth status
   ```

2. Configure the scope (never commit this file):

   ```toml
   # ~/.bunfig.toml
   [install.scopes]
   "@brendadeeznuts1111" = { token = "$GITHUB_TOKEN", url = "https://npm.pkg.github.com/" }
   ```

3. Export the token in the publishing shell:

   ```powershell
   $env:GITHUB_TOKEN = (gh auth token)
   ```

4. Run the token preflight:

   ```bash
   bun run scripts/preflight-publish.ts
   ```

5. Check the token's scopes (replace with your token; don't paste it into chat):

   ```bash
   curl -sI -H "Authorization: token $GITHUB_TOKEN" https://api.github.com/user | grep -i '^x-oauth-scopes:'
   ```

   It must contain `write:packages`. That is a **GitHub token scope** required by GitHub Packages
   for publishing (a GitHub registry rule, not a Bun setting and not something the Bun docs
   specify). Bun only handles the registry URL and token configuration.

   Alternatively use `.npmrc` credentials instead of bunfig/GITHUB_TOKEN:

   ```ini
   # ~/.npmrc — do not commit; the value can also reference an env var
   @brendadeeznuts1111:registry=https://npm.pkg.github.com/
   //npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
   ```

   With `.npmrc` credentials the token survives a `--registry` override; with a scoped bunfig
   token it does not. Do not configure both with different values.

6. Bump the version to `0.1.0-alpha.0` in `package.json`, then check the tarball and publish.
   **Do not pass `--registry` when publishing with the scoped bunfig token** — in Bun 1.5.0 it
   overrides the bunfig credential and causes `missing authentication`. The scoped registry URL
   in bunfig, or `PUBLISH_REGISTRY` with the env-only `NPM_CONFIG_TOKEN` path, selects the target.

   ```bash
   bun pm pack --dry-run
   bun publish --access restricted --tag alpha
   # or: bun run publish:alpha   (uses configured registry; prepublishOnly runs preflight + typecheck)
   ```

7. Validate the registry round-trip from the same machine, then a fresh machine with only a
   read-only `read:packages` token:

   ```bash
   bunx @brendadeeznuts1111/securereview-audit@0.1.0-alpha.0 data status --json
   ```

   The bin should dispatch and reach its own missing-data error, not return 401/404/module errors.

**First-publish tag caveat:** Bun's publish docs state that the initial version of a package is
always given the `latest` tag **in addition to** the requested tag. Because `0.1.0-alpha.0` is the
first ever version here, `--tag alpha` will also set `latest` to `0.1.0-alpha.0`. Validate with the
exact pinned version above; do not treat `latest` as stable until the final `0.1.0` is published.

Note: because scoped bunfig config alone does not drive `bun pm whoami`, a `whoami` check needs
either a default-registry env override for that command:

```bash
NPM_CONFIG_REGISTRY=https://npm.pkg.github.com NPM_CONFIG_TOKEN="$GITHUB_TOKEN" bun pm whoami
```

or the Bun-named pair `BUN_CONFIG_REGISTRY` / `BUN_CONFIG_TOKEN`. Both pairs worked for `whoami`
against the mock; neither is a substitute for the scoped bunfig token on `bun publish`. Do not
permanently point the default registry at GitHub Packages just for `whoami`.

The token preflight (`scripts/preflight-publish.ts`) accepts either a real `GITHUB_TOKEN` or the
presence of an `.npmrc` credential file without reading or printing its contents. A missing token
and a missing `.npmrc` still exits `1` before any network call.
For scoped bunfig `username`/`password` credentials, run the preflight with
`PUBLISH_AUTH_MODE=basic` set in the shell; this skips the GITHUB_TOKEN requirement without
inspecting the credential file. Basic auth is a working Bun transport, but GitHub Packages token
auth is the path verified for this package.

## `.npmrc` quirks

- Resolution order: the user file is `NPM_CONFIG_USERCONFIG` when set, otherwise
  `$XDG_CONFIG_HOME/.npmrc` if it exists, otherwise `$HOME/.npmrc`; then the project-root
  `.npmrc`. A key in the project file replaces the same key in the user file.
- Credential keys: `_authToken` (Bearer), `username` + `_password` (base64 password) or `_auth`
  (sent as written in a Basic header). Bunfig `username`/`password` are plaintext and Bun encodes
  them itself.
- Credential lookup walks up registry path segments (`//host/team/a/` →
  `//host/team/` → `//host/`). `.npmrc` credential lines apply regardless of where the registry
  URL comes from — that is why they survive `--registry`, unlike a scoped bunfig token.
- `.npmrc` leaves an unset `${NAME}` **as-is**; bunfig prints a warning and treats it as empty.
  That is why `NPM_CONFIG_USERCONFIG` + `NODE_AUTH_TOKEN` (the `actions/setup-node` convention)
  or exporting `GITHUB_TOKEN` matters.
- `publishConfig.registry` follows the tarball rule: it only gets `.npmrc` credentials over
  **https**, and environment variables are not expanded in it. We intentionally do not set it;
  the target is passed explicitly with `--registry "$PUBLISH_REGISTRY"` (defaulting to GitHub
  Packages), which keeps the env-only token path and target switching working.
- `actions/setup-node` with `registry-url` writes an `.npmrc` to `$RUNNER_TEMP` and exports
  `NPM_CONFIG_USERCONFIG`; `bun publish` reads `NODE_AUTH_TOKEN` from that file. Our workflow
  instead uses the verified `NPM_CONFIG_TOKEN` + `--registry` env-only path.
- The preflight resolves `.npmrc` candidates in the documented order
  (`NPM_CONFIG_USERCONFIG`, XDG, home, project) and only checks existence — contents are never
  read or printed.

## Environment handling and secret-leak footguns

- Bun auto-loads `.env` files and expands `$VAR` / `${VAR}` inside them; `process.env`,
  `Bun.env` and `import.meta.env` are aliases. A `GITHUB_TOKEN` or `NPM_CONFIG_TOKEN` placed in
  the repo `.env` can therefore satisfy the preflight — keep `.env` gitignored and prefer
  exporting the token in the publishing shell.
- If a token/password value placed in `.env` contains `$`, escape it (`\$`) or use quotes; an
  unescaped `$` is expanded as another variable and corrupts the credential. GitHub PATs do not
  normally contain `$`, but npm tokens may.
- **Never run `bun --print process.env` on a publish machine or in CI logs** — it prints every
  environment variable, including the token. The preflight (`scripts/preflight-publish.ts`)
  checks presence/validity only and never prints the value.
  Safe presence/name-only checks are:

  ```bash
  bun --print 'Boolean(process.env.NPM_CONFIG_TOKEN)'
  bun --print 'Object.keys(process.env).filter(k => /TOKEN|AUDIT_|NPM_CONFIG/.test(k)).join(",")'
  ```

- Do not set `BUN_CONFIG_VERBOSE_FETCH=curl`/`1` in a publish job: its documented purpose is to
  log request headers (which can include `Authorization`) and response headers. Use the local
  mock registry logs for auth debugging.
- Never set `NODE_TLS_REJECT_UNAUTHORIZED=0` for a real registry publish; it disables certificate
  validation. It is only acceptable for a local HTTPS mock.
- `BUN_OPTIONS` prepends arguments to every Bun invocation; check it is unset in CI before
  publishing so it cannot alter the `bun publish` invocation.

## bunx and consumer validation notes

- `bin/securereview.ts` starts with `#!/usr/bin/env bun`, so `bunx` runs it with Bun via its
  shebang; `--bun` is not required. Tarballs produced by `bun pm pack` mark the bin executable
  (`-rwxrwxrwx package/bin/securereview.ts` in our inspection), so macOS/Linux execute-permission
  checks pass for installed packages. From a raw git checkout, run `bun bin/securereview.ts` or
  `chmod +x` first.
- `bunx securereview …` uses a locally installed package first. A versioned spec such as
  `bunx @brendadeeznuts1111/securereview-audit@0.1.0-alpha.0 …` **does not use the local package** —
  that is the registry/fresh-machine validation. Because this package has one bin, both the
  package-name form and `bunx -p @brendadeeznuts1111/securereview-audit@0.1.0-alpha.0 securereview …`
  dispatch it.
- `bunx` checks the registry for newer versions about once a day; `…@latest` checks on every run.
  If the registry returns 5xx/429/408 it warns and runs the cached version. A brand-new machine
  with no cache must reach the private registry successfully.
- Useful flags: `--cwd <dir>` (set working directory), `--env-file <file>` (load env),
  `--no-install` (never fetch). Do not pass `--trust`: it runs lifecycle scripts of the package and
  all dependencies; this package has none, so it is unnecessary.

## Bun install docs quirks that affect consumers / CI

- Bun's `bun publish` docs explicitly support `NPM_CONFIG_TOKEN` for CI. Our mock verified
  `NPM_CONFIG_TOKEN` + `--registry` with **no bunfig/.npmrc**, which is why
  `.github/workflows/publish-cli.yml` uses that exact env-only form. NPM's newer `--provenance`
  flags are documented on Bun's main branch but are **not present in Bun 1.5.0's `bun publish --help`**;
  do not pass them while the workflow pins Bun 1.5.0.

From Bun's `bun install` documentation (Bun 1.5.0 observations in parentheses):

- `--registry` overrides `.npmrc`, `bunfig.toml`, **and environment variables**. Use it only
  with the `NPM_CONFIG_TOKEN` fallback, not with a scoped bunfig token.
- `bunfig.toml` is read from both `$HOME/.bunfig.toml` and `./bunfig.toml`; project keys override
  global keys. A consumer project's own `bunfig.toml` can therefore override registry options.
- Bun loads `.env` / `.env.local` etc. for `bun install` and bunfig `$VAR` expansion. A token in
  `.env` can work locally but must stay gitignored; prefer `$GITHUB_TOKEN` from the shell.
- Bun auto-migrates `package-lock.json` / `yarn.lock` / `pnpm-lock.yaml` when `bun.lock` is
  absent. Not relevant to a fresh `bunx` temp install, but relevant if validating with
  `bun add` inside an existing consumer project.
- `bun install` runs the _project's_ lifecycle scripts; dependency lifecycle scripts only run for
  `trustedDependencies`. This package has no install lifecycle scripts.
- `[install] minimumReleaseAge` can hold back a fresh `0.1.0-alpha.0`; an exact version request
  such as `bunx ...@0.1.0-alpha.0` bypasses the age check. Note: Bun's publish docs say the
  **initial** version of a package always also gets the `latest` tag, even when `--tag alpha` is
  passed; pin the exact alpha version for validation until the final `0.1.0` is published.
- Registry metadata is cached ~5 minutes; if an immediate `bunx` after publishing reports 404,
  retry after the cache window rather than assuming the package is bad.
- `--config <bunfig.toml>` is available on `bun publish` for CI; `--no-env-file` can prevent
  automatic `.env` loading on install commands.
- In Bun 1.5.0 `bun publish --dry-run` packed the tarball and then failed `missing authentication`
  when no token was present; use `bun pm pack --dry-run` for offline content validation.
- `bun publish --recursive` / `--filter` are monorepo options and must follow `publish`; not used
  here because this is a single root package. `publishConfig.registry` overrides only the default
  registry; a scoped registry still takes precedence unless `publishConfig` also sets the
  `@scope:registry` key.
