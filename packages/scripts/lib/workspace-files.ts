import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";

const git = (root: string, args: readonly string[]) =>
  execFileSync("git", ["ls-files", "-z", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter(Boolean);

/**
 * The files under a folder of the root, as "/" paths from the root, with the
 * files that git ignores and without node_modules and .git.
 */
export function diskFiles(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (!entry.isDirectory()) return [path];
      return entry.name === "node_modules" || entry.name === ".git"
        ? []
        : diskFiles(root, path);
    },
  );
}

/**
 * The files under the root, as "/" paths from the root: those that git lists
 * and does not ignore, or, outside a git work tree, each file outside
 * node_modules and .git.
 */
export function listFiles(root: string): string[] {
  let files: string[];
  try {
    files = git(root, ["--cached", "--others", "--exclude-standard"]);
  } catch {
    return diskFiles(root);
  }
  const deleted = new Set(git(root, ["--deleted"]));
  return deleted.size === 0
    ? files
    : files.filter((file) => !deleted.has(file));
}

/**
 * Whether a "/" path from the root matches one of the globs of a check config.
 * As in oxlint, `*` and `**` match a path part that starts with a dot.
 */
export function globMatcher(
  globs: readonly string[],
): (path: string) => boolean {
  if (globs.length === 0) return () => false;
  return picomatch([...globs], { dot: true, nonegate: true });
}
