import { access, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import type { CommandEnv, Credential } from "./credentials.ts";
import { processEnv } from "./credentials.ts";
import type { ReleaseLine } from "./lines.ts";
import { PUBLISH_BRANCH } from "./lines.ts";

export const RELEASE_AUTHOR = {
  name: "github-actions[bot]",
  email: "41898282+github-actions[bot]@users.noreply.github.com",
} as const;

export interface ShellCommit {
  state: "released" | "tagged" | "ready";
  commit: string;
  branch: string;
  tag: string;
  parents: string[];
  base: string;
  movesMain: boolean;
  /** Obsidian offers the version that `main` names, so `main` moves once the release of the tag is public. */
  branchWaits: boolean;
  /** GitHub starts no run for a tag that arrives in the push that first brings the release workflow, so the tag goes in a second push. */
  tagWaits: boolean;
}

export interface PublishRepoOptions {
  gitDir: string;
  remote: string;
  remoteConfig?: Readonly<Record<string, Credential>>;
}

export function gitConfigEnv(
  config: Readonly<Record<string, Credential>> = {},
): CommandEnv {
  const entries = Object.entries(config);
  return Object.fromEntries<string | Credential>([
    ["GIT_CONFIG_COUNT", String(entries.length)],
    ...entries.flatMap(
      ([key, value], index): [string, string | Credential][] => [
        [`GIT_CONFIG_KEY_${index}`, key],
        [`GIT_CONFIG_VALUE_${index}`, value],
      ],
    ),
  ]);
}

function gitIn(options: PublishRepoOptions, env: CommandEnv = {}) {
  const sh = $({
    quiet: true,
    env: processEnv({ GIT_TERMINAL_PROMPT: "0", ...env }),
  });
  const remoteSh = sh({
    env: processEnv({
      GIT_TERMINAL_PROMPT: "0",
      ...env,
      ...gitConfigEnv(options.remoteConfig),
    }),
  });
  return {
    local: async (...args: string[]) =>
      (await sh`git --git-dir ${options.gitDir} ${args}`).stdout.trim(),
    remote: async (...args: string[]) =>
      (await remoteSh`git --git-dir ${options.gitDir} ${args}`).stdout.trim(),
    test: async (...args: string[]) =>
      (await sh({ nothrow: true })`git --git-dir ${options.gitDir} ${args}`)
        .exitCode === 0,
  };
}

async function remoteRefs(
  options: PublishRepoOptions,
): Promise<Map<string, string>> {
  const git = gitIn(options);
  const listed = await git.remote(
    "ls-remote",
    "--heads",
    "--tags",
    options.remote,
  );
  const refs = new Map<string, string>();
  for (const line of listed.split("\n").filter(Boolean)) {
    const [sha = "", ref = ""] = line.split("\t");
    if (!ref.endsWith("^{}")) refs.set(ref, sha);
  }
  return refs;
}

export async function prepareShellCommit(
  options: PublishRepoOptions & {
    shellDir: string;
    version: string;
    line: ReleaseLine;
    message: string;
  },
): Promise<ShellCommit> {
  const { gitDir, remote, shellDir, version, line, message } = options;
  const git = gitIn(options);
  try {
    await access(gitDir);
  } catch {
    await $({ quiet: true })`git init -q --bare ${gitDir}`;
  }
  const refs = await remoteRefs(options);
  const branch = PUBLISH_BRANCH[line];
  const tag = version;
  const fetch = (from: string, to: string) =>
    git.remote(
      "fetch",
      "-q",
      "--no-tags",
      "--filter=blob:none",
      remote,
      `+${from}:${to}`,
    );
  if (!refs.has("refs/heads/main")) {
    throw new Error(`${remote} has no main branch to put the shell on.`);
  }
  await fetch("refs/heads/main", "refs/remotes/publish/main");
  const hasBeta = refs.has("refs/heads/beta");
  if (hasBeta) await fetch("refs/heads/beta", "refs/remotes/publish/beta");

  const tree = await writeTree(options, shellDir);
  const treeOf = (rev: string) => git.local("rev-parse", `${rev}^{tree}`);

  if (refs.has(`refs/tags/${tag}`)) {
    await fetch(`refs/tags/${tag}`, `refs/tags/${tag}`);
    const tagged = await git.local("rev-parse", `refs/tags/${tag}^{commit}`);
    if ((await treeOf(tagged)) !== tree) {
      throw new Error(
        `${remote} has the tag ${tag} on ${tagged.slice(0, 12)}, whose tree is not the shell of this run. The message of that commit names its source commit. When the run of that source commit stopped before the source tag, re-run its failed job; otherwise release a new version.`,
      );
    }
    const branchWaits =
      line === "stable" &&
      !(await git.test(
        "merge-base",
        "--is-ancestor",
        tagged,
        "refs/remotes/publish/main",
      ));
    return {
      state: branchWaits ? "tagged" : "released",
      commit: tagged,
      branch,
      tag,
      parents: [],
      base: tagged,
      movesMain: false,
      branchWaits,
      tagWaits: false,
    };
  }

  const main = await git.local("rev-parse", "refs/remotes/publish/main");
  let parents: string[];
  if (line === "stable" || !hasBeta) {
    parents = [main];
  } else {
    const beta = await git.local("rev-parse", "refs/remotes/publish/beta");
    parents = (await git.test("merge-base", "--is-ancestor", main, beta))
      ? [beta]
      : [beta, main];
  }
  const base = parents[0]!;
  const mainIsEmpty =
    (await git.local("ls-tree", "refs/remotes/publish/main")) === "";
  const movesMain = line !== "stable" && mainIsEmpty;
  const branchWaits = line === "stable" && !mainIsEmpty;
  if (parents.length === 1 && (await treeOf(base)) === tree) {
    return {
      state: "ready",
      commit: base,
      branch,
      tag,
      parents,
      base,
      movesMain,
      branchWaits,
      tagWaits: mainIsEmpty,
    };
  }
  const commit = (
    await $({
      quiet: true,
      input: message,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: RELEASE_AUTHOR.name,
        GIT_AUTHOR_EMAIL: RELEASE_AUTHOR.email,
        GIT_COMMITTER_NAME: RELEASE_AUTHOR.name,
        GIT_COMMITTER_EMAIL: RELEASE_AUTHOR.email,
      },
    })`git --git-dir ${gitDir} commit-tree ${tree} ${parents.flatMap((parent) => ["-p", parent])}`
  ).stdout.trim();
  return {
    state: "ready",
    commit,
    branch,
    tag,
    parents,
    base,
    movesMain,
    branchWaits,
    tagWaits: mainIsEmpty,
  };
}

async function writeTree(
  options: PublishRepoOptions,
  dir: string,
): Promise<string> {
  const index = join(options.gitDir, "shell-index");
  await rm(index, { force: true });
  const git = gitIn(options, { GIT_INDEX_FILE: index });
  await git.local("--work-tree", dir, "add", "--all", ".");
  return git.local("write-tree");
}

export type ShellRefs = "all" | "branch" | "tag";

export function releaseRefspecs(
  shell: ShellCommit,
  refs: ShellRefs = "all",
): string[] {
  const branches = [shell.branch, ...(shell.movesMain ? ["main"] : [])];
  return [
    ...(refs === "tag"
      ? []
      : branches.map((branch) => `${shell.commit}:refs/heads/${branch}`)),
    ...(refs === "branch" ? [] : [`${shell.commit}:refs/tags/${shell.tag}`]),
  ];
}

export async function pushShellCommit(
  options: PublishRepoOptions,
  shell: ShellCommit,
  refs: ShellRefs = "all",
): Promise<void> {
  await gitIn(options).remote(
    "push",
    "--atomic",
    "--porcelain",
    options.remote,
    ...releaseRefspecs(shell, refs),
  );
}
