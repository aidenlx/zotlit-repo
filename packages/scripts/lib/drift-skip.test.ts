import { afterEach, describe, expect, it } from "vitest";

import type { GitRepos } from "./__fixtures__/git-repos.ts";
import { git, makeGitRepos } from "./__fixtures__/git-repos.ts";
import { driftSkip } from "./drift-skip.ts";

const STABLE = "stable: the copies come from the promotion of next";

describe("driftSkip", () => {
  let repos: GitRepos | undefined;

  afterEach(async () => {
    await repos?.dispose();
    repos = undefined;
  });

  async function promoted(): Promise<{ repos: GitRepos; lead: string }> {
    repos = await makeGitRepos();
    const lead = await repos.clone("lead");
    await git(lead, "branch", "stable");
    await git(lead, "switch", "-q", "-c", "next");
    await repos.commit(lead, "a.txt", { text: "before the promotion\n" });
    const promotion = await git(
      lead,
      "commit-tree",
      "next^{tree}",
      "-p",
      "next",
      "-p",
      "stable",
      "-m",
      "Promotes-next",
    );
    await git(lead, "switch", "-q", "stable");
    await git(lead, "merge", "-q", "--no-ff", "-m", "promotion", promotion);
    await git(lead, "push", "-q", "origin", "next", "stable");
    return { repos, lead };
  }

  async function lines(): Promise<{ repos: GitRepos; lead: string }> {
    const { repos, lead } = await promoted();
    await repos.commit(lead, "fix.txt", { text: "fix on stable\n" });
    await git(lead, "tag", "2.4.1");
    await git(lead, "switch", "-q", "next");
    await repos.commit(lead, "b.txt", { text: "after the promotion\n" });
    await git(lead, "push", "-q", "--tags", "origin", "next", "stable");
    return { repos, lead };
  }

  async function on(
    cwd: string,
    ...args: string[]
  ): Promise<string | undefined> {
    await git(cwd, "switch", "-q", ...args);
    return driftSkip(cwd);
  }

  it("skips on stable, on a branch cut from stable or from a stable tag, and on a detached HEAD of stable", async () => {
    const { repos } = await lines();
    const probe = await repos.clone("probe");
    expect(await on(probe, "-c", "stable", "origin/stable")).toBe(STABLE);
    expect(await on(probe, "--detach", "origin/stable")).toBe(STABLE);
    expect(await on(probe, "-c", "fix/x", "origin/stable")).toBe(STABLE);
    await repos.commit(probe, "x.txt", { text: "fix\n" });
    expect(driftSkip(probe)).toBe(STABLE);
    expect(await on(probe, "-c", "fix/2.4.2", "2.4.1")).toBe(STABLE);
  });

  it("skips on stable right after a promotion, before next moves on", async () => {
    const { repos } = await promoted();
    const probe = await repos.clone("probe");
    expect(await on(probe, "-c", "stable", "origin/stable")).toBe(STABLE);
    expect(await on(probe, "--detach", "origin/stable")).toBe(STABLE);
    expect(await on(probe, "-c", "fix/x", "origin/stable")).toBe(STABLE);
    await repos.commit(probe, "x.txt", { text: "fix\n" });
    expect(driftSkip(probe)).toBe(STABLE);
    expect(await on(probe, "-c", "next", "origin/next")).toBeUndefined();
  });

  it("compares on next, and on a branch cut from next before or after the promotion while next moves on", async () => {
    const { repos, lead } = await lines();
    const probe = await repos.clone("probe");
    expect(await on(probe, "-c", "next", "origin/next")).toBeUndefined();
    expect(await on(probe, "-c", "feat/old", "origin/next~1")).toBeUndefined();
    expect(await on(probe, "-c", "feat/y", "origin/next")).toBeUndefined();
    await repos.commit(probe, "y.txt", { text: "feature\n" });
    await repos.commit(lead, "c.txt", { text: "next moves on\n" });
    await git(lead, "push", "-q", "origin", "next");
    await git(probe, "fetch", "-q");
    expect(driftSkip(probe)).toBeUndefined();
  });

  it("keeps both lines after a forward-port of stable into next", async () => {
    const { repos, lead } = await lines();
    await git(lead, "cherry-pick", "-x", "stable");
    await git(lead, "push", "-q", "origin", "next");
    const probe = await repos.clone("probe");
    expect(await on(probe, "-c", "stable", "origin/stable")).toBe(STABLE);
    expect(await on(probe, "-c", "next", "origin/next")).toBeUndefined();
  });

  it("compares when origin/stable is missing", async () => {
    const { repos } = await lines();
    const probe = await repos.clone("probe");
    await git(probe, "switch", "-q", "-c", "stable", "origin/stable");
    await git(probe, "update-ref", "-d", "refs/remotes/origin/stable");
    expect(driftSkip(probe)).toBeUndefined();
  });
});
