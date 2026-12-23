import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments, CostedAnswer } from "#interface.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const OBJECT = "library";

let server: WorkloadServer;
let worker: ReplicaWorker;

beforeAll(async () => {
  server = await startWorkloadServer();
  const served = await serveCase(server, "small@2#1/scattered-edits");
  worker = await startReplicaWorker({ api: served.baseUrl });
  await syncToEnd(worker, OBJECT, served);
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

let reads = 0;
async function costed(
  method: "query" | "values",
  args: CliArguments,
  id = `read-${++reads}`,
) {
  const { answer, cost } = await worker.call<CostedAnswer>(
    OBJECT,
    method,
    args,
    id,
    { cost: true },
  );
  return {
    text: answer,
    cost,
    answer: JSON.parse(answer) as {
      ok: boolean;
      returnedCount?: number;
      rows?: { values: { key: string } }[];
      diagnostic?: { code: string };
    },
  };
}

const storeRowsRead = async () =>
  (await worker.call<{ read: number }>(OBJECT, "rowCounts")).read;

test("the read that opens the copy counts the rows of the storage that it took", async () => {
  await worker.restart();
  await worker.call(OBJECT, "status");
  const before = await storeRowsRead();
  const first = await costed("query", { fields: '["key"]', limit: "all" });
  const taken = (await storeRowsRead()) - before;

  expect(first.cost.opened).toBe(true);
  expect(first.cost.chunksRead).toBeGreaterThan(0);
  expect(first.cost.chunksRead).toBeLessThanOrEqual(taken);

  const again = await costed("query", { fields: '["key"]', limit: "all" });
  expect(again.cost).toMatchObject({ opened: false, chunksRead: 0 });
});

test("the cost names the fields, the rows of the answer and at least each row of a scan", async () => {
  const all = await costed("query", { fields: '["key"]', limit: "all" });
  const items = all.answer.returnedCount!;
  const key = all.answer.rows![0]!.values.key;
  const byKey = await costed("query", { filter: `key == "${key}"` });
  const byYear = await costed("query", {
    filter: "date.year == 1000",
    sort: "title",
  });
  const byTitle = await costed("query", {
    filter: 'title.contains("no title has this")',
  });

  expect(byKey.cost).toMatchObject({
    from: "items",
    filter: ["key"],
    rowsReturned: 1,
  });
  expect(byYear.cost).toMatchObject({
    filter: ["date"],
    sort: ["title"],
    rowsReturned: 0,
  });
  expect(all.cost.rowsRead).toBeGreaterThanOrEqual(items);
  expect(byYear.cost.rowsRead).toBeGreaterThanOrEqual(items);
  expect(byTitle.cost.rowsRead).toBeGreaterThanOrEqual(items);
});

test("a read beside another one counts its own rows, and says that it was not alone", async () => {
  const args = { fields: '["key"]', limit: "all" };
  const alone = await costed("query", args);
  expect(alone.cost).not.toHaveProperty("beside");

  await worker.restart();
  await worker.call(OBJECT, "status");
  const before = await storeRowsRead();
  await worker.call(OBJECT, "holdReadsAfterCheck");
  const both = [
    costed("query", args),
    costed("query", { filter: 'title.contains("a")', limit: "all" }),
  ];
  await worker.call(OBJECT, "readHeld", 2);
  await worker.call(OBJECT, "releaseReads");
  const [first, second] = await Promise.all(both);
  const taken = (await storeRowsRead()) - before;
  expect(first!.cost).toMatchObject({
    beside: "read",
    rowsReturned: alone.cost.rowsReturned,
  });
  expect(second!.cost.beside).toBe("read");
  expect(first!.cost.chunksRead).toBeGreaterThan(0);
  expect(first!.cost.chunksRead + second!.cost.chunksRead).toBeLessThanOrEqual(
    taken,
  );
});

test("a query that stops at a limit keeps the cost that is known", async () => {
  const stopped = await costed("query", {
    filter: 'title.repeat(100).split("").reduce(acc + value, "").length < 0',
    sort: "date",
  });
  expect(stopped.answer.diagnostic?.code).toBe("query-time-limit");
  expect(stopped.cost).toMatchObject({ filter: ["title"], sort: ["date"] });
  expect(stopped.cost.rowsRead).toBeGreaterThan(0);
  expect(stopped.cost).not.toHaveProperty("rowsReturned");
});

test("a query that its caller cancels keeps the cost that is known", async () => {
  await worker.call(OBJECT, "holdReadsAfterCheck");
  const reading = costed("query", { filter: "date.year == 2010" }, "stopped");
  await worker.call(OBJECT, "readHeld");
  await worker.call(OBJECT, "cancel", "stopped");
  await worker.call(OBJECT, "releaseReads");
  const { answer, cost } = await reading;
  expect(answer.diagnostic?.code).toBe("query-time-limit");
  expect(cost).toMatchObject({ from: "items", librarySize: "1k to 10k" });
  expect(cost.rowsRead).toBeGreaterThan(0);
});

const SECRET = "zqsecret";
test.each<[string, "query" | "values", CliArguments]>([
  [
    "a query that runs",
    "query",
    {
      library: "all",
      filter: `title.contains("${SECRET}") || formula.${SECRET} == "${SECRET}"`,
      search: `author:${SECRET}`,
      fields: `["key","formula.${SECRET}"]`,
      formulas: JSON.stringify({ [SECRET]: `title + "${SECRET}"` }),
      sort: "title",
      limit: "1",
    },
  ],
  ...[
    "filter",
    "search",
    "fields",
    "sort",
    "group",
    "from",
    "library",
    "limit",
  ].map((name): [string, "query", CliArguments] => [
    `a query with a wrong ${name}`,
    "query",
    { [name]: name === "filter" ? `${SECRET} == "${SECRET}"` : SECRET },
  ]),
  ["a values read", "values", { kind: "tags", match: SECRET }],
  ["a values read of a wrong kind", "values", { kind: SECRET }],
])(
  "the cost of %s holds no text of its arguments",
  async (_name, method, args) => {
    const { cost } = await costed(method, args);
    expect(JSON.stringify(cost)).not.toContain(SECRET);
  },
);

test("a caller that asks for no cost gets the text of the answer alone", async () => {
  const args = { fields: '["key"]', limit: "2" };
  expect(await worker.call(OBJECT, "query", args)).toBe(
    (await costed("query", args)).text,
  );
});
