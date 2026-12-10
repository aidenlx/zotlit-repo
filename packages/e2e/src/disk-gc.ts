import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { EXIT_ADMISSION_BLOCKED } from "@zotlit/config/memory-gate";
import { regex } from "@zotlit/config/regex";

export const WORKTREE_VOLUME_PREFIX = "zotlit-e2e-worktree-";
export const WORKTREE_PATH_LABEL = "org.zotlit.e2e.worktree-path";
export const IMAGE_REPOSITORY = "zotlit-e2e";
export const MIN_FREE_BYTES = 15e9;
export const TEMP_FOLDER_MAX_AGE_MS = 24 * 3_600_000;
export const IMAGE_KEEP_AFTER_USE_MS = 24 * 3_600_000;
const IMAGE_USE_FOLDER = "e2e-image-use";
export const TEMP_FOLDER =
  /^zotlit-(?:scenario|citation-surfaces)-[A-Za-z0-9]{6}$/;

export interface DockerListing {
  volumes: { name: string; labels: Record<string, string> }[];
  containers: { image: string; mounts: string[] }[];
  images: { ref: string; id: string; createdMs: number }[];
}

export interface ImageDecision {
  ref: string;
  remove: boolean;
  reason: string;
}

export interface ImageUses {
  lastUsedMs: ReadonlyMap<string, number>;
  forget: (ref: string) => void;
  now: number;
}

export interface VolumePlan {
  remove: string[];
  unlabelled: string[];
  inUse: string[];
}

export function worktreeId(workspaceRoot: string): string {
  return createHash("sha256")
    .update(JSON.stringify([hostname(), workspaceRoot]))
    .digest("hex");
}

export function worktreeVolumeName(
  arch: string,
  uid: number,
  workspaceRoot: string,
): string {
  return `${WORKTREE_VOLUME_PREFIX}${arch}-u${uid}-${worktreeId(workspaceRoot).slice(0, 12)}`;
}

export type VolumeScope =
  | { kind: "removed-worktrees"; pathExists: (path: string) => boolean }
  | { kind: "worktree"; path: string; id: string };

export function planVolumes(
  listing: DockerListing,
  scope: VolumeScope,
): VolumePlan {
  const mounted = new Set(listing.containers.flatMap((c) => c.mounts));
  const plan: VolumePlan = { remove: [], unlabelled: [], inUse: [] };
  for (const { name, labels } of listing.volumes) {
    if (!name.startsWith(WORKTREE_VOLUME_PREFIX)) continue;
    const path = labels[WORKTREE_PATH_LABEL];
    if (scope.kind === "worktree") {
      if (path !== scope.path && !name.endsWith(`-${scope.id.slice(0, 12)}`))
        continue;
    } else if (path === undefined) {
      plan.unlabelled.push(name);
      continue;
    } else if (scope.pathExists(path)) continue;
    (mounted.has(name) ? plan.inUse : plan.remove).push(name);
  }
  return plan;
}

export function planImages(
  listing: DockerListing,
  currentTag: string,
  { lastUsedMs, now }: Pick<ImageUses, "lastUsedMs" | "now">,
): ImageDecision[] {
  const used = (image: { ref: string; id: string }) =>
    listing.containers.some(
      (c) =>
        c.image === image.ref ||
        c.image.replace("sha256:", "").startsWith(image.id),
    );
  return listing.images
    .filter((image) => image.ref.startsWith(`${IMAGE_REPOSITORY}:`))
    .map((image) => {
      if (image.ref === currentTag)
        return { ref: image.ref, remove: false, reason: "the current tag" };
      if (used(image))
        return { ref: image.ref, remove: false, reason: "a container uses it" };
      const lastUse = lastUsedMs.get(image.ref);
      const since = lastUse ?? image.createdMs;
      const age = `${lastUse === undefined ? "created" : "last used"} ${formatAge(now - since)} ago${lastUse === undefined ? " and has no use record" : ""}`;
      return {
        ref: image.ref,
        remove: now - since > IMAGE_KEEP_AFTER_USE_MS,
        reason: age,
      };
    });
}

