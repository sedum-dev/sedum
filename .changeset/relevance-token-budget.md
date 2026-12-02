---
"sedum-cli": patch
"@sedum-dev/core": minor
"@sedum-dev/provider-typesafe": minor
"@sedum-dev/provider-clef": minor
---

`run --affected` now sizes relevance requests by estimated tokens instead of
bytes, below each model's context limits: 30,000 tokens per question and 60,000
per batch for Jev and `clef`, and 22,000 for `clef-flash`. The estimate is a
conservative upper bound checked against live Jev and Clef token counts, from
ordinary code to hashes and emoji. Ordinary code now fits about twice as much
diff per request, so large suites and diffs need far fewer calls and rarely hit
the 256-request guard, while dense diffs can no longer exceed a model's limit.
`clef-flash` batches also stay inside its 24,576-token window.

`buildRelevanceBatches` limits are now estimated tokens, and core exports
`estimateTokens`.
