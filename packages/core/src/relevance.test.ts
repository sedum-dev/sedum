import { expect, it } from "vitest";
import {
  buildRelevanceBatches,
  estimateTokens,
  relevanceQuestion,
} from "./relevance.js";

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

it("refuses impossible diff/context pairs and more than 256 preflight requests", () => {
  expect(() => build("x".repeat(400_000))).toThrow("256-request");
  expect(() =>
    batchesOf("longer than allowance", [test], request, {
      ...limits,
      minDiff: 0,
      pair:
        estimateTokens(
          JSON.stringify(
            request("", { test0: build("x")[0]!.request.questions.test0 }),
          ),
        ) + 2,
    }),
  ).toThrow("not truncated");
  const many = Array.from({ length: 257 }, () => test);
  expect(
    batchesOf("diff", many.slice(0, 256), request, {
      ...limits,
      questions: 1,
    }),
  ).toHaveLength(256);
  expect(() =>
    batchesOf("diff", many, request, { ...limits, questions: 1 }),
  ).toThrow("256-request");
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
