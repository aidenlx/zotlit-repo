import type { GitRepos } from "#git-repos";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  forwardPortCheck,
  carryReleaseVersions,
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
      '{\n  "version": "2.3.1"\n}\n',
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

  it("stops at a minAppVersion change in an app package.json and a description change in manifest.json", async () => {
    await mkdir(join(work, "apps/obsidian"), { recursive: true });
    await onStable(
      "apps/obsidian/package.json",
      '{\n  "version": "2.2.4",\n  "obsidian": {\n    "minAppVersion": "1.14.5"\n  }\n}\n',
      "feat: add the app",
    );
    await onStable(
      "manifest.json",
      '{\n  "version": "2.2.4",\n  "description": "Zotero in Obsidian"\n}\n',
      "feat: add the manifest",
    );
    const minimum = await onStable(
      "apps/obsidian/package.json",
      '{\n  "version": "2.2.4",\n  "obsidian": {\n    "minAppVersion": "1.15.1"\n  }\n}\n',
      "fix: raise the Obsidian minimum",
    );
    const description = await onStable(
      "manifest.json",
      '{\n  "version": "2.2.4",\n  "description": "Zotero for Obsidian"\n}\n',
      "fix: describe the plugin",
    );

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(commits.slice(2).map(({ sha, status }) => [sha, status])).toEqual([
      [minimum, "missing"],
      [description, "missing"],
    ]);
  });

  it("takes a change that next already holds with other lines around it", async () => {
    const lines = (middle: string, around: string) =>
      ["a", around, "c", "d", middle, "f", "g", around, "i", ""].join("\n");
    await onStable("f.txt", lines("e", "b"), "feat: add f");
    await git(work, "switch", "-q", "next");
    await git(work, "merge", "-q", "--no-edit", "stable");
    const nextFix = await repos.commit(work, "f.txt", {
      text: lines("E", "B"),
      message: "fix: e and b on next",
    });
    const stableFix = await onStable(
      "f.txt",
      lines("E", "b"),
      "fix: e on stable",
    );

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(nextFix).not.toBe(stableFix);
    expect(commits.map(({ sha, status }) => [sha, status])).toEqual([
      [stableFix, "on-next"],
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
  it("takes only the version field in an app package.json", () => {
    expect(
      onlyVersionLines(
        "apps/obsidian/package.json",
        '--- a/apps/obsidian/package.json\n+++ b/apps/obsidian/package.json\n@@ -3 +3 @@\n-  "version": "1.0.0",\n+  "version": "1.0.1",\n',
      ),
    ).toBe(true);
    expect(
      onlyVersionLines(
        "apps/obsidian/package.json",
        '@@ -4 +4 @@\n-    "a": "1"\n+    "a": "2"\n',
      ),
    ).toBe(false);
    expect(
      onlyVersionLines(
        "apps/obsidian/package.json",
        '@@ -9 +9 @@\n-    "minAppVersion": "1.14.5",\n+    "minAppVersion": "1.15.1",\n',
      ),
    ).toBe(false);
  });

  it("takes the version, minAppVersion and release entries of a generated file", () => {
    expect(
      onlyVersionLines(
        "manifest.json",
        '@@ -3,2 +3,2 @@\n-  "version": "2.2.4",\n-  "minAppVersion": "1.14.5",\n+  "version": "2.2.5",\n+  "minAppVersion": "1.15.1",\n',
      ),
    ).toBe(true);
    expect(
      onlyVersionLines(
        "versions.json",
        '@@ -40 +40,2 @@\n-  "2.2.4": "1.14.5"\n+  "2.2.4": "1.14.5",\n+  "2.2.5": "1.15.1"\n',
      ),
    ).toBe(true);
    expect(
      onlyVersionLines(
        "manifest.json",
        '@@ -6 +6 @@\n-  "description": "Zotero in Obsidian",\n+  "description": "Zotero for Obsidian",\n',
      ),
    ).toBe(false);
  });
});

describe("carryReleaseVersions", () => {
  it("keeps the released versions that only stable lists, in version order", () => {
    const { text, carried } = carryReleaseVersions(
      '{\n  "2.2.4": "1.14.5",\n  "2.3.0": "1.15.1"\n}\n',
      '{\n  "2.2.4": "1.14.5",\n  "2.2.5": "1.14.5"\n}\n',
    );
    expect(carried).toEqual(["2.2.5"]);
    expect(text).toBe(
      '{\n  "2.2.4": "1.14.5",\n  "2.2.5": "1.14.5",\n  "2.3.0": "1.15.1"\n}\n',
    );
  });

  it("leaves the file of next as it is when stable lists nothing more", () => {
    const next = '{\n  "2.3.0": "1.15.1"\n}\n';
    expect(carryReleaseVersions(next, '{\n  "2.3.0": "1.15.1"\n}\n')).toEqual({
      text: next,
      carried: [],
    });
  });
});
