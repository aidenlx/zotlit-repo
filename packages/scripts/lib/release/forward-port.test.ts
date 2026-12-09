import type { GitRepos } from "#git-repos";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  forwardPortCheck,
  isVersionFile,
  onlyVersionLines,
  portedShas,
  versionGaps,
} from "./forward-port.ts";

import { git, makeGitRepos } from "#git-repos";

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
    await onStable(
      "manifest.json",
      '{\n  "version": "2.3.0"\n}\n',
      "feat: add the manifest",
    );
    await git(work, "merge", "-q", "--no-edit", "stable");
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
    await repos.commit(work, "b.txt", {
      text: "b, changed again on next\n",
      message: "fix: b again",
    });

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

  it("takes an empty commit as on next, not as a version commit", async () => {
    await git(work, "switch", "-q", "stable");
    await git(work, "commit", "-q", "--allow-empty", "-m", "chore: empty");
    const empty = await git(work, "rev-parse", "HEAD");
    await git(work, "switch", "-q", "next");

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(commits.map(({ sha, status }) => [sha, status])).toEqual([
      [empty, "on-next"],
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

  it("takes a change that next holds in a commit that also bumps a version", async () => {
    const lines = (around: string, middle: string) =>
      ["a", around, "c", "d", middle, "f", ""].join("\n");
    await onStable("f.txt", lines("b", "e"), "feat: add f");
    await onStable(
      "manifest.json",
      '{\n  "version": "2.2.4"\n}\n',
      "feat: add the manifest",
    );
    await git(work, "merge", "-q", "--no-edit", "stable");
    await repos.commit(work, "f.txt", {
      text: lines("B", "e"),
      message: "feat: b on next",
    });
    await repos.commit(work, "f.txt", {
      text: lines("B", "E"),
      message: "fix: e on next",
    });
    await git(work, "switch", "-q", "stable");
    await writeFile(join(work, "f.txt"), lines("b", "E"));
    await writeFile(
      join(work, "manifest.json"),
      '{\n  "version": "2.2.5"\n}\n',
    );
    await git(work, "add", "f.txt", "manifest.json");
    await git(work, "commit", "-q", "-m", "fix: e, and release 2.2.5");
    const fixed = await git(work, "rev-parse", "HEAD");
    await git(work, "switch", "-q", "next");

    const commits = await forwardPortCheck({
      cwd: work,
      next: "next",
      stable: "stable",
    });

    expect(commits.map(({ sha, status }) => [sha, status])).toEqual([
      [fixed, "on-next"],
    ]);
  });

  it("takes a commit picked from next only with the same change", async () => {
    const lines = (around: string, middle: string) =>
      ["a", around, "c", "d", middle, "f", ""].join("\n");
    await onStable("f.txt", lines("b", "e"), "feat: add f");
    await git(work, "merge", "-q", "--no-edit", "stable");
    await repos.commit(work, "f.txt", {
      text: lines("B", "e"),
      message: "feat: b on next",
    });
    const fromNext = await repos.commit(work, "f.txt", {
      text: lines("B", "E"),
      message: "fix: e on next",
    });
    const unrelated = await repos.commit(work, "u.txt", {
      text: "u\n",
      message: "feat: u on next",
    });
    await repos.commit(work, "f.txt", {
      text: lines("B", "E2"),
      message: "fix: e again on next",
    });
    const picked = await onStable(
      "f.txt",
      lines("b", "E"),
      `fix: e on next\n\n(cherry picked from commit ${fromNext})`,
    );
    await git(work, "switch", "-q", "stable");
    await writeFile(join(work, "f.txt"), lines("b", "E!"));
    await writeFile(join(work, "g.txt"), "g\n");
    await git(work, "add", "f.txt", "g.txt");
    await git(
      work,
      "commit",
      "-q",
      "-m",
      `fix: e on next, and g\n\n(cherry picked from commit ${fromNext})`,
    );
    const amended = await git(work, "rev-parse", "HEAD");
    await git(work, "switch", "-q", "next");
    const named = await onStable(
      "h.txt",
      "h\n",
      `fix: h\n\n(cherry picked from commit ${unrelated})`,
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
      [amended, "missing"],
      [named, "missing"],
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

describe("isVersionFile", () => {
  it("takes app package.json files and manifest.json, and no versions.json file", () => {
    expect(isVersionFile("apps/obsidian/package.json")).toBe(true);
    expect(isVersionFile("manifest.json")).toBe(true);
    expect(isVersionFile("versions.json")).toBe(false);
    expect(isVersionFile("apps/obsidian/versions.json")).toBe(false);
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

  it("refuses a dependency whose name starts with a digit in an app package.json", () => {
    expect(
      onlyVersionLines(
        "apps/obsidian/package.json",
        '@@ -12 +12 @@\n-    "7zip-bin": "^5.1.0",\n+    "7zip-bin": "^5.2.0",\n',
      ),
    ).toBe(false);
  });

  it("takes the version and minAppVersion of manifest.json, and no line of versions.json", () => {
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
    ).toBe(false);
    expect(
      onlyVersionLines(
        "manifest.json",
        '@@ -7 +7 @@\n-  "2.2.4": "1.14.5"\n+  "2.2.5": "1.15.1"\n',
      ),
    ).toBe(false);
    expect(
      onlyVersionLines(
        "manifest.json",
        '@@ -6 +6 @@\n-  "description": "Zotero in Obsidian",\n+  "description": "Zotero for Obsidian",\n',
      ),
    ).toBe(false);
  });
});

describe("versionGaps", () => {
  it("names each entry of stable that next lacks or lists with another value", () => {
    expect(
      versionGaps(
        '{\n  "2.2.4": "1.14.5",\n  "2.3.0": "1.15.1"\n}\n',
        '{\n  "2.2.4": "1.14.6",\n  "2.2.5": "1.14.5",\n  "2.3.0": "1.15.1"\n}\n',
      ),
    ).toEqual([
      '"2.2.4": "1.14.6" (next: "1.14.5")',
      '"2.2.5": "1.14.5" (next: none)',
    ]);
  });

  it("passes an entry that only next has", () => {
    expect(versionGaps('{\n  "2.3.0": "1.15.1"\n}\n', "{}\n")).toEqual([]);
  });
});
