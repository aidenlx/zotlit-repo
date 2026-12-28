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
  officialTags,
  readVersionOf,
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
  const ownTags = git("tag", "--list", "--merged", "HEAD").trim().split("\n");
  const release = latestReleaseTag(ownTags);
  // The newest official releases are tagged on `stable` and are not in HEAD of `next`.
  const officialRelease = latestReleaseTag(
    officialTags(git("tag", "--list").trim().split("\n")),
  );
  const pathsIn = (tag: string) => {
    const files = new Set(
      git("ls-tree", "-r", "--name-only", "-z", tag).split("\0"),
    );
    const renames = git(
      "diff",
      "--name-status",
      "-M",
      "-l0",
      "--diff-filter=R",
      "-z",
      tag,
      "HEAD",
    ).split("\0");
    // The records are separated by NUL: the status, the old path and the new path.
    const oldPath = new Map<string, string>();
    for (let i = 0; i + 2 < renames.length; i += 3)
      oldPath.set(renames[i + 2]!, renames[i + 1]!);
    return (file: string, movedFrom?: string): string | undefined =>
      [file, movedFrom].find((path) => path !== undefined && files.has(path)) ??
      oldPath.get(file);
  };
  const officialPath = pathsIn(officialRelease);
  const releasedPath = pathsIn(release);
  const errors: string[] = [];
  for (const entry of formatVersions) {
    const released = officialPath(entry.file, entry.movedFrom);
    const head = readVersionOf(entry, git("show", `HEAD:${entry.file}`));
    const releasedVersion =
      released === undefined
        ? null
        : readVersionOf(entry, git("show", `${officialRelease}:${released}`));
    const error = compareFormatVersion(entry, head, releasedVersion);
    if (error) errors.push(error);
  }
  const withoutBaseline: string[] = [];
  for (const entry of releasedEntries) {
    const released = releasedPath(entry.file);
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
    throw new Error(
      `Released baseline: ${officialRelease} for the format versions, ${release} for the rest\n${errors.join("\n")}`,
    );
  console.log(
    `check-format-versions: ${formatVersions.length} format versions checked against ${officialRelease}, and ${releasedEntries.length} released-entry files against ${release}.`,
  );
  if (withoutBaseline.length > 0)
    console.log(
      `No released baseline yet in ${release}: ${withoutBaseline.join(", ")}`,
    );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
