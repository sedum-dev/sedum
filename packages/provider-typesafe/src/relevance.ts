import type { SystemOneRequest } from "@typesafe-ai/sdk";
import { buildRelevanceBatches, type RelevanceTest } from "@sedum-dev/core";
export type { RelevanceTest } from "@sedum-dev/core";

/**
 * Estimated-token budgets under Jev's 32,768-token per-question and
 * 65,536-token per-request limits (https://docs.typesafe.ai/models, checked
 * 2026-12-02). A request over either limit is rejected, not truncated.
 */
export function buildRelevanceRequests(
  diff: string,
  tests: readonly RelevanceTest[],
  model: string,
) {
  return buildRelevanceBatches<SystemOneRequest>(
    diff,
    tests,
    (text, questions) => ({ model, state: { diff: text }, questions }),
    { pair: 30_000, batch: 60_000, questions: Infinity, minDiff: 2_000 },
  );
}
