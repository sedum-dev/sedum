import { realpath } from "node:fs/promises";
import path from "node:path";
import {
  isScriptTestFile,
  loadFlowFile,
  ProviderError,
  RELEVANCE_CONCURRENCY,
  resolveFlowModules,
} from "@sedum-dev/core";
import { runAllChange } from "./affected-paths.js";
import { loadProjectConfig, type ResolvedProjectConfig } from "./config.js";
import { providerDiagnostic } from "./diagnostics.js";
import { discoverRunTests, type RunFilters } from "./run-selection.js";
import {
  createCliProvider,
  type RelevanceProvider,
  type RelevanceTest,
} from "./provider-factory.js";

import {
  AffectedSelectionError,
  assertAffectedSnapshot,
  readBranchDiff,
  readCommittedSource,
} from "./affected-git.js";
export { AffectedSelectionError, readBranchDiff } from "./affected-git.js";
export type RelevanceProviderFactory = (
  config: ResolvedProjectConfig,
) => RelevanceProvider | Promise<RelevanceProvider>;

export interface AffectedSelectionOptions {
  cwd: string;
  paths: readonly string[];
  filters: RunFilters;
  threshold: number;
  base?: string;
  ignore?: readonly string[];
  environment?: string;
  signal?: AbortSignal;
  createProvider?: RelevanceProviderFactory;
  /** `--provider-concurrency`; selection sends at most this many calls at once. */
  providerConcurrency?: number | undefined;
}

export async function selectAffectedTests(options: AffectedSelectionOptions) {
  const config = await loadProjectConfig(options.cwd, process.env, {
    ...(options.environment ? { environment: options.environment } : {}),
  });
  const canonicalProjectRoot = await realpath(config.projectRoot);
  const branch = await readBranchDiff(
    config.projectRoot,
    options.base,
    options.signal,
    [...config.affected.ignore, ...(options.ignore ?? [])],
  );
  const snapshot = {
    root: branch.root,
    head: branch.head,
    signal: options.signal,
  };
  const { tests, forced } = await readCandidates(
    await discoverCandidates(config, options),
    branch,
    {
      projectRoot: config.projectRoot,
      canonicalProjectRoot,
      source: async (file) =>
        readCommittedSource(snapshot, await realpath(file)),
    },
  );
  options.signal?.throwIfAborted();
  await assertAffectedSnapshot(snapshot);
  const candidates = tests.filter((_, index) => !forced[index]);
  const runAll = runAllChange(
    branch.changed.filter((file) => !branch.ignoredFiles.includes(file)),
    posixRelative(branch.root, canonicalProjectRoot),
    config.configPath &&
      posixRelative(branch.root, await realpath(config.configPath)),
  );
  const scores =
    branch.diff && candidates.length && !runAll && !branch.skipped
      ? await scoreCandidates(config, branch.diff, candidates, options)
      : { probabilities: candidates.map(() => 0), calls: [], chunkCount: 0 };
  // Selection that cannot score every candidate runs them all instead.
  const skipped = branch.skipped ?? scores.skipped;
  return {
    base: branch.base,
    head: branch.head,
    mergeBase: branch.mergeBase,
    changedFiles: branch.changed,
    ignoredFiles: branch.ignoredFiles,
    chunkCount: scores.chunkCount ?? (scores.calls.length ? 1 : 0),
    aggregation: "max" as const,
    threshold: options.threshold,
    calls: scores.calls,
    // Undefined fields are left out of the JSON.
    runAllFile: runAll,
    skipped,
    failure: scores.failure,
    tests: decideTests(tests, forced, scores, {
      diff: branch.diff,
      ignored: branch.ignoredFiles.length > 0,
      threshold: options.threshold,
      runAll: runAll !== undefined,
      skipped: skipped !== undefined,
    }),
  };
}

