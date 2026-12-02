import { withCommand } from "./invocation.js";
import { Command, CommanderError } from "commander";
import type { BrowserInstallResult, RunResult } from "@sedum-dev/core";
import {
  createTerminalReporter,
  ReporterLifecycle,
  type ReporterContext,
  type TerminalReporterName,
} from "@sedum-dev/reporters";
import { renderDiagnostic } from "./diagnostics.js";
import type { ParallelRequest } from "./run-pool.js";
import { clearLocatorCache } from "./locator-cache-store.js";
import { listExitCode, runExitCode, validateExitCode } from "./exit-policy.js";
import { executeListCommand } from "./list-command.js";
import { renderConfigErrors } from "./project-context.js";
import {
  renderRunSummary,
  type RunArtifactPaths,
  type OutputCapabilities,
} from "./output.js";
import type { RunCommandExecution, RunCommandOptions } from "./run-command.js";
import type { RelevanceProviderFactory } from "./affected-selection.js";
import type { DoctorProbes } from "./doctor-command.js";
import type { AuthOptions, AuthRuntime } from "./auth-command.js";
import { AuthError } from "./auth-api.js";
import {
  exploreMode,
  seedValue,
  startUrl,
  watchOrigin,
  collectText,
  type ExploreFlags,
} from "./explore-command.js";
import {
  createSelectedClassifier,
  executeValidateCommand,
  type ClassificationProviderFactory,
} from "./validate-command.js";
import {
  renderListInvalid,
  renderListJson,
  renderListTable,
  renderProblems,
  renderValidation,
} from "./validate-output.js";
import {
  collectAffectedGlob,
  collectGlob,
  collectLabels,
  collectOrigin,
  collectReporter,
  collectValue,
  collectAllowRule,
  exploreDetect,
  exploreSafe,
  detectMode,
  commandHelp,
  nonnegativeInteger,
  nonnegativeSlow,
  parallelValue,
  positiveCount,
  positiveMinutes,
  relevanceThreshold,
} from "./cli-arguments.js";

export interface CliOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface CliRuntime {
  readonly auth?: AuthRuntime;
  readonly capabilities?: OutputCapabilities;
  readonly stdout?: (value: string) => void;
  readonly stderr?: (value: string) => void;
  readonly signal?: AbortSignal;
  readonly onRunCommitted?: () => void;
  readonly onRunDeadline?: () => void;
  /** A stray rejection from test code after the run was reported. */
  readonly onStrayRejection?: (message: string) => void;
  readonly executeRun?: (
    options: RunCommandOptions,
  ) => Promise<RunCommandExecution>;
  readonly installChromium?: (
    withDependencies: boolean,
  ) => BrowserInstallResult;
  /** Project root for `validate` and `list`; defaults to the process cwd. */
  readonly cwd?: string;
  /** Used only by `validate --online`. */
  readonly createClassificationProvider?: ClassificationProviderFactory;
  readonly createRelevanceProvider?: RelevanceProviderFactory;
  readonly doctorProbes?: DoctorProbes;
  /** How the user invokes sedum, for hints; the entry point detects it. */
  readonly command?: "sedum" | "npx sedum";
  readonly confirmInit?: (question: string) => Promise<boolean>;
}

const plainOutput: OutputCapabilities = {
  stdoutIsTTY: false,
  stderrIsTTY: false,
  color: false,
};

