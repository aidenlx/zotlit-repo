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

export function filesWithIgnored(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (!entry.isDirectory()) return [path];
      return entry.name === "node_modules" || entry.name === ".git"
        ? []
        : filesWithIgnored(root, path);
    },
  );
}

export function listFiles(root: string): string[] {
  let files: string[];
  try {
    files = git(root, ["--cached", "--others", "--exclude-standard"]);
  } catch {
    return filesWithIgnored(root);
  }
  const deleted = new Set(git(root, ["--deleted"]));
  return deleted.size === 0
    ? files
    : files.filter((file) => !deleted.has(file));
}

export function dotGlobMatcher(
  globs: readonly string[],
): (path: string) => boolean {
  if (globs.length === 0) return () => false;
  return picomatch(
    globs.map((glob) =>
      (glob.includes("/") ? glob : `**/${glob}`).replaceAll("[!", "[^"),
    ),
    { dot: true, nonegate: true, noextglob: true },
  );
}
