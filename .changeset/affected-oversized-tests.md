---
"sedum-cli": patch
"@sedum-dev/core": minor
"@sedum-dev/provider-typesafe": patch
"@sedum-dev/provider-clef": patch
---

`run --affected` no longer aborts when one test and its modules leave less
than 4,096 bytes of the provider's per-question relevance budget for the diff.
That test is not truncated or sent;
it runs with score 1 and reason `too-large-to-score`, and the other tests are
still scored. `buildRelevanceBatches` takes a `minDiff` limit and returns
`{ batches, oversized }`, and
`scoreRelevance` results may include `oversized` candidate indexes.
