import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { SITE_REPOSITORY } from "@zotlit/config/repositories";

const SITE_ONLY_FILE = "content.config.ts";

export const currentBranch = (cwd: string): string | null =>
  execFileSync("git", ["branch", "--show-current"], {
    cwd,
    encoding: "utf8",
  }).trim() || null;

export function siteCheckoutDir(
  productRoot: string,
  branch: string | null,
  {
    env = process.env,
    exists = existsSync,
  }: {
    env?: NodeJS.ProcessEnv;
    exists?: (path: string) => boolean;
  } = {},
): string {
  if (env.ZOTLIT_SITE_DIR) return resolve(env.ZOTLIT_SITE_DIR);
  const parent = dirname(resolve(productRoot));
  if (branch !== null) {
    const pair = join(parent, `zotlit-site.${branch.replaceAll("/", "-")}`);
    if (exists(pair)) return pair;
  }
  return join(parent, "zotlit-site");
}

export function siteCheckout(
  productRoot: string,
  branch?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const dir = siteCheckoutDir(
    productRoot,
    env.ZOTLIT_SITE_DIR || branch !== undefined
      ? (branch ?? null)
      : currentBranch(productRoot),
    { env },
  );
  if (!existsSync(join(dir, SITE_ONLY_FILE)))
    throw new Error(
      `The docs site lives in a checkout of zotlit-site, and ${dir} has no ${SITE_ONLY_FILE}. Clone https://github.com/${SITE_REPOSITORY} to ${dir}, add a worktree of zotlit-site named ${basename(dir)}, or set ZOTLIT_SITE_DIR to a checkout.`,
    );
  return dir;
}
