import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { SEARCH_SCHEMA } from "@zotlit/item-query";
import {
  guideCommands,
  unsupportedFeature,
} from "@zotlit/query-views/__fixtures__/item-query/guide-commands.ts";
import { verifyCloudCorrections } from "@zotlit/query-views/__fixtures__/item-query/recovery-matrix.ts";
import { supportsArgument } from "@zotlit/query-views/worker/item-query/advice.ts";
import {
  guideTopicNames,
  guideFor,
} from "@zotlit/query-views/worker/item-query/guide.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  guideMethods,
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
  (
    JSON.parse(answer) as {
      rows: { indexedKey: string; values: Record<string, unknown> }[];
    }
  ).rows;

async function firstRow(args: CliArguments) {
  return rows(await node.query({ ...args, limit: "1" }))[0]!.values;
}

test(
  "replays the recovery matrix on the cloud copy",
  () =>
    verifyCloudCorrections((args) =>
      worker.call<string>("library", "query", args),
    ),
  60_000,
);

test("the cloud recommends only inline results", async () => {
  const full = await worker.call<string>("library", "guide", {});
  expect(
    await worker.call<string>("library", "guide", { topic: "cancel" }),
  ).toContain("invalid-argument");
  const refused = JSON.parse(
    await worker.call<string>("library", "query", {
      limit: "2",
      output: "/absolute/path/items.json",
    }),
  ) as { diagnostic: { code: string } };
  expect(refused.diagnostic.code).toBe("export-unavailable");
  expect(full).toContain(`  ${refused.diagnostic.code}:`);
  expect
    .soft(full)
    .not.toMatch(
      /\b(?:exports?(?!-unavailable:)|cancel\w*|output|csv|tsv)\b/iu,
    );
  const reply = await worker.call<string>("library", "query", {
    sort: "title",
    limit: "all",
  });
  const { diagnostic } = JSON.parse(reply) as {
    diagnostic: { code: string; report: string[] };
  };
  expect(diagnostic.code).toBe("result-too-large");
  expect(diagnostic.report.join(" ")).not.toMatch(/output|export/iu);
});

test("the cloud can run the non-search examples as printed in the guide", async () => {
  const full = await worker.call<string>("library", "guide", {});
  for (const command of full.matchAll(/\bzotlit:[\w-]+/gu))
    expect(guideMethods.has(command[0]), command[0]).toBe(true);

  const search = await worker.call<string>("library", "guide", {
    topic: "search",
  });
  const ran = new Set<string>();
  for (const { line, command, args } of guideCommands(full)) {
    if (args.search !== undefined || search.includes(line)) continue;
    for (const key of Object.keys(args))
      expect(supportsArgument("none", key), line).toBe(true);
    const method = guideMethods.get(command);
    if (!method) throw new Error(line);
    const text = await worker.call<string>("library", method, args);
    if (method === "guide") {
      if (!full.includes(text)) throw new Error(line);
      continue;
    }
    const reply = JSON.parse(text) as { ok: boolean; warnings?: unknown[] };
    expect(reply.ok, line).toBe(true);
    expect(reply.warnings ?? [], line).toEqual([]);
    ran.add(method);
  }
  expect(ran).toEqual(new Set(["query", "values", "schema"]));
});

test("the full guide and each topic teach only searches that the cloud query can run", async () => {
  const guide = (args: CliArguments) =>
    worker.call<string>("library", "guide", args);
  const full = await guide({});
  const search = await guide({ topic: "search" });
  for (const topic of guideTopicNames("none")) {
    const section = await guide({ topic });
    expect(full.includes(section), topic).toBe(true);
  }
  expect(full).toBe(guideFor({ wordSearch: "none" })(null));
  expect(unsupportedFeature("none", full)).toBeUndefined();
  for (const { name } of SEARCH_SCHEMA.keys)
    expect(search.includes(`${name}:`), name).toBe(true);
  const items = rows(
    await worker.call<string>("library", "query", {
      fields: "title,itemType,date.year",
      limit: "all",
    }),
  );
  const model = ({ values }: (typeof items)[number]) =>
    /model/iu.test(String(values.title));
  const expected = [
    items.filter(model),
    items.filter(({ values }) => values.itemType === "journalArticle"),
    items.filter(
      (item) => model(item) && Number(item.values["date.year"]) >= 2000,
    ),
  ];
  const commands = [...guideCommands(full)].filter(
    ({ line, args }) => args.search !== undefined || search.includes(line),
  );
  expect(commands).toHaveLength(expected.length);
  for (const [index, { line, args }] of commands.entries()) {
    const reply = JSON.parse(
      await worker.call<string>("library", "query", args),
    ) as { rows: { indexedKey: string }[] };
    expect(reply, line).toMatchObject({
      ok: true,
      warnings: [],
      ...(args.search && { search: { terms: [], indexes: [] } }),
    });
    expect(
      reply.rows.map((row) => row.indexedKey),
      line,
    ).toEqual(expected[index]!.slice(0, 100).map((row) => row.indexedKey));
  }
});

