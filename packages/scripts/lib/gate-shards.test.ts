import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { $ } from "zx";

import {
  CI_SHARDS,
  CI_WORKFLOW,
  linuxOnlyWorkspaces,
  parseGateShard,
  shardTestArgs,
} from "./gate-shards.ts";
import { getWorkspaceRoot } from "./package-roots.ts";

const root = await getWorkspaceRoot(import.meta.dirname);

describe("parseGateShard", () => {
  it.each([
    ["1/3", { index: 1, total: 3 }],
    ["3/3", { index: 3, total: 3 }],
  ])("reads %s", (value, shard) => {
    expect(parseGateShard(value)).toEqual(shard);
  });

  it.each(["0/3", "4/3", `1/${CI_SHARDS + 1}`, "1", "1/0", "1/3x", ""])(
    "refuses %j",
    (value) => {
      expect(parseGateShard(value)).toBeUndefined();
    },
  );
});

async function scheduledTests(args: readonly string[]): Promise<string[]> {
  const { stdout } = await $({
    cwd: root,
    quiet: true,
  })`pnpm exec turbo run ${args} --dry=json`;
  const { tasks } = JSON.parse(stdout) as {
    tasks: { taskId: string; command: string }[];
  };
  return tasks
    .filter(({ command }) => command !== "<NONEXISTENT>")
    .map(({ taskId }) => taskId)
    .filter((id) => id.endsWith("#test") || id === "//#test:eval-runtime");
}

describe("the shards of the CI tests", () => {
  const { jobs } = parse(readFileSync(join(root, CI_WORKFLOW), "utf8")) as {
    jobs: { test: { strategy: { matrix: { shard: number[] } } } };
  };
  const total = jobs.test.strategy.matrix.shard.length;

  it(
    "run each test task of the workspace in one shard, and leave no shard empty",
    { timeout: 30_000 },
    async () => {
      const [all, ...shards] = await Promise.all([
        scheduledTests(["test", "test:eval-runtime"]),
        ...jobs.test.strategy.matrix.shard.map((index) =>
          scheduledTests(shardTestArgs({ index, total })),
        ),
      ]);

      expect(total).toBe(CI_SHARDS);
      expect(shards.flat().toSorted()).toEqual(all.toSorted());
      expect(shards.filter((tests) => tests.length === 0)).toEqual([]);
    },
  );

  it(
    "run each test task of the workspace in one of the three shards of the Nightly Test Run",
    { timeout: 30_000 },
    async () => {
      const [all, ...shards] = await Promise.all([
        scheduledTests(["test", "test:eval-runtime"]),
        ...[1, 2, 3].map((index) =>
          scheduledTests(shardTestArgs({ index, total: 3 })),
        ),
      ]);

      expect(shards.flat().toSorted()).toEqual(all.toSorted());
      expect(shards.filter((tests) => tests.length === 0)).toEqual([]);
    },
  );
});

describe("the shipped code", () => {
  it(
    "runs each of its test tasks in one of three shards, leaves no shard empty, and leaves the other workspaces to Linux",
    { timeout: 30_000 },
    async () => {
      const linuxOnly = await linuxOnlyWorkspaces(root);
      const indexes = [1, 2, 3];
      const [all, ...shards] = await Promise.all([
        scheduledTests([
          "test",
          "test:eval-runtime",
          ...linuxOnly.map((name) => `--filter=!${name}`),
        ]),
        ...indexes.map((index) =>
          scheduledTests(
            shardTestArgs(
              { index, total: indexes.length },
              { excluded: linuxOnly },
            ),
          ),
        ),
      ]);

      expect(linuxOnly).toEqual(
        expect.arrayContaining([
          "./",
          "@zotlit/docs",
          "@zotlit/e2e",
          "@zotlit/resources",
          "@zotlit/scripts",
        ]),
      );
      expect(linuxOnly).not.toContain("@zotlit/obsidian");
      expect(all).toEqual(
        expect.arrayContaining([
          "@zotlit/obsidian#test",
          "@zotlit/reader#test",
          "@zotlit/resource-pack#test",
          "@zotlit/zotero#test",
        ]),
      );
      expect(
        all.filter(
          (id) =>
            id.startsWith("//#") ||
            linuxOnly.some((name) => id.startsWith(`${name}#`)),
        ),
      ).toEqual([]);
      expect(shards.flat().toSorted()).toEqual(all.toSorted());
      expect(shards.filter((tests) => tests.length === 0)).toEqual([]);
    },
  );
});