/** The discovered test files; selection needs a complete, valid suite. */
async function discoverCandidates(
  config: ResolvedProjectConfig,
  options: { paths: readonly string[]; filters: RunFilters },
) {
  const selection = await discoverRunTests(
    config,
    options.paths,
    options.filters,
  );
  if (
    selection.invalid.length ||
    selection.problems.length ||
    !selection.tests.length
  )
    throw new AffectedSelectionError(
      "Test discovery is empty or invalid. Run sedum validate and fix discovery before using --affected.",
    );
  // A TypeScript file holds several tests; selection scores and runs it whole.
  return [...new Set(selection.tests.map((test) => test.file))];
}

/** Each file's sources, and whether the branch changed it or one of its modules. */
async function readCandidates(
  files: readonly string[],
  branch: { root: string; changed: readonly string[] },
  reading: Omit<Parameters<typeof readCandidate>[1], "changed">,
) {
  const changed = new Set(
    branch.changed.map((file) => path.resolve(branch.root, file)),
  );
  // Git names symlinks, while module dependencies use their canonical targets.
  // Keep lexical paths too: deleted files cannot be resolved.
  for (const file of [...changed])
    changed.add(await realpath(file).catch(() => file));
  const tests: RelevanceTest[] = [];
  const forced: boolean[] = [];
  for (const file of files) {
    const candidate = await readCandidate(file, { ...reading, changed });
    tests.push(candidate.test);
    forced.push(candidate.forced);
  }
  return { tests, forced };
}

/** A test's complete source and modules, and whether it or a module changed. */
async function readCandidate(
  name: string,
  reading: {
    projectRoot: string;
    canonicalProjectRoot: string;
    changed: ReadonlySet<string>;
    source: (file: string) => Promise<string>;
  },
): Promise<{ test: RelevanceTest; forced: boolean }> {
  const file = path.join(reading.projectRoot, name);
  const canonical = await realpath(file);
  // A TypeScript test has no modules.
  if (isScriptTestFile(file))
    return {
      test: { file: name, source: await reading.source(file), modules: [] },
      forced: reading.changed.has(canonical),
    };
  const parsed = await loadFlowFile(file, {
    repoRoot: reading.projectRoot,
    rejectSymlinks: true,
  });
  const resolved = await resolveFlowModules(parsed, {
    repoRoot: reading.projectRoot,
  });
  if (
    !resolved.value ||
    resolved.diagnostics.some((item) => item.severity === "error")
  )
    throw new AffectedSelectionError(
      "A test or module is invalid. Run sedum validate before using --affected.",
    );
  return {
    test: {
      file: name,
      source: await reading.source(file),
      modules: await Promise.all(
        resolved.moduleFiles.map(async (module) => ({
          file: posixRelative(reading.canonicalProjectRoot, module),
          source: await reading.source(module),
        })),
      ),
    },
    forced: [canonical, ...resolved.moduleFiles].some((source) =>
      reading.changed.has(source),
    ),
  };
}

async function scoreCandidates(
  config: ResolvedProjectConfig,
  diff: string,
  candidates: readonly RelevanceTest[],
  options: {
    signal?: AbortSignal;
    createProvider?: RelevanceProviderFactory;
    providerConcurrency?: number | undefined;
  },
): Promise<Scores> {
  try {
    const provider = options.createProvider
      ? await options.createProvider(config)
      : await createCliProvider(config, {
          // A lower --provider-concurrency is a quota the user set; keep it.
          concurrency: Math.min(
            RELEVANCE_CONCURRENCY,
            options.providerConcurrency ?? RELEVANCE_CONCURRENCY,
          ),
        });
    return await provider.scoreRelevance(
      diff,
      candidates,
      options.signal ? { signal: options.signal } : undefined,
    );
  } catch (error) {
    throw selectionError(config, error);
  }
}

const FIXABLE: ReadonlySet<string> = new Set([
  "authentication",
  "configuration",
]);

