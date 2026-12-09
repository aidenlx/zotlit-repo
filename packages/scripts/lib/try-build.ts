import { join } from "node:path";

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
  const match = /^#?(\d+)$/.exec(arg ?? "");
  if (!match) {
    throw new Error(
      `give a pull request number or "next", not ${JSON.stringify(arg ?? "")}`,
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

export function pickPullRequestBuild(
  runs: readonly WorkflowRun[],
  headSha: string,
): BuildChoice {
  const ofHead = newestFirst(runs.filter((run) => run.headSha === headSha));
  const built = ofHead.find((run) => run.conclusion === "success");
  if (built) return { run: built };
  const latest = ofHead[0];
  if (!latest) {
    return {
      reason: `CI has no Try Build of the head commit ${headSha.slice(0, 9)} yet`,
    };
  }
  if (latest.status !== "completed") {
    return {
      reason: `CI is still building the head commit ${headSha.slice(0, 9)} (${latest.status}): ${latest.url}`,
    };
  }
  return {
    reason: `the Try Build of the head commit ${headSha.slice(0, 9)} ended with ${latest.conclusion}: ${latest.url}`,
  };
}

export function pickNextBuild(runs: readonly WorkflowRun[]): BuildChoice {
  const ordered = newestFirst(runs);
  const index = ordered.findIndex((run) => run.conclusion === "success");
  const built = ordered[index];
  if (!built) return { reason: "CI has no successful Try Build of next yet" };
  const newer = ordered
    .slice(0, index)
    .find((run) => run.status !== "completed");
  return newer ? { run: built, newer } : { run: built };
}
