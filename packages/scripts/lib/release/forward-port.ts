import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const VERSION_FILES = [
  /^apps\/[^/]+\/package\.json$/,
  /^apps\/[^/]+\/versions\.json$/,
  /^manifest\.json$/,
  /^versions\.json$/,
];

export function isVersionOnly(paths: readonly string[]): boolean {
  return (
    paths.length > 0 &&
    paths.every((path) => VERSION_FILES.some((file) => file.test(path)))
  );
}

const PORTED =
  /^(?:Forward-ported-from: ([0-9a-f]{40})|\(cherry picked from commit ([0-9a-f]{40})\))$/gm;

export function portedShas(messages: string): Set<string> {
  const shas = new Set<string>();
  for (const match of messages.matchAll(PORTED))
    shas.add((match[1] ?? match[2])!);
  return shas;
}

export const PROMOTES_NEXT = "Promotes-next";

export type ForwardPortStatus = "on-next" | "version" | "missing";

export interface StableCommit {
  sha: string;
  subject: string;
  status: ForwardPortStatus;
}

export async function forwardPortCheck(options: {
  cwd: string;
  next: string;
  stable: string;
  since?: string;
}): Promise<StableCommit[]> {
  const { cwd, next, stable, since } = options;
  const git = async (...args: string[]) =>
    (await run("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
  const last = (
    await git("log", "-1", "--format=%H", `--grep=^${PROMOTES_NEXT}: `, stable)
  ).trim();
  const ported = portedShas(
    await git("log", "--format=%B", `${stable}..${next}`),
  );
  const equivalent = new Set(
    (await git("cherry", next, stable))
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2)),
  );
  const shas = (
    await git(
      "rev-list",
      "--reverse",
      "--no-merges",
      stable,
      "--not",
      next,
      ...(last ? [last] : []),
      ...(since ? [since] : []),
    )
  )
    .split("\n")
    .filter(Boolean);
  const commits: StableCommit[] = [];
  for (const sha of shas) {
    const subject = (await git("log", "-1", "--format=%s", sha)).trim();
    const paths = (
      await git("diff-tree", "--no-commit-id", "--name-only", "-r", sha)
    )
      .split("\n")
      .filter(Boolean);
    const status: ForwardPortStatus =
      ported.has(sha) || equivalent.has(sha)
        ? "on-next"
        : isVersionOnly(paths)
          ? "version"
          : "missing";
    commits.push({ sha, subject, status });
  }
  return commits;
}

export function forwardPortReport(commits: readonly StableCommit[]): string {
  const label = {
    "on-next": "on next ",
    version: "version ",
    missing: "MISSING ",
  };
  return commits
    .map(
      ({ sha, subject, status }) =>
        `${label[status]} ${sha.slice(0, 12)} ${subject}`,
    )
    .join("\n");
}
