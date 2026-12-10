import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, posix, sep } from "node:path";
import { parse } from "yaml";

import { readConfig } from "./plugin-package-lists.ts";

// The vendored pdf.js build ships its types beside its JavaScript.
const CONDITIONS_ALLOWED = new Set(["@zotlit/pdfjs"]);
// The task "libraries" gets the Tokenizer Build and declares no outputs.
const FETCHED = "packages/search-tokenizer/libraries/*";

interface Entry {
  readonly workspace: string;
  readonly where: string;
  readonly target: string;
}

function ignoredByGit(root: string, paths: readonly string[]): Set<string> {
  const { stdout } = spawnSync("git", ["check-ignore", "--stdin"], {
    cwd: root,
    encoding: "utf8",
    input: paths.join("\n"),
  });
  return new Set(stdout.split("\n"));
}

function generatedOutputs(root: string, workspace: string): string[] {
  const path = join(root, workspace, "turbo.json");
  if (!existsSync(path)) return [];
  const { tasks = {} } = readConfig(path) as {
    tasks?: Record<string, { outputs?: readonly string[] }>;
  };
  return Object.entries(tasks)
    .filter(([name]) => /^generate(?::|$)/.test(name))
    .flatMap(([, { outputs = [] }]) =>
      outputs.map((output) => posix.join(workspace, output)),
    );
}

/** Each export of a workspace that tsc, Vite and Node can resolve to different files, or to the output of a build. */
export function packageExportFailures(root: string): string[] {
  const { packages } = parse(
    readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
  ) as { packages: readonly string[] };
  const failures: string[] = [];
  const entries: Entry[] = [];
  for (const manifest of packages
    .flatMap((pattern) => globSync(`${pattern}/package.json`, { cwd: root }))
    .map((path) => path.split(sep).join("/"))
    .toSorted()) {
    const { name, exports = {} } = JSON.parse(
      readFileSync(join(root, manifest), "utf8"),
    ) as { name: string; exports?: string | Record<string, unknown> };
    const workspace = dirname(manifest);
    const subpaths =
      typeof exports === "object" &&
      Object.keys(exports).every((key) => key.startsWith("."))
        ? exports
        : { ".": exports };
    for (const [key, target] of Object.entries(subpaths)) {
      const where = `${manifest} exports["${key}"]`;
      if (typeof target === "string")
        entries.push({ workspace, where, target });
      else if (!CONDITIONS_ALLOWED.has(name) && !isTypesOnly(target))
        failures.push(
          `${where} has export conditions, so tsc, Vite and Node can resolve different files: give it one string path to the TypeScript source`,
        );
    }
  }
  const pathOf = ({ workspace, target }: Entry) =>
    posix.join(workspace, target);
  const ignored = ignoredByGit(root, entries.map(pathOf));
  for (const entry of entries) {
    const path = pathOf(entry);
    if (
      ignored.has(path) &&
      path !== FETCHED &&
      !generatedOutputs(root, entry.workspace).some((output) =>
        matchesGlob(path, output),
      )
    )
      failures.push(
        `${entry.where} names ${entry.target}, which is not in git and which no generate task of the package writes, so a consumer reads the last build: name the TypeScript source`,
      );
  }
  return failures;
}

function isTypesOnly(target: unknown): boolean {
  return (
    typeof target === "object" &&
    target !== null &&
    Object.keys(target).join() === "types" &&
    typeof Reflect.get(target, "types") === "string"
  );
}
