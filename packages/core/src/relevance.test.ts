import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "./provider.js";
import {
  buildRelevanceBatches,
  estimateTokens,
  relevanceQuestion,
} from "./relevance.js";
import {
  RELEVANCE_CONCURRENCY,
  scoreRelevancePlan,
} from "./relevance-scoring.js";

const test = { file: "suite.test.ts", source: "complete source", modules: [] };
const request = (diff: string, questions: Record<string, unknown>) => ({
  diff,
  questions,
});
const limits = { pair: 1800, batch: 3600, questions: 64, minDiff: 200 };
const batchesOf = (
  ...args: Parameters<typeof buildRelevanceBatches<ReturnType<typeof request>>>
) => buildRelevanceBatches(...args).batches;
const cost = (value: unknown) => estimateTokens(JSON.stringify(value));
/** Budget cost of one test with `diff`: request, diff and question add up. */
const pairCost = (diff: string, candidate: typeof test) =>
  cost(request("", {})) +
  cost(diff) +
  cost({ test0: relevanceQuestion(candidate) });
const build = (diff: string) => batchesOf(diff, [test], request, limits);

it("keeps a small diff intact and includes complete test/module source", () => {
  const tests = [
    { ...test, modules: [{ file: "setup", source: "all setup" }] },
  ];
  const batches = batchesOf("small patch", tests, request, limits);
  expect(batches).toEqual([
    {
      request: {
        diff: "small patch",
        questions: {
          test0: expect.objectContaining({
            instructions: expect.objectContaining({ test: tests[0] }),
          }),
        },
      },
      indexes: [0],
      chunkIndex: 0,
    },
  ]);
  expect(batchesOf("", [], request, limits)).toEqual([]);
  expect(batchesOf("", [test], request, limits)).toEqual([]);
});

it("preserves every change across files, hunks and line splits with path context", () => {
  const header =
    "diff --git a/cart.ts b/cart.ts\n--- a/cart.ts\n+++ b/cart.ts\n";
  const hunk = "@@ -1,90 +1,90 @@\n";
  const lines = Array.from(
    { length: 90 },
    (_, i) => `+change-${i}: ${"x".repeat(50)}\n`,
  );
  const second =
    "diff --git a/shared.ts b/shared.ts\n--- a/shared.ts\n+++ b/shared.ts\n@@ -1 +1 @@\n+shared dependency\n";
  const chunks = build(header + hunk + lines.join("") + second);
  expect(chunks.length).toBeGreaterThan(2);
  const wire = chunks.map((chunk) => chunk.request.diff).join("");
  for (const line of lines) expect(wire.split(line)).toHaveLength(2);
  expect(wire).toContain(second);
  for (const chunk of chunks) {
    expect(estimateTokens(JSON.stringify(chunk.request))).toBeLessThanOrEqual(
      limits.pair,
    );
    if (chunk.request.diff.includes("+change-")) {
      expect(chunk.request.diff).toContain("b/cart.ts");
      expect(chunk.request.diff).toContain(hunk);
    }
  }
});

it("splits a giant escaped Unicode line without dropping payload or cutting a surrogate pair", () => {
  const original = '+"🪴\\界"'.repeat(1000);
  const chunks = build(original);
  const restored = chunks
    .map((chunk) =>
      chunk.request.diff.replace("[sedum line continuation]\n", ""),
    )
    .join("");
  expect(restored).toBe(original);
  for (const chunk of chunks) {
    expect(estimateTokens(JSON.stringify(chunk.request))).toBeLessThanOrEqual(
      limits.pair,
    );
    expect(chunk.request.diff).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u,
    );
  }
});