/** Parse and execute explicit argv without reading or exiting the process. */
export async function runCli(
  args: readonly string[],
  version: string,
  runtime: CliRuntime = {},
): Promise<CliOutput> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  // Hints name the command the user can actually type again.
  const command = runtime.command ?? "sedum";
  const rawOut = runtime.stdout ?? ((value: string) => stdout.push(value));
  const rawErr = runtime.stderr ?? ((value: string) => stderr.push(value));
  const writeOut = (value: string) => rawOut(withCommand(value, command));
  const writeErr = (value: string) => rawErr(withCommand(value, command));
  const capabilities = runtime.capabilities ?? plainOutput;
  // Loaded lazily so `validate` and `list` never load the provider or browser code.
  const executeRun =
    runtime.executeRun ??
    (async (options: RunCommandOptions) =>
      (await import("./run-command.js")).executeRunCommand(options));
  const cwd = runtime.cwd ?? process.cwd();
  let exitCode = 3;

  const program = createProgram(version, writeOut, writeErr);
  await registerAccountCommands(program, runtime, {
    rawOut,
    writeOut,
    writeErr,
    setExitCode: (value) => (exitCode = value),
  });

  program
    .command("init")
    .description("scaffold a runnable Sedum project in the current directory")
    .addHelpText(
      "after",
      "\nCreates a config, a SauceDemo example, .env.example, and ignore rules.\nExisting files are never replaced.\n",
    )
    .action(async () => {
      const { executeInitCommand } = await import("./init-command.js");
      const interactive =
        capabilities.stdoutIsTTY &&
        (process.stdin.isTTY === true || runtime.confirmInit !== undefined);
      const confirm =
        runtime.confirmInit ??
        (interactive
          ? async (question: string) => {
              const { createInterface } =
                await import("node:readline/promises");
              const prompt = createInterface({
                input: process.stdin,
                output: process.stdout,
              });
              try {
                const answer = await prompt.question(`${question} [y/N] `);
                return /^(?:y|yes)$/iu.test(answer.trim());
              } finally {
                prompt.close();
              }
            }
          : undefined);
      const result = await executeInitCommand({
        cwd,
        interactive,
        color: capabilities.color,
        ...(capabilities.columns ? { columns: capabilities.columns } : {}),
        ...(confirm ? { confirm } : {}),
        onOutput: writeOut,
      });
      writeErr(result.stderr);
      exitCode = result.exitCode;
    });

  addRunReportOptions(
    addRunExecutionOptions(addRunSelectionOptions(program.command("run"))),
  )
    .description("run configured tests, files, or directories")
    .action(
      async (
        paths: string[],
        options: {
          affected: boolean;
          affectedIgnore: string[];
          base?: string;
          threshold?: number;
          selectionOnly: boolean;
          include: string[];
          exclude: string[];
          labels: string[];
          nonBlockingLabels: string[];
          name: string[];
          id: string[];
          env?: string;
          browser?: string;
          vision?: boolean;
          screenshots?: boolean;
          urlOverride?: string;
          outputDir?: string;
          reporterDir?: string;
          reporter: string[];
          headed: boolean;
          slow?: number;
          retries: number;
          timeoutMinutes?: number;
          parallel?: ParallelRequest;
          shardIndex?: number;
          shardCount?: number;
          providerConcurrency?: number;
          replay: boolean;
          evidence: boolean;
          cloud: boolean;
          sensitiveOrigin: string[];
          detect?: "off" | "browser" | "semantic";
          detectAllow: string[];
          strict: boolean;
          costs: boolean;
          locatorCache: boolean;
          locatorCacheCi: boolean;
        },
      ) => {
        if (
          (options.shardIndex === undefined) !==
            (options.shardCount === undefined) ||
          (options.shardIndex !== undefined &&
            options.shardIndex > options.shardCount!)
        ) {
          writeErr(
            renderDiagnostic({
              code: "invalid_shard",
              message:
                "--shard-index and --shard-count must be given together, with the index from 1 to the count.",
              fix: "Use --shard-index 1 --shard-count 4 through --shard-index 4 --shard-count 4.",
            }),
          );
          exitCode = 3;
          return;
        }
        if (options.affected && (options.shardCount ?? 1) > 1) {
          writeErr(
            renderDiagnostic({
              code: "affected_sharding_unsupported",
              message:
                "--affected cannot be combined with multiple shards: independent relevance selections can leave tests unexecuted.",
              fix: "Remove the shard options, or run without --affected. --parallel is supported.",
            }),
          );
          exitCode = 3;
          return;
        }
        if (
          !options.affected &&
          (options.base !== undefined ||
            options.affectedIgnore.length > 0 ||
            options.threshold !== undefined ||
            options.selectionOnly)
        ) {
          writeErr(
            "--base, --threshold, --affected-ignore, and --selection-only require --affected.\n",
          );
          exitCode = 3;
          return;
        }
        /** Affected scores, so the likeliest tests to fail start first. */
        let priority: Map<string, number> | undefined;
        if (options.affected) {
          const {
            selectAffectedTests,
            selectionFallback,
            AffectedSelectionError,
          } = await import("./affected-selection.js");
          const { ProviderError } = await import("@sedum-dev/core");
          writeErr(
            "Experimental selection sends the committed Git diff and complete test/module sources to the configured provider. Tracked local edits are refused. Full CI is still recommended.\n",
          );
          try {
            const selection = await selectAffectedTests({
              cwd,
              paths,
              filters: {
                include: options.include,
                exclude: options.exclude,
                labels: options.labels,
                names: options.name,
                ids: options.id,
              },
              threshold: options.threshold ?? 0.3,
              ignore: options.affectedIgnore,
              ...(options.base !== undefined ? { base: options.base } : {}),
              ...(options.env ? { environment: options.env } : {}),
              ...(runtime.signal ? { signal: runtime.signal } : {}),
              ...(runtime.createRelevanceProvider
                ? { createProvider: runtime.createRelevanceProvider }
                : {}),
            });
            paths = selection.tests
              .filter((test) => test.selected)
              .map((test) => test.file);
            priority = new Map(
              selection.tests.map((test) => [test.file, test.probability]),
            );
            if (options.selectionOnly) {
              writeOut(`${JSON.stringify(selection, null, 2)}\n`);
              exitCode = 0;
              return;
            }
            writeErr(
              `Affected selection: ${paths.length}/${selection.tests.length} tests, threshold ${selection.threshold}, base ${selection.base}.\n`,
            );
            const fallback = selectionFallback(selection);
            if (fallback) writeErr(`${fallback}\n`);
            for (const test of selection.tests)
              writeErr(
                `${test.selected ? "RUN " : "SKIP"} ${test.probability.toFixed(4)} ${JSON.stringify(test.file)} (${test.reason})\n`,
              );
            if (!paths.length) {
              writeErr("No relevant tests selected; no tests were executed.\n");
              exitCode = 0;
              return;
            }
          } catch (error) {
            writeErr(
              `${error instanceof AffectedSelectionError || error instanceof ProviderError ? error.message : "Affected selection could not complete."}\nNo tests were run. Fix the selection error or run without --affected.\n`,
            );
            exitCode = 3;
            return;
          }
        }
        const lifecycle = new ReporterLifecycle();
        const terminalNames = options.reporter.length
          ? options.reporter
              .filter(
                (name) =>
                  name !== "json" && name !== "markdown" && name !== "junit",
              )
              .map((name) => (name === "terminal" ? "list" : name))
          : ["list"];
        const reporters = [...new Set(terminalNames)].map((name) =>
          createTerminalReporter(name as TerminalReporterName),
        );
        const context = (artifacts: RunArtifactPaths): ReporterContext => ({
          stdoutIsTTY: capabilities.stdoutIsTTY,
          color: capabilities.color,
          showCosts: options.costs,
          ...(paths.length === 1 ? { rerunFile: paths[0] } : {}),
          ...artifacts,
          includeSharedSummary: true,
        });
        const emit = (snapshot: RunResult, artifacts: RunArtifactPaths) => {
          const events = lifecycle.feed(snapshot);
          const lanes = snapshot.execution?.parallel.lanes ?? 1;
          const parallel =
            lanes > 1
              ? {
                  parallel: {
                    lanes,
                    total: snapshot.selectedTestCount ?? snapshot.tests.length,
                    retries: options.retries,
                  },
                }
              : {};
          for (const event of events)
            for (const [index, reporter] of reporters.entries()) {
              if (event.type === "runStarted" && index > 0) continue;
              const output = reporter.onEvent(event, {
                ...context(artifacts),
                ...parallel,
              });
              if (output) writeOut(output);
            }
        };
        const upload = options.cloud
          ? await (
              await import("./cloud-upload.js")
            ).prepareCloudUpload(process.cwd())
          : undefined;
        const execution = await executeRun({
          command,
          ...(runtime.onStrayRejection
            ? { onStrayRejection: runtime.onStrayRejection }
            : {}),
          paths,
          ...(priority ? { priority } : {}),
          filters: {
            include: options.include,
            exclude: options.exclude,
            labels: options.labels,
            names: options.name,
            ids: options.id,
          },
          nonBlockingLabels: options.nonBlockingLabels,
          ...(options.env ? { environment: options.env } : {}),
          ...(options.browser ? { browser: options.browser } : {}),
          ...(options.vision !== undefined ? { vision: options.vision } : {}),
          ...(options.screenshots !== undefined
            ? { screenshots: options.screenshots }
            : {}),
          ...(options.urlOverride ? { urlOverride: options.urlOverride } : {}),
          ...(options.outputDir ? { outputDir: options.outputDir } : {}),
          ...(options.reporterDir ? { reporterDir: options.reporterDir } : {}),
          reporters: options.reporter,
          strict: options.strict,
          ...(options.detect ? { detect: options.detect } : {}),
          detectAllow: options.detectAllow,
          headed: options.headed,
          ...(options.slow !== undefined ? { slowMoMs: options.slow } : {}),
          retries: options.retries,
          ...(options.parallel !== undefined
            ? { parallel: options.parallel }
            : {}),
          ...(options.shardIndex !== undefined &&
          options.shardCount !== undefined
            ? {
                shard: {
                  index: options.shardIndex,
                  count: options.shardCount,
                },
              }
            : {}),
          ...(options.providerConcurrency !== undefined
            ? { providerConcurrency: options.providerConcurrency }
            : {}),
          ...(options.timeoutMinutes !== undefined
            ? { timeoutMinutes: options.timeoutMinutes }
            : {}),
          replay: options.replay,
          evidence: options.evidence,
          sensitiveOrigins: options.sensitiveOrigin,
          locatorCacheDisabled: !options.locatorCache,
          locatorCacheCi: options.locatorCacheCi,
          ...(runtime.signal ? { signal: runtime.signal } : {}),
          ...(runtime.onRunCommitted
            ? { onCommitted: runtime.onRunCommitted }
            : {}),
          ...(runtime.onRunDeadline
            ? { onDeadline: runtime.onRunDeadline }
            : {}),
          onSnapshot: emit,
        });
        try {
          writeFinalRunReport(execution, {
            reporters,
            emit,
            context,
            writeOut,
            capabilities,
            showCosts: options.costs,
          });
        } catch {
          const failure = await execution.onReporterFailure?.();
          if (upload && failure) writeErr(await upload(failure));
          writeErr(
            renderDiagnostic(
              failure?.diagnostic ?? {
                code: "reporter_output_error",
                message: "The selected reporter could not write output.",
                fix: "Check terminal output access and rerun the command.",
              },
            ),
          );
          exitCode = 3;
          return;
        }
        // Without a terminal reporter, still say where the agent report is,
        // and the JUnit file beside it for a CI step reading both.
        if (
          !reporters.length &&
          execution.artifacts.authoritative &&
          execution.artifacts.markdownPath
        ) {
          writeOut(`markdown ${execution.artifacts.markdownPath}\n`);
          if (execution.artifacts.junitPath)
            writeOut(`junit ${execution.artifacts.junitPath}\n`);
        }
        if (execution.diagnostic)
          writeErr(renderDiagnostic(execution.diagnostic));
        if (upload) writeErr(await upload(execution));
        exitCode = runExitCode(execution.result, options.strict);
      },
    );

  program
    .command("explore")
    .description(
      "explore a site by a seeded random walk guided by Jev (experimental)",
    )
    .argument(
      "[url]",
      "absolute start URL; the walk stays on its origin",
      startUrl,
    )
    .option("--steps <count>", "actions to take", positiveCount(10_000), 100)
    .option(
      "--seed <seed>",
      "seed for a reproducible walk (default: random)",
      seedValue,
    )
    .option(
      "--mode <mode>",
      "guided (Jev), heuristic (no model) or random (blind walk)",
      exploreMode,
      "guided",
    )
    .option(
      "--out <dir>",
      "directory for traces and emitted tests",
      ".sedum/explore",
    )
    .option(
      "--shrink",
      "shrink each failure and write it as a plain-English test",
      false,
    )
    .option(
      "--rerun <trace>",
      "run a recorded trace.jsonl again instead of exploring",
    )
    .option(
      "--replay",
      "capture a frame per step and embed them in report.html",
      false,
    )
    .option(
      "--sensitive-origin <url>",
      "capture no frames on this origin (repeatable)",
      collectOrigin,
      [],
    )
    .option(
      "--safe [mode]",
      "skip targets Jev judges destructive and leave settings forms alone; strict also skips names like delete, send or pay. Off by default: only log-out and account-closing targets are skipped",
      exploreSafe,
    )
    .option(
      "--watch-origin <origin>",
      "also report HTTP 5xx from this origin, such as an API host (repeatable)",
      watchOrigin,
      [],
    )
    .option(
      "--ignore-console <regex>",
      "ignore console errors matching this regular expression (repeatable)",
      collectText,
      [],
    )
    .option(
      "--detect <mode>",
      "browser (console errors, exceptions, rejections, failed requests; always on) or semantic (also asks Jev whether each new page looks broken, in the same call; guided mode)",
      exploreDetect,
      "browser",
    )
    .option(
      "--detect-allow <rule>",
      "ignore a known finding: [check:]substring or [check:]re:regex (repeatable)",
      collectAllowRule,
      [],
    )
    .option(
      "--cookies <storage-state.json>",
      "sign the browser in with the cookies of a Playwright storage-state file",
    )
    .option(
      "--rejected-submits",
      "also report a 4xx answer to a form submission: the UI let you send something the server refuses",
      false,
    )
    .option("--headed", "show the browser", false)
    .addHelpText(
      "after",
      "\nGuided mode and --shrink make billable TypeSafe calls (TYPESAFE_API_KEY).\nSafety is off by default, for disposable staging: exploration clicks real buttons\nand completes forms. Use --safe on shared or production-like data.\n\nWrites trace.jsonl, result.json, report.md and report.html into --out/<run-id>/.\n\nExamples:\n  sedum explore https://staging.example.com --steps 200 --seed 7 --replay\n  sedum explore https://staging.example.com --safe --shrink\n  sedum explore --rerun .sedum/explore/<run>/trace.jsonl\n\nExit codes:\n  0 no failures observed\n  1 console errors, page exceptions or HTTP 5xx observed\n  3 command or operational error\n",
    )
    .action(async (url: string | undefined, options: ExploreFlags) => {
      const { exploreAction } = await import("./explore-command.js");
      exitCode = await exploreAction(url, options, {
        cwd,
        write: writeOut,
        writeErr,
        ...(runtime.signal ? { signal: runtime.signal } : {}),
      });
    });

  const cache = program
    .command("cache")
    .description("manage the local locator cache");
  cache.action(() => commandHelp(cache, writeErr));
  cache
    .command("clear")
    .description("remove the current worktree's locator cache and digest key")
    .action(async () => {
      const cleared = await clearLocatorCache(process.cwd());
      writeOut(
        cleared
          ? "Local locator cache cleared.\n"
          : "No Git checkout locator cache was found.\n",
      );
      exitCode = 0;
    });

  program
    .command("doctor")
    .description("check whether this environment can run Sedum")
    .option("--env <name>", "select a named environment")
    .option("--browser <kind>", "chrome or chromium")
    .option("--json", "print versioned JSON checks on stdout", false)
    .addHelpText(
      "after",
      "\nThe authenticated API check makes one small, potentially billable request.\n\nExit codes:\n  0 all checks passed\n  3 one or more prerequisites failed\n",
    )
    .action(
      async (options: { json: boolean; env?: string; browser?: string }) => {
        const { doctorOptions, executeDoctorCommand, renderDoctorText } =
          await import("./doctor-command.js");
        const result = await executeDoctorCommand(
          cwd,
          runtime.doctorProbes,
          doctorOptions(options),
        );
        writeOut(
          options.json
            ? `${JSON.stringify(result)}\n`
            : renderDoctorText(result),
        );
        exitCode = result.checks.every((check) => check.status === "pass")
          ? 0
          : 3;
      },
    );

  program
    .command("validate")
    .description(
      "check tests and modules without a browser or model key (offline by default)",
    )
    .argument(
      "[paths...]",
      "test files, module files, or directories relative to the project root (default: configured tests)",
    )
    .option(
      "--online",
      "classify sentences the offline cache cannot, using the configured provider API key, and update .sedum/classifications.json",
      false,
    )
    .addHelpText(
      "after",
      "\nOffline validation reads only your files and the committed .sedum/classifications.json.\nA sentence it cannot classify is reported as `not checked offline`, never as valid.\n\nExamples:\n  sedum validate\n  sedum validate tests/login.test.yaml\n  sedum validate --online\n\nExit codes:\n  0 every test and module is valid\n  1 invalid content or sentences not checked offline\n  3 invalid config, bad paths, no files found, or the check could not run\n",
    )
    .action(async (paths: string[], options: { online: boolean }) => {
      const execution = await executeValidateCommand({
        paths,
        online: options.online,
        cwd,
        createProvider:
          runtime.createClassificationProvider ?? createSelectedClassifier,
        ...(runtime.signal ? { signal: runtime.signal } : {}),
      });
      const problems = execution.discovery?.problems ?? [];
      writeErr(renderConfigErrors(execution.configErrors, cwd));
      writeErr(renderProblems(problems));
      if (execution.setup) writeErr(renderDiagnostic(execution.setup));
      if (execution.result && execution.discovery)
        writeOut(
          renderValidation(
            execution.result,
            execution.discovery.root,
            capabilities,
          ),
        );
      exitCode = validateExitCode(
        execution.result,
        execution.configErrors.length > 0 ||
          problems.length > 0 ||
          execution.setup !== null,
      );
    });

  program
    .command("list")
    .description("list discovered tests with their ids, tags, and paths")
    .argument(
      "[paths...]",
      "test files or directories relative to the project root (default: configured tests)",
    )
    .option("--json", "print a versioned JSON listing on stdout", false)
    .addHelpText(
      "after",
      "\nExamples:\n  sedum list\n  sedum list tests --json\n\nExit codes:\n  0 listed (including when no tests are found)\n  1 some files could not be listed; run `sedum validate` for details\n  3 invalid config or bad paths\n",
    )
    .action(async (paths: string[], options: { json: boolean }) => {
      const execution = await executeListCommand({ paths, cwd });
      const problems = execution.discovery?.problems ?? [];
      writeErr(renderConfigErrors(execution.configErrors, cwd));
      writeErr(renderProblems(problems));
      if (execution.listing) {
        if (options.json) writeOut(renderListJson(execution.listing));
        else {
          writeOut(renderListTable(execution.listing));
          writeErr(renderListInvalid(execution.listing));
        }
      }
      exitCode = listExitCode(
        execution.listing,
        execution.configErrors.length > 0 || problems.length > 0,
      );
    });

  const browsers = program
    .command("browsers")
    .description("manage browser binaries required by Sedum");
  browsers.action(() => commandHelp(browsers, writeErr));
  browsers
    .command("install")
    .description("install a browser binary")
    .argument("<browser>", "browser to install (currently: chromium)")
    .option(
      "--with-deps",
      "also install supported Linux system dependencies",
      false,
    )
    .addHelpText(
      "after",
      "\nExample:\n  sedum browsers install chromium --with-deps\n",
    )
    .action(async (browser: string, options: { withDeps: boolean }) => {
      if (browser !== "chromium") {
        writeErr(
          `Unsupported browser ${JSON.stringify(browser)}.\nFix: use \`sedum browsers install chromium\`.\n`,
        );
        exitCode = 3;
        return;
      }
      const install =
        runtime.installChromium ??
        (await import("@sedum-dev/core")).installChromium;
      const result = install(options.withDeps);
      if (result.stdout) writeOut(result.stdout);
      if (result.stderr) writeErr(result.stderr);
      if (result.exitCode === 0) exitCode = 0;
      else {
        writeErr(
          "Fix: resolve the installer error above, then rerun `sedum browsers install chromium`.\n",
        );
        exitCode = 3;
      }
    });

  try {
    await program.parseAsync(["node", "sedum", ...args]);
  } catch (error) {
    if (error instanceof CommanderError) {
      exitCode = error.exitCode === 0 ? 0 : 3;
      if (error.exitCode !== 0)
        writeErr(
          "Fix: correct the command shown above and rerun it, or use `sedum --help`.\n",
        );
    } else {
      // Anything else escaped a command: it is not a parsing problem, so do
      // not send the user to --help.
      const detail =
        error instanceof Error
          ? `${error.name}: ${error.message.split("\n")[0]!.slice(0, 200)}`
          : "unknown error";
      writeErr(
        `Sedum stopped on an unexpected internal error (${detail}).\nFix: rerun the command; if it happens again, report it with the run's result.json.\n`,
      );
      exitCode = 3;
    }
  }
  return { stdout: stdout.join(""), stderr: stderr.join(""), exitCode };
}

