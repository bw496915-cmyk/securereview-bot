# Grounding and receipts — what each claim owes, what each artifact owes

Two projects, one epistemic frame, different objects. This companion one-pager
pairs them; SecureBot implements **both** layers internally
(`DeterministicManifest` + D/C/M — canonical spec:
[grounding-and-verification.md](grounding-and-verification.md)), while
`magic-scraper` is the case where the artifact receipt layer stands alone.

## The two frames

**Receipts (magic-scraper).** A verified run answers "this file still matches
the receipt written at scrape time" and "these fields were extracted from these
sources." It does not answer "this is everything on the site" or "this value
is correct according to an independent source."

**D/C/M (SecureBot).** A grounded readout answers "these values were observed
in these sources, with these suppressions and these caveats" and "these signals
were measured, unmeasured, or not measurable in this domain." It does not
answer "this is the truth about the account" or "the source has everything
there is to know."

## What they share

**The same negative.** Both refuse the same two questions:
1. Completeness — "this is everything" / "the source has everything there is to know."
2. Independent correctness — "this value is correct" / "this is the truth."

**The same positive.** Both assert:
1. Provenance — "these fields came from these sources" / "these values were
   observed in these sources."
2. Obligation state — "this file matches its receipt" / "these signals were
   measured, unmeasured, or not measurable."

**The same refusal discipline.** Don't fill in a value you didn't observe; fail
loudly to a named state.

## What each protects

| Layer    | Question                                      | Tool                                | Failure it prevents                                |
| :------- | :-------------------------------------------- | :---------------------------------- | :------------------------------------------------- |
| Artifact | Is this file still the file that was written? | Receipts (`--verify-full`)          | Silent corruption, partial write, edited-after-write |
| Claim    | What is this readout allowed to assert?       | D/C/M (witness / voucher / watcher) | Over-claim, fabricated state, missing recorded gate |

## The three obligations and the artifact they owe

| Obligation        | Owes      | Artifact parallel                                                  | What it looks like                                                |
| :---------------- | :-------- | :----------------------------------------------------------------- | :---------------------------------------------------------------- |
| Determination (D) | a witness | field-level `sources` + section-level evidence                     | "spread from `.spread` visible text"; `product_evidence` receipt  |
| Certifiability (C) | a voucher | stop reason + coverage + `quality.completeness`; `--verify-full` pass | "reconciliationGatePassed: true"; "page_limit stop"               |
| Monotonicity (M)  | a watcher | `run_id` lineage + prior receipt immutability                      | "raw record timestamps"; `--since-run` + `parent_run_id`          |

## What each owes the other

**Receipts owe D/C/M a witness list.** A receipt proves the file is intact; it
does not prove the file's claims are grounded. `sources` per field and the
evidence section are what let the claim's witness survive the receipt. Without
them, `--verify-full` passes on an ungrounded file.

**D/C/M owes receipts a state record.** A voucher is true at generation time;
the receipt is what keeps it true at read time. Without `--verify-full`, the
voucher could be edited after the fact, and the readout would still cite it.

## Why neither substitutes for the other

A receipted file can still be an over-claim. A D/C/M-grounded claim can still
sit on a corrupted file. Receipts close the artifact door; D/C/M closes the
claim door. Closing one leaves the other open — and the failure modes are
orthogonal, which is why the pairing is complete rather than redundant.

## Failure-mode table

| Layer           | Loud failure                                                                         | What it means                                 | What does not happen             |
| :-------------- | :----------------------------------------------------------------------------------- | :-------------------------------------------- | :------------------------------- |
| Raw observation | `stop: page_limit`, `coverage.observed_rows`, `dataStatus: 'missing'`                | "Budget ended" / "source not observed"        | No fabricated fresh state        |
| Artifact        | `--verify-full` raises "Result file changed" or row-count mismatch                   | "The file is not the file that was written"   | No silent corruption             |
| Claim           | D/C/M names an unpaid debt: witness absent, voucher unrecorded, watcher shortfall    | "The claim owes something it did not record"  | No fabricated certifiable state  |

## Quiet temptations the design refuses

Every link has a loud failure and a quiet temptation. The shared discipline in one
sentence: **the state you didn't observe is named absent, not inferred.**

| Link            | Loud failure                                   | Quiet temptation the design refuses                                |
| :-------------- | :--------------------------------------------- | :----------------------------------------------------------------- |
| Raw observation | `stop: page_limit` / `dataStatus: 'missing'`   | "The crawl probably got everything" / "the cache is probably fresh" |
| Artifact        | `--verify-full` raises "Result file changed"   | "The mtime looks right, the file is probably fine"                 |
| Claim           | D/C/M names an unpaid debt                     | "The gate probably passed" / "the placeholder is probably a real zero" |

## The one-line test

If a readout or report is quoted and someone asks **"where did this come from?"**
— the answer must be a chain, not a single claim:

- from this field, in this section, in this run, **verified** against its
  receipt, sourced from this selector on this page;
- or: from this claim, which owes a witness — and the witness is `[x]` or
  `[absent]`; owes a voucher — and the voucher is `[passed]` or `[not recorded]`;
  owes a watcher — and the watcher is `[timestamp]` or `[shortfall]`.

If the chain stops at one step, the tool was not used — the file or the readout
was over-claimed.

## Concrete end-to-end example (artifact receipt + D/C/M claim)

The example uses SecureBot's `DeterministicManifest` (`src/core/artifact-provenance.ts`,
no timestamps — timestamps live only on `ReleaseManifest`); `magic-scraper`'s
keychain receipt carries the same integrity role with section-name, SHA-256,
and row count instead of artifact path.

```json
{
  "subject": { "playerId": "PLAYER_EXAMPLE", "domain": "gslive" },
  "artifactReceipt": {
    "schemaVersion": 1,
    "runtime": { "bun": "1.5.0", "revision": "<bun-revision>" },
    "bunLockSha256": "<sha256-of-bun.lock>",
    "artifacts": {
      "run_summary.json": "<sha256-of-run_summary.json>"
    }
  },
  "claimGrounding": {
    "overallStatus": "degraded",
    "faces": {
      "determination": "degraded",
      "certifiability": "discharged",
      "monotonicity": "discharged"
    },
    "lifetimeFieldsObservation": "unmeasured_placeholder",
    "applicableSuppressions": [
      {
        "rule": "lifetime_profitability_signals",
        "face": "D",
        "reason": "lifetimeNet fill below threshold (zeros are unmeasured placeholders, not $0)"
      }
    ],
    "unmeasuredSignals": [
      "clv:unavailable (opening->accepted price-movement proxy only)",
      "customerProfiles.lifetimeFields:unmeasured_placeholder (zeros are unmeasured placeholders, not $0)"
    ]
  }
}
```

## Where to look

- **magic-scraper:** `KEYCHAIN.md` (top-of-file frame, named sections, verify block);
  `sports_odds_deep_v7_commands.md` (verify both runs, named-section verify);
  `magic_scraper_continuation.md` (the arc).
- **SecureBot:** [grounding-and-verification.md](grounding-and-verification.md)
  (top-of-file frame, D/C/M table, 3-state `LifetimeFieldsObservation`, per-surface `C` availability)
  and `src/core/artifact-provenance.ts` (SHA-256 `DeterministicManifest` receipt counterpart).

*Synthetic example only (`PLAYER_EXAMPLE`); operate only on sources you have permission to read, and never commit raw customer records or secrets.*
