---
"sedum-cli": patch
"@sedum-dev/core": minor
"@sedum-dev/provider-typesafe": patch
"@sedum-dev/provider-clef": patch
---

`run --affected` no longer aborts when one test and its modules exceed the
provider's per-question relevance budget. That test is not truncated or sent;
it runs with score 1 and reason `too-large-to-score`, and the other tests are
still scored. `buildRelevanceBatches` now returns `{ batches, oversized }`, and
`scoreRelevance` results may include `oversized` candidate indexes.
