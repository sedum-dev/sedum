import path from "node:path";
import { minimatch } from "minimatch";

export function validAffectedGlob(pattern: string): boolean {
  if (!pattern.trim()) return false;
  if (/^[/!]|^[A-Za-z]:|\\/u.test(pattern)) return false;
  if (pattern.split("/").includes("..")) return false;
  return balancedGlobDelimiters(pattern);
}

function balancedGlobDelimiters(pattern: string): boolean {
  const stack: string[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!;
    if (character === "[") {
      const closing = pattern.indexOf("]", index + 1);
      if (closing < 0) return false;
      index = closing;
      continue;
    }
    if ("{(".includes(character)) stack.push(character);
    const opening = { ")": "(", "}": "{" }[character];
    if (opening && stack.pop() !== opening) return false;
  }
  return stack.length === 0;
}

export function affectedPathIgnored(
  file: string,
  patterns: readonly string[],
): boolean {
  return patterns.some((pattern) =>
    minimatch(file, pattern.endsWith("/") ? `${pattern}**` : pattern, {
      dot: true,
      nonegate: true,
      nocomment: true,
    }),
  );
}

/** Lockfiles of common package managers, by name at any depth. */
const LOCKFILES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Podfile.lock",
  "Package.resolved",
  "gradle.lockfile",
  "libs.versions.toml",
  "Gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "go.sum",
  "Cargo.lock",
  "composer.lock",
  "pubspec.lock",
  "mix.lock",
  "packages.lock.json",
  "flake.lock",
]);

/**
 * The first changed file that can change what any test does, so every test
 * runs without asking the model: the loaded Sedum config, or a lockfile in
 * the project's directory, inside it, or above it, as a workspace root's is.
 * A sibling project's lockfile goes to the model. Paths are repository-relative
 * POSIX, as Git names them.
 */
export function runAllChange(
  changed: readonly string[],
  project: string,
  config: string | null,
): string | undefined {
  return changed.find((file) => {
    if (file === config) return true;
    if (!LOCKFILES.has(path.posix.basename(file))) return false;
    const directory = path.posix.dirname(file);
    return (
      directory === "." ||
      project === "" ||
      directory === project ||
      project.startsWith(`${directory}/`) ||
      directory.startsWith(`${project}/`)
    );
  });
}