/** The `run` command's path argument and test selection options. */
function addRunSelectionOptions(command: Command): Command {
  return command
    .argument(
      "[paths...]",
      "test files or directories relative to the project root",
    )
    .option(
      "--affected",
      "experimental: send Git diff and test sources to the text provider; run relevant tests",
      false,
    )
    .option("--base <ref>", "base ref for --affected (default main or master)")
    .option(
      "--affected-ignore <glob>",
      "exclude matching repository-relative diff paths (repeatable)",
      collectAffectedGlob,
      [],
    )
    .option(
      "--threshold <probability>",
      "minimum relevance probability for --affected (default 0.3)",
      relevanceThreshold,
    )
    .option(
      "--selection-only",
      "with --affected, print selection JSON without running tests (calls the text provider)",
      false,
    )
    .option(
      "--include <glob>",
      "include matching project-relative paths (repeatable)",
      collectGlob,
      [],
    )
    .option(
      "--exclude <glob>",
      "exclude matching project-relative paths (repeatable)",
      collectGlob,
      [],
    )
    .option(
      "--labels <tags>",
      "require all comma-separated test tags (repeatable)",
      collectLabels,
      [],
    )
    .option(
      "--non-blocking-labels <tags>",
      "run tests with any of these comma-separated tags, but do not let their failures fail the run (repeatable)",
      collectLabels,
      [],
    )
    .option(
      "--name <text>",
      "match id or description substring (repeatable)",
      collectValue,
      [],
    )
    .option(
      "--id <id>",
      "select a test by its exact id (repeatable)",
      collectValue,
      [],
    );
}

