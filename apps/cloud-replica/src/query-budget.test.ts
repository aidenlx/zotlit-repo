import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { nodeCopy, serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import { QUERY_TIME_LIMIT_MS } from "#limits.ts";

const CASE = "small@2#1/scattered-edits";
const OBJECT = "library";
/** Before the stop, H8 gave no answer in 180 s on 56,500 items. */
const BOUND_MS = 30_000;
const STATUS_BOUND_MS = 5_000;

let server: WorkloadServer;
let worker: ReplicaWorker;
let node: Awaited<ReturnType<typeof nodeCopy>>;

beforeAll(async () => {
  server = await startWorkloadServer();
  const served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  node = await nodeCopy(served);
  await syncToEnd(worker, OBJECT, served);
  await node.sync();
});

afterAll(async () => {
  await node?.[Symbol.asyncDispose]();
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

interface Answer {
  readonly ok: boolean;
  readonly diagnostic?: {
    readonly code: string;
    readonly message: string;
    readonly hint?: string;
  };
}

async function timed(args: CliArguments) {
  const started = performance.now();
  const answer = worker.call<string>(OBJECT, "query", {
    fields: '["key"]',
    library: "all",
    ...args,
  });
  const status = worker
    .call<{ state: string }>(OBJECT, "status")
    .then((value) => ({ value, ms: performance.now() - started }));
  const answered = JSON.parse(await answer) as Answer;
  const ms = performance.now() - started;
  const { value, ms: statusMs } = await status;
  return { answer: answered, status: value, ms, statusMs };
}

const STOPPED: readonly [name: string, filter: string][] = [
  ["H4", 'title.repeat(100).split("").reduce(acc + value, "").length < 0'],
  ["H8", 'title.repeat(1000).split("").reduce(acc + value, "").length < 0'],
  ["map", 'title.repeat(1000).split("").map(value + "x").length < 0'],
  ["sort", 'title.repeat(1000).split("").sort().length < 0'],
  ["unique", 'title.repeat(100).split("").map(index).unique().length < 0'],
  ["regexp", '("ab".repeat(5000) + key).replace(/(a)|b.*c/g, "").length < 0'],
];

function expectTimeLimit(answer: Answer, limitMs: number): void {
  expect(answer.ok).toBe(false);
  expect(answer.diagnostic?.code).toBe("query-time-limit");
  expect(answer.diagnostic?.message).toContain(`within ${limitMs / 1000} s`);
  expect(answer.diagnostic?.hint).toContain("Narrow the query");
}

describe("a query that does more work than the limit of the object", () => {
  test.each(STOPPED)(
    "%s answers query-time-limit within the bound, and status() answers",
    async (_name, filter) => {
      const { answer, status, ms } = await timed({ filter });
      expect(ms).toBeLessThan(BOUND_MS);
      expect(status.state).toBe("ready");
      expectTimeLimit(answer, QUERY_TIME_LIMIT_MS);
    },
  );
});

describe("a query that reads past the time limit of the object", () => {
  afterAll(() => worker.call(OBJECT, "queryWithin", QUERY_TIME_LIMIT_MS));

  test("stops at a yield after its statements and answers query-time-limit", async () => {
    await worker.call(OBJECT, "queryWithin", 0);
    const { answer, status, statusMs } = await timed({
      fields: '["key","title","creators","tags","collections"]',
      limit: "all",
    });
    expectTimeLimit(answer, 0);
    expect(status.state).toBe("ready");
    expect(statusMs).toBeLessThan(STATUS_BOUND_MS);
  });
});

const BOUNDED: readonly [name: string, args: CliArguments][] = [
  ["H1", { filter: 'title.slice(0, 50).repeat(10000).contains("zzzz")' }],
  [
    "text",
    { filter: 'title.slice(0, 50).repeat(20000).lower().contains("zzzz")' },
  ],
  [
    "H5",
    { filter: 'title.repeat(5).split("").map(index).unique().length < 0' },
  ],
  [
    "H6",
    {
      filter: 'title.repeat(100).split("").map(index).unique().length < 0',
      limit: "1",
    },
  ],
  [
    "H7",
    {
      filter: 'title.repeat(300).split("").map(index).unique().length < 0',
      limit: "1",
    },
  ],
];

test.each(BOUNDED)("%s answers within the bound", async (_name, args) => {
  const { answer, ms } = await timed(args);
  expect(ms).toBeLessThan(BOUND_MS);
  expect(
    answer.ok || answer.diagnostic?.code === "query-time-limit",
    answer.diagnostic?.message,
  ).toBe(true);
});

const ORDINARY: readonly [name: string, args: CliArguments][] = [
  ["N0", { filter: 'title.contains("model")' }],
  ["H2", { sort: "title,-date,publicationTitle", limit: "100" }],
  [
    "H3",
    {
      filter:
        'title.lower().contains("zzq") || abstractNote.lower().contains("zzq") || publicationTitle.lower().contains("zzq") || creators.contains("zzq") || tags.contains("zzq") || collections.contains("zzq") || DOI.contains("zzq") || extra.contains("zzq")',
    },
  ],
];

test.each(ORDINARY)(
  "%s answers with the rows of the copy in Node",
  async (_name, args) => {
    const { answer } = await timed({ ...args, limit: args.limit ?? "all" });
    expect(answer.ok, answer.diagnostic?.message).toBe(true);
    expect(answer).toEqual(
      JSON.parse(
        await node.query({
          fields: '["key"]',
          library: "all",
          ...args,
          limit: args.limit ?? "all",
        }),
      ),
    );
  },
);
