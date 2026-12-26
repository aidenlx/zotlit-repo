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
  () => verifyCloudCorrections((args) => worker.read("library", "query", args)),
  60_000,
);

test("the cloud recommends only inline results", async () => {
  const full = await worker.read("library", "guide", {});
  expect(await worker.read("library", "guide", { topic: "cancel" })).toContain(
    "invalid-argument",
  );
  const refused = JSON.parse(
    await worker.read("library", "query", {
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
  const reply = await worker.read("library", "query", {
    sort: "title",
    limit: "all",
  });
  const { diagnostic } = JSON.parse(reply) as {
    diagnostic: { code: string; report: string[] };
  };
  expect(diagnostic.code).toBe("result-too-large");
  expect(diagnostic.report.join(" ")).not.toMatch(/output|export/iu);
  expect(await worker.read("library", "guide", { topic: "results" })).toMatch(
    /result-too-large: Request fewer fields, add a filter or reduce the\s+limit/u,
  );
  expect(
    JSON.parse(
      await worker.read("library", "query", {
        sort: "title",
        limit: "all",
        fields: "key",
      }),
    ),
  ).toMatchObject({ ok: true });
});

test("the cloud can run the non-search examples as printed in the guide", async () => {
  const full = await worker.read("library", "guide", {});
  for (const command of full.matchAll(/\bzotlit:[\w-]+/gu))
    expect(guideMethods.has(command[0]), command[0]).toBe(true);

  const search = await worker.read("library", "guide", {
    topic: "search",
  });
  const ran = new Set<string>();
  for (const { line, command, args } of guideCommands(full)) {
    if (args.search !== undefined || search.includes(line)) continue;
    for (const key of Object.keys(args))
      expect(supportsArgument("cloud", key), line).toBe(true);
    const method = guideMethods.get(command);
    if (!method) throw new Error(line);
    const text = await worker.read("library", method, args);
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

test("each topic is a part of the full guide of the cloud", async () => {
  const guide = (args: CliArguments) => worker.read("library", "guide", args);
  const full = await guide({});
  expect(full).toBe(guideFor("cloud")(null));
  expect(unsupportedFeature("cloud", full)).toBeUndefined();
  for (const topic of guideTopicNames("cloud"))
    expect(full.includes(await guide({ topic })), topic).toBe(true);
  const search = await guide({ topic: "search" });
  for (const { name } of SEARCH_SCHEMA.keys)
    expect(search.includes(`${name}:`), name).toBe(true);
});

test.each([
  [
    { search: "type:journalArticle OR" },
    "search-hint",
    ["search='type:journalArticle'"],
  ],
  [
    { search: "type:journalArticle && year:2020" },
    "search-hint",
    ["search='type:journalArticle year:2020'"],
  ],
  [{ search: "type:journalArticle OR year:2020" }, "invalid-search", []],
  [
    { fields: "formula.x", formulas: '{"x":"match.colorName"}' },
    "invalid-filter",
    [],
  ],
  [
    { search: "type:journalArticle", fields: "title,matches" },
    "matches-without-search",
    ["fields='[\"title\"]'"],
  ],
  [{ sort: "relevance" }, "relevance-without-search", ["sort='[]'"]],
  [{ filter: 'match.colorName == "red"' }, "match-without-search", []],
  [{ search: "memory OR type:book" }, "invalid-search", []],
  [{ search: "" }, "invalid-search", []],
  [{ search: "year:wrong" }, "invalid-search", []],
  [{ search: "tag:not-a-tag" }, "unknown-search-value", []],
  [{ group: "matches" }, "unknown-field", []],
  [{ format: "csv" }, "invalid-argument", []],
])(
  "the cloud gives a supported recovery for %o",
  async (args, code, suggestions) => {
    const reply = JSON.parse(await worker.read("library", "query", args)) as {
      diagnostic?: { code: string; suggestions: string[] };
      warnings?: { code: string; suggestions: string[] }[];
    };
    expect(reply.warnings ?? [reply.diagnostic]).toMatchObject([
      { code, suggestions },
    ]);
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
    await worker.read("library", "query", args),
  ) as { diagnostic: { suggestions: string[] } };
  expect(diagnostic.suggestions).toHaveLength(1);
  for (const suggestion of diagnostic.suggestions) {
    const [correction] = guideCommands(`obsidian zotlit:query ${suggestion}`);
    const reply = await worker.read("library", "query", {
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
    expect(await worker.read("library", "query", request)).toBe(expected);
  });

  describe.skipIf(hostLibrary() === null)("with a word search", () => {
    test("each search example of the guide", async () => {
      const search = await worker.read("library", "guide", { topic: "search" });
      const examples = [...guideCommands(search)];
      expect(examples.length).toBeGreaterThan(20);
      await worker.call("library", "startPdfTexts");
      for (const { line, args } of examples) {
        const answer = await worker.read("library", "query", args);
        expect(answer, line).toBe(await node.query(args));
        const { ok, warnings } = JSON.parse(answer) as {
          ok: boolean;
          warnings: { code: string }[];
        };
        expect(ok, line).toBe(true);
        for (const { code } of warnings)
          expect(code, line).toBe("unknown-search-value");
      }
    });

    test.each([
      ["surveillance", ["abstract", "annotation", "item", "note"]],
      ["研究", ["annotation", "item", "note"]],
      ["电子化", ["annotation", "item", "note"]],
    ])("%s finds a match in each of %j", async (search, kinds) => {
      const args = {
        search,
        library: "all",
        fields: "matches",
        limit: "all",
      };
      const answer = await worker.read("library", "query", args);
      expect(answer).toBe(await node.query(args));
      expect(JSON.parse(answer)).toMatchObject({ ok: true, warnings: [] });
      const matches = rows(answer).flatMap(
        ({ values }) => values.matches as { kind: string }[],
      );
      expect([...new Set(matches.map(({ kind }) => kind))].toSorted()).toEqual(
        kinds,
      );
    });
  });

  test
    .skipIf(hostLibrary() === null)
    .each(['"研究"', "model", "bayesian OR learning"])(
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
  ])("values %o", async (args) => {
    const expected = await node.values(args);
    expect(JSON.parse(expected)).toMatchObject({ ok: true });
    expect(await worker.read("library", "values", args)).toBe(expected);
  });

  test("schema", async () => {
    const expected = await node.schema({});
    expect(JSON.parse(expected)).toMatchObject({ ok: true });
    expect(await worker.read("library", "schema", {})).toBe(expected);
  });
});
