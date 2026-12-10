import { join } from "node:path";

import { regex } from "@zotlit/config/regex";

export const TRY_WORKFLOW = "try-build.yml";
export const TRY_ARTIFACT = "zotlit-try";

export type TryTarget = { kind: "next" } | { kind: "pr"; number: number };

export interface WorkflowRun {
  readonly databaseId: number;
  readonly headSha: string;
  readonly status: string;
  readonly conclusion: string;
  readonly url: string;
  readonly createdAt: string;
}

export type BuildChoice =
  | { readonly run: WorkflowRun; readonly newer?: WorkflowRun }
  | { readonly reason: string };

export function parseTryTarget(arg: string | undefined): TryTarget {
  if (arg === "next") return { kind: "next" };
  const match = regex("^#?(\\d+)$").exec(arg ?? "");
  if (!match) {
    throw new Error(
      `${JSON.stringify(arg ?? "")} is not a pull request number.\nRun "mise run try <number>" with the number of the pull request on GitHub, or "mise run try next".`,
    );
  }
  return { kind: "pr", number: Number(match[1]) };
}

export function tryKey(target: TryTarget): string {
  return target.kind === "next" ? "next" : `pr-${target.number}`;
}

export function tryPaths(workspaceRoot: string, target: TryTarget) {
  const key = tryKey(target);
  const root = join(workspaceRoot, "tests", "try", key);
  return {
    root,
    bundles: join(root, "bundles"),
    download: join(root, "download"),
    commit: join(root, "bundles", "COMMIT"),
    fixture: join(root, "fixture"),
    vault: join(root, `zotlit-${key}`),
  };
}

function newestFirst(runs: readonly WorkflowRun[]): WorkflowRun[] {
  return [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

export function pullRequestNotice(state: PullRequestState): string | undefined {
  if (state === "CLOSED") {
    return "This pull request is closed and was not merged. This opens its last build.";
  }
  if (state === "MERGED") {
    return 'This pull request is merged. This opens its own last build; "mise run try next" opens it together with the other merged changes.';
  }
  return undefined;
}

function noBuildReason(state: PullRequestState, short: string): string {
  if (state === "MERGED") {
    return `CI made no Try Build of the head commit ${short}, and the pull request is merged.\nIts change is in next: run "mise run try next".`;
  }
  if (state === "CLOSED") {
    return `CI made no Try Build of the head commit ${short}, and the pull request is closed.\nReopen the pull request on GitHub: CI makes a build a few minutes later.`;
  }
  return `CI has no Try Build of the head commit ${short} yet.\nCI makes one a few minutes after each push. If the pull request is older than the Try Build, ask its owner to push a new commit.`;
}

function failedBuildReason(
  state: PullRequestState,
  short: string,
  run: WorkflowRun,
): string {
  const said = `The Try Build of the head commit ${short} ended with ${run.conclusion}: ${run.url}`;
  if (state === "MERGED") {
    return `${said}\nThe pull request is merged and its change is in next: run "mise run try next".`;
  }
  if (state === "CLOSED") {
    return `${said}\nThe pull request is closed. Reopen it on GitHub to make CI build it again.`;
  }
  return `${said}\nThe pull request can be tried after its owner fixes the build.`;
}

export function pickPullRequestBuild(
  runs: readonly WorkflowRun[],
  headSha: string,
  state: PullRequestState = "OPEN",
): BuildChoice {
  const ofHead = newestFirst(runs.filter((run) => run.headSha === headSha));
  const built = ofHead.find((run) => run.conclusion === "success");
  if (built) return { run: built };
  const latest = ofHead[0];
  if (!latest) {
    return { reason: noBuildReason(state, headSha.slice(0, 9)) };
  }
  if (latest.status !== "completed") {
    return {
      reason: `CI is still building the head commit ${headSha.slice(0, 9)}: ${latest.url}\nRun the command again in a few minutes.`,
    };
  }
  return {
    reason: failedBuildReason(state, headSha.slice(0, 9), latest),
  };
}

export function pickNextBuild(runs: readonly WorkflowRun[]): BuildChoice {
  const ordered = newestFirst(runs);
  const index = ordered.findIndex((run) => run.conclusion === "success");
  const built = ordered[index];
  if (!built)
    return {
      reason:
        "CI has no successful Try Build of next yet.\nRun the command again after the next merge into next.",
    };
  const newer = ordered
    .slice(0, index)
    .find((run) => run.status !== "completed");
  return newer ? { run: built, newer } : { run: built };
}
