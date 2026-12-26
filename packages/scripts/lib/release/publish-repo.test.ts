import type { GitRepos } from "#git-repos";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pushShell } from "./obsidian.ts";
import type { PublishRepoOptions } from "./publish-repo.ts";
import { prepareShellCommit, pushShellCommit } from "./publish-repo.ts";

import { git, makeGitRepos } from "#git-repos";

const SLOW = 30_000;
const WORKFLOW = ".github/workflows/plugin-release.yml";
const run = promisify(execFile);

let repos: GitRepos;
let publish: PublishRepoOptions;
let maintainer: string;

beforeEach(async () => {
  repos = await makeGitRepos();
  const remote = join(repos.root, "publish.git");
  await run("git", ["init", "-q", "--bare", "-b", "main", remote]);
  maintainer = join(repos.root, "maintainer");
  await run("git", ["clone", "-q", remote, maintainer]);
  await git(maintainer, "switch", "-q", "-c", "main");
  await repos.commit(maintainer, "monorepo.txt", {
    text: "old history\n",
    message: "old monorepo",
  });
  await git(maintainer, "push", "-q", "origin", "main");
  publish = { gitDir: join(repos.root, "work.git"), remote };
});
afterEach(() => repos.dispose());

async function shellTree(version: string): Promise<string> {
  const dir = join(repos.root, `shell-${version}-${Math.random()}`);
  await mkdir(join(dir, "src"), { recursive: true });
  await mkdir(join(dir, ".github/workflows"), { recursive: true });
  await writeFile(join(dir, WORKFLOW), "on: push\n");
  await writeFile(join(dir, "manifest.json"), `{"version":"${version}"}\n`);
  await writeFile(join(dir, "src/main.ts"), "export {};\n");
  await writeFile(join(dir, ".gitignore"), "node_modules/\nmain.js\n");
  await writeFile(join(dir, "main.js"), "built\n");
  return dir;
}

async function release(
  version: string,
  line: "beta" | "stable",
  push = pushShellCommit,
) {
  const shell = await prepareShellCommit({
    ...publish,
    shellDir: await shellTree(version),
    version,
    line,
    message: `release: ${version}\n`,
  });
  await pushShell({
    shell,
    pushShell: (commit, refs) => push(publish, commit, refs),
    waitForRelease: async () => {},
    step: () => {},
    say: () => {},
  });
  return shell;
}

async function useEmptyPublishRepo() {
  const empty = join(repos.root, "empty.git");
  await run("git", ["init", "-q", "--bare", "-b", "main", empty]);
  const owner = join(repos.root, "owner");
  await run("git", ["clone", "-q", empty, owner]);
  await git(owner, "commit", "-q", "--allow-empty", "-m", "Initial commit");
  await git(owner, "push", "-q", "origin", "HEAD:refs/heads/main");
  publish = { gitDir: join(repos.root, "empty-work.git"), remote: empty };
}

const remoteRev = (rev: string) => git(publish.remote, "rev-parse", rev);

