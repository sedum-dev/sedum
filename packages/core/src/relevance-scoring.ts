import {
  isRunWideProviderError,
  ProviderError,
  unknownCostCall,
  type ProviderCall,
  type ProviderCallOptions,
} from "./provider.js";
import type { RelevancePlan } from "./relevance.js";

/** Most scoring calls in flight at once; give the provider's gate as many. */
export const RELEVANCE_CONCURRENCY = 8;
/** Failed calls after which no more start: the provider is likely down. */
const MAX_FAILURES = 3;

/** What scoring a plan found; see `RelevanceProvider.scoreRelevance`. */
export interface RelevanceScores {
  readonly probabilities: number[];
  readonly calls: ProviderCall[];
  readonly chunkCount: number;
  readonly oversized: number[];
  readonly unscored: number[];
  readonly skipped?: string;
  readonly failure?: string;
}

/**
 * Sends a plan's requests, `RELEVANCE_CONCURRENCY` at a time, and keeps each test's
 * highest score. A failed call leaves its tests unscored, so they run; after
 * `MAX_FAILURES` failures, or one every later call would hit too, no more
 * start and the tests of unsent requests are unscored as well. A rejected key
 * or configuration, and cancellation, still fail selection: running every
 * test would hide a setup the user has to fix.
 */
export async function scoreRelevancePlan<Request>(
  plan: RelevancePlan<Request>,
  testCount: number,
  ask: Ask<Request>,
  options?: ProviderCallOptions,
): Promise<RelevanceScores> {
  const progress: Progress = {
    probabilities: Array.from({ length: testCount }, () => 0),
    calls: [],
    unscored: new Set(),
    failures: [],
    next: 0,
  };
  const workers = Math.min(RELEVANCE_CONCURRENCY, plan.batches.length);
  await Promise.all(
    Array.from({ length: workers }, () =>
      work(plan, ask, progress, options?.signal),
    ),
  );
  if (progress.fatal) throw progress.fatal.error;
  options?.signal?.throwIfAborted();
  return scoresOf(plan, progress);
}

/** The result once every worker is done; tests of unsent requests are unscored. */
function scoresOf<Request>(
  plan: RelevancePlan<Request>,
  progress: Progress,
): RelevanceScores {
  for (const { indexes } of plan.batches.slice(progress.next))
    for (const index of indexes) progress.unscored.add(index);
  const failure = progress.failures[0];
  return {
    probabilities: progress.probabilities,
    // Receipts in plan order, whatever order the calls finished in.
    calls: progress.calls.filter((call) => call !== undefined),
    chunkCount: new Set(
      plan.batches.slice(0, progress.next).map((batch) => batch.chunkIndex),
    ).size,
    oversized: plan.oversized,
    unscored: [...progress.unscored].sort((a, b) => a - b),
    ...(plan.skipped ? { skipped: plan.skipped } : {}),
    ...(failure === undefined ? {} : { failure: firstLine(failure) }),
  };
}

type Ask<Request> = (
  request: Request,
  indexes: readonly number[],
) => Promise<{ call: ProviderCall; scores: readonly number[] }>;

/** Shared by the workers of one `scoreRelevancePlan` call. */
interface Progress {
  readonly probabilities: number[];
  /** Indexed by batch; unsent batches have none. */
  readonly calls: (ProviderCall | undefined)[];
  readonly unscored: Set<number>;
  readonly failures: unknown[];
  fatal?: { error: unknown };
  /** The next batch to send. */
  next: number;
}

/**
 * No request starts after cancellation, an error that fails selection, three
 * failures, or a run-wide one.
 */
function stopped(progress: Progress, signal: AbortSignal | undefined) {
  return (
    signal?.aborted === true ||
    progress.fatal !== undefined ||
    progress.failures.length >= MAX_FAILURES ||
    progress.failures.some(isRunWideProviderError)
  );
}

async function work<Request>(
  plan: RelevancePlan<Request>,
  ask: Ask<Request>,
  progress: Progress,
  signal: AbortSignal | undefined,
) {
  while (!stopped(progress, signal) && progress.next < plan.batches.length) {
    const batch = progress.next++;
    const { request, indexes } = plan.batches[batch]!;
    try {
      const { call, scores } = await ask(request, indexes);
      progress.calls[batch] = call;
      indexes.forEach((index, position) => {
        progress.probabilities[index] = Math.max(
          progress.probabilities[index]!,
          scores[position]!,
        );
      });
    } catch (error) {
      progress.calls[batch] = unknownCostCall(error);
      if (failsSelection(error, signal)) progress.fatal ??= { error };
      else progress.failures.push(error);
      for (const index of indexes) progress.unscored.add(index);
    }
  }
}

/**
 * Cancellation, a key or configuration the user has to fix, or an error that
 * is not a provider's, such as a bug, which must not pass as a failed call.
 */
function failsSelection(error: unknown, signal: AbortSignal | undefined) {
  return (
    signal?.aborted === true ||
    !(error instanceof ProviderError) ||
    error.code === "authentication" ||
    error.code === "configuration"
  );
}

function firstLine(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return (
    text
      .split("\n")
      .find((line) => line.trim())
      ?.trim() ?? "unknown error"
  );
}
