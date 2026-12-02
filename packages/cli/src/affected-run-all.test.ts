import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { selectAffectedTests } from "./affected-selection.js";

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
