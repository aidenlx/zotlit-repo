import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import type { BuildFolder } from "./stage.ts";

const PLUGINS = [
  { id: "zotlit-reader", app: "reader" },
  { id: "zotlit-reader-pack", app: "reader-pack" },
] as const;
const FILES = ["main.js", "manifest.json", "styles.css"];
const SOURCES = ["apps", "packages", "patches", ":!packages/e2e"];
const LOADED = [
  "zotlit-reader/main.js",
  "zotlit-reader/styles.css",
  "zotlit-reader-pack/main.js",
];
const SHORT = 9;
export const CHANGED = "+changes";

async function build(root: string, folder: string): Promise<void> {
  const run = $({ cwd: root, stdio: ["ignore", "inherit", "inherit"] });
  await run`pnpm exec turbo run build ${PLUGINS.map(({ app }) => `--filter=@zotlit/${app}`)} --output-logs=errors-only`;
  const partial = `${folder}.partial`;
  await rm(partial, { recursive: true, force: true });
  for (const { id, app } of PLUGINS) {
    await mkdir(join(partial, id), { recursive: true });
    for (const file of FILES) {
      const built = join(root, "apps", app, "dist", file);
      if (existsSync(built)) await cp(built, join(partial, id, file));
    }
  }
  await rm(folder, { recursive: true, force: true });
  await rename(partial, folder);
}

export async function buildOf(
  side: string,
  { root, scratch }: { root: string; scratch: string },
): Promise<BuildFolder> {
  const git = $({ cwd: root, quiet: true });
  const shaOf = async (ref: string) =>
    (await git`git rev-parse --verify ${ref}^{commit}`).stdout.trim();
  const isChanged =
    (await git`git status --porcelain -- ${SOURCES}`).stdout.trim() !== "";
  const head = await shaOf("HEAD");
  const sha = side === "." ? head : await shaOf(side);
  const commit = `${sha.slice(0, SHORT)}${side === "." && isChanged ? CHANGED : ""}`;
  const folder = join(scratch, "builds", commit);
  await mkdir(join(scratch, "builds"), { recursive: true });
  if (existsSync(folder) && !commit.endsWith(CHANGED))
    return { commit, folder };
  if (side === "." || (sha === head && !isChanged)) {
    await build(root, folder);
    return { commit, folder };
  }
  const checkout = join(scratch, "checkout");
  if (!existsSync(checkout))
    await git`git worktree add --detach ${checkout} ${sha}`;
  const there = $({ cwd: checkout, stdio: ["ignore", "inherit", "inherit"] });
  await there`git checkout --quiet --detach ${sha}`;
  await there`pnpm install --frozen-lockfile --prefer-offline`;
  await build(checkout, folder);
  return { commit, folder };
}

export const trunkOf = async (root: string): Promise<string> =>
  (
    await $({ cwd: root, quiet: true })`git merge-base HEAD origin/next`
  ).stdout.trim();

/** A build holds no commit and no date, but it holds the plugin version, which each release changes. */
export async function digestOf({ folder }: BuildFolder): Promise<string> {
  const read = (file: string) => readFile(join(folder, file), "utf8");
  const { version } = JSON.parse(await read("zotlit-reader/manifest.json")) as {
    version: string;
  };
  const hash = createHash("sha256");
  for (const file of LOADED)
    hash.update((await read(file)).replaceAll(version, ""));
  return hash.digest("hex").slice(0, 16);
}
