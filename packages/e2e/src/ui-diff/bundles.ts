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

import { DIRS } from "./paths.ts";
import type { Target } from "./target.ts";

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

export interface Io {
  log: string;
  say: (message: string) => void;
}

export async function resolveWorktree(
  spec: string,
  repo: string,
  { log, say }: Io,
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
  { dirs, buildSteps, copyBuild }: Target,
  { label, worktree }: Pick<BundleInfo, "label" | "worktree">,
  { build, ...io }: Io & { build: boolean },
): Promise<BundleInfo> {
  if (build)
    for (const step of buildSteps) {
      io.say(`build ${label}: ${step}`);
      await run(step, worktree, io.log);
    }
  const out = join(dirs.bundles, label);
  await rm(out, { recursive: true, force: true });
  await copyBuild(worktree, out, io);
  const info: BundleInfo = {
    label,
    worktree,
    head: await run("git rev-parse HEAD", worktree, io.log),
    dirty: (await run("git status --porcelain", worktree, io.log)) !== "",
    builtAt: Temporal.Now.instant().toString(),
  };
  await writeFile(join(out, "bundle.json"), JSON.stringify(info, null, 2));
  return info;
}

export async function copyBundle(
  { dirs }: Target,
  from: string,
  to: string,
): Promise<BundleInfo> {
  const target = join(dirs.bundles, to);
  await rm(target, { recursive: true, force: true });
  await cp(join(dirs.bundles, from), target, { recursive: true });
  const info = { ...(await readBundle({ dirs }, to)), label: to };
  await writeFile(join(target, "bundle.json"), JSON.stringify(info, null, 2));
  return info;
}

export async function readBundle(
  { dirs }: Pick<Target, "dirs">,
  label: string,
): Promise<BundleInfo> {
  return JSON.parse(
    await readFile(join(dirs.bundles, label, "bundle.json"), "utf8"),
  ) as BundleInfo;
}
