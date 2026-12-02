---
"sedum-cli": minor
"@sedum-dev/core": minor
"@sedum-dev/provider-typesafe": minor
"@sedum-dev/provider-clef": minor
---

`run --affected` now runs tests instead of stopping when it cannot score them:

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
