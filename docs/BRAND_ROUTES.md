# Brand asset route contract

Updated: 2026-12-24. These routes are public, read-only brand assets; no API key
is required and none are behind the `/api/*` or `/reports/*` guards.

`GET /brand/showcase.json` exposes the machine-readable manifest. Its
`routeContract` is the canonical summary of formats, size buckets, and showcase
artifact paths.

## Domain badges

```text
GET|HEAD /brand/domains/:domain.:ext?size=<n>
GET|HEAD /brand/domains/:domain?format=png|webp|jpg|jpeg&size=<n>
```

- `domain` accepts a canonical id (`gslive`, `gsbuilder`, `fantasy402`) or a
  registered alias (for example `ppm` or `f402`).
- Accepted image formats are PNG, WebP, and JPEG. `jpg` is an alias for
  `jpeg`; `jpeg` is the canonical format token. An explicit invalid `format`
  query value returns **400**. When both are valid, the path extension wins,
  then the query format, then PNG. Extensions are case-insensitive; unknown
  extensions/domains return 400/404 as defined by the existing route tests.
- **Size is a public clamping contract — do not change it to 400 without a
  contract change and versioning.**
  - Missing, empty, non-numeric, `NaN`, or `Infinity` -> default **256**.
  - Numeric values are floored and snapped to the nearest bucket in
    `[32, 48, 64, 96, 128, 192, 256, 384, 512, 1024]`, clamped to
    `[32, 1024]`.
  - Examples: `size=-10` -> 32; `size=100` -> 96; `size=99999` -> 1024.
- Successful image responses carry a content-addressed ETag (derived from the
  encoded bytes; strong, quoted validator), `Cache-Control`, and
  `X-Content-Type-Options: nosniff`. Domain badge routes do not advertise Range.
  `If-None-Match` supports weak and comma-separated validators and returns
  **304**. `HEAD` returns the same validators without a body; unsupported
  methods return **405** with `Allow: GET, HEAD`.

## Showcase artifacts

All four routes are public `GET|HEAD` endpoints backed by generated files in
`docs/architecture/` (run `bun run brand:map` after changing brand metadata):

| Route                  | Body                                                                                           | Caching / method behavior                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/brand/showcase`      | `text/html; charset=utf-8` self-contained atlas                                                | `Accept-Encoding: gzip` returns gzip + `Vary: Accept-Encoding`; ETag/304; `Last-Modified`/`If-Modified-Since`; single-byte `Range`/206/416 (strong `If-Range` only); HEAD; 405 otherwise |
| `/brand/showcase.json` | `application/json; charset=utf-8` operational manifest                                         | gzip + `Vary: Accept-Encoding`; ETag/304; HEAD; 405 otherwise                                                                                                                            |
| `/brand/showcase.png`  | `image/png` deterministic 1500×760 snapshot                                                    | ETag/304; single-byte Range/206/416 (strong `If-Range` only); HEAD; 405 otherwise                                                                                                        |
| `/brand/showcase.zip`  | `application/zip` (`Content-Disposition: attachment; filename="securebot-branding-audit.zip"`) | deterministic archive; ETag/304 keyed by ZIP bytes; no gzip; no Range; HEAD; 405 otherwise                                                                                               |

The ZIP contains `branding-showcase.html`, `branding-snapshot.png`, and
`branding-manifest.json`; `Bun.Archive` entries use the explicit in-range
DOS epoch `File.lastModified=315532800000` (1980-01-01T00:00:00Z), so rebuilds
are byte-identical (and the ETag is the SHA-256 fingerprint of
those archive bytes). Text responses also carry `Cache-Control:
public, max-age=300` and `X-Content-Type-Options: nosniff`. The HTML carries
the existing `Content-Security-Policy` for self-contained showcase assets.
Errors for missing generated artifacts are **404** with a `bun run brand:map`
guidance message.

## Validators, Range, and determinism

- Showcase ETags are **strong**, content-addressed quoted validators. For
  Range-capable replies (`/brand/showcase` and `/brand/showcase.png`), a
  `Range` is honored only when `If-Range` is absent, or is the current strong
  ETag, or is the exact `Last-Modified` HTTP-date. A weak `If-Range` validator
  or a mismatch ignores `Range` and returns the full 200 representation.
  `If-None-Match` is separate and accepts weak/list validators for 304.
- `src/audit/domain-art.ts` sets `Bun.Image.backend = 'bun'` at module load.
  Bun 1.5 exposes `system | bun` (not a host selectable native/wasm pair):
  `bun` is the bundled static codec + Highway geometry path documented to be
  byte-identical to Linux, while `system` uses platform acceleration. This is
  a process-wide tradeoff: any `Bun.Image` work in a process that imports the
  branding module uses the portable `bun` backend; callers wanting `system`
  acceleration must not load branding art in that process. A startup/call-site
  assertion throws if another module later switches `Bun.Image.backend`. The
  PNG snapshot itself uses the deterministic RGBA encoder, not `Bun.Image`.
  Badge bytes/ETags and generated branding hashes therefore rely on the same
  pinned Bun 1.5.0 and the `bun` backend, never host-native image output.
  **Stability is scoped to that Bun version + backend, not cross-version.**
  Bun's 1.5 release notes warn that `Bun.Image` encoders can emit different
  PNG/WebP bytes between versions, so a Bun upgrade is expected to change
  content-addressed ETags and may trip `brand:map:check` until artifacts are
  regenerated. `branding-manifest.json` records `runtime.bun`,
  `runtime.bunRevision`, `runtime.imageBackend`, `runtime.hashAlgorithm`, and
  `runtime.hashScope`, plus `artifactHashes` entries written as
  `sha256:<hex>@bun-<version>/<backend>`.
- The manifest and PNG snapshot have no timestamp fields; ZIP entries use the
  explicit in-range DOS epoch `1980-01-01T00:00:00Z` (`315532800000` ms) and
  tests assert `files()` reports that timestamp back (also verified identical
  under `TZ=UTC` and `TZ=America/Los_Angeles`). File mtimes affect cache
  invalidation and `Last-Modified` only; ETags are content hashes.
- `/brand/showcase.zip` is not gzip-encoded (it is already a ZIP) and does not
  advertise or honor `Range`/`If-Range`; those apply only to the HTML and PNG
  showcase artifacts.