/** The `run` command's environment, browser and scheduling options. */
function addRunExecutionOptions(command: Command): Command {
  return command
    .option("--env <name>", "select a named environment")
    .option("--browser <kind>", "chrome or chromium")
    .option("--vision", "enable vision fallback for ambiguous clicks")
    .option("--no-vision", "disable vision fallback")
    .option(
      "--screenshots",
      "send screenshots to TypeSafe to check targets and judge claims (default for the TypeSafe API)",
    )
    .option("--no-screenshots", "send page text only, never screenshots")
    .option(
      "--url-override <url>",
      "replace entry URL origin for preview deployments",
    )
    .option("--output-dir <path>", "run output directory")
    .option("--reporter-dir <path>", "reporter artifact directory")
    .option("--headed", "show the browser", false)
    .option(
      "--slow <ms>",
      "slow browser actions by milliseconds",
      nonnegativeSlow,
    )
    .option(
      "--retries <count>",
      "additional whole-test attempts",
      nonnegativeInteger,
      0,
    )
    .option(
      "--timeout-minutes <minutes>",
      "whole-run deadline",
      positiveMinutes,
    )
    .option(
      "--parallel <n|auto>",
      "run tests in parallel lanes; auto uses half the CPU cores (default 1)",
      parallelValue,
    )
    .option(
      "--shard-index <index>",
      "run only this 1-based shard of the selection (with --shard-count)",
      positiveCount(10_000),
    )
    .option(
      "--shard-count <count>",
      "split the selection into this many deterministic shards",
      positiveCount(10_000),
    )
    .option(
      "--provider-concurrency <n>",
      "cap concurrent model-provider requests (default min(4, 2 x lanes))",
      positiveCount(32),
    );
}