function formatAge(ms: number): string {
  const hours = ms / 3_600_000;
  return hours < 48
    ? `${Math.max(0, Math.round(hours))} h`
    : `${Math.round(hours / 24)} days`;
}

export function planTempFolders(
  entries: { name: string; mtimeMs: number }[],
  now: number,
): string[] {
  return entries
    .filter(
      (entry) =>
        TEMP_FOLDER.test(entry.name) &&
        now - entry.mtimeMs > TEMP_FOLDER_MAX_AGE_MS,
    )
    .map((entry) => entry.name);
}

export function diskGateMessage(
  command: string,
  freeBytes: number,
): string | undefined {
  if (freeBytes >= MIN_FREE_BYTES) return undefined;
  return `${command}: the disk has ${formatBytes(freeBytes)} free, and a run needs ${formatBytes(MIN_FREE_BYTES)}. Run \`pnpm e2e:gc\` to remove old e2e volumes, images and temp folders, then try again.`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}

const SIZE_UNITS: Record<string, number> = {
  B: 1,
  kB: 1e3,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
};
const DOCKER_SIZE = regex("^(?<count>[\\d.]+)(?<unit>B|kB|KB|MB|GB|TB)$");

export function parseDockerSize(text: string): number {
  const match = DOCKER_SIZE.exec(text.trim());
  if (!match) return 0;
  return Number(match.groups.count) * SIZE_UNITS[match.groups.unit]!;
}

export type Docker = (args: string[]) => string;

export const dockerCli: Docker = (args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function jsonLines<T>(text: string): T[] {
  return text ? text.split("\n").map((line) => JSON.parse(line) as T) : [];
}

export function readListing(docker: Docker): DockerListing {
  const names = docker([
    "volume",
    "ls",
    "--quiet",
    "--filter",
    `name=${WORKTREE_VOLUME_PREFIX}`,
  ])
    .split("\n")
    .filter((name) => name.startsWith(WORKTREE_VOLUME_PREFIX));
  const volumes =
    names.length === 0
      ? []
      : (
          JSON.parse(docker(["volume", "inspect", ...names])) as {
            Name: string;
            Labels: Record<string, string> | null;
          }[]
        ).map((v) => ({ name: v.Name, labels: v.Labels ?? {} }));
  const containers = jsonLines<{ Image: string; Mounts: string }>(
    docker(["ps", "--all", "--no-trunc", "--format", "json"]),
  ).map((c) => ({
    image: c.Image,
    mounts: c.Mounts ? c.Mounts.split(",") : [],
  }));
  const listed = jsonLines<{ Repository: string; Tag: string; ID: string }>(
    docker(["image", "ls", IMAGE_REPOSITORY, "--format", "json"]),
  );
  const refs = listed.map((i) => `${i.Repository}:${i.Tag}`);
  const created = new Map<string, number>();
  if (refs.length > 0)
    for (const image of JSON.parse(docker(["image", "inspect", ...refs])) as {
      RepoTags: string[] | null;
      Created: string;
    }[])
      for (const ref of image.RepoTags ?? [])
        created.set(
          ref,
          Temporal.Instant.from(image.Created).epochMilliseconds,
        );
  const images = listed.map((i, index) => ({
    ref: refs[index]!,
    id: i.ID,
    createdMs: created.get(refs[index]!) ?? 0,
  }));
  return { volumes, containers, images };
}

export function readDockerSizes(docker: Docker): Map<string, number> {
  const df = JSON.parse(docker(["system", "df", "-v", "--format", "json"])) as {
    Images: {
      Repository: string;
      Tag: string;
      Size: string;
      UniqueSize?: string;
    }[];
    Volumes: { Name: string; Size: string }[];
  };
  const sizes = new Map<string, number>();
  for (const v of df.Volumes) sizes.set(v.Name, parseDockerSize(v.Size));
  for (const i of df.Images)
    sizes.set(
      `${i.Repository}:${i.Tag}`,
      parseDockerSize(i.UniqueSize ?? i.Size),
    );
  return sizes;
}

export function removeDockerObject(
  docker: Docker,
  kind: "volume" | "image",
  name: string,
): string | undefined {
  try {
    docker([kind, "rm", name]);
    return undefined;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? error);
    if (/no such (?:volume|image)/i.test(stderr)) return undefined;
    return stderr.trim().split("\n")[0];
  }
}

