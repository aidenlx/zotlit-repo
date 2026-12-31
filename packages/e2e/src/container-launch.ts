import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { desktopStateDir } from "@zotlit/config/memory-gate";
import {
  getManagedBetterBibtexLayout,
  pairedZoteroVersion,
} from "@zotlit/scripts/fixture/paired-zotero";

import { runImageTag } from "./container-image.ts";
import { recordImageUse } from "./disk-gc.ts";
import { OBSIDIAN_VERSION } from "./obsidian-version.ts";

export const IMAGE_ARCHIVE_ENV = "ZOTLIT_E2E_IMAGE_ARCHIVE";

export interface RunImage {
  tag: string;
  platform: string;
  pnpm: string;
  zotero: string;
  context: string;
}

export function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

export function runImage(
  workspaceRoot: string,
  zotero = pairedZoteroVersion(),
): RunImage {
  const context = resolve(workspaceRoot, "packages/e2e/container");
  const { packageManager } = JSON.parse(
    readFileSync(resolve(workspaceRoot, "package.json"), "utf8"),
  ) as { packageManager: string };
  const pnpm = packageManager.slice("pnpm@".length);
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  const platform = `linux/${arch}`;
  const tag = runImageTag(context, {
    platform,
    pnpm,
    obsidian: OBSIDIAN_VERSION,
    zotero,
    betterBibtex: getManagedBetterBibtexLayout().sha256,
  });
  return { tag, platform, pnpm, zotero, context };
}

export const REPEAT_OPTION = "--repeat";

export type LauncherArgs =
  | { kind: "run"; repeat: number; vitestArgs: string[] }
  | { kind: "usage"; message: string };

export function parseLauncherArgs(argv: readonly string[]): LauncherArgs {
  const vitestArgs: string[] = [];
  let value: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === REPEAT_OPTION) value = argv[++index] ?? "";
    else if (arg.startsWith(`${REPEAT_OPTION}=`))
      value = arg.slice(REPEAT_OPTION.length + 1);
    else vitestArgs.push(arg);
  }
  if (value === undefined) return { kind: "run", repeat: 1, vitestArgs };
  const repeat = Number(value);
  if (!Number.isInteger(repeat) || repeat < 1)
    return {
      kind: "usage",
      message: `${REPEAT_OPTION} takes a whole number of runs (1 or more), not "${value}".`,
    };
  return { kind: "run", repeat, vitestArgs };
}

export const TOKENIZER_BUILD = "packages/search-tokenizer/libraries";

function tokenizerBuildFiles(workspaceRoot: string): string[] {
  const folder = resolve(workspaceRoot, TOKENIZER_BUILD);
  return existsSync(folder)
    ? readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ name }) => `${TOKENIZER_BUILD}/${name}`)
    : [];
}

export function worktreeFiles(workspaceRoot: string): string {
  const gitFiles = (args: string[]) =>
    execFileSync("git", ["ls-files", "-z", ...args], {
      cwd: workspaceRoot,
      maxBuffer: 64 * 1024 * 1024,
      encoding: "utf8",
    }).split("\0");
  const deleted = new Set(gitFiles(["--deleted"]));
  return gitFiles([
    "--cached",
    "--others",
    "--exclude-standard",
    "--deduplicate",
  ])
    .filter((path) => !deleted.has(path))
    .concat(tokenizerBuildFiles(workspaceRoot))
    .map((path) => `${path}\0`)
    .join("");
}

export function ensureImage({
  tag,
  platform,
  pnpm,
  zotero,
  context,
}: RunImage): void {
  recordImageUse(desktopStateDir(), tag);
  const archive = process.env[IMAGE_ARCHIVE_ENV];
  const hasImage = () => docker(["image", "ls", "--quiet", tag]) !== "";
  let available = hasImage();
  let archived = archive !== undefined && existsSync(archive);
  if (!available && archive && archived) {
    execFileSync("docker", ["load", "--input", archive], { stdio: "inherit" });
    available = hasImage();
    archived = available;
  }
  if (!available) {
    const betterBibtex = getManagedBetterBibtexLayout();
    execFileSync(
      "docker",
      [
        "build",
        "--platform",
        platform,
        "--tag",
        tag,
        "--build-arg",
        `PNPM_VERSION=${pnpm}`,
        "--build-arg",
        `OBSIDIAN_VERSION=${OBSIDIAN_VERSION}`,
        "--build-arg",
        `ZOTERO_VERSION=${zotero}`,
        "--build-arg",
        `BETTER_BIBTEX_URL=${betterBibtex.downloadUrl}`,
        "--build-arg",
        `BETTER_BIBTEX_SHA256=${betterBibtex.sha256}`,
        "--build-context",
        `scripts=${resolve(context, "../../scripts")}`,
        context,
      ],
      { stdio: "inherit" },
    );
  }
  if (archive && !archived) {
    execFileSync("docker", ["save", "--output", archive, tag], {
      stdio: "inherit",
    });
  }
}
