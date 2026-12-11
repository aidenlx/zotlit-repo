import type { GitRepos } from "#git-repos";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import { git, makeGitRepos } from "#git-repos";

const run = promisify(execFile);
const SCRIPT = join(import.meta.dirname, "../../scripts/promote.ts");

async function promote(
  cwd: string,
  site: string,
  ...args: string[]
): Promise<{ code: number; out: string }> {
  try {
    const { stdout, stderr } = await run(
      "node",
      [
        SCRIPT,
        "--cwd",
        cwd,
        "--repo",
        "example/none",
        "--site-cwd",
        site,
        "--site-repo",
        "example/site",
        ...args,
      ],
      { cwd },
    );
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, out: failed.stdout + failed.stderr };
  }
}

describe("pnpm promote", () => {
  let repos: GitRepos;
  let siteRepos: GitRepos;
  let work: string;
  let site: string;

  beforeEach(async () => {
    repos = await makeGitRepos();
    work = await repos.clone("work");
    await git(work, "switch", "-q", "-c", "next", "origin/main");
    await git(work, "branch", "stable");
    await repos.commit(work, "n.txt", {
      text: "n\n",
      message: "feat: next work",
    });
    await git(work, "push", "-q", "origin", "next", "stable");
    siteRepos = await makeGitRepos();
    site = await siteRepos.clone("site");
    await git(site, "switch", "-q", "-c", "next", "origin/main");
    await git(site, "push", "-q", "origin", "next", "next:stable");
  });

  afterEach(async () => {
    await repos.dispose();
    await siteRepos.dispose();
  });

  it("stops with exit 1, names --since, and pushes nothing when a stable commit is missing", async () => {
    await git(work, "switch", "-q", "stable");
    await repos.commit(work, "s.txt", {
      text: "s\n",
      message: "fix: only on stable",
    });
    await git(work, "push", "-q", "origin", "stable");

    const { code, out } = await promote(work, site);

    expect(code).toBe(1);
    expect(out).toContain("MISSING");
    expect(out).toContain("fix: only on stable");
    expect(out).toContain("--since");
    expect(await git(work, "ls-remote", "origin", "refs/heads/promote/*")).toBe(
      "",
    );
  });

  it("builds a commit with the tree of next and the parents next and stable", async () => {
    const { code, out } = await promote(work, site, "--dry-run");

    const next = await git(work, "rev-parse", "origin/next");
    const stable = await git(work, "rev-parse", "origin/stable");
    const promotion =
      regex("Promotion commit ([0-9a-f]{40})").exec(out)?.[1] ?? "";
    expect(code).toBe(0);
    expect(await git(work, "rev-parse", `${promotion}^{tree}`)).toBe(
      await git(work, "rev-parse", `${next}^{tree}`),
    );
    expect(await git(work, "log", "-1", "--format=%P", promotion)).toBe(
      `${next} ${stable}`,
    );
    expect(await git(work, "log", "-1", "--format=%B", promotion)).toContain(
      `Promotes-next: ${next}`,
    );
    expect(await git(work, "ls-remote", "origin", "refs/heads/promote/*")).toBe(
      "",
    );
  });

  it("says that stable already holds next, after it checks stable", async () => {
    await git(work, "switch", "-q", "stable");
    await git(work, "merge", "-q", "--ff-only", "next");
    await git(work, "push", "-q", "origin", "stable");

    const { code, out } = await promote(work, site);

    expect(code).toBe(0);
    expect(out).toContain("already holds next");
  });

  it("lists a commit only on stable also when stable holds next", async () => {
    await git(work, "switch", "-q", "stable");
    await git(work, "merge", "-q", "--ff-only", "next");
    await repos.commit(work, "s.txt", {
      text: "s\n",
      message: "fix: only on stable",
    });
    await git(work, "push", "-q", "origin", "stable");

    const { code, out } = await promote(work, site);

    expect(code).toBe(1);
    expect(out).toContain("fix: only on stable");
    expect(out).not.toContain("example/none: stable already holds");
  });

  it("stops at a released version entry that only stable lists, and keeps the tree of next", async () => {
    await repos.commit(work, "versions.json", {
      text: '{\n  "2.2.4": "1.14.5"\n}\n',
      message: "chore: add versions",
    });
    await git(work, "push", "-q", "origin", "next");
    await git(work, "switch", "-q", "stable");
    await git(work, "merge", "-q", "--ff-only", "next");
    await repos.commit(work, "versions.json", {
      text: '{\n  "2.2.4": "1.14.5",\n  "2.2.5": "1.14.5"\n}\n',
      message: "chore: release obsidian@2.2.5",
    });
    await git(work, "push", "-q", "origin", "stable");
    await git(work, "switch", "-q", "next");

    const stopped = await promote(work, site, "--dry-run");

    expect(stopped.code).toBe(1);
    expect(stopped.out).toContain(
      'versions.json: "2.2.5": "1.14.5" (next: none)',
    );
    expect(stopped.out).toContain("bring it to next in a pull request");

    await repos.commit(work, "versions.json", {
      text: '{\n  "2.2.4": "1.14.5",\n  "2.2.5": "1.14.5"\n}\n',
      message: "chore: list obsidian@2.2.5",
    });
    await repos.commit(work, "n2.txt", {
      text: "n2\n",
      message: "feat: more next work",
    });
    await git(work, "push", "-q", "origin", "next");

    const { code, out } = await promote(work, site, "--dry-run");

    const promotion =
      regex("Promotion commit ([0-9a-f]{40})").exec(out)?.[1] ?? "";
    expect(code).toBe(0);
    expect(await git(work, "rev-parse", `${promotion}^{tree}`)).toBe(
      await git(work, "rev-parse", "origin/next^{tree}"),
    );
  }, 30_000);

  it("opens a promotion in the site too, from the same run", async () => {
    await siteRepos.commit(site, "page.mdx", {
      text: "page\n",
      message: "docs: a new page",
    });
    await git(site, "push", "-q", "origin", "next");

    const { code, out } = await promote(work, site, "--dry-run");

    const siteNext = await git(site, "rev-parse", "origin/next");
    const promotion =
      regex("Promotion commit ([0-9a-f]{40}) of example/site").exec(out)?.[1] ??
      "";
    expect(code).toBe(0);
    expect(out).toContain('opens the pull request "chore: promote next@');
    expect(out).toContain("to stable in example/none");
    expect(out).toContain("to stable in example/site");
    expect(await git(site, "log", "-1", "--format=%P", promotion)).toBe(
      `${siteNext} ${await git(site, "rev-parse", "origin/stable")}`,
    );
  });

  it("pushes to neither repository when the site stable has a commit that next lacks", async () => {
    await git(site, "switch", "-q", "-c", "stable-work", "origin/stable");
    await siteRepos.commit(site, "fix.mdx", {
      text: "fix\n",
      message: "fix(docs): only on site stable",
    });
    await git(site, "push", "-q", "origin", "HEAD:stable");

    const { code, out } = await promote(work, site);

    expect(code).toBe(1);
    expect(out).toContain("fix(docs): only on site stable");
    expect(out).toContain("of example/site are not found on next");
    expect(out).toContain("Nothing was pushed.");
    expect(await git(work, "ls-remote", "origin", "refs/heads/promote/*")).toBe(
      "",
    );
  });
});
