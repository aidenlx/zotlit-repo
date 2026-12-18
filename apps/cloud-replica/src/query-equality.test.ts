import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { regex } from "@zotlit/config/regex";
import { SEARCH_SCHEMA } from "@zotlit/item-query";
import { GUIDE_TOPIC_NAMES } from "@zotlit/query-views/worker/item-query/guide.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  nodeCopy,
  serveCase,
  syncToEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@2#1/scattered-edits";

let server: WorkloadServer;
let worker: ReplicaWorker;
let node: Awaited<ReturnType<typeof nodeCopy>>;

beforeAll(async () => {
  server = await startWorkloadServer();
  const served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  node = await nodeCopy(served);
  await advanceCase(server, CASE);
  await syncToEnd(worker, "library", served);
  await node.sync();
});

afterAll(async () => {
  await node?.[Symbol.asyncDispose]();
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

const rows = (answer: string) =>
  (JSON.parse(answer) as { rows: { values: Record<string, unknown> }[] }).rows;

async function firstRow(args: CliArguments) {
  return rows(await node.query({ ...args, limit: "1" }))[0]!.values;
}

test("the full guide and each topic teach only searches that the cloud query can run", async () => {
  const guide = (args: CliArguments) =>
    worker.call<string>("library", "guide", args);
  const full = await guide({});
  const advice =
    /^(?:WORDS|MATCHES|ORDER)\b|search takes words|matchCount|relevance|search\.indexes|windows? of (?:the newest )?matches|search-hint|with a search each match of its window/mu;
  let search = "";
  for (const topic of GUIDE_TOPIC_NAMES) {
    const section = await guide({ topic });
    expect(full.includes(section), topic).toBe(true);
    expect
      .soft(advice.exec(section.replaceAll(/\n +/gu, " "))?.[0], topic)
      .toBeUndefined();
    if (topic === "search") search = section;
  }
  for (const { name } of SEARCH_SCHEMA.keys)
    expect(search.includes(`${name  }:`), name).toBe(true);
  const examples = full
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.startsWith("obsidian zotlit:query ") &&
        (search.includes(line) || line.includes(" search=")),
    );
  expect(examples.some((line) => line.includes(" search="))).toBe(true);
  expect
    .soft(examples.some((line) => line.includes("title.icontains(")))
    .toBe(true);
  for (const line of examples) {
    const args: Record<string, string> = {};
    const parameter = regex(" ([\\w-]+)=('[^']*'|\\S+)", "gu");
    for (
      let match = parameter.exec(line);
      match;
      match = parameter.exec(line)
    ) {
      const [, key, value] = match;
      args[key] = value.startsWith("'") ? value.slice(1, -1) : value;
    }
    const reply = JSON.parse(
      await worker.call<string>("library", "query", args),
    ) as {
      rows?: unknown[];
      groups?: unknown[];
    };
    expect.soft(reply, line).toMatchObject({
      ok: true,
      warnings: [],
      ...(args.search && { search: { terms: [], indexes: [] } }),
    });
    expect
      .soft((reply.rows ?? reply.groups ?? []).length, line)
      .toBeGreaterThan(0);
  }
});

describe("the cloud copy answers as the Node driver does", () => {
  test.each<[string, () => Promise<CliArguments>]>([
    [
      "a record by key",
      async () => {
        const { key } = await firstRow({ fields: '["key"]' });
        return {
          filter: `key == "${String(key)}"`,
          fields: '["key","title","creators","tags","collections","date"]',
        };
      },
    ],
    [
      "a tag filter",
      async () => {
        const { tags } = await firstRow({
          filter: "tags.length > 0",
          fields: '["tags"]',
        });
        const tag = (tags as { name: string }[])[0]!.name;
        return {
          filter: `tags.contains(${JSON.stringify(tag)})`,
          fields: '["key","tags"]',
          limit: "all",
        };
      },
    ],
    [
      "a title that contains an English word",
      async () => ({
        filter: 'title.icontains("model")',
        fields: '["key","title"]',
        sort: "key",
        limit: "all",
      }),
    ],
    [
      "a title that contains Chinese words",
      async () => ({
        filter: 'title.contains("研究") || title.contains("社会")',
        fields: '["key","title"]',
        sort: "key",
        limit: "all",
      }),
    ],
    ["a sorted page", async () => ({ sort: "-date,title", limit: "20" })],
    [
      "attachments",
      async () => ({ from: "attachments", sort: "key", limit: "all" }),
    ],
    [
      "annotations",
      async () => ({ from: "annotations", sort: "key", limit: "50" }),
    ],
  ])("query: %s", async (_name, args) => {
    const request = await args();
    const expected = await node.query(request);
    expect(JSON.parse(expected)).toMatchObject({ ok: true });
    expect(rows(expected).length).toBeGreaterThan(0);
    expect(await worker.call("library", "query", request)).toBe(expected);
  });

  test("the Chinese words match records", async () => {
    expect(
      rows(
        await node.query({
          filter: 'title.contains("研究") || title.contains("社会")',
          limit: "all",
        }),
      ).length,
    ).toBeGreaterThan(0);
  });

  test
    .skipIf(hostLibrary() === null)
    .each(['"研究"', '"社会"', "model", '"東アジア"', "bayesian OR learning"])(
    "the full-text index finds %s",
    async (match) => {
      const expected = await node.search(match);
      expect(expected?.length).toBeGreaterThan(0);
      expect(await worker.call("library", "search", match)).toEqual(expected);
    },
  );

  test.each<CliArguments>([
    { kind: "tags", limit: "all" },
    { kind: "collections", library: "all", limit: "all" },
    { kind: "tags", match: "a" },
  ])("values %o", async (args) => {
    const expected = await node.values(args);
    expect(JSON.parse(expected)).toMatchObject({ ok: true });
    expect(await worker.call("library", "values", args)).toBe(expected);
  });

  test.each<CliArguments>([{}, { from: "annotations" }])(
    "schema %o",
    async (args) => {
      const expected = await node.schema(args);
      expect(JSON.parse(expected)).toMatchObject({ ok: true });
      expect(await worker.call("library", "schema", args)).toBe(expected);
    },
  );
});
