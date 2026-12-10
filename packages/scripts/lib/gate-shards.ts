import { relative } from "node:path";
import { $ } from "zx";

import { regex } from "@zotlit/config/regex";

export interface GateShard {
  index: number;
  total: number;
}

export const GATE_SHARD_FLAG = "--shard";
export const GATE_SHARD_TAG = "ci-shard-";
export const CI_SHARDS = 6;
export const CI_WORKFLOW = ".github/workflows/ci.yml";
export const SHIPPED_APPS = [
  "@zotlit/obsidian",
  "@zotlit/zotero",
  "@zotlit/reader",
] as const;

const SHARD = regex("^(?<index>[1-9]\\d*)/(?<total>[1-9]\\d*)$");

export function parseGateShard(value: string): GateShard | undefined {
  const groups = SHARD.exec(value)?.groups;
  if (!groups) return undefined;
  const index = Number(groups.index);
  const total = Number(groups.total);
  return index <= total && total <= CI_SHARDS ? { index, total } : undefined;
}

export function isLastShard({ index, total }: GateShard): boolean {
  return index === total;
}

export function shardTestArgs(
  shard: GateShard,
  { excluded = [] }: { excluded?: readonly string[] } = {},
): string[] {
  const exclusions = excluded.map((name) => `--filter=!${name}`);
  const tags = Array.from({ length: CI_SHARDS - 1 }, (_, at) => at + 1);
  const own = (tag: number) => ((tag - 1) % shard.total) + 1 === shard.index;
  if (!isLastShard(shard))
    return [
      "test",
      "test:eval-runtime",
      ...tags.filter(own).map((tag) => `--filter=${shardTag(tag)}`),
      ...exclusions,
    ];
  return [
    "test",
    "test:eval-runtime",
    ...tags
      .filter((tag) => !own(tag))
      .map((tag) => `--filter=!${shardTag(tag)}`),
    ...exclusions,
  ];
}

export async function linuxOnlyWorkspaces(root: string): Promise<string[]> {
  const [all, shipped] = await Promise.all([
    workspaces(root, []),
    workspaces(
      root,
      SHIPPED_APPS.flatMap((app) => ["--filter-prod", `${app}...`]),
    ),
  ]);
  const names = new Set(shipped.map(({ name }) => name));
  return all
    .filter(({ name }) => !names.has(name))
    .map(({ name, path }) => (relative(root, path) === "" ? "./" : name));
}

async function workspaces(
  root: string,
  filters: readonly string[],
): Promise<{ name: string; path: string }[]> {
  const { stdout } = await $({
    cwd: root,
    quiet: true,
  })`pnpm ls --recursive --depth=-1 --json ${filters}`;
  return JSON.parse(stdout) as { name: string; path: string }[];
}

function shardTag(index: number): string {
  return `tag:${GATE_SHARD_TAG}${index}`;
}
