# @sedum-dev/provider-clef

## 0.1.0-alpha.23

### Minor Changes

- 2d7e1f0: `run --affected` now runs tests instead of stopping when it cannot score them:

  - More than 256 planned requests, binary or submodule changes, or a diff over the
    16 MiB guard run every test (reason `selection-skipped`) instead of exiting 3.
  - A change to the Sedum config or to a lockfile in or above the project runs
    every test (reason `run-all-file-changed`) without a provider call.
  - A failed relevance call runs only that call's tests (reason `scoring-failed`).
    After three failures, or one rate limit, no more calls start and unsent tests
    run too. A rejected key or configuration still exits 3.
  - Relevance calls go out eight at a time, or fewer with a lower
    `--provider-concurrency`, and selected tests start highest score
    first.

  Core exports `scoreRelevancePlan` and `RELEVANCE_CONCURRENCY`;
  `buildRelevanceBatches` returns `skipped` instead of throwing.

- 529b192: `run --affected` now sizes relevance requests by estimated tokens instead of
  bytes, below each model's context limits: 30,000 tokens per question and 60,000
  per batch for Jev and `clef`, and 22,000 for `clef-flash`. The estimate is a
  conservative upper bound checked against live Jev and Clef token counts, from
  ordinary code to hashes and emoji. Ordinary code now fits about twice as much
  diff per request, so large suites and diffs need far fewer calls and rarely hit
  the 256-request guard, while dense diffs can no longer exceed a model's limit.
  `clef-flash` batches also stay inside its 24,576-token window.

  `buildRelevanceBatches` limits are now estimated tokens, and core exports
  `estimateTokens`.

### Patch Changes

- Updated dependencies [2d7e1f0]
- Updated dependencies [529b192]
  - @sedum-dev/core@0.1.0-alpha.23

## 0.1.0-alpha.22

### Patch Changes

- 019d1fc: `run --affected` no longer aborts when one test and its modules leave less
  than 4,096 bytes of the provider's per-question relevance budget for the diff.
  That test is not truncated or sent;
  it runs with score 1 and reason `too-large-to-score`, and the other tests are
  still scored. `buildRelevanceBatches` takes a `minDiff` limit and returns
  `{ batches, oversized }`, and
  `scoreRelevance` results may include `oversized` candidate indexes.
- Updated dependencies [019d1fc]
  - @sedum-dev/core@0.1.0-alpha.22

## 0.1.0-alpha.21

### Patch Changes

- Updated dependencies [42a1892]
  - @sedum-dev/core@0.1.0-alpha.21

## 0.1.0-alpha.20

### Patch Changes

- Updated dependencies [6751e12]
- Updated dependencies [d20c714]
- Updated dependencies [038122d]
  - @sedum-dev/core@0.1.0-alpha.20

## 0.1.0-alpha.19

### Patch Changes

- Updated dependencies [75e5784]
- Updated dependencies [30780f1]
- Updated dependencies [01541dc]
- Updated dependencies [18d0aff]
  - @sedum-dev/core@0.1.0-alpha.19

## 0.1.0-alpha.18

### Patch Changes

- Updated dependencies [d793836]
  - @sedum-dev/core@0.1.0-alpha.18

## 0.1.0-alpha.17

### Patch Changes

- Updated dependencies [8e0aeef]
- Updated dependencies [6da2a50]
  - @sedum-dev/core@0.1.0-alpha.17

## 0.1.0-alpha.16

### Patch Changes

- @sedum-dev/core@0.1.0-alpha.16

## 0.1.0-alpha.15

### Patch Changes

- Updated dependencies [92062ac]
- Updated dependencies [00f845c]
- Updated dependencies [7577020]
  - @sedum-dev/core@0.1.0-alpha.15

## 0.1.0-alpha.14

### Patch Changes

- Updated dependencies [f1d726d]
- Updated dependencies [14e0ad8]
- Updated dependencies [1d12b31]
  - @sedum-dev/core@0.1.0-alpha.14

## 0.1.0-alpha.13

### Patch Changes

- @sedum-dev/core@0.1.0-alpha.13

## 0.1.0-alpha.12

### Patch Changes

- Updated dependencies [175e84c]
- Updated dependencies [be6d287]
  - @sedum-dev/core@0.1.0-alpha.12

## 0.1.0-alpha.11

### Minor Changes

- 2252c19: Harden experimental affected-test selection for large monorepos. Pin committed
  Git inputs, refuse dirty tracked files and index flags that can hide local edits,
  and add additive `affected.ignore` and repeatable `--affected-ignore` path filters.
  Changed tests and module dependents remain selected even when ignored.

  Score retained diffs with lossless, preflighted file/hunk/line/Unicode chunks in
  both providers, preserve complete candidate test/module sources, and aggregate
  relevance with the maximum score across chunks. Enforce explicit retained-diff
  and request-count guards, preserve all receipts, and fail on incomplete scoring.
  Raise the default threshold from 0.1 to 0.3; pass `--threshold 0.1` to retain the
  previous cutoff. Selection remains experimental and live relevance accuracy
  remains unverified.

### Patch Changes

- Updated dependencies [2252c19]
  - @sedum-dev/core@0.1.0-alpha.11

## 0.1.0-alpha.10

### Patch Changes

- @sedum-dev/core@0.1.0-alpha.10

## 0.1.0-alpha.9

### Patch Changes

- Updated dependencies [9640bbb]
- Updated dependencies [af96cef]
- Updated dependencies [388a60b]
- Updated dependencies [bdcf5bd]
  - @sedum-dev/core@0.1.0-alpha.9

## 0.1.0-alpha.8

### Minor Changes

- 89cbfc8: Add Cloudflare Clef and Clef-flash as opt-in text decision providers while
  keeping TypeSafe as the default. Include provider-aware classification caches,
  provider identity in compatible receipts, fixed Cloudflare routing, CLI and
  doctor integration, bounded retries, and all six text decision operations.

### Patch Changes

- Updated dependencies [89cbfc8]
- Updated dependencies [947e960]
  - @sedum-dev/core@0.1.0-alpha.8