/** The `run` command's evidence, detection and report options, and its help text. */
function addRunReportOptions(command: Command): Command {
  return command
    .option("--replay", "capture replay frames for executed steps", false)
    .option("--no-evidence", "disable non-passing evidence frames")
    .option("--no-cloud", "disable automatic upload to Sedum Cloud")
    .option("--no-locator-cache", "disable the local locator cache")
    .option("--locator-cache-ci", "enable the local locator cache in CI", false)
    .option(
      "--sensitive-origin <url>",
      "omit sensitive page details and frames (repeatable)",
      collectOrigin,
      [],
    )
    .option(
      "--detect <mode>",
      "flag steps whose page reported console errors, uncaught exceptions, unhandled rejections, or HTTP errors: off, browser, or semantic (also asks Jev whether each new page looks broken)",
      detectMode,
    )
    .option(
      "--detect-allow <rule>",
      "ignore a known detector finding: [check:]substring or [check:]re:regex (repeatable)",
      collectAllowRule,
      [],
    )
    .option("--strict", "exit 2 when a passed run has uncertainty flags", false)
    .option(
      "--reporter <name>",
      "reporter: list, steps, terminal, json, markdown, or junit (repeatable or comma-separated; default list)",
      collectReporter,
      [],
    )
    .option(
      "--costs",
      "show model tokens and cost even when stdout is redirected",
      false,
    )
    .addHelpText(
      "after",
      "\nPrerequisites:\n  Install Chromium with `sedum browsers install chromium` and configure the selected provider's credentials. TypeSafe uses TYPESAFE_API_KEY (and TYPESAFE_BASE_URL for a compatible gateway); OpenRouter uses OPENROUTER_API_KEY; Clef uses CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AUTH_TOKEN.\n\nExamples:\n  sedum run tests/login.test.ts\n  sedum run tests/login.test.ts --id 'tests/login.test.ts#signs in'\n  sedum run tests/login.test.yaml --strict --costs\n  sedum run --non-blocking-labels quarantine\n",
    );
}