function fixable(
  error: unknown,
): error is ProviderError & { code: "authentication" | "configuration" } {
  return error instanceof ProviderError && FIXABLE.has(error.code);
}

/** A rejected key or configuration names the fix; other errors pass through. */
function selectionError(config: ResolvedProjectConfig, error: unknown) {
  if (!fixable(error)) return error;
  const diagnostic = providerDiagnostic(config, error.code);
  return new AffectedSelectionError(
    `${diagnostic.message}\nFix: ${diagnostic.fix}`,
  );
}

const posixRelative = (from: string, to: string) =>
  path.relative(from, to).split(path.sep).join("/");

type Scores = Awaited<ReturnType<RelevanceProvider["scoreRelevance"]>>;

/** Scores index only the non-forced candidates, in test order. */
function decideTests(
  tests: readonly RelevanceTest[],
  forced: readonly boolean[],
  scores: Scores,
  context: {
    diff: string;
    ignored: boolean;
    threshold: number;
    runAll: boolean;
    skipped: boolean;
  },
) {
  const unread = {
    oversized: new Set(scores.oversized ?? []),
    unscored: new Set(scores.unscored ?? []),
  };
  const fallback = context.diff
    ? ("model" as const)
    : context.ignored
      ? ("all-ignored" as const)
      : ("no-diff" as const);
  let candidate = 0;
  return tests.map((test, index) => {
    if (forced[index]) return run(test, "test-or-module-changed");
    const current = candidate++;
    const reason = unscoredReason(current, context, unread);
    if (reason) return run(test, reason);
    const probability = scores.probabilities[current]!;
    return {
      file: test.file,
      probability,
      selected: context.diff !== "" && probability >= context.threshold,
      reason: fallback,
    };
  });
}

/** Why candidate `current` runs without a score, if it does. */
function unscoredReason(
  current: number,
  context: { runAll: boolean; skipped: boolean },
  unread: { oversized: Set<number>; unscored: Set<number> },
): RunReason | undefined {
  if (context.runAll) return "run-all-file-changed";
  if (context.skipped) return "selection-skipped";
  // Scoring cannot rule out a test it could not read, so it runs.
  if (unread.oversized.has(current)) return "too-large-to-score";
  if (unread.unscored.has(current)) return "scoring-failed";
  return undefined;
}

type RunReason =
  | "test-or-module-changed"
  | "run-all-file-changed"
  | "selection-skipped"
  | "too-large-to-score"
  | "scoring-failed";

function run(test: RelevanceTest, reason: RunReason) {
  return { file: test.file, probability: 1, selected: true, reason };
}

/** Why selection ran tests it did not score, for the terminal; undefined when it scored them all. */
function selectionFallback(selection: {
  readonly runAllFile?: string | undefined;
  readonly skipped?: string | undefined;
  readonly failure?: string | undefined;
}): string | undefined {
  if (selection.runAllFile)
    return `${selection.runAllFile} changed, so every test runs without asking the model.`;
  if (selection.skipped)
    return `Selection skipped: ${selection.skipped}. Every test runs.`;
  if (selection.failure)
    return `Some relevance calls failed, so their tests run: ${selection.failure}`;
  return undefined;
}

/** The terminal summary of a selection: counts, any fallback, and each decision. */
export function selectionReport(
  selection: Awaited<ReturnType<typeof selectAffectedTests>>,
): string {
  const selected = selection.tests.filter((test) => test.selected).length;
  const fallback = selectionFallback(selection);
  return [
    `Affected selection: ${selected}/${selection.tests.length} tests, threshold ${selection.threshold}, base ${selection.base}.`,
    ...(fallback ? [fallback] : []),
    ...selection.tests.map(
      (test) =>
        `${test.selected ? "RUN " : "SKIP"} ${test.probability.toFixed(4)} ${JSON.stringify(test.file)} (${test.reason})`,
    ),
  ]
    .map((line) => `${line}\n`)
    .join("");
}
