import { join } from "node:path";

export const OUT_ROOT = join(import.meta.dirname, "../../.scratch/ui-diff");

const dirsIn = (root: string) => ({
  bundles: join(root, "bundles"),
  captures: join(root, "captures"),
  runs: join(root, "runs"),
  diffs: join(root, "diffs"),
});
export type TargetDirs = ReturnType<typeof dirsIn>;

export const OBSIDIAN_DIRS = dirsIn(OUT_ROOT);
export const ZOTERO_DIRS = dirsIn(join(OUT_ROOT, "zotero"));

export const DIRS = {
  fixture: join(OUT_ROOT, "fixture"),
  worktrees: join(OUT_ROOT, "worktrees"),
  logs: join(OUT_ROOT, "logs"),
} as const;

export const OFFLINE_ZOTERO_PORT = 27533;
export const VAULT_CASE = "configured";
export const SCOPE_CASE = "all";
export const VAULT_ID = "a11ce0de51a0f7b1";
export const WINDOW = { width: 1400, height: 900 } as const;
export const CLOCK = "2026-06-01T06:00:00Z";
export const PLUGIN_IDS = [
  "zotlit-reader",
  "zotlit",
  "zotlit-resources",
  "zotlit-reader-pack",
] as const;
export const ENABLED_PLUGINS = ["zotlit-reader", "zotlit"] as const;
export const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"] as const;

export const EXIT = {
  same: 0,
  differ: 1,
  usage: 2,
  incomparable: 3,
  failed: 4,
} as const;
