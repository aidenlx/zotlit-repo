import { gt, inc, prerelease, valid } from "semver";

import type { PackProduct, ReleaseLine } from "./lines.ts";
import { PACKS, releaseLine } from "./lines.ts";

declare const greaterThanCurrent: unique symbol;

export type NextVersion = string & { readonly [greaterThanCurrent]: true };

export function nextVersion(
  current: string,
  version: string | null,
): NextVersion | null {
  const next = valid(version);
  return next !== null && gt(next, current) ? (next as NextVersion) : null;
}

export const BUMP_KINDS = [
  "patch",
  "minor",
  "major",
  "prepatch",
  "preminor",
  "premajor",
  "prerelease",
] as const;

export type BumpKind = (typeof BUMP_KINDS)[number];

export const STABLE_ONLY_BUMPS: readonly BumpKind[] = ["patch", "prepatch"];

export function preidOf(current: string): string {
  return prerelease(current)?.[0]?.toString() ?? "beta";
}

export function bumpOptions(
  current: string,
  line?: ReleaseLine,
): { kind: BumpKind; version: NextVersion }[] {
  const hidden = new Set<BumpKind>(
    prerelease(current) !== null ? STABLE_ONLY_BUMPS : [],
  );
  return BUMP_KINDS.filter((kind) => !hidden.has(kind)).flatMap((kind) => {
    const version = nextVersion(current, inc(current, kind, preidOf(current)));
    return version && (line === undefined || releaseLine(version) === line)
      ? [{ kind, version }]
      : [];
  });
}

export function lineConflict(
  next: { readonly obsidian?: string } & Partial<Record<PackProduct, string>>,
): string | null {
  const { obsidian } = next;
  if (obsidian === undefined) return null;
  const line = releaseLine(obsidian);
  for (const pack of Object.keys(PACKS) as PackProduct[]) {
    const version = next[pack];
    if (version === undefined || releaseLine(version) === line) continue;
    return `The ${PACKS[pack]} version ${version} is on the ${releaseLine(version)} line, and the ZotLit version ${obsidian} is on the ${line} line. A release of both takes the pack on ZotLit's line: give the pack a ${line === "beta" ? "pre-release" : "stable"} version.`;
  }
  return null;
}

export function resolveVersionSpec(
  current: string,
  spec: string,
): NextVersion | null {
  const offered = bumpOptions(current).find(({ kind }) => kind === spec);
  return offered ? offered.version : nextVersion(current, spec);
}
