/** The SED-12 projection of one live page candidate. No DOM identity signals leave this boundary. */
export interface ResolverCandidate {
  readonly id: string;
  readonly tag: string;
  readonly role: string;
  readonly name: string;
  readonly peers: readonly string[];
  /** Where the element sits: landmark and nearest heading. */
  readonly location?: string;
  readonly editable: boolean;
  readonly disabled: boolean;
}

export type ResolverOption =
  | { readonly kind: "candidate"; readonly candidate: ResolverCandidate }
  | { readonly kind: "none"; readonly id: "none" };

/** `complete` must come from the page extraction result, not a partial batch. */
export interface ResolverCandidates {
  readonly complete: boolean;
  readonly options: readonly ResolverOption[];
}

export interface JudgePageDigest {
  readonly complete: boolean;
  readonly text: string;
  readonly error?: string;
  /**
   * JPEG of the browser viewport at the same page version as `text`.
   * Providers that cannot read images judge from `text` alone.
   */
  readonly screenshot?: Uint8Array | undefined;
}

export interface ProviderCallOptions {
  readonly signal?: AbortSignal;
  /** Suppress transport retries for a hard request-count budget. */
  readonly maxAttempts?: 1;
}

export interface ProviderTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ProviderRate {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly source: string;
  readonly checkedAt: string;
}

export interface ProviderCall {
  /** Concrete provider identity; absent on legacy or genuinely unknown calls. */
  readonly provider?: string;
  /** Set by the locator for visual fallback calls, independent of model name. */
  readonly modality?: "vision";
  readonly requestedModel: string;
  readonly model: string;
  readonly attempts: number;
  readonly usage: ProviderTokenUsage;
  readonly rate: ProviderRate | null;
  readonly successfulResponseCostUsd: number | null;
  /** Null when failed attempts may have consumed unreported tokens. */
  readonly totalCostUsd: number | null;
  /** True when a 429 made this call wait for a shared provider cooldown. */
  readonly rateLimited?: boolean;
  /** Milliseconds spent in shared rate-limit cooldowns. */
  readonly rateLimitWaitMs?: number;
  /** Milliseconds spent waiting for a provider concurrency slot. */
  readonly queueWaitMs?: number;
}

/** One complete test projected for provider-neutral affected-test scoring. */
export interface RelevanceTest {
  readonly file: string;
  readonly source: string;
  readonly modules: readonly {
    readonly file: string;
    readonly source: string;
  }[];
}

export interface RelevanceProvider {
  scoreRelevance(
    diff: string,
    tests: readonly RelevanceTest[],
    options?: ProviderCallOptions,
  ): Promise<{
    readonly probabilities: readonly number[];
    readonly calls: readonly ProviderCall[];
    /** Max over complete diff chunks, not a calibrated whole-PR probability. */
    readonly chunkCount?: number;
    /** Indexes of tests too large to score; the caller runs them. */
    readonly oversized?: readonly number[];
    /** Indexes of tests a failed or unsent call left unscored; the caller runs them. */
    readonly unscored?: readonly number[];
    /** Why no test could be scored, such as a diff past the request cap; the caller runs every test. */
    readonly skipped?: string;
    /** The first failed call's message, when some calls failed. */
    readonly failure?: string;
  }>;
}

export interface ResolverDecision {
  readonly selection:
    | { readonly kind: "candidate"; readonly id: string }
    | { readonly kind: "none" };
  readonly probabilities: Readonly<Record<string, number>>;
  readonly confidence: number | null;
  readonly call: ProviderCall;
}

export interface JudgeDecision {
  readonly holds: number;
  readonly contradicted: number;
  readonly call: ProviderCall;
}

/** A resolved target, outlined in a viewport screenshot, to check visually. */
export interface TargetCheckInput {
  readonly sentence: string;
  readonly operation: "click" | "fill" | "read";
  /** JPEG of the viewport with the target outlined in magenta. */
  readonly image: Uint8Array;
}

export interface TargetCheckDecision {
  /** Probability that the outlined element is the one the sentence means. */
  readonly match: number;
  /** Probability that several elements fit the sentence equally well. */
  readonly several: number;
  readonly call: ProviderCall;
}

/** Checks a locator pick against what the page looks like. */
export interface TargetChecker {
  checkTarget(
    input: TargetCheckInput,
    options?: ProviderCallOptions,
  ): Promise<TargetCheckDecision>;
}

/** One repeated member's surrounding item text, for per-item verification. */
export interface ResolverItem {
  readonly id: string;
  readonly text: string;
}

export interface ItemVerdict {
  /** Per item id: the probability that the sentence refers to that item. */
  readonly scores: Readonly<Record<string, number>>;
  readonly call: ProviderCall;
}

export interface Resolver {
  choose(
    sentence: string,
    candidates: ResolverCandidates,
    options?: ProviderCallOptions,
  ): Promise<ResolverDecision>;
  /**
   * Experimental: judge each item independently ("is this the one the
   * sentence describes?"), one yes/no question per item in one request.
   */
  verifyItems?(
    sentence: string,
    items: readonly ResolverItem[],
    options?: ProviderCallOptions,
  ): Promise<ItemVerdict>;
}

export interface Judge {
  holds(
    claim: string,
    pageDigest: JudgePageDigest,
    options?: ProviderCallOptions,
  ): Promise<JudgeDecision>;
}

export type ProviderErrorCode =
  | "configuration"
  | "authentication"
  | "unsupported-input"
  | "invalid-input"
  | "invalid-response"
  | "timeout"
  | "connection"
  | "retry-exhausted"
  | "rate-limited";

/**
 * A provider failure that every later request will hit too: a rejected key,
 * a bad configuration, or rate limiting that outlasted its waits. Engines
 * pass these through instead of turning them into a step outcome, so the
 * run stops instead of failing each remaining test the same way.
 */
export function isRunWideProviderError(error: unknown): error is ProviderError {
  return (
    error instanceof ProviderError &&
    (error.code === "authentication" ||
      error.code === "configuration" ||
      error.code === "rate-limited")
  );
}

export class ProviderError extends Error {
  readonly failedCall?: ProviderCall;
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly attempts = 0,
    failedCall?: ProviderCall,
  ) {
    super(message);
    this.name = "ProviderError";
    if (failedCall)
      Object.defineProperty(this, "failedCall", {
        value: failedCall,
        enumerable: false,
      });
  }

  toJSON(): { code: ProviderErrorCode; message: string; attempts: number } {
    return { code: this.code, message: this.message, attempts: this.attempts };
  }
}

/** A failed request may have been billed even when usage was not returned. */
export function unknownCostCall(error: unknown): ProviderCall {
  if (error instanceof ProviderError && error.failedCall)
    return error.failedCall;
  return {
    requestedModel: "unknown",
    model: "unknown",
    attempts: error instanceof ProviderError ? Math.max(1, error.attempts) : 1,
    usage: { inputTokens: 0, outputTokens: 0 },
    rate: null,
    successfulResponseCostUsd: null,
    totalCostUsd: null,
  };
}
