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
  const next = git("rev-parse", "--verify", "refs/remotes/origin/next");
  const stable = git("rev-parse", "--verify", "refs/remotes/origin/stable");
  if (next === undefined || stable === undefined) return undefined;
  const base = git("merge-base", "HEAD", stable);
  if (base === undefined) return undefined;
  const onlyStable = Number(git("rev-list", "--count", `${next}..${base}`));
  return onlyStable > 0
    ? "stable: the copies come from the promotion of next"
    : undefined;
}
