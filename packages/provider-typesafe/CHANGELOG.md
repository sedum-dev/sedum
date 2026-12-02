# @sedum-dev/provider-typesafe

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

### Minor Changes

- 8e0aeef: The opt-in vision fallback (`vision.enabled`, `sedum run --vision`) now asks Jev (`jev-1.14.0`, TypeSafe images preview) with the run's TypeSafe key, instead of Gemini over OpenRouter. It needs screenshots, so it runs on the direct TypeSafe API; a run with vision on and screenshots off stops with `vision_needs_screenshots`. Removed: `OpenRouterVisionResolver`, `probeOpenRouterKey`, `VisionRequestError` and `DEFAULT_VISION_MODEL` from `@sedum-dev/core`; the `--vision-model` run flag; the `vision.model`, `vision.timeoutMs` and `vision.apiKeyEnv` config keys (including `environments.<name>.vision`), which now fail with a fix; `OPEN_ROUTER_API_KEY` for vision; and `sedum doctor --vision` with its `vision_key` and `vision_auth` checks, replaced by a `vision` check. `VisionResolver.choose` is renamed `chooseFromScreenshot`, which `TypeSafeAdapter` implements. A rejected key or exhausted rate limit during a vision request now stops the run.
- 6da2a50: Send screenshots to TypeSafe, on by default for the direct TypeSafe API. After the text model picks an element, Sedum outlines it in a screenshot and stops the step as ambiguous when several elements fit equally well, instead of clicking a guess. `verify` and `measure` steps send a screenshot with the page text, so claims about colors, icons, images and disabled controls can be judged. Screenshots use TypeSafe's images preview with `jev-1.14.0`, are never sent for `--sensitive-origin` pages, and fail open to text. Turn them off with `screenshots: false` or `sedum run --no-screenshots`.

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

### Minor Changes

- 14e0ad8: Add experimental `--detect semantic`. On top of the browser checks, each new
  page state gets one cached System One call asking whether the page shows an
  application error, is stuck loading, has an empty section, or shows a broken
  value, with a severity Score. Exact leaks such as `undefined` and
  `{{template}}` are reported when Jev confirms a broken value. Findings carry
  `source`, `probability`, and `severity`; detector calls have purpose
  `detector`. Providers other than TypeSafe and OpenRouter stop the run with
  `detect_unsupported`.
- 1d12b31: Add experimental `sedum explore <url>`: a seeded random walk over the
  candidate scanner, guided by Jev (page kind, where targets lead, field
  values, dropdown options, form purpose), that reports console errors,
  uncaught exceptions, unhandled rejections, failed requests, HTTP 5xx and
  broken links, and with `--detect semantic` the bug detector's page checks.
  A form macro completes forms, wizards and sub-forms; the walk returns to
  unfinished pages by URL. Safety is off by default (the walk never logs
  itself out); `--safe` skips what Jev judges destructive and `--safe strict`
  adds a keyword list. Each run writes `trace.jsonl`, `result.json`,
  `report.md` and `report.html` (frames with `--replay`); `--shrink` turns
  failures into plain-English tests and `--rerun` runs a trace again.

### Patch Changes

- Updated dependencies [f1d726d]
- Updated dependencies [14e0ad8]
- Updated dependencies [1d12b31]
  - @sedum-dev/core@0.1.0-alpha.14

## 0.1.0-alpha.13

### Minor Changes

- b30fb95: Support OpenRouter as a decision provider for Jev and other compatible System One
  models, with isolated credentials, provider-specific diagnostics and classification
  caches. Preserve reported gateway costs without applying direct Jev pricing or
  assuming gateway retries are unbilled. Other System One-compatible gateways remain
  available through the existing custom endpoint configuration.

### Patch Changes

- e4a24ca: Document and test Vercel AI Gateway and compatible System One model routing
  through the existing TypeSafe adapter. Preserve gateway-reported response costs
  without applying direct Jev pricing; keep retry totals unknown.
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

## 0.1.0-alpha.7

### Patch Changes

- Updated dependencies [4985099]
- Updated dependencies [db3272b]
- Updated dependencies [9a94894]
- Updated dependencies [9e2bec1]
- Updated dependencies [16e7c00]
- Updated dependencies [245261c]
- Updated dependencies [757f45f]
  - @sedum-dev/core@0.1.0-alpha.7

