#!/usr/bin/env node
import type { HttpSurface } from "#format-versions";
import { execFileSync } from "node:child_process";

import {
  compareFormatVersion,
  compareHttpSurface,
  compareReleasedEntries,
  formatVersions,
  HTTP_SURFACE_FILE,
  latestReleaseTag,
  readFormatVersion,
  releasedEntries,
} from "#format-versions";
import { getWorkspaceRoot } from "#package-roots";
import { PRODUCTS } from "#release/lines";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });

try {
  const tags = git("tag", "--list").trim().split("\n");
  const release = latestReleaseTag(tags);
  const releasedFiles = new Set(
    git("ls-tree", "-r", "--name-only", "-z", release).split("\0"),
  );
  const renames = git(
    "diff",
    "--name-status",
    "-M",
    "-l0",
    "--diff-filter=R",
    "-z",
    release,
    "HEAD",
  ).split("\0");
  // A moved file is read under its path in the release. The records are separated
  // by NUL: the status, the old path and the new path.
  const releasedPath = new Map<string, string>();
  for (let i = 0; i + 2 < renames.length; i += 3)
    releasedPath.set(renames[i + 2]!, renames[i + 1]!);
  const errors: string[] = [];
  for (const entry of formatVersions) {
    const released =
      [entry.file, entry.movedFrom].find(
        (file) => file !== undefined && releasedFiles.has(file),
      ) ?? releasedPath.get(entry.file);
    const head = readFormatVersion(
      git("show", `HEAD:${entry.file}`),
      entry.constant,
    );
    const releasedVersion =
      released === undefined
        ? null
        : readFormatVersion(
            git("show", `${release}:${released}`),
            entry.constant,
          );
    const error = compareFormatVersion(entry, head, releasedVersion);
    if (error) errors.push(error);
  }
  const withoutBaseline: string[] = [];
  for (const entry of releasedEntries) {
    const released = releasedFiles.has(entry.file)
      ? entry.file
      : releasedPath.get(entry.file);
    if (released === undefined) withoutBaseline.push(entry.file);
    const head = git("ls-tree", "--name-only", "HEAD", "--", entry.file).trim()
      ? git("show", `HEAD:${entry.file}`)
      : null;
    const error = compareReleasedEntries(
      entry,
      head,
      released === undefined ? null : git("show", `${release}:${released}`),
    );
    if (error) errors.push(error);
  }
  const httpSurface = (commit: string) =>
    JSON.parse(git("show", `${commit}:${HTTP_SURFACE_FILE}`)) as HttpSurface;
  // The first commit of the file holds the surface of 2.3.0-beta.0 and
  // zt-2.3.0-beta.0, which are older than the file.
  const firstHttpSurface = () =>
    git(
      "log",
      "--diff-filter=A",
      "--format=%H",
      "HEAD",
      "--",
      HTTP_SURFACE_FILE,
    )
      .trim()
      .split("\n")
      .at(-1)!;
  // A field that a beta on next added is new there, and not gone on stable.
  const ownTags = git("tag", "--list", "--merged", "HEAD").trim().split("\n");
  const httpReleases = [PRODUCTS.obsidian, PRODUCTS.zotero].map(
    ({ tagPrefix }) => {
      const tag = latestReleaseTag(ownTags, tagPrefix);
      const holdsFile = git(
        "ls-tree",
        "--name-only",
        tag,
        "--",
        HTTP_SURFACE_FILE,
      ).trim();
      return {
        tag,
        surface: httpSurface(holdsFile ? tag : firstHttpSurface()),
      };
    },
  );
  const httpError = compareHttpSurface(httpReleases, httpSurface("HEAD"));
  if (httpError) errors.push(httpError);
  if (errors.length > 0)
    throw new Error(`Released baseline: ${release}\n${errors.join("\n")}`);
  console.log(
    `check-format-versions: ${formatVersions.length} formats and ${releasedEntries.length} released-entry files checked against ${release}.`,
  );
  if (withoutBaseline.length > 0)
    console.log(
      `No released baseline yet in ${release}: ${withoutBaseline.join(", ")}`,
    );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