it("honors pair and batch token boundaries and the independent question cap", () => {
  const diff = "a".repeat(30);
  const exact = pairCost(diff, test);
  expect(
    batchesOf(diff, [test], request, { ...limits, minDiff: 0, pair: exact }),
  ).toHaveLength(1);
  expect(
    batchesOf(diff, [test], request, {
      ...limits,
      minDiff: 0,
      pair: exact - 1,
    }).length,
  ).toBeGreaterThan(1);
  const many = Array.from({ length: 65 }, (_, i) => ({
    ...test,
    file: `test-${i}`,
  }));
  const batches = batchesOf("diff", many, request, {
    pair: 28_000,
    batch: 1_000_000,
    questions: 64,
    minDiff: 4_096,
  });
  expect(batches.map((chunk) => chunk.indexes.length)).toEqual([64, 1]);
  expect(batches.flatMap((chunk) => chunk.indexes)).toEqual(
    Array.from({ length: 65 }, (_, i) => i),
  );
  expect(
    batchesOf("diff", many.slice(0, 4), request, limits).every(
      (chunk) => estimateTokens(JSON.stringify(chunk.request)) <= limits.batch,
    ),
  ).toBe(true);
});

it("skips scoring for impossible diff/context pairs and more than 256 requests", () => {
  const skipped = (plan: ReturnType<typeof buildRelevanceBatches>) => ({
    batches: plan.batches.length,
    skipped: plan.skipped,
  });
  expect(
    skipped(
      buildRelevanceBatches("x".repeat(400_000), [test], request, limits),
    ),
  ).toEqual({
    batches: 0,
    skipped: "the diff needs more than 256 requests to score",
  });
  const tight = buildRelevanceBatches(
    "longer than allowance",
    [test],
    request,
    {
      ...limits,
      minDiff: 0,
      pair:
        estimateTokens(
          JSON.stringify(
            request("", { test0: build("x")[0]!.request.questions.test0 }),
          ),
        ) + 2,
    },
  );
  expect(tight.batches).toEqual([]);
  expect(tight.skipped).toBeTruthy();
  const many = Array.from({ length: 257 }, () => test);
  const full = buildRelevanceBatches("diff", many.slice(0, 256), request, {
    ...limits,
    questions: 1,
  });
  expect(full.batches).toHaveLength(256);
  expect(full.skipped).toBeUndefined();
  expect(
    skipped(
      buildRelevanceBatches("diff", many, request, { ...limits, questions: 1 }),
    ),
  ).toEqual({
    batches: 0,
    skipped: "the diff needs more than 256 requests to score",
  });
});

it("keeps multiple hunks and a non-newline tail intact", () => {
  const prefix =
    "diff --git a/shared.ts b/shared.ts\n--- a/shared.ts\n+++ b/shared.ts\n";
  const first = `@@ -1 +1 @@\n-${"old".repeat(400)}\n+new\n`;
  const second = `@@ -50 +50 @@\n+${"tail".repeat(500)}`;
  const wire = build(prefix + first + second)
    .map((chunk) => chunk.request.diff)
    .join("");
  expect(wire).toContain("+new\n");
  expect(wire).toContain("@@ -50 +50 @@");
  const restored = wire
    .split(prefix)
    .join("")
    .split("@@ -1 +1 @@\n")
    .join("")
    .split("@@ -50 +50 @@\n")
    .join("")
    .split("[sedum hunk continuation]\n")
    .join("")
    .split("[sedum line continuation]\n")
    .join("");
  expect(restored).toBe(`-${"old".repeat(400)}\n+new\n+${"tail".repeat(500)}`);
});

it("sets aside a test too large to score instead of refusing the whole selection", () => {
  const huge = { ...test, file: "huge.test.ts", source: "界".repeat(1000) };
  const diff = "x".repeat(1000);
  const { batches, oversized } = buildRelevanceBatches(
    diff,
    [huge, test, huge],
    request,
    limits,
  );
  expect(oversized).toEqual([0, 2]);
  // The small test is still scored, against the unsplit diff: the huge test
  // does not shrink the diff budget for everyone else.
  expect(batches).toEqual([
    expect.objectContaining({ indexes: [1], chunkIndex: 0 }),
  ]);
  expect(batches[0]!.request.diff).toBe(diff);
  expect(buildRelevanceBatches(diff, [huge], request, limits)).toEqual({
    batches: [],
    oversized: [0],
  });
});

