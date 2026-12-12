import { spawnSync } from "node:child_process";

export function driftSkip(cwd: string): string | undefined {
  const git = (...args: string[]): string | undefined => {
    const { status, stdout } = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return status === 0 ? stdout.trim() : undefined;
  };
  const isAncestor = (ancestor: string, commit: string): boolean =>
    git("merge-base", "--is-ancestor", ancestor, commit) !== undefined;
  const next = git("rev-parse", "--verify", "refs/remotes/origin/next");
  const stable = git("rev-parse", "--verify", "refs/remotes/origin/stable");
  if (next === undefined || stable === undefined || isAncestor(next, "HEAD"))
    return undefined;
  const base = git("merge-base", "HEAD", next);
  if (base === undefined || !isAncestor(base, stable)) return undefined;
  return "stable: the copies come from the promotion of next";
}
