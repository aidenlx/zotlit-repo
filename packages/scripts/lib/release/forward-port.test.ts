import type { GitRepos } from "#git-repos";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  forwardPortCheck,
  isVersionOnly,
  onlyVersionLines,
  portedShas,
} from "./forward-port.ts";

import { git, makeGitRepos } from "#git-repos";

describe("isVersionOnly", () => {
  it("takes a commit that changes only version files", () => {
    expect(
      isVersionOnly([
        "apps/obsidian/package.json",
        "apps/reader/versions.json",
        "manifest.json",
        "versions.json",
      ]),
    ).toBe(true);
  });

  it.each([
    [
      "a fix beside a version",
      ["apps/obsidian/package.json", "apps/obsidian/src/main.ts"],
    ],
    ["a package manifest outside apps", ["packages/db/package.json"]],
    ["no paths", []],
  ])("refuses %s", (_, paths) => {
    expect(isVersionOnly(paths)).toBe(false);
  });
});

describe("portedShas", () => {
  it("reads Forward-ported-from and cherry-pick lines anywhere in a message", () => {
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    expect(
      portedShas(
        `fix: one (#1)\n\n* fix: one\n\nForward-ported-from: ${a}\n\nfix: two\n\n(cherry picked from commit ${b})\n`,
      ),
    ).toEqual(new Set([a, b]));
  });
});

describe("forwardPortCheck", () => {
  let repos: GitRepos;
  let work: string;

  beforeEach(async () => {
    repos = await makeGitRepos();
    work = await repos.clone("work");
    await git(work, "switch", "-q", "-c", "next", "origin/main");
    await git(work, "branch", "stable");
    await git(work, "commit", "-q", "--allow-empty", "-m", "feat: next work");
  });

  afterEach(async () => {
    await repos.dispose();
  });

  const onStable = async (file: string, text: string, message: string) => {
    await git(work, "switch", "-q", "stable");
    const sha = await repos.commit(work, file, { text, message });
    await git(work, "switch", "-q", "next");
    return sha;
  };

  it("lists a stable fix that next lacks, and passes the ported, the same patch and the version commits", async () => {
    const ported = await onStable("a.txt", "a\n", "fix: ported by trailer");
    const picked = await onStable("b.txt", "b\n", "fix: same patch");
    const version = await onStable(
      "manifest.json",
      "{}\n",
      "chore: release obsidian@2.3.1",
    );
    const missing = await onStable("c.txt", "c\n", "fix: not ported");
    await repos.commit(work, "a.txt", {
      text: "a, resolved on next\n",
      message: `fix: ported by trailer (#2)\n\nForward-ported-from: ${ported}`,
    });
    await git(work, "cherry-pick", picked);

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(commits.map(({ sha, status }) => [sha, status])).toEqual([
      [ported, "on-next"],
      [picked, "on-next"],
      [version, "version"],
      [missing, "missing"],
    ]);
  });

  it("starts after the last promotion merged into stable", async () => {
    const before = await onStable("a.txt", "a\n", "fix: before the promotion");
    await repos.commit(work, "a.txt", {
      text: "a\n",
      message: `fix: before (#2)\n\nForward-ported-from: ${before}`,
    });
    const next = await git(work, "rev-parse", "next");
    const promotion = await git(
      work,
      "commit-tree",
      `${next}^{tree}`,
      "-p",
      next,
      "-p",
      "stable",
      "-m",
      "chore: promote",
      "-m",
      `Promotes-next: ${next}`,
    );
    await git(work, "switch", "-q", "stable");
    await git(
      work,
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "Merge promotion",
      promotion,
    );
    await git(work, "switch", "-q", "next");
    const after = await onStable("d.txt", "d\n", "fix: after the promotion");

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(commits).toEqual([
      { sha: after, subject: "fix: after the promotion", status: "missing" },
    ]);
    expect(await git(work, "merge-base", "next", "stable")).toBe(next);
  });

  it("starts after --since on a stable that has no promotion yet", async () => {
    const start = await onStable(
      "site.txt",
      "site\n",
      "docs: serve the old content",
    );
    const after = await onStable("e.txt", "e\n", "fix: after the start");

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
      since: start,
    });

    expect(commits.map(({ sha }) => sha)).toEqual([after]);
  });

  it("takes a stable commit picked from next, and refuses one that names a commit next lacks", async () => {
    const fromNext = await repos.commit(work, "x.txt", {
      text: "x on next\n",
      message: "fix: made on next",
    });
    const picked = await onStable(
      "x.txt",
      "x, resolved on stable\n",
      `fix: made on next\n\n(cherry picked from commit ${fromNext})`,
    );
    const stray = await onStable(
      "y.txt",
      "y\n",
      `fix: picked from elsewhere\n\n(cherry picked from commit ${"c".repeat(40)})`,
    );

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(commits.map(({ sha, status }) => [sha, status])).toEqual([
      [picked, "on-next"],
      [stray, "missing"],
    ]);
  });

  it("skips a package.json change of the version only", async () => {
    const manifest = (version: string, dependency: string) =>
      `{\n  "name": "app",\n  "version": "${version}",\n  "dependencies": { "a": "${dependency}" }\n}\n`;
    await mkdir(join(work, "apps/app"), { recursive: true });
    await onStable(
      "apps/app/package.json",
      manifest("1.0.0", "1"),
      "feat: add the app",
    );
    const version = await onStable(
      "apps/app/package.json",
      manifest("1.0.1", "1"),
      "chore: release app@1.0.1",
    );
    const dependency = await onStable(
      "apps/app/package.json",
      manifest("1.0.1", "2"),
      "fix: update a",
    );

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(commits.slice(1).map(({ sha, status }) => [sha, status])).toEqual([
      [version, "version"],
      [dependency, "missing"],
    ]);
  });
});

describe("onlyVersionLines", () => {
  it("takes a patch that changes only the version field", () => {
    expect(
      onlyVersionLines(
        '--- a/apps/a/package.json\n+++ b/apps/a/package.json\n@@ -3 +3 @@\n-  "version": "1.0.0",\n+  "version": "1.0.1",\n',
      ),
    ).toBe(true);
    expect(
      onlyVersionLines('@@ -4 +4 @@\n-    "a": "1"\n+    "a": "2"\n'),
    ).toBe(false);
  });
});
