import {
  DEFAULT_PROVIDER_CONCURRENCY,
  FileClassificationCache,
  PlaywrightBrowserDriver,
  ProviderGate,
  ReusableBrowserDriver,
  isScriptTestFile,
  runFlow,
  runScriptTest,
  type BugDetector,
  type FlowRunnerDependencies,
  type TargetChecker,
  type RejectionRouter,
  type RunRecorder,
  type VisionResolver,
} from "@sedum-dev/core";
import { availableParallelism } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  canonicalDiagnosticError,
  flowDiagnostic,
  stopsRun,
} from "../diagnostics.js";
import type { ResolvedProjectConfig } from "../config.js";
import { openLocatorCache } from "../locator-cache-store.js";
import { createCliProvider } from "../provider-factory.js";
import { ProgressWriter } from "../progress-writer.js";
import type { RunCommandOptions } from "../run-command.js";
import { ReporterOutputError } from "./output.js";
import { planLanes, runPool } from "../run-pool.js";
import { verifyGraceMs } from "./support.js";
import { createDetector } from "./detector.js";
import type { CliDiagnostic } from "../diagnostics.js";

interface SelectedTest {
  readonly file: string;
  readonly id: string;
  readonly blocking: boolean;
  /** Higher starts first; see `RunCommandOptions.priority`. */
  readonly priority?: number;
}

interface TestExecutionRequest {
  readonly config: ResolvedProjectConfig;
  readonly options: RunCommandOptions;
  readonly files: readonly SelectedTest[];
  readonly globalSelectedTests: number;
  readonly discoveryProblems: NonNullable<
    import("@sedum-dev/core").RunResult["discoveryProblems"]
  >;
  readonly signal: AbortSignal;
  readonly recorder: RunRecorder;
  readonly writer: ProgressWriter;
  readonly rejections: RejectionRouter;
  readonly reporterFailed: () => boolean;
}

interface MutableOutcome {
  operational: CliDiagnostic | null;
  erroredTests: number;
}

interface ExecutionSlot {
  readonly browser: ReusableBrowserDriver;
  readonly test: SelectedTest;
  readonly lane: number;
  readonly ordinal: number;
}

interface ExecutionResources {
  readonly provider: Awaited<ReturnType<typeof createCliProvider>>;
  readonly classificationCache: Awaited<
    ReturnType<typeof FileClassificationCache.load>
  >;
  readonly locatorCache: Awaited<ReturnType<typeof openLocatorCache>>;
  readonly visionResolver?: VisionResolver;
  readonly detector?: BugDetector;
  readonly screenshots: NonNullable<FlowRunnerDependencies["screenshots"]>;
}

export interface TestExecutionOutcome {
  readonly operational: CliDiagnostic | null;
  readonly erroredTests: number;
}

export async function executeSelectedTests(
  request: TestExecutionRequest,
): Promise<TestExecutionOutcome> {
  const lanes = planLanes(
    request.options.parallel ?? 1,
    request.options.availableParallelism ?? availableParallelism(),
    request.files.length,
  );
  const providerConcurrency =
    request.options.providerConcurrency ??
    Math.min(DEFAULT_PROVIDER_CONCURRENCY, lanes * 2);
  await selectTests(
    request,
    lanes,
    providerConcurrency,
    await visionModel(request.config),
  );
  if (request.signal.aborted) throw new Error("canceled");

  const gate = new ProviderGate({ concurrency: providerConcurrency });
  const resources = await createExecutionResources(request, gate);
  const driver = new PlaywrightBrowserDriver({ callerHandlesSignals: true });
  const browsers = Array.from(
    { length: lanes },
    () => new ReusableBrowserDriver(driver),
  );
  const outcome: MutableOutcome = { operational: null, erroredTests: 0 };
  try {
    await runPool({
      items: startOrder(request.files),
      lanes,
      signal: request.signal,
      run: ({ test, ordinal }, lane) =>
        runSelectedTest(
          request,
          resources,
          { browser: browsers[lane]!, test, lane, ordinal },
          outcome,
        ),
    });
  } finally {
    gate.close();
    await Promise.all(browsers.map((browser) => browser.recycle()));
  }
  return outcome;
}