describe("the shell commit", () => {
  it(
    "puts the first beta on a beta branch on top of main, with its tag, and leaves a main with files and no shell workflow as it was",
    async () => {
      const main = await remoteRev("main");

      const shell = await release("2.3.0-beta.0", "beta");

      expect(shell).toMatchObject({
        state: "ready",
        branch: "beta",
        parents: [main],
        movesMain: false,
      });
      expect(await remoteRev("beta")).toBe(shell.commit);
      expect(await remoteRev("2.3.0-beta.0^{commit}")).toBe(shell.commit);
      expect(await remoteRev("main")).toBe(main);
      expect(
        (
          await git(publish.remote, "ls-tree", "-r", "--name-only", "beta")
        ).split("\n"),
      ).toEqual([WORKFLOW, ".gitignore", "manifest.json", "src/main.ts"]);
    },
    SLOW,
  );

  it(
    "also moves the main of a new publish repository, which has no files, to the first beta, so the tag starts the shell workflow",
    async () => {
      await useEmptyPublishRepo();
      const main = await remoteRev("main");

      const shell = await prepareShellCommit({
        ...publish,
        shellDir: await shellTree("1.0.0-beta.0"),
        version: "1.0.0-beta.0",
        line: "beta",
        message: "release: 1.0.0-beta.0\n",
      });

      expect(shell).toMatchObject({
        state: "ready",
        branch: "beta",
        parents: [main],
        movesMain: true,
      });
      await pushShellCommit(publish, shell, "branch");

      expect(await remoteRev("beta")).toBe(shell.commit);
      expect(await remoteRev("main")).toBe(shell.commit);
      expect(await git(publish.remote, "tag", "--list")).toBe("");
      const next = await release("1.0.0-beta.1", "beta");
      expect(next.movesMain).toBe(false);
      expect(await remoteRev("main")).toBe(shell.commit);
    },
    SLOW,
  );

  it(
    "finds a finished release on a second run and pushes nothing",
    async () => {
      const first = await release("2.3.0-beta.0", "beta");

      const second = await prepareShellCommit({
        ...publish,
        shellDir: await shellTree("2.3.0-beta.0"),
        version: "2.3.0-beta.0",
        line: "beta",
        message: "release: 2.3.0-beta.0\n",
      });

      expect(second).toMatchObject({ state: "released", commit: first.commit });
    },
    SLOW,
  );

  it(
    "stops when the version's tag names another tree, since a published version is not made again",
    async () => {
      await release("2.3.0-beta.0", "beta");
      const changed = await shellTree("2.3.0-beta.0");
      await writeFile(
        join(changed, "src/main.ts"),
        "export const changed = 1;\n",
      );

      await expect(
        prepareShellCommit({
          ...publish,
          shellDir: changed,
          version: "2.3.0-beta.0",
          line: "beta",
          message: "release\n",
        }),
      ).rejects.toThrow(/not the shell of this run/);
    },
    SLOW,
  );

  it(
    "reuses a branch tip with the same tree when an earlier push carried the commit and not the tag",
    async () => {
      const first = await prepareShellCommit({
        ...publish,
        shellDir: await shellTree("2.3.0-beta.0"),
        version: "2.3.0-beta.0",
        line: "beta",
        message: "release\n",
      });
      await pushShellCommit(publish, first, "branch");

      const second = await release("2.3.0-beta.0", "beta");

      expect(second).toMatchObject({ state: "ready", commit: first.commit });
      expect(await remoteRev("2.3.0-beta.0^{commit}")).toBe(first.commit);
    },
    SLOW,
  );

  it(
    "stacks the next beta on the beta branch alone while main has nothing beta lacks",
    async () => {
      const first = await release("2.3.0-beta.0", "beta");

      const second = await release("2.3.0-beta.1", "beta");

      expect(second.parents).toEqual([first.commit]);
      expect(await remoteRev("beta")).toBe(second.commit);
    },
    SLOW,
  );

  it(
    "puts a stable release on main, and gives the next beta main as a second parent",
    async () => {
      const beta = await release("2.3.0-beta.0", "beta");
      const mainBefore = await remoteRev("main");

      const stable = await release("2.3.0", "stable");
      const next = await release("2.4.0-beta.0", "beta");

      expect(stable).toMatchObject({ branch: "main", parents: [mainBefore] });
      expect(await remoteRev("main")).toBe(stable.commit);
      expect(next.parents).toEqual([beta.commit, stable.commit]);
      await git(
        publish.remote,
        "merge-base",
        "--is-ancestor",
        stable.commit,
        "beta",
      );
    },
    SLOW,
  );

  it(
    "holds a stable main until its tag is released, and finds the stopped push again",
    async () => {
      const before = await remoteRev("main");
      const prepare = async () =>
        prepareShellCommit({
          ...publish,
          shellDir: await shellTree("2.3.1"),
          version: "2.3.1",
          line: "stable",
          message: "release: 2.3.1\n",
        });
      const shell = await prepare();
      expect(shell).toMatchObject({ state: "ready", branchWaits: true });
      await pushShellCommit(publish, shell, "tag");
      expect(await remoteRev("main")).toBe(before);

      const again = await prepare();
      expect(again).toMatchObject({
        state: "tagged",
        commit: shell.commit,
        branchWaits: true,
      });
      await pushShellCommit(publish, again, "branch");
      expect(await remoteRev("main")).toBe(shell.commit);
      expect(await prepare()).toMatchObject({ state: "released" });
    },
    SLOW,
  );

  it(
    "moves neither the branch nor the tag when the branch push is refused",
    async () => {
      const shell = await prepareShellCommit({
        ...publish,
        shellDir: await shellTree("2.3.0"),
        version: "2.3.0",
        line: "stable",
        message: "release\n",
      });
      await repos.commit(maintainer, "later.txt", { text: "later\n" });
      await git(maintainer, "push", "-q", "origin", "main");

      await expect(pushShellCommit(publish, shell)).rejects.toThrow();

      expect(await git(publish.remote, "tag", "--list")).toBe("");
    },
    SLOW,
  );
});

describe("the pushes that the publish repository receives", () => {
  async function recordPushes() {
    const log = join(repos.root, "pushes.log");
    const hooks = join(repos.root, "record-hooks");
    await mkdir(hooks);
    await writeFile(
      join(hooks, "post-receive"),
      `#!/bin/sh\necho $(cut -d' ' -f3 | sort) >> '${log}'\n`,
      { mode: 0o755 },
    );
    await git(publish.remote, "config", "core.hooksPath", hooks);
    return async () => (await readFile(log, "utf8")).trim().split("\n");
  }

  const FIRST_RELEASES = [
    {
      line: "beta",
      version: "1.0.0-beta.0",
      branches: "refs/heads/beta refs/heads/main",
    },
    { line: "stable", version: "1.0.0", branches: "refs/heads/main" },
  ] as const;

  it.each(FIRST_RELEASES)(
    "are the branches and then the tag for a first $line release into an empty main, and one push for the next beta",
    async ({ line, version, branches }) => {
      await useEmptyPublishRepo();
      const pushes = await recordPushes();

      await release(version, line);
      await release("1.1.0-beta.0", "beta");

      expect(await pushes()).toEqual([
        branches,
        `refs/tags/${version}`,
        "refs/heads/beta refs/tags/1.1.0-beta.0",
      ]);
    },
    SLOW,
  );

  it.each(FIRST_RELEASES)(
    "end with the tag on the same commit when a first $line release stops before the tag and runs again",
    async ({ line, version, branches }) => {
      await useEmptyPublishRepo();
      const pushes = await recordPushes();
      await expect(
        release(version, line, async (options, shell, refs) => {
          if (refs !== "branch") throw new Error("The connection stopped.");
          await pushShellCommit(options, shell, refs);
        }),
      ).rejects.toThrow("The connection stopped.");
      const main = await remoteRev("main");

      await release(version, line);

      expect(await pushes()).toEqual([branches, `refs/tags/${version}`]);
      expect(await remoteRev(version)).toBe(main);
      expect(await release(version, line)).toMatchObject({
        state: "released",
      });
    },
    SLOW,
  );
});
