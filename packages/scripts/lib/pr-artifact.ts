import { execFileSync, spawnSync } from "node:child_process";

import { regex } from "@zotlit/config/regex";

const GITHUB_REMOTE = regex("^.*github\\.com[:/]");
const GIT_SUFFIX = regex("\\.git$");
const PUBLISHED_NUMBER = regex("^\\d+$");

export function prArtifactAvailable(): boolean {
  return (
    spawnSync("gh", ["pr-artifact", "--help"], { stdio: "ignore" }).status === 0
  );
}

export function fetchCommit(root: string, sha: string): void {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      cwd: root,
      stdio: "ignore",
    });
  } catch {
    execFileSync("git", ["fetch", "--quiet", "origin", sha], {
      cwd: root,
      encoding: "utf8",
    });
  }
}

export function pullRequestHead(root: string, pr: number): string {
  const head = execFileSync(
    "gh",
    ["pr", "view", String(pr), "--json", "headRefOid", "--jq", ".headRefOid"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  fetchCommit(root, head);
  return head;
}

export function repositoryName(root: string): string {
  return execFileSync("git", ["remote", "get-url", "origin"], {
    cwd: root,
    encoding: "utf8",
  })
    .trim()
    .replace(GITHUB_REMOTE, "")
    .replace(GIT_SUFFIX, "");
}

export function readPublished(
  output: string,
): { readonly number: number } | { readonly problem: string } {
  const [status = "", number = "", , , reason = ""] = output
    .trimEnd()
    .split("\t");
  if (
    !["created", "updated"].includes(status) ||
    !PUBLISHED_NUMBER.test(number)
  )
    return { problem: reason || output.trim() || "it printed no result" };
  return reason === "" ? { number: Number(number) } : { problem: reason };
}

export function warningBlock(problem: string): string {
  return `> [!WARNING]\n> This evidence is not of the head of the pull request: ${problem}`;
}

export interface PublishArtifactInput {
  readonly cwd: string;
  readonly pr: number;
  readonly repo: string;
  readonly name: string;
  readonly bodyFile: string;
  readonly commit: string;
  readonly attachments: readonly string[];
  readonly afterFailure: string;
}

export interface PublishedArtifact {
  readonly name: string;
  readonly number: number;
  readonly url: string;
}

export function publishArtifact({
  cwd,
  pr,
  repo,
  name,
  bodyFile,
  commit,
  attachments,
  afterFailure,
}: PublishArtifactInput): PublishedArtifact {
  const run = spawnSync(
    "gh",
    [
      "pr-artifact",
      "publish",
      String(pr),
      "--repo",
      repo,
      "--name",
      name,
      "--body-file",
      bodyFile,
      "--commit",
      commit,
      ...attachments.flatMap((file) => ["--attach", `./${file}`]),
    ],
    { cwd, encoding: "utf8" },
  );
  const result = readPublished(run.stdout ?? "");
  if (run.status !== 0 || "problem" in result)
    throw new Error(
      `gh pr-artifact could not publish "${name}" (exit ${run.status}): ${"problem" in result ? result.problem : ""}\n${(run.stderr ?? "").trim()}\n${afterFailure}`,
    );
  return {
    name,
    number: result.number,
    url: `https://github.com/${repo}/pull/${pr}/artifacts/${result.number}`,
  };
}

export function postComment({
  root,
  pr,
  commentFile,
}: {
  readonly root: string;
  readonly pr: number;
  readonly commentFile: string;
}): string {
  const posted = execFileSync(
    "gh",
    ["pr", "comment", String(pr), "--body-file", commentFile],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return posted.trim().split("\n")[0] ?? "";
}