export function ensureWorktreeVolume(
  docker: Docker,
  name: string,
  workspaceRoot: string,
): void {
  const existing = docker([
    "volume",
    "ls",
    "--quiet",
    "--filter",
    `name=${name}`,
  ]);
  if (existing.split("\n").includes(name)) return;
  docker([
    "volume",
    "create",
    "--label",
    `${WORKTREE_PATH_LABEL}=${workspaceRoot}`,
    name,
  ]);
}

export function startOfRunGc(
  docker: Docker,
  {
    currentTag,
    pathExists,
    uses,
  }: {
    currentTag: string;
    pathExists: (path: string) => boolean;
    uses: ImageUses;
  },
): string[] {
  const listing = readListing(docker);
  const plan = planVolumes(listing, { kind: "removed-worktrees", pathExists });
  const removed: string[] = [];
  for (const name of plan.remove)
    if (!removeDockerObject(docker, "volume", name)) removed.push(name);
  for (const { ref, remove } of planImages(listing, currentTag, uses))
    if (remove && !removeDockerObject(docker, "image", ref)) {
      removed.push(ref);
      uses.forget(ref);
    }
  return removed;
}

function imageUseFolder(stateDir: string): string {
  return join(stateDir, IMAGE_USE_FOLDER);
}

function imageUseFile(stateDir: string, ref: string): string {
  return join(imageUseFolder(stateDir), ref.slice(IMAGE_REPOSITORY.length + 1));
}

export function recordImageUse(stateDir: string, ref: string): void {
  mkdirSync(imageUseFolder(stateDir), { recursive: true });
  writeFileSync(imageUseFile(stateDir, ref), "");
}

export function readImageUses(stateDir: string): Map<string, number> {
  const folder = imageUseFolder(stateDir);
  const uses = new Map<string, number>();
  if (!existsSync(folder)) return uses;
  for (const name of readdirSync(folder)) {
    const stats = lstatSync(join(folder, name), { throwIfNoEntry: false });
    if (stats?.isFile()) uses.set(`${IMAGE_REPOSITORY}:${name}`, stats.mtimeMs);
  }
  return uses;
}

export function imageUses(stateDir: string, now: number): ImageUses {
  return {
    lastUsedMs: readImageUses(stateDir),
    forget: (ref) => rmSync(imageUseFile(stateDir, ref), { force: true }),
    now,
  };
}

export function freeDiskBytes(path: string): number {
  const stats = statfsSync(path);
  return stats.bavail * stats.bsize;
}

export function passDiskGate(command: string, workspaceRoot: string): void {
  if (process.env.GITHUB_ACTIONS) return;
  const message = diskGateMessage(command, freeDiskBytes(workspaceRoot));
  if (!message) return;
  console.error(
    `${message}\nReport this as blocked by the Disk Gate, not as a test failure. Exit ${EXIT_ADMISSION_BLOCKED}.`,
  );
  process.exit(EXIT_ADMISSION_BLOCKED);
}

export function listTempFolders(
  dir: string,
): { name: string; mtimeMs: number }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || !TEMP_FOLDER.test(entry.name)) return [];
    const stats = lstatSync(join(dir, entry.name), { throwIfNoEntry: false });
    return stats ? [{ name: entry.name, mtimeMs: stats.mtimeMs }] : [];
  });
}

export function folderBytes(path: string): number {
  const stats = lstatSync(path);
  if (!stats.isDirectory()) return stats.size;
  let total = 0;
  for (const name of readdirSync(path)) total += folderBytes(join(path, name));
  return total;
}

export function removeFolder(path: string): void {
  rmSync(path, { recursive: true, force: true });
}