it("sets aside a test that leaves the diff less than its minimum room", () => {
  // The room a test leaves is what its diff string, quotes included, may use.
  const room = (candidate: typeof test) =>
    limits.pair - pairCost("", candidate) + cost("");
  // Size one test to leave exactly minDiff tokens of the pair for the diff.
  // Each extra letter of a long run costs one token.
  const sized = (extra: number) => ({
    ...test,
    source: "a".repeat(
      room({ ...test, source: "a".repeat(30) }) - limits.minDiff + 30 + extra,
    ),
  });
  const fits = sized(0);
  const over = sized(1);
  expect([room(fits), room(over)]).toEqual([
    limits.minDiff,
    limits.minDiff - 1,
  ]);
  const diff = `diff --git a/cart.ts b/cart.ts\n@@ -1 +1 @@\n${"+line\n".repeat(20)}`;
  const kept = buildRelevanceBatches(diff, [fits, test], request, limits);
  expect(kept.oversized).toEqual([]);
  expect(kept.batches.flatMap((batch) => batch.indexes)).toEqual([0, 1]);
  expect(kept.batches.map((batch) => batch.request.diff)).toEqual([diff]);
  const set = buildRelevanceBatches(diff, [over, test], request, limits);
  expect(set.oversized).toEqual([0]);
  expect(set.batches).toEqual([
    expect.objectContaining({ indexes: [1], chunkIndex: 0 }),
  ]);
});

it("never estimates fewer tokens than Jev and Clef counted for dense content", () => {
  const bytes = Array.from(
    { length: 30_000 },
    (_, i) => (i * 2654435761) % 256,
  );
  // The lowest bytes per token either provider reported, 2026-12-02.
  const measured: [string, string, number][] = [
    ["hex", Buffer.from(bytes).toString("hex"), 1.17],
    ["base64", Buffer.from(bytes).toString("base64"), 1.46],
    ["emoji", "🪴🚀✅❌🔥".repeat(3_000), 1.61],
    ["letters", "qWeRtYuIoPaSdFgHjKlZxCvBnM".repeat(1_000), 1.65],
  ];
  for (const [name, sample, bytesPerToken] of measured) {
    const json = JSON.stringify(sample);
    expect({ name, estimate: estimateTokens(json) }).toEqual({
      name,
      estimate: expect.toSatisfy(
        (estimate: number) =>
          estimate >= Buffer.byteLength(json) / bytesPerToken,
      ),
    });
  }
});