function createProgram(
  version: string,
  writeOut: (value: string) => void,
  writeErr: (value: string) => void,
): Command {
  const program = new Command()
    .name("sedum")
    .description(
      "Run plain-English browser tests with deterministic automation.",
    )
    .version(version, "-v, --version", "print the installed Sedum version")
    .helpOption("-h, --help", "show command help")
    .showSuggestionAfterError()
    .showHelpAfterError("Run `sedum --help` to see available commands.")
    .exitOverride()
    .configureOutput({
      writeOut,
      writeErr,
      outputError: (value, write) => write(value),
    })
    .addHelpText(
      "after",
      "\nExamples:\n  sedum init\n  sedum run tests/login.test.yaml\n  sedum validate\n  sedum list --json\n  sedum doctor --json\n  sedum browsers install chromium\n  sedum auth login --url <Cloud origin>\n\nExit codes:\n  0 passed\n  1 failed test (validate and list: invalid test files)\n  2 flagged pass with --strict\n  3 command or operational error\n",
    );
  program.action(() => commandHelp(program, writeErr));
  return program;
}

async function registerAccountCommands(
  program: Command,
  runtime: CliRuntime,
  output: {
    rawOut: (value: string) => void;
    writeOut: (value: string) => void;
    writeErr: (value: string) => void;
    setExitCode: (value: number) => void;
  },
): Promise<void> {
  const { writeOut, writeErr } = output;
  const auth = program
    .command("auth")
    .description(
      "manage Cloud account sessions (separate from CI upload tokens)",
    );
  auth.action(() => commandHelp(auth, writeErr));
  for (const name of ["login", "status", "logout"]) {
    auth
      .command(name)
      .description(`${name} a Cloud account session`)
      .option("--url <origin>", "self-hosted Cloud origin (or SEDUM_CLOUD_URL)")
      .option("--organization <id-or-name>", "select current organization")
      .option("--project <id-or-name>", "select current project")
      .option(
        "--no-browser",
        "print activation instructions without opening a browser",
      )
      .action(async (options: AuthOptions) => {
        const { executeAuthCommand } = await import("./auth-command.js");
        const interactive =
          (runtime.capabilities ?? plainOutput).stdoutIsTTY &&
          process.stdin.isTTY === true;
        const choose =
          runtime.auth?.choose ??
          (interactive ? promptAuthChoice(writeOut) : undefined);
        output.setExitCode(
          await executeAuthCommand(
            name,
            {
              options,
              runtime: { ...runtime.auth, ...(choose ? { choose } : {}) },
              write: writeOut,
              writeErr,
            },
            runtime.signal,
          ),
        );
      });
  }
  const { registerCloudCommands } = await import("./cloud-command.js");
  registerCloudCommands(program, runtime, output);
}

