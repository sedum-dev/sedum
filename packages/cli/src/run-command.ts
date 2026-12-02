import type { RunResult } from "@sedum-dev/core";
import type { RunArtifactPaths } from "./output.js";
import type { ParallelRequest } from "./run-pool.js";
import type { RunFilters } from "./run-selection.js";
import type { ShardSpec } from "./run-shard.js";
import type { CliDiagnostic } from "./diagnostics.js";
import { executeRunCommandImplementation } from "./run-command/implementation.js";

export {
  verifyGraceMs,
  strayRejectionDiagnostic,
} from "./run-command/support.js";

export interface RunCommandOptions {
  /**
   * Receives a stray rejection from test code that arrived after the run was
   * reported; the `sedum` binary prints it and fails the exit code.
   */
  readonly onStrayRejection?: (message: string) => void;
  readonly file?: string;
  readonly paths?: readonly string[];
  /**
   * How relevant each project-relative test file is to the diff, as
   * `--affected` scored it. Higher starts first; reports keep selection order.
   */
  readonly priority?: ReadonlyMap<string, number>;
  readonly filters?: RunFilters;
  /**
   * `--non-blocking-labels`: tests with any of these tags run and are
   * reported, but their failures and errors do not decide the run.
   */
  readonly nonBlockingLabels?: readonly string[];
  readonly environment?: string;
  readonly browser?: string;
  readonly vision?: boolean;
  /** Overrides `screenshots` in sedum.config.yaml. */
  readonly screenshots?: boolean;
  readonly urlOverride?: string;
  readonly outputDir?: string;
  readonly reporterDir?: string;
  readonly reporters?: readonly string[];
  /** SED-13 strict gate; JUnit records it so the file matches the exit. */
  readonly strict?: boolean;
  readonly headed?: boolean;
  readonly slowMoMs?: number;
  readonly retries?: number;
  readonly timeoutMinutes?: number;
  /** `--parallel`; defaults to one lane. */
  readonly parallel?: ParallelRequest;
  /** `--shard-index`/`--shard-count`, validated by the caller. */
  readonly shard?: ShardSpec;
  /** `--provider-concurrency`; defaults to min(4, lanes x 2). */
  readonly providerConcurrency?: number;
  /** Injected for tests; defaults to `os.availableParallelism()`. */
  readonly availableParallelism?: number;
  readonly replay: boolean;
  readonly evidence: boolean;
  readonly sensitiveOrigins: readonly string[];
  /** `--detect`: flag steps whose page reported errors or looks broken; findings never fail a step. */
  readonly detect?: "off" | "browser" | "semantic";
  /** `--detect-allow`: rules for known noise, added to the defaults. */
  readonly detectAllow?: readonly string[];
  readonly locatorCacheDisabled?: boolean;
  readonly locatorCacheCi?: boolean;
  readonly signal?: AbortSignal;
  /** How to invoke sedum in report rerun hints, e.g. `npx sedum`. */
  readonly command?: string;
  readonly onSnapshot?: (
    snapshot: RunResult,
    artifacts: RunArtifactPaths,
  ) => void;
  readonly onCommitted?: () => void;
  readonly onDeadline?: () => void;
}

export interface RunCommandExecution {
  readonly result: RunResult;
  readonly artifacts: RunArtifactPaths;
  readonly diagnostic: CliDiagnostic | null;
  readonly reporterFailed?: boolean;
  readonly onReporterFailure?: () => Promise<RunCommandExecution>;
}

export function executeRunCommand(
  options: RunCommandOptions,
): Promise<RunCommandExecution> {
  return executeRunCommandImplementation(options);
}