test.each([
  [
    { search: "type:journalArticle OR" },
    "search-hint",
    "search='type:journalArticle'",
  ],
  [
    { search: "type:journalArticle && year:2020" },
    "search-hint",
    "search='type:journalArticle year:2020'",
  ],
  [
    { search: "type:journalArticle OR year:2020" },
    "invalid-search",
    "same key",
  ],
  [
    { fields: "formula.x", formulas: '{"x":"match.colorName"}' },
    "invalid-filter",
    "formula",
  ],
  [
    { from: "annotations", search: "model" },
    "search-incomplete",
    "item.title.icontains",
  ],
  [{ search: "model" }, "search-incomplete", "title.icontains"],
  [
    { search: "type:journalArticle", fields: "title,matches" },
    "matches-without-search",
    "fields",
  ],
  [{ sort: "relevance" }, "relevance-without-search", "sort"],
  [{ filter: 'match.colorName == "red"' }, "match-without-search", "filter"],
  [{ search: "memory OR type:book" }, "invalid-search", "No correction"],
  [{ search: "" }, "invalid-search", "No correction"],
  [{ search: "year:wrong" }, "invalid-search", "No correction"],
  [{ search: "tag:not-a-tag" }, "unknown-search-value", "No correction"],
  [{ group: "matches" }, "unknown-field", "group"],
  [{ format: "csv" }, "invalid-argument", "No correction"],
] as const)(
  "the cloud gives a supported recovery for %o",
  async (args, code, action) => {
    const reply = JSON.parse(
      await worker.call<string>("library", "query", args),
    ) as {
      diagnostic?: { code: string; hint: string; report: string[] };
      warnings?: { code: string; hint: string; report: string[] }[];
    };
    const messages = reply.warnings ?? [reply.diagnostic!];
    expect(messages).toHaveLength(1);
    for (const message of messages) {
      expect(message.code).toBe(code);
      expect(message.hint).toContain(action);
      expect(message.report.at(-1)).toBe(message.hint);
      expect(
        unsupportedFeature("none", message.report.join(" ")),
      ).toBeUndefined();
    }
  },
);

test.each([
  { fields: "title,matchCount" },
  {
    sort: '[{"field":"key","direction":"des"},{"field":"dateModified","direction":"as"},{"field":"relevance","direction":"asc"}]',
  },
  { sort: "tytle,relevance" },
  {
    sort: '[{"field":"key","direction":"des"},{"field":"relevance","direction":"asc"}]',
  },
  { fields: "title,matches", sort: '[{"field":"key","direction":"des"}]' },
])("runs the complete correction on the cloud copy for %o", async (params) => {
  const args = {
    from: "annotations",
    search: "type:journalArticle",
    ...params,
  };
  const { diagnostic } = JSON.parse(
    await worker.call<string>("library", "query", args),
  ) as { diagnostic: { suggestions: string[]; report: string[] } };
  expect(diagnostic.suggestions).toHaveLength(1);
  expect(
    unsupportedFeature("none", diagnostic.report.join(" ")),
  ).toBeUndefined();
  for (const suggestion of diagnostic.suggestions) {
    const [correction] = guideCommands(`obsidian zotlit:query ${suggestion}`);
    const reply = await worker.call<string>("library", "query", {
      ...args,
      ...correction!.args,
    });
    expect(JSON.parse(reply)).toMatchObject({ ok: true, warnings: [] });
    expect(rows(reply).length).toBeGreaterThan(0);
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
