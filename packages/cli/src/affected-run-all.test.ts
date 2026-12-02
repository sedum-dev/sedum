import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { RunRecorder } from "@sedum-dev/core";
import { selectAffectedTests } from "./affected-selection.js";
import { runCli } from "./run-cli.js";

// Real Git processes need an integration-test budget.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const write = (file: string, source: string) =>
  writeFile(path.join(root, file), source);
function commit() {
  git("add", ".");
  git("commit", "-m", "fixture change");
}
async function fixture(branch = "main") {
  root = await mkdtemp(path.join(tmpdir(), "sedum-affected-"));
  git("init", "-b", branch);
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  await mkdir(path.join(root, "tests"));
  await write("sedum.config.yaml", "{}\n");
  await write("app.ts", "export const cartTotal = 10;\n");
  await write(
    "tests/cart.test.yaml",
    "id: cart\nsteps:\n  - use: login.module.yaml\n  - verify cart total\n",
  );
  await write(
    "tests/login.module.yaml",
    "parameters: []\nsteps: [click sign in]\n",
  );
  await write(
    "tests/profile.test.yaml",
    "id: profile\nsteps: [verify profile name]\n",
  );
  git("add", ".");
  git("commit", "-m", "base");
  git("checkout", "-b", "feature");
}
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

it("runs every test of a subdirectory project for its own or a root lockfile, but scores a sibling's", async () => {
  root = await mkdtemp(path.join(tmpdir(), "sedum-affected-"));
  git("init", "-b", "main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  for (const [file, source] of [
    ["apps/web/sedum.config.yaml", "{}\n"],
    ["apps/web/tests/a.test.yaml", "id: a\nsteps: [verify a]\n"],
    ["apps/web/tests/b.test.yaml", "id: b\nsteps: [verify b]\n"],
    ["apps/web/pnpm-lock.yaml", "v: 1\n"],
    ["apps/admin/pnpm-lock.yaml", "v: 1\n"],
    ["pnpm-lock.yaml", "v: 1\n"],
  ]) {
    await mkdir(path.dirname(path.join(root, file!)), { recursive: true });
    await write(file!, source!);
  }
  commit();
  git("checkout", "-b", "feature");
  // Selection from a symlinked directory still finds the project's paths.
  await symlink(path.join(root, "apps/web"), path.join(root, "weblink"));
  await write(".git/info/exclude", "weblink\n");
  const scoreRelevance = vi.fn(async () => ({
    probabilities: [0, 0],
    calls: [],
  }));
  const select = () =>
    selectAffectedTests({
      cwd: path.join(root, "weblink"),
      paths: [],
      filters: {},
      threshold: 0.5,
      createProvider: () => ({ scoreRelevance }),
    });
  await write("apps/admin/pnpm-lock.yaml", "v: 2\n");
  commit();
  expect((await select()).runAllFile).toBeUndefined();
  expect(scoreRelevance).toHaveBeenCalledOnce();
  for (const lockfile of ["pnpm-lock.yaml", "apps/web/pnpm-lock.yaml"]) {
    git("branch", "-f", "main");
    await write(lockfile, `v: ${lockfile.length}\n`);
    commit();
    const selection = await select();
    expect(selection.runAllFile).toBe(lockfile);
    expect(selection.tests.map((test) => test.reason)).toEqual([
      "run-all-file-changed",
      "run-all-file-changed",
    ]);
  }
  expect(scoreRelevance).toHaveBeenCalledOnce();
});

it("runs every test without the model on a lockfile change, a skipped plan, or a failed call", async () => {
  await fixture();
  const scoreRelevance = vi.fn(async () => ({
    probabilities: [0, 0],
    calls: [],
  }));
  const select = () =>
    selectAffectedTests({
      cwd: root,
      paths: [],
      filters: {},
      threshold: 0.5,
      createProvider: () => ({ scoreRelevance }),
    });
  const reasons = (selection: Awaited<ReturnType<typeof select>>) =>
    selection.tests.map((test) => [test.selected, test.reason]);
  await write("pnpm-lock.yaml", "lockfileVersion: 9\n");
  await write("app.ts", "export const cartTotal = 99;\n");
  commit();
  const locked = await select();
  expect(scoreRelevance).not.toHaveBeenCalled();
  expect(locked.runAllFile).toBe("pnpm-lock.yaml");
  expect(reasons(locked)).toEqual([
    [true, "run-all-file-changed"],
    [true, "run-all-file-changed"],
  ]);
  git("branch", "-f", "main");
  await write("app.ts", "export const cartTotal = 7;\n");
  commit();
  scoreRelevance.mockResolvedValueOnce({
    probabilities: [0, 0],
    calls: [],
    skipped: "the diff needs more than 256 requests to score",
  } as never);
  const capped = await select();
  expect(capped.skipped).toContain("256 requests");
  expect(reasons(capped)).toEqual([
    [true, "selection-skipped"],
    [true, "selection-skipped"],
  ]);
  scoreRelevance.mockResolvedValueOnce({
    probabilities: [0, 0.1],
    calls: [],
    unscored: [0],
    failure: "Jev returned an invalid answer",
  } as never);
  const failed = await select();
  expect(failed.failure).toBe("Jev returned an invalid answer");
  expect(failed.tests).toMatchObject([
    { file: "tests/cart.test.yaml", selected: true, reason: "scoring-failed" },
    { file: "tests/profile.test.yaml", selected: false, probability: 0.1 },
  ]);
});

it("names the fallback in the terminal and runs the failed call's tests", async () => {
  await fixture();
  await write("app.ts", "changed\n");
  commit();
  const recorder = new RunRecorder(async () => undefined, "affected-test");
  await recorder.start();
  await recorder.finish(null);
  const executeRun = vi.fn(async () => ({
    result: recorder.snapshot,
    artifacts: {
      progressPath: "progress.json",
      resultPath: "result.json",
      authoritative: true,
    },
    diagnostic: null,
  }));
  const output = await runCli(["run", "--affected"], "test", {
    cwd: root,
    executeRun,
    createRelevanceProvider: () => ({
      scoreRelevance: async () => ({
        probabilities: [0.9, 0],
        calls: [],
        unscored: [1],
        failure: "Jev timed out",
      }),
    }),
  });
  expect(output.stderr).toContain(
    "Affected selection: 2/2 tests, threshold 0.3, base refs/heads/main.\n" +
      "Some relevance calls failed, so their tests run: Jev timed out\n" +
      'RUN  0.9000 "tests/cart.test.yaml" (model)\n' +
      'RUN  1.0000 "tests/profile.test.yaml" (scoring-failed)\n',
  );
  expect(executeRun).toHaveBeenCalledWith(
    expect.objectContaining({
      paths: ["tests/cart.test.yaml", "tests/profile.test.yaml"],
      priority: new Map([
        ["tests/cart.test.yaml", 0.9],
        ["tests/profile.test.yaml", 1],
      ]),
    }),
  );
});