/**
 * The files with their selection position, highest priority first and stable
 * within a priority, so the tests most relevant to the diff start first while each
 * keeps its place in the report.
 */
function startOrder(files: readonly SelectedTest[]) {
  return files
    .map((test, ordinal) => ({ test, ordinal }))
    .sort(
      (a, b) =>
        (b.test.priority ?? 0) - (a.test.priority ?? 0) ||
        a.ordinal - b.ordinal,
    );
}

/** The model that answers vision fallback requests, when vision is on. */
async function visionModel(
  config: ResolvedProjectConfig,
): Promise<string | null> {
  if (!config.vision.enabled) return null;
  const { IMAGE_MODEL } = await import("@sedum-dev/provider-typesafe");
  return IMAGE_MODEL;
}

async function selectTests(
  request: TestExecutionRequest,
  lanes: number,
  providerConcurrency: number,
  visionModel: string | null,
): Promise<void> {
  await request.recorder.selectTests(
    request.files.length,
    {
      parallel: { requested: request.options.parallel ?? 1, lanes },
      shard: request.options.shard
        ? {
            ...request.options.shard,
            globalSelectedTests: request.globalSelectedTests,
          }
        : null,
      providerConcurrency,
      ...(visionModel ? { vision: { model: visionModel } } : {}),
    },
    request.files.filter((test) => !test.blocking).map((test) => test.id),
  );
  if (request.discoveryProblems.length)
    await request.recorder.addDiscoveryProblems(request.discoveryProblems);
}

async function createExecutionResources(
  request: TestExecutionRequest,
  gate: ProviderGate,
): Promise<ExecutionResources> {
  const { config, options } = request;
  const provider = await createCliProvider(config, { gate });
  const detector = createDetector(options, provider, config.providerName);
  return {
    provider,
    ...(detector ? { detector } : {}),
    classificationCache: await FileClassificationCache.load(
      path.join(config.projectRoot, ".sedum", "classifications.json"),
      config.providerModel,
      config.providerName,
    ),
    locatorCache: await openLocatorCache(config.projectRoot, {
      disabled: options.locatorCacheDisabled ?? false,
      ciOptIn: options.locatorCacheCi ?? false,
      env: process.env,
    }),
    screenshots: screenshotOptions(config, provider),
    ...visionOption(config, provider),
  };
}

/** Vision fallback asks the run's provider, which must read screenshots. */
function visionOption(
  config: ResolvedProjectConfig,
  provider: ExecutionResources["provider"],
): { readonly visionResolver?: VisionResolver } {
  return config.vision.enabled &&
    config.screenshots &&
    "chooseFromScreenshot" in provider
    ? { visionResolver: provider as typeof provider & VisionResolver }
    : {};
}

/** Screenshots go only to a provider that can check targets from them. */
function screenshotOptions(
  config: ResolvedProjectConfig,
  provider: ExecutionResources["provider"],
): ExecutionResources["screenshots"] {
  if (!config.screenshots || !("checkTarget" in provider))
    return { judge: false };
  return {
    targetChecker: provider as typeof provider & TargetChecker,
    judge: true,
  };
}

async function runSelectedTest(
  request: TestExecutionRequest,
  resources: ExecutionResources,
  slot: ExecutionSlot,
  outcome: MutableOutcome,
): Promise<"continue" | "stop"> {
  for (let attempt = 0; attempt <= (request.options.retries ?? 0); attempt++) {
    await startRetryAttempt(request, slot, attempt);
    const result = await executeTest(request, resources, slot);
    const directive = await attemptDirective(request, slot, result, outcome);
    if (directive === "stop") return "stop";
    if (directive === "complete") break;
  }
  return "continue";
}

