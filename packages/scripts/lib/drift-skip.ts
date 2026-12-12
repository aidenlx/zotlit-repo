export function driftSkip(branch: string | null): string | undefined {
  if (branch === "stable" || branch?.startsWith("hotfix/")) {
    return "stable: the copies come from the promotion of next";
  }
  if (branch?.startsWith("release/")) {
    return "release: the copies of a release branch are the copies of its base";
  }
  return undefined;
}