## 0.1.0-alpha.6

### Patch Changes

- Updated dependencies [8dd5d42]
- Updated dependencies [892c784]
  - @sedum-dev/core@0.1.0-alpha.6

## 0.1.0-alpha.5

### Patch Changes

- c135228: Make the documented Sauce Demo goal example pass, and explain goal abstentions. The planner split its probability between the next step and `BLOCKED` (for example TYPE 0.50 vs BLOCKED 0.48 on the login page), so the goal abstained before acting or before placing the order. `BLOCKED` now means that no offered element can move the goal forward, and every step the goal names counts as expected. A goal action whose target went stale before dispatch is now taken back and the page observed again, instead of failing the goal. A goal that abstains reports which decision was uncertain, on which page, and its top probabilities, with a hint on how to rewrite the goal.
- Updated dependencies [9131d3c]
- Updated dependencies [834b723]
- Updated dependencies [a8f641d]
- Updated dependencies [c5469e4]
- Updated dependencies [0ddfcad]
- Updated dependencies [c135228]
- Updated dependencies [e83c74c]
- Updated dependencies [0662f50]
- Updated dependencies [cbd82f1]
- Updated dependencies [acae6ef]
- Updated dependencies [62db939]
- Updated dependencies [fd55a18]
- Updated dependencies [2fbd519]
  - @sedum-dev/core@0.1.0-alpha.5

## 0.1.0-alpha.4

### Patch Changes

- Updated dependencies [2300463]
- Updated dependencies [20ae8f2]
  - @sedum-dev/core@0.1.0-alpha.4

## 0.1.0-alpha.3

### Minor Changes

- 027b095: Find and choose page elements more reliably. The page script now reaches open
  shadow roots, pointer-styled controls with no role, drawn checkboxes and radios,
  and controls named only by an icon, image, placeholder, or nearby text, and it
  tells the model where each control sits. The locator resolves ordinals, prices,
  row references, and named sections in code, asks the model one yes/no question
  per item for references it cannot match, and gives up on steps that name only a
  kind of control or fit two near-namesakes. Among repeated elements it now acts on
  the model's pick by default (`repeatedMember: {}` restores the strict rule).
  A TypeSafe 402 (no credits) is reported as a configuration error.
- 4b50aa6: Add experimental `sedum run --affected` selection using one Jev relevance probability per test against a Git merge-base diff. Include a JSON preview, configurable base and threshold, complete module context, and explicit failure handling without silently skipping tests.

### Patch Changes

- Updated dependencies [027b095]
- Updated dependencies [3e2d8a6]
  - @sedum-dev/core@0.1.0-alpha.3

## 0.1.0-alpha.2

### Minor Changes

- 978f16e: Allow Sedum to use TypeSafe System One-compatible services through the
  `TYPESAFE_BASE_URL`, `TYPESAFE_DEFAULT_MODEL`, and `TYPESAFE_API_KEY`
  environment variables, matching the TypeSafe SDK.

### Patch Changes

- @sedum-dev/core@0.1.0-alpha.2

## 0.1.0-alpha.1

### Patch Changes

- Updated dependencies [99bd8ea]
  - @sedum-dev/core@0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- b3e2ca2: Add `sedum run --parallel <n|auto>` to run tests in parallel lanes and `--shard-index`/`--shard-count` to split a suite across CI jobs deterministically. Each lane keeps one browser, and every attempt gets a fresh context plus its own `SEDUM_ATTEMPT_KEY`. Results stay in selection order. Model-provider requests share one concurrency cap (`--provider-concurrency`), and all lanes pause together for one 429 cooldown that honors `Retry-After`. A 429 no longer uses up a call's retry attempts; a call rate limited for five minutes ends the run with `provider_rate_limited`. Terminal output prints one block per test when lanes interleave. Locator cache write races are reported as `conflict`, and stale locks are recovered.
- bb4fa38: Prepare the first public npm alpha with Changesets versioning, reproducible candidate tarballs, provenance, three-platform package installation checks, and human-approved publication of the verified tarballs.

### Patch Changes

- Updated dependencies [ea32dc3]
- Updated dependencies [b3e2ca2]
- Updated dependencies [b3e2ca2]
- Updated dependencies [bb4fa38]
  - @sedum-dev/core@0.1.0-alpha.0
