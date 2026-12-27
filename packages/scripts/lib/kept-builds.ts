import type { DeviceHost } from "#device-slot";
import { readFile, rename, writeFile } from "node:fs/promises";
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

/** A plugin build that install.mjs keep leaves in a vault of a phone after its hold. */
export interface KeptBuild {
  vault: string;
  id: string;
  kept: { by: string; reason: string; at: string; commit?: BuildCommit };
}

export interface NextDistance {
  next: string;
  nextCommittedAt: number;
  /** Undefined when the commit of the build is not on next. */
  behind?: number;
}

export type KeptBuildStatus = KeptBuild & { distance?: NextDistance };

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

/** The kept builds of each vault, as the last hold with that vault open found them; undefined when no hold recorded them. */
export async function readKeptBuilds(
  slotDir: string,
): Promise<KeptBuild[] | undefined> {
  const text = await readFile(recordFile(slotDir), "utf8").catch(
    (error: unknown) => {
      if (isErrnoException(error, "ENOENT")) return undefined;
      throw error;
    },
  );
  return text === undefined ? undefined : (JSON.parse(text) as KeptBuild[]);
}

export async function recordKeptBuilds(
  slotDir: string,
  vault: string,
  builds: readonly KeptBuild[],
): Promise<void> {
  const others = ((await readKeptBuilds(slotDir)) ?? []).filter(
    (build) => build.vault !== vault,
  );
  const file = recordFile(slotDir);
  await writeFile(`${file}.new`, JSON.stringify([...others, ...builds]));
  await rename(`${file}.new`, file);
}

/** Reads the local ref of next and fetches nothing. */
export async function withDistance(
  build: KeptBuild,
  run: Run,
): Promise<KeptBuildStatus> {
  const { commit } = build.kept;
  if (!commit) return build;
  const git = (...args: string[]) => run("git", ["-C", REPO, ...args]);
  const [next = "", seconds] = (
    await git("log", "-1", "--format=%H %ct", NEXT)
  ).split(" ");
  const [ahead, behind] = (
    await git(
      "rev-list",
      "--left-right",
      "--count",
      `${commit.sha}...${next}`,
    ).catch(() => "")
  )
    .split("\t")
    .map(Number);
  return {
    ...build,
    distance: {
      next,
      nextCommittedAt: Number(seconds) * 1000,
      ...(ahead === 0 ? { behind } : {}),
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
    behind === undefined
      ? "not on next"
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

export function describeKeptBuild(build: KeptBuildStatus, now: number): string {
  return `${build.id} in ${build.vault} since ${build.kept.at.slice(0, 10)}, ${describeBuildCommit(build, now)}`;
}
