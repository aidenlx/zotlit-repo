import type { GitRepos } from "#git-repos";
import { execFile } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
  return promoteWith({}, [cwd, site, ...args]);
}

async function promoteWith(
  env: Record<string, string>,
  [cwd = "", site = "", ...args]: string[],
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
      { cwd, env: { ...process.env, ...env } },
    );
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, out: failed.stdout + failed.stderr };
  }
}

async function manifestServer(
  status: number,
  body: string,
): Promise<{ url: string; reads: () => number; close: () => Promise<void> }> {
  let reads = 0;
  const server = createServer((_, response) => {
    reads += 1;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/site-manifest.json`,
    reads: () => reads,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

const WORKFLOW = ".github/workflows/docs-deploy.yml";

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

  it("names --site-since for a site commit, and --site-since starts the site check after it", async () => {
    await git(site, "switch", "-q", "-c", "stable-work", "origin/stable");
    const replaced = await siteRepos.commit(site, "old.mdx", {
      text: "old\n",
      message: "docs: replaced on next",
    });
    await git(site, "push", "-q", "origin", "HEAD:stable");

    const stopped = await promote(work, site, "--dry-run");

    expect(stopped.code).toBe(1);
    expect(stopped.out).toContain("of example/site are not found on next");
    expect(stopped.out).toContain("--site-since <commit>");

    const { code, out } = await promote(
      work,
      site,
      "--dry-run",
      "--site-since",
      replaced,
    );

    expect(code).toBe(0);
    expect(out).not.toContain("of example/site are not found");
  });

  describe("the cutover gate", () => {
    let manifest: Awaited<ReturnType<typeof manifestServer>> | undefined;

    afterEach(async () => {
      await manifest?.close();
      manifest = undefined;
    });

    async function stableHoldsTheWorkflow(onNext: "keep" | "remove") {
      await git(work, "switch", "-q", "stable");
      await mkdir(join(work, ".github/workflows"), { recursive: true });
      await repos.commit(work, WORKFLOW, {
        text: "name: docs-deploy\n",
        message: "ci: deploy the docs",
      });
      await git(work, "push", "-q", "origin", "stable");
      await git(work, "switch", "-q", "next");
      await git(work, "merge", "-q", "--no-edit", "stable");
      if (onNext === "remove") {
        await git(work, "rm", "-q", WORKFLOW);
        await git(work, "commit", "-q", "-m", "refactor: delete apps/docs");
      }
      await git(work, "push", "-q", "origin", "next");
    }

    it("refuses with exit 1 and pushes nothing when next removes docs-deploy.yml and the manifest answers 404", async () => {
      await stableHoldsTheWorkflow("remove");
      manifest = await manifestServer(404, "Not Found");

      const { code, out } = await promote(
        work,
        site,
        "--production-manifest",
        manifest.url,
      );

      expect(code).toBe(1);
      expect(manifest.reads()).toBe(1);
      expect(out).toContain(`removes ${WORKFLOW} from stable`);
      expect(out).toContain("answers 404");
      expect(out).toContain("production cutover C6");
      expect(out).toContain("Nothing was pushed.");
      expect(
        await git(work, "ls-remote", "origin", "refs/heads/promote/*"),
      ).toBe("");
    });

    it("lets the promotion go when the manifest names site branch stable", async () => {
      await stableHoldsTheWorkflow("remove");
      manifest = await manifestServer(
        200,
        JSON.stringify({ site: { branch: "stable", commit: "a" } }),
      );

      const { code, out } = await promote(
        work,
        site,
        "--dry-run",
        "--production-manifest",
        manifest.url,
      );

      expect(code).toBe(0);
      expect(manifest.reads()).toBe(1);
      expect(out).toContain("to stable in example/none");
    });

    it("reads no manifest when next keeps docs-deploy.yml", async () => {
      await stableHoldsTheWorkflow("keep");
      manifest = await manifestServer(404, "Not Found");

      const { code, out } = await promote(
        work,
        site,
        "--dry-run",
        "--production-manifest",
        manifest.url,
      );

      expect(code).toBe(0);
      expect(manifest.reads()).toBe(0);
      expect(out).not.toContain("production cutover C6");
    });
  });

  it("names each failed step with its repository and a command to finish it", async () => {
    const bin = join(repos.root, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "gh"),
      '#!/bin/sh\nif [ "$2" = create ]; then echo "error: could not create the pull request" >&2; exit 1; fi\nexit 0\n',
    );
    await chmod(join(bin, "gh"), 0o755);
    await siteRepos.commit(site, "page.mdx", {
      text: "page\n",
      message: "docs: a new page",
    });
    await git(site, "push", "-q", "origin", "next");
    const short = (await git(site, "rev-parse", "origin/next")).slice(0, 12);
    await git(
      site,
      "push",
      "-q",
      "origin",
      `origin/stable:refs/heads/promote/${short}`,
    );
    await git(site, "push", "-q", "origin", `next:refs/heads/promote/${short}`);
    await siteRepos.commit(site, "other.mdx", {
      text: "other\n",
      message: "docs: unrelated",
    });
    await git(
      site,
      "push",
      "-q",
      "-f",
      "origin",
      `HEAD:refs/heads/promote/${short}`,
    );
    await git(site, "reset", "-q", "--hard", "origin/next");

    const { code, out } = await promoteWith(
      { PATH: `${bin}:${process.env.PATH ?? ""}` },
      [work, site],
    );

    expect(code).toBe(1);
    expect(out).toContain(
      "is pushed to example/none, but gh pr create failed: error: could not create the pull request",
    );
    expect(out).toContain(
      "Open the pull request with: gh pr create --repo example/none --base stable --head promote/",
    );
    expect(out).toContain(
      `git -C ${site} push origin --delete promote/${short}`,
    );
    expect(out).toContain(
      "the promotion of example/none and example/site is not open. Open so far: none.",
    );
  }, 30_000);
});
