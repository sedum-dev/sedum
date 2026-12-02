import { buildRelevanceBatches, type RelevanceTest } from "@sedum-dev/core";
import type { ClefRequest } from "./protocol.js";
export type { RelevanceTest } from "@sedum-dev/core";

/**
 * Estimated-token budgets under each model's hosted context window: 65,529
 * tokens for clef (from its rejection message, 2026-12-02) and 24,576 for
 * clef-flash (https://developers.cloudflare.com/workers-ai/models/clef-flash/).
 * Clef documents truncating text state that does not fit, so stay under it.
 */
const limits = {
  clef: { pair: 30_000, batch: 60_000, questions: 64, minDiff: 2_000 },
  "clef-flash": { pair: 22_000, batch: 22_000, questions: 64, minDiff: 2_000 },
};

export function buildRelevanceRequests(
  diff: string,
  tests: readonly RelevanceTest[],
  model: string,
) {
  return buildRelevanceBatches<ClefRequest>(
    diff,
    tests,
    (text, questions) => ({ model, state: { diff: text }, questions }),
    limits[model as keyof typeof limits] ?? limits["clef-flash"],
  );
}
