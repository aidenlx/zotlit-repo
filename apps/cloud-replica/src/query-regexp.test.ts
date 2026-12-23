import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { dynamicRegExp } from "@zotlit/config/regex";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  copyDigest,
  nodeCopy,
  serveCase,
  syncToEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@2#1/scattered-edits";
const OBJECT = "library";

let server: WorkloadServer;
let worker: ReplicaWorker;
let node: Awaited<ReturnType<typeof nodeCopy>>;
let digest: Awaited<ReturnType<typeof copyDigest>>;

beforeAll(async () => {
  server = await startWorkloadServer();
  const served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  node = await nodeCopy(served);
  await advanceCase(server, CASE);
  await syncToEnd(worker, OBJECT, served);
  await node.sync();
  digest = await copyDigest(worker, OBJECT);
});

afterAll(async () => {
  await node?.[Symbol.asyncDispose]();
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

interface Answer {
  readonly ok: boolean;
  readonly diagnostic?: { readonly code: string; readonly message: string };
  readonly rows?: readonly { readonly values: Record<string, unknown> }[];
}

const query = async (args: CliArguments) =>
  JSON.parse(await worker.call<string>(OBJECT, "query", args)) as Answer;

describe("a pattern that backtracks without end in V8 answers", () => {
  test.each([
    ["B9", "/^(a|a)*\\1$/", 'it holds a backreference ("\\\\1")'],
    ["B11", "/^(?=(a+)+$)/", 'it holds a lookahead ("(?=(a+)+$)")'],
  ])(
    "%s %s answers unsupported-regexp with its rule",
    async (_name, pattern, rule) => {
      const answer = await query({
        filter: `${pattern}.matches("a".repeat(10000) + "!" + key)`,
        fields: '["key"]',
        limit: "1",
      });
      expect(answer).toMatchObject({
        ok: false,
        diagnostic: { code: "unsupported-regexp" },
      });
      expect(answer.diagnostic?.message).toContain(rule);
    },
  );
});

type Values = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** Where a pattern of the study selects no row of the fake corpus, a word or a count is changed so that it does. */
const ORDINARY: readonly [
  name: string,
  filter: string,
  selects: (row: Values) => boolean,
][] = [
  [
    "O1",
    "/^carbon /i.matches(title)",
    (row) => /^carbon /i.test(text(row["title"]) ?? ""),
  ],
  [
    "O2",
    'title.replace(/\\s+/g, "_").contains("_model_")',
    (row) =>
      text(row["title"])?.replaceAll(/\s+/g, "_").includes("_model_") ?? false,
  ],
  [
    "O3",
    'title.replace(/(\\w+), (\\w+)/, "$2 $1").startsWith("A")',
    (row) =>
      text(row["title"])
        ?.replace(dynamicRegExp("O3", String.raw`(\w+), (\w+)`, ""), "$2 $1")
        .startsWith("A") ?? false,
  ],
  [
    "O4",
    "title.split(/[:—]/, 2)[0].trim().length < 20",
    (row) => {
      const title = text(row["title"]);
      return (
        title !== null && (title.split(/[:—]/, 2)[0] ?? "").trim().length < 20
      );
    },
  ],
  [
    "O7",
    "/\\b(?:climate|carbon)\\b/i.matches(abstractNote)",
    (row) => /\b(?:climate|carbon)\b/i.test(text(row["abstractNote"]) ?? ""),
  ],
  [
    "O9",
    "/\\p{Script=Han}/u.matches(title)",
    (row) => /\p{Script=Han}/u.test(text(row["title"]) ?? ""),
  ],
  [
    "O13",
    "/(?<!\\w)model/i.matches(title)",
    (row) => /(?<!\w)model/i.test(text(row["title"]) ?? ""),
  ],
];

describe("an ordinary pattern selects the rows that the host's RegExp selects", () => {
  let every: readonly Values[];

  beforeAll(async () => {
    const rows: Values[] = [];
    for (;;) {
      const last = rows.at(-1)?.["key"];
      const answer = JSON.parse(
        await node.query({
          ...(last === undefined
            ? {}
            : { filter: `key > ${JSON.stringify(last)}` }),
          fields: '["key","title","abstractNote","DOI","volume"]',
          sort: "key",
          limit: "500",
        }),
      ) as Answer;
      expect(answer.diagnostic).toBeUndefined();
      if (answer.rows!.length === 0) break;
      rows.push(...answer.rows!.map((row) => row.values));
    }
    every = rows;
  });

  test.for(ORDINARY)("%s %s", async ([, filter, selects], { annotate }) => {
    const request = {
      filter,
      fields: '["key"]',
      sort: "key",
      limit: "all",
    };
    const expected = await node.query(request);
    const answer = JSON.parse(expected) as Answer;
    expect(answer).toMatchObject({ ok: true });
    const keys = every.filter(selects).map((row) => row["key"]);
    await annotate(`${keys.length} of ${every.length} rows`);
    expect(answer.rows!.map((row) => row.values["key"])).toEqual(keys);
    expect(await worker.call(OBJECT, "query", request)).toBe(expected);
  });
});

test("the copy is whole after each query", async () => {
  expect(await copyDigest(worker, OBJECT)).toEqual(digest);
});
