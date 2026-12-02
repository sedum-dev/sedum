import { expect, it } from "vitest";
import {
  affectedPathIgnored,
  runAllChange,
  validAffectedGlob,
} from "./affected-paths.js";

it.each([
  "",
  " ",
  "/absolute",
  "C:/absolute",
  "../parent",
  "docs/../parent",
  "windows\\path",
  "!negation",
  "[broken",
  "{broken",
  "broken}",
  "@(broken",
  "broken)",
])("rejects unsafe or malformed affected glob %j", (glob) => {
  expect(validAffectedGlob(glob)).toBe(false);
});
it.each([
  "docs/",
  ".github/",
  "**/.env*",
  "**/*.lock",
  "[[]pattern].ts",
  "{docs,config}/**",
  "@(docs|config)/**",
])("accepts repository POSIX glob %j", (glob) => {
  expect(validAffectedGlob(glob)).toBe(true);
});
it("matches root-relative paths, nested locks, directory descendants and dotfiles deliberately", () => {
  expect(affectedPathIgnored("nested/pnpm.lock", ["*.lock"])).toBe(false);
  expect(affectedPathIgnored("nested/pnpm.lock", ["**/*.lock"])).toBe(true);
  expect(affectedPathIgnored("pnpm.lock", ["**/*.lock"])).toBe(true);
  expect(affectedPathIgnored("docs/sub/spec.md", ["docs/"])).toBe(true);
  expect(affectedPathIgnored("nested/docs/spec.md", ["docs/"])).toBe(false);
  expect(affectedPathIgnored(".github/history.json", [".github/"])).toBe(true);
  expect(affectedPathIgnored("nested/.env.local", ["**/.env*"])).toBe(true);
  expect(affectedPathIgnored("[pattern].ts", ["[[]pattern].ts"])).toBe(true);
  expect(affectedPathIgnored("app.ts", [])).toBe(false);
});

it.each([
  // [changed, project, config, expected]
  [["pnpm-lock.yaml"], "apps/web", null, "pnpm-lock.yaml"],
  [
    ["apps/web/package-lock.json"],
    "apps/web",
    null,
    "apps/web/package-lock.json",
  ],
  [
    ["apps/web/ios/Podfile.lock"],
    "apps/web",
    null,
    "apps/web/ios/Podfile.lock",
  ],
  [["apps/yarn.lock"], "apps/web", null, "apps/yarn.lock"],
  [["apps/admin/pnpm-lock.yaml"], "apps/web", null, undefined],
  [["apps/webby/pnpm-lock.yaml"], "apps/web", null, undefined],
  [["apps/admin/pnpm-lock.yaml"], "", null, "apps/admin/pnpm-lock.yaml"],
  [
    ["src/app.ts", "e2e/sedum.config.yaml"],
    "e2e",
    "e2e/sedum.config.yaml",
    "e2e/sedum.config.yaml",
  ],
  [
    ["other/sedum.config.yaml", "src/lockfile.ts"],
    "e2e",
    "e2e/sedum.config.yaml",
    undefined,
  ],
] as const)(
  "runs every test for %j in project %j with config %j",
  (changed, project, config, expected) => {
    expect(runAllChange(changed, project, config)).toBe(expected);
  },
);
