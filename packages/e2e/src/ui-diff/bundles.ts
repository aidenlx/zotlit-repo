import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import {
  cp,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { DIRS, PLUGIN_IDS } from "./paths.ts";

export const BUILD_STEPS = [
  "pnpm --filter @zotlit/obsidian build:dev",
  "pnpm exec turbo run build:dev --filter=@zotlit/reader",
  "pnpm --filter @zotlit/resources build:dev",
  "pnpm exec turbo run build:dev --filter=@zotlit/reader-pack",
] as const;

const APP_OF: Record<(typeof PLUGIN_IDS)[number], string> = {
  zotlit: "obsidian",
  "zotlit-reader": "reader",
  "zotlit-resources": "resources",
  "zotlit-reader-pack": "reader-pack",
};

export class StepError extends Error {
  readonly log: string;
  constructor(step: string, log: string) {
    super(`failed: ${step}`);
    this.log = log;
  }
}

export interface BundleInfo {
  label: string;
  worktree: string;
  head: string;
  dirty: boolean;
  builtAt: string;
}

export async function run(
  command: string | readonly string[],
  cwd: string,
  log: string,
): Promise<string> {
  await mkdir(DIRS.logs, { recursive: true });
  const out = createWriteStream(log, { flags: "a" });
  const shown = typeof command === "string" ? command : command.join(" ");
  out.write(`$ ${shown}   (in ${cwd})\n`);
  const chunks: Buffer[] = [];
  const code = await new Promise<number | null>((resolve, reject) => {
    const [file, ...args] =
      typeof command === "string" ? ["sh", "-c", command] : command;
    const child = spawn(file!, args, { cwd });
    child.stdout.on("data", (data: Buffer) => {
      chunks.push(data);
      out.write(data);
    });
    child.stderr.on("data", (data: Buffer) => out.write(data));
    child.once("error", reject);
    child.once("close", resolve);
  });
  await new Promise<void>((resolve) => out.end(resolve));
  if (code !== 0) throw new StepError(shown, log);
  return Buffer.concat(chunks).toString("utf8").trim();
}

const isDirectory = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

export async function resolveWorktree(
  spec: string,
  repo: string,
  { log, say }: { log: string; say: (message: string) => void },
): Promise<string> {
  if (await isDirectory(spec)) return realpath(spec);
  const sha = await run(
    ["git", "rev-parse", "--verify", `${spec}^{commit}`],
    repo,
    log,
  );
  const dir = join(DIRS.worktrees, sha.slice(0, 12));
  if (!(await isDirectory(dir))) {
    say(`check out ${spec} (${sha.slice(0, 12)}) to ${dir}`);
    await mkdir(DIRS.worktrees, { recursive: true });
    await run(["git", "worktree", "add", "--detach", dir, sha], repo, log);
    await run("pnpm install --frozen-lockfile --prefer-offline", dir, log);
  }
  return dir;
}

export async function buildBundle(
  label: string,
  worktree: string,
  options: { build: boolean; log: string; say: (message: string) => void },
): Promise<BundleInfo> {
  if (options.build)
    for (const step of BUILD_STEPS) {
      options.say(`build ${label}: ${step}`);
      await run(step, worktree, options.log);
    }
  const out = join(DIRS.bundles, label);
  await rm(out, { recursive: true, force: true });
  for (const id of PLUGIN_IDS) {
    const source = join(worktree, "apps", APP_OF[id], "dist-dev");
    await cp(source, join(out, id), {
      recursive: true,
      filter: (path) => !path.endsWith(".map"),
    });
    const main = join(out, id, "main.js");
    const code = await readFile(main, "utf8");
    await writeFile(
      main,
      code.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n"),
    );
  }
  const info: BundleInfo = {
    label,
    worktree,
    head: await run("git rev-parse HEAD", worktree, options.log),
    dirty: (await run("git status --porcelain", worktree, options.log)) !== "",
    builtAt: Temporal.Now.instant().toString(),
  };
  await writeFile(join(out, "bundle.json"), JSON.stringify(info, null, 2));
  return info;
}

export async function copyBundle(from: string, to: string): Promise<void> {
  const target = join(DIRS.bundles, to);
  await rm(target, { recursive: true, force: true });
  await cp(join(DIRS.bundles, from), target, { recursive: true });
  const info = JSON.parse(
    await readFile(join(target, "bundle.json"), "utf8"),
  ) as BundleInfo;
  await writeFile(
    join(target, "bundle.json"),
    JSON.stringify({ ...info, label: to }, null, 2),
  );
}

export async function readBundle(label: string): Promise<BundleInfo> {
  return JSON.parse(
    await readFile(join(DIRS.bundles, label, "bundle.json"), "utf8"),
  ) as BundleInfo;
}