async function startRetryAttempt(
  request: TestExecutionRequest,
  slot: ExecutionSlot,
  attempt: number,
): Promise<void> {
  if (attempt === 0) return;
  await request.recorder.testAt(slot.ordinal)?.startAttempt(slot.lane);
}

async function attemptDirective(
  request: TestExecutionRequest,
  slot: ExecutionSlot,
  result: Awaited<ReturnType<typeof runFlow>>,
  outcome: MutableOutcome,
): Promise<"retry" | "complete" | "stop"> {
  if (request.reporterFailed()) throw new ReporterOutputError();
  if (request.signal.aborted) return "stop";
  if (result.status === "could_not_run")
    return handleOperationalFailure(request, slot, result, outcome);
  if (result.status === "passed") return "complete";
  return result.retryable === false ? "complete" : "retry";
}

async function executeTest(
  request: TestExecutionRequest,
  resources: ExecutionResources,
  slot: ExecutionSlot,
) {
  const dependencies = testDependencies(request, resources, slot);
  return isScriptTestFile(slot.test.file)
    ? runScriptTest(slot.test.file, slot.test.id, dependencies)
    : runFlow(slot.test.file, dependencies);
}

function testDependencies(
  request: TestExecutionRequest,
  resources: ExecutionResources,
  slot: ExecutionSlot,
): FlowRunnerDependencies {
  const { config, options } = request;
  const { browser, lane, ordinal } = slot;
  return {
    repoRoot: config.projectRoot,
    browser,
    provider: resources.provider,
    classificationCache: resources.classificationCache,
    locatorCache: resources.locatorCache,
    ...(resources.visionResolver
      ? { visionResolver: resources.visionResolver }
      : {}),
    ...(resources.detector ? { detector: resources.detector } : {}),
    screenshots: resources.screenshots,
    env: {
      ...config.variables,
      SEDUM_PARALLEL_INDEX: String(lane),
      SEDUM_SHARD_INDEX: String(options.shard?.index ?? 1),
      SEDUM_ATTEMPT_KEY: randomBytes(6).toString("hex"),
    },
    browserKind: config.browser,
    viewport: config.viewport,
    verifyPolicy: config.thresholds,
    verifyGraceMs: verifyGraceMs(
      process.env.SEDUM_VERIFY_GRACE_MS,
      config.stepTimeoutMs,
    ),
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    ...(options.urlOverride ? { urlOverride: options.urlOverride } : {}),
    ...(options.headed ? { headless: false, headedOverlay: true } : {}),
    ...(options.slowMoMs !== undefined ? { slowMoMs: options.slowMoMs } : {}),
    signal: request.signal,
    rejections: request.rejections,
    report: {
      recorder: request.recorder,
      slot: { ordinal, lane },
      privacy: {
        secretValues: [...(config.credentialValues ?? [])],
        sensitiveOrigins: options.sensitiveOrigins,
      },
      evidenceEnabled: options.evidence,
      replay: options.replay,
      saveFrame: (attempt, frameId, bytes) =>
        request.writer.saveFrame(attempt, frameId, bytes),
    },
  };
}

async function handleOperationalFailure(
  request: TestExecutionRequest,
  slot: ExecutionSlot,
  result: Extract<
    Awaited<ReturnType<typeof runFlow>>,
    { status: "could_not_run" }
  >,
  outcome: MutableOutcome,
): Promise<"complete" | "stop"> {
  await slot.browser.recycle();
  const diagnostic = flowDiagnostic(
    result,
    request.config.providerName,
    request.config.apiKeyEnv,
  );
  if (stopsRun(result.code)) {
    outcome.operational ??= diagnostic;
    return "stop";
  }
  const recording = request.recorder.testAt(slot.ordinal);
  // A non-blocking test that could not run is reported on its test only. One
  // that failed before it started has no test to report on, so it fails the
  // run like a blocking test instead of disappearing from the result.
  if (slot.test.blocking || !recording) {
    outcome.operational ??= diagnostic;
    outcome.erroredTests += 1;
  }
  await recording?.errorTest(canonicalDiagnosticError(diagnostic));
  return "complete";
}
