import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const GENERATED_FILES = [
  /^apps\/[^/]+\/versions\.json$/,
  /^manifest\.json$/,
  /^versions\.json$/,
];
const APP_PACKAGE = /^apps\/[^/]+\/package\.json$/;
const GENERATED_LINE =
  /^[+-]\s*(?:"(?:version|minAppVersion|\d[^"]*)"\s*:\s*"[^"]*",?|[{}],?)$/;
const PACKAGE_LINE = /^[+-]\s*(?:"version"\s*:\s*"[^"]*",?|[{}],?)$/;

export function isVersionFile(path: string): boolean {
  return (
    APP_PACKAGE.test(path) || GENERATED_FILES.some((file) => file.test(path))
  );
}

export function isVersionOnly(paths: readonly string[]): boolean {
  return paths.length > 0 && paths.every((path) => isVersionFile(path));
}

export function onlyVersionLines(path: string, patch: string): boolean {
  const allowed = APP_PACKAGE.test(path) ? PACKAGE_LINE : GENERATED_LINE;
  return patch
    .split("\n")
    .filter((line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---) /.test(line))
    .every((line) => allowed.test(line));
}

const PORTED =
  /^(?:Forward-ported-from: ([0-9a-f]{40})|\(cherry picked from commit ([0-9a-f]{40})\))$/gm;

export function portedShas(messages: string): Set<string> {
  const shas = new Set<string>();
  for (const match of messages.matchAll(PORTED))
    shas.add((match[1] ?? match[2])!);
  return shas;
}

export function versionGaps(nextText: string, stableText: string): string[] {
  const onNext = JSON.parse(nextText) as Record<string, string>;
  const onStable = JSON.parse(stableText) as Record<string, string>;
  return Object.entries(onStable)
    .filter(([version, minimum]) => onNext[version] !== minimum)
    .map(
      ([version, minimum]) =>
        `"${version}": "${minimum}" (next: ${version in onNext ? `"${onNext[version]}"` : "none"})`,
    );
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
  const onNext = async (sha: string) => {
    try {
      await git("merge-base", "--is-ancestor", sha, next);
      return true;
    } catch {
      return false;
    }
  };
  const changeLines = async (sha: string) =>
    (await git("diff-tree", "-p", "-U0", "--no-commit-id", sha))
      .split("\n")
      .filter((line) => !line.startsWith("@@") && !line.startsWith("index "))
      .join("\n");
  const pickedFromNext = async (sha: string) => {
    for (const source of portedShas(await git("log", "-1", "--format=%B", sha)))
      if (
        (await onNext(source)) &&
        (await changeLines(source)) === (await changeLines(sha))
      )
        return true;
    return false;
  };
  const versionPaths = async (sha: string) => {
    const paths = (
      await git("diff-tree", "--no-commit-id", "--name-only", "-r", sha)
    )
      .split("\n")
      .filter(Boolean);
    const bumps: string[] = [];
    for (const path of paths.filter((path) => isVersionFile(path)))
      if (
        onlyVersionLines(
          path,
          await git(
            "diff-tree",
            "-p",
            "-U0",
            "--no-commit-id",
            sha,
            "--",
            path,
          ),
        )
      )
        bumps.push(path);
    return { paths, bumps };
  };
  const appliedOnNext = async (sha: string, bumps: readonly string[]) => {
    let tree: string;
    try {
      tree = (
        await git(
          "merge-tree",
          "--write-tree",
          `--merge-base=${sha}^`,
          next,
          sha,
        )
      ).trim();
    } catch {
      return false;
    }
    try {
      await git(
        "diff",
        "--quiet",
        next,
        tree,
        "--",
        ".",
        ...bumps.map((path) => `:(exclude,literal)${path}`),
      );
      return true;
    } catch {
      return false;
    }
  };
  const commits: StableCommit[] = [];
  for (const sha of shas) {
    const subject = (await git("log", "-1", "--format=%s", sha)).trim();
    const { paths, bumps } = await versionPaths(sha);
    const status: ForwardPortStatus =
      ported.has(sha) || equivalent.has(sha) || (await pickedFromNext(sha))
        ? "on-next"
        : paths.length > 0 && bumps.length === paths.length
          ? "version"
          : (await appliedOnNext(sha, bumps))
            ? "on-next"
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
