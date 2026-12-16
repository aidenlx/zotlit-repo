import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TOKENIZER_BUILD, worktreeFiles } from "#container-launch.ts";

export interface FileEntry {
  mode: string;
  blob: string;
  path: string;
}

function git(
  cwd: string,
  args: string[],
  options: string | { input?: string; env?: NodeJS.ProcessEnv } = {},
): string {
  const { input, env } =
    typeof options === "string" ? { input: options } : options;
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    input,
    env,
    maxBuffer: 256 * 1024 * 1024,
  });
}

function records(output: string): string[] {
  return output.split("\0").filter((record) => record !== "");
}

export function parseLsFiles(output: string): FileEntry[] {
  return records(output).map((record) => {
    const [meta, path] = record.split("\t") as [string, string];
    const [mode, blob] = meta.split(" ") as [string, string];
    return { mode, blob, path };
  });
}

export function parseLsTree(output: string): FileEntry[] {
  return records(output).map((record) => {
    const [meta, path] = record.split("\t") as [string, string];
    const [mode, , blob] = meta.split(" ") as [string, string, string];
    return { mode, blob, path };
  });
}

function lfsPaths(cwd: string, paths: string[], source?: string): Set<string> {
  const fields = records(
    git(
      cwd,
      [
        "check-attr",
        "-z",
        "--stdin",
        ...(source ? [`--source=${source}`] : []),
        "filter",
      ],
      paths.map((path) => `${path}\0`).join(""),
    ),
  );
  const lfs = new Set<string>();
  for (let index = 0; index + 2 < fields.length; index += 3)
    if (fields[index + 2] === "lfs") lfs.add(fields[index]!);
  return lfs;
}

export function digestEntries(
  entries: readonly FileEntry[],
  skip: ReadonlySet<string>,
): string {
  const hash = createHash("sha256");
  for (const { mode, blob, path } of entries
    .filter(
      ({ path }) => !skip.has(path) && !path.startsWith(`${TOKENIZER_BUILD}/`),
    )
    .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)))
    hash.update(`${mode} ${blob} ${path}\n`);
  return hash.digest("hex");
}

export function copyDigest(cwd: string): string {
  const entries = parseLsFiles(git(cwd, ["ls-files", "-s", "-z"]));
  return digestEntries(
    entries,
    lfsPaths(
      cwd,
      entries.map(({ path }) => path),
    ),
  );
}

export function worktreeCopyDigest(cwd: string): string {
  const index = join(mkdtempSync(join(tmpdir(), "walk-index-")), "index");
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    git(cwd, ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], {
      input: worktreeFiles(cwd),
      env,
    });
    const entries = parseLsFiles(git(cwd, ["ls-files", "-s", "-z"], { env }));
    return digestEntries(
      entries,
      lfsPaths(
        cwd,
        entries.map(({ path }) => path),
      ),
    );
  } finally {
    rmSync(join(index, ".."), { recursive: true, force: true });
  }
}

export function buildFiles(cwd: string): Record<string, string> {
  const folder = join(cwd, TOKENIZER_BUILD);
  return Object.fromEntries(
    readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }): [string, string] => [
        name,
        createHash("sha256")
          .update(readFileSync(join(folder, name)))
          .digest("hex"),
      ])
      .toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );
}

export function commitDigest(cwd: string, commit: string): string {
  const entries = parseLsTree(git(cwd, ["ls-tree", "-r", "-z", commit]));
  return digestEntries(
    entries,
    lfsPaths(
      cwd,
      entries.map(({ path }) => path),
      commit,
    ),
  );
}