function promptAuthChoice(
  writeOut: (value: string) => void,
): NonNullable<AuthRuntime["choose"]> {
  return async (kind, choices, signal) => {
    const { createInterface } = await import("node:readline/promises");
    const prompt = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    prompt.on("close", cancel);
    prompt.on("SIGINT", cancel);
    try {
      choices.forEach((item, index) =>
        writeOut(
          `${index + 1}. ${JSON.stringify(item.name)} (${JSON.stringify(item.id)})\n`,
        ),
      );
      const answer = await prompt.question(`Select ${kind} number: `, {
        signal: AbortSignal.any([signal, controller.signal]),
      });
      return choices[Number(answer) - 1]?.id ?? "";
    } catch (error) {
      throw choiceFailure(error, [signal, controller.signal]);
    } finally {
      prompt.close();
    }
  };
}

function choiceFailure(error: unknown, signals: AbortSignal[]): unknown {
  if (signals.some((signal) => signal.aborted))
    return new AuthError("Authentication cancelled.");
  if (error instanceof Error && error.name === "AbortError")
    return new AuthError("Authentication cancelled.");
  return error;
}

interface FinalRunReportOutput {
  readonly reporters: readonly ReturnType<typeof createTerminalReporter>[];
  readonly emit: (result: RunResult, artifacts: RunArtifactPaths) => void;
  readonly context: (artifacts: RunArtifactPaths) => ReporterContext;
  readonly writeOut: (value: string) => void;
  readonly capabilities: OutputCapabilities;
  readonly showCosts: boolean;
}

/** Finish terminal rendering before Cloud delivery can observe the result. */
function writeFinalRunReport(
  execution: RunCommandExecution,
  output: FinalRunReportOutput,
): void {
  if (execution.reporterFailed || !output.reporters.length) return;
  output.emit(execution.result, execution.artifacts);
  output.writeOut(
    renderRunSummary(
      execution.result,
      output.capabilities,
      execution.artifacts,
      output.showCosts,
    ),
  );
  for (const [index, reporter] of output.reporters.entries()) {
    const text = reporter.onResult(execution.result, {
      ...output.context(execution.artifacts),
      includeSharedSummary: index === 0,
    });
    if (text) output.writeOut(text);
  }
}