describe("scoreRelevancePlan", () => {
  const call = {
    requestedModel: "m",
    model: "m",
    attempts: 1,
    usage: { inputTokens: 1, outputTokens: 0 },
    rate: null,
    successfulResponseCostUsd: null,
    totalCostUsd: null,
  };
  /** Batch `n` asks about tests `2n` and `2n + 1`. */
  const plan = (count: number) => ({
    batches: Array.from({ length: count }, (_, n) => ({
      request: n,
      indexes: [2 * n, 2 * n + 1],
      chunkIndex: n % 3,
    })),
    oversized: [],
  });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

  it("sends at most eight requests at a time and keeps each test's highest score", async () => {
    let inFlight = 0;
    let peak = 0;
    const shared = {
      batches: [0, 1, 2].map((n) => ({
        request: n,
        indexes: [0],
        chunkIndex: n,
      })),
      oversized: [],
    };
    const got = await scoreRelevancePlan(shared, 1, async (n) => {
      await tick();
      return { call, scores: [[0.2, 0.9, 0.4][n]!] };
    });
    expect(got).toMatchObject({
      probabilities: [0.9],
      unscored: [],
      chunkCount: 3,
    });
    const many = await scoreRelevancePlan(plan(20), 40, async (n) => {
      peak = Math.max(peak, ++inFlight);
      await tick();
      inFlight--;
      return { call, scores: [n / 100, 0] };
    });
    expect(peak).toBe(RELEVANCE_CONCURRENCY);
    expect(many.calls).toHaveLength(20);
    expect(many.probabilities[38]).toBe(0.19);
    expect(many.failure).toBeUndefined();
  });

  it("leaves only a failed request's tests unscored, and stops after three failures", async () => {
    const asked: number[] = [];
    const failing = (bad: (n: number) => boolean) => async (n: number) => {
      asked.push(n);
      if (bad(n))
        throw new ProviderError("invalid-response", `bad answer ${n}\nmore`);
      await tick();
      return { call, scores: [0.5, 0.5] };
    };
    const two = await scoreRelevancePlan(
      plan(12),
      24,
      failing((n) => n === 1 || n === 4),
    );
    expect(two.unscored).toEqual([2, 3, 8, 9]);
    expect(two.failure).toBe("bad answer 1");
    expect(two.calls).toHaveLength(12);
    expect(two.probabilities[0]).toBe(0.5);
    asked.length = 0;
    const three = await scoreRelevancePlan(
      plan(12),
      24,
      failing((n) => n < 3),
    );
    // Eight start together; the first two failures free workers for 8 and 9, and
    // nothing starts after the third.
    expect(asked).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(three.unscored).toEqual([0, 1, 2, 3, 4, 5, 20, 21, 22, 23]);
    expect(three.calls).toHaveLength(10);
  });

  it("stops at once on a rate limit and still fails selection on rejected credentials", async () => {
    const asked: number[] = [];
    const limited = await scoreRelevancePlan(plan(12), 24, async (n) => {
      asked.push(n);
      if (n === 0) throw new ProviderError("rate-limited", "429");
      await tick();
      return { call, scores: [0, 0] };
    });
    expect(asked).toHaveLength(8);
    expect(limited.unscored).toHaveLength(2 + 8);
    expect(limited.failure).toBe("429");
    await expect(
      scoreRelevancePlan(plan(3), 6, async (n) => {
        if (n === 1) throw new ProviderError("authentication", "rejected key");
        return { call, scores: [0, 0] };
      }),
    ).rejects.toMatchObject({ code: "authentication" });
  });

  it("fails selection on a configuration error, a bug, or cancellation, and starts nothing after cancellation", async () => {
    for (const error of [
      new ProviderError("configuration", "bad model"),
      new TypeError("bug"),
    ])
      await expect(
        scoreRelevancePlan(plan(3), 6, async (n) => {
          if (n === 1) throw error;
          return { call, scores: [0, 0] };
        }),
      ).rejects.toBe(error);
    const controller = new AbortController();
    const asked: number[] = [];
    await expect(
      scoreRelevancePlan(
        plan(20),
        40,
        async (n) => {
          asked.push(n);
          if (n === 0) controller.abort();
          await tick();
          // An adapter that ignores the signal still finishes its call.
          return { call, scores: [0, 0] };
        },
        { signal: controller.signal },
      ),
    ).rejects.toThrow();
    // The aborting call was the only one to start.
    expect(asked).toEqual([0]);
  });

  it("keeps receipts in plan order and counts only the chunks it sent", async () => {
    const got = await scoreRelevancePlan(plan(4), 8, async (n) => {
      // Later requests finish first.
      await new Promise((resolve) => setTimeout(resolve, (4 - n) * 3));
      return { call: { ...call, model: `m${n}` }, scores: [0, 0] };
    });
    expect(got.calls.map((receipt) => receipt.model)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
    ]);
    const stopped = await scoreRelevancePlan(
      {
        batches: Array.from({ length: 12 }, (_, n) => ({
          request: n,
          indexes: [n],
          chunkIndex: n,
        })),
        oversized: [],
      },
      12,
      async (n) => {
        if (n === 0) throw new ProviderError("rate-limited", "429");
        await tick();
        return { call, scores: [0] };
      },
    );
    // Only the first eight of twelve chunks were sent before the rate limit.
    expect(stopped.chunkCount).toBe(RELEVANCE_CONCURRENCY);
  });

  it("passes a skipped plan through without asking", async () => {
    const ask = vi.fn();
    await expect(
      scoreRelevancePlan(
        { batches: [], oversized: [1], skipped: "too many" },
        2,
        ask,
      ),
    ).resolves.toMatchObject({
      probabilities: [0, 0],
      calls: [],
      oversized: [1],
      unscored: [],
      skipped: "too many",
    });
    expect(ask).not.toHaveBeenCalled();
  });
});
