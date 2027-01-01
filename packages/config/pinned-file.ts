import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtempDisposable,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface PinnedFile {
  readonly url: string;
  readonly sha256: string;
}

const RETRY_DELAYS_MS = [1_000, 5_000, 15_000];

export interface CacheHost {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
}

export function zotlitCache({
  env = process.env,
  home = homedir(),
  platform = process.platform,
}: CacheHost = {}): string {
  const cacheRoot =
    platform === "win32"
      ? env.LOCALAPPDATA || join(home, "AppData", "Local")
      : platform === "darwin"
        ? join(home, "Library", "Caches")
        : env.XDG_CACHE_HOME || join(home, ".cache");
  return join(cacheRoot, "zotlit");
}

export async function pinnedFile(
  { url, sha256 }: PinnedFile,
  {
    cache = join(zotlitCache(), "pinned-files"),
    retryDelaysMs = RETRY_DELAYS_MS,
  }: {
    readonly cache?: string;
    readonly retryDelaysMs?: readonly number[];
  } = {},
): Promise<string> {
  const path = join(cache, sha256, basename(new URL(url).pathname));
  const kept = await readFile(path).catch(() => undefined);
  if (kept !== undefined && sha256Of(kept) === sha256) return path;

  const bytes = await download(url, retryDelaysMs).catch((error: unknown) => {
    throw new Error(
      `Cannot download ${url}: ${reasonOf(error)}. Run the command again to download it again.`,
      { cause: error },
    );
  });
  const actual = sha256Of(bytes);
  if (actual !== sha256)
    throw new Error(
      `${url} has the SHA-256 ${actual}, and its pin is ${sha256}.`,
    );

  await mkdir(dirname(path), { recursive: true });
  await using temporary = await mkdtempDisposable(`${path}.`);
  const complete = join(temporary.path, basename(path));
  await writeFile(complete, bytes);
  await rename(complete, path);
  return path;
}

export async function copyPinnedFiles(
  files: readonly PinnedFile[],
  folder: string,
): Promise<void> {
  await mkdir(folder, { recursive: true });
  for (const file of files)
    await copyFile(await pinnedFile(file), join(folder, basename(file.url)));
}

const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const reason = error.message || (error as NodeJS.ErrnoException).code;
  return error.cause ? `${reason}: ${reasonOf(error.cause)}` : `${reason}`;
}

async function download(
  url: string,
  [delayMs, ...laterDelaysMs]: readonly number[],
): Promise<Uint8Array> {
  try {
    const response = await fetch(url);
    if (!response.ok)
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (delayMs === undefined) throw error;
    await sleep(delayMs);
    return download(url, laterDelaysMs);
  }
}
