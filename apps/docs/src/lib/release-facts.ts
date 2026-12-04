import type { ReleaseSnapshot, RepoStats } from "./release-data.ts";

export function hasReleaseFacts(snapshot: ReleaseSnapshot): boolean {
  const ledgers = [
    ...Object.values(snapshot.obsidian),
    ...Object.values(snapshot.zotero),
  ];
  return (
    ledgers.some((ledger) => ledger !== null && "version" in ledger) ||
    Object.values(snapshot.companion).some((download) => download !== null)
  );
}

export function hasRepoStats(stats: RepoStats): boolean {
  return stats.stars !== null || stats.downloads !== null;
}
