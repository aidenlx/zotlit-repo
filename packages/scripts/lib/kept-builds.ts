import type { DeviceHost } from "#device-slot";
import { readFile, rename, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isErrnoException } from "#errno";

const REPO = join(import.meta.dirname, "../../..");
const NEXT = "origin/next";
const DAY_MS = 86_400_000;

type Run = DeviceHost["run"];

export interface BuildCommit {
  sha: string;
  dirty: boolean;
}

export interface KeptBuild {
  vault: string;
  id: string;
  kept: { by: string; reason: string; at: string; commit?: BuildCommit };
}

export type RecordedBuild = KeptBuild & { readAt?: string };

export interface KeptBuildRecord {
  builds: RecordedBuild[];
  lastReadAt: string;
}

export interface NextDistance {
  next: string;
  nextCommittedAt: number;
  behind: number | "not on next";
}

export type KeptBuildStatus = RecordedBuild & { distance?: NextDistance };

export async function readBuildCommit(
  folder: string,
  run: Run,
): Promise<BuildCommit | undefined> {
  const git = (...args: string[]) => run("git", ["-C", folder, ...args]);
  try {
    return {
      sha: (await git("rev-parse", "HEAD")).trim(),
      dirty: (await git("status", "--porcelain")) !== "",
    };
  } catch {
    return undefined;
  }
}

const recordFile = (slotDir: string) => join(slotDir, "kept-builds.json");

export async function readKeptBuilds(
  slotDir: string,
): Promise<KeptBuildRecord | undefined> {
  const file = recordFile(slotDir);
  try {
    return {
      builds: JSON.parse(await readFile(file, "utf8")) as RecordedBuild[],
      lastReadAt: (await stat(file)).mtime.toISOString(),
    };
  } catch (error) {
    if (isErrnoException(error, "ENOENT")) return undefined;
    throw error;
  }
}

export async function recordKeptBuilds(
  slotDir: string,
  {
    vault,
    builds,
    readAt,
  }: { vault: string; builds: readonly KeptBuild[]; readAt: string },
): Promise<void> {
  const others = ((await readKeptBuilds(slotDir))?.builds ?? []).filter(
    (build) => build.vault !== vault,
  );
  const file = recordFile(slotDir);
  const read = builds.map((build) => ({ ...build, readAt }));
  await writeFile(`${file}.new`, JSON.stringify([...others, ...read]));
  const time = Temporal.Instant.from(readAt).epochMilliseconds / 1000;
  await utimes(`${file}.new`, time, time);
  await rename(`${file}.new`, file);
}

export async function withDistance(
  build: RecordedBuild,
  run: Run,
): Promise<KeptBuildStatus> {
  const { commit } = build.kept;
  if (!commit) return build;
  const git = (...args: string[]) => run("git", ["-C", REPO, ...args]);
  const [next = "", seconds] = (
    await git("log", "-1", "--format=%H %ct", NEXT)
  ).split(" ");
  const counts = await git(
    "rev-list",
    "--left-right",
    "--count",
    `${commit.sha}...${next}`,
  ).catch(() => undefined);
  const [ahead, behind] = counts?.split("\t").map(Number) ?? [];
  return {
    ...build,
    distance: {
      next,
      nextCommittedAt: Number(seconds) * 1000,
      behind: ahead === 0 ? behind! : "not on next",
    },
  };
}

const short = (sha: string) => sha.slice(0, 9);

export function describeBuildCommit(
  { kept: { commit }, distance }: KeptBuildStatus,
  now: number,
): string {
  if (!commit || !distance) return "commit unknown";
  const { next, nextCommittedAt, behind } = distance;
  const place =
    behind === "not on next"
      ? behind
      : behind === 0
        ? "at next"
        : `${behind} ${behind === 1 ? "commit" : "commits"} behind next`;
  const day = Temporal.Instant.fromEpochMilliseconds(nextCommittedAt)
    .toString()
    .slice(0, 10);
  return [
    `commit ${short(commit.sha)}${commit.dirty ? " with uncommitted changes" : ""}`,
    `${place} (next is ${short(next)})`,
    ...(now - nextCommittedAt > DAY_MS
      ? [
          `but ${NEXT} on this Mac is of ${day}, so the build can be further behind: run git fetch`,
        ]
      : []),
  ].join(", ");
}

export function describeHoldTime(readAt: string): string {
  return `the hold of ${readAt.slice(0, 16).replace("T", " ")} UTC`;
}

export function describeKeptBuild(build: KeptBuildStatus, now: number): string {
  const read = build.readAt
    ? describeHoldTime(build.readAt)
    : "a hold of unknown time";
  return `Kept build, as of ${read}: ${build.id} in ${build.vault} since ${build.kept.at.slice(0, 10)}, ${describeBuildCommit(build, now)}`;
}
