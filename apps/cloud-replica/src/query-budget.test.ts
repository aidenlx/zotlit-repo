import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { QueryStatements } from "#__fixtures__/worker.ts";
import type { CliArguments } from "#interface.ts";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { nodeCopy, serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import { QUERY_TIME_LIMIT_MS, QUERY_PAUSE_STATEMENTS } from "#limits.ts";

const CASE = "small@2#1/scattered-edits";
const OBJECT = "library";
const BOUND_MS = 30_000;
const H3_FILTER =
  'title.lower().contains("zzq") || abstractNote.lower().contains("zzq") || publicationTitle.lower().contains("zzq") || creators.contains("zzq") || tags.contains("zzq") || collections.contains("zzq") || DOI.contains("zzq") || extra.contains("zzq")';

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
  await worker.call(
    OBJECT,
    "stopClock",
    Temporal.Now.instant().epochMilliseconds,
  );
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

const query = (args: CliArguments, id?: string) =>
  worker
    .call<string>(
      OBJECT,
      "query",
      { fields: '["key"]', library: "all", ...args },
      ...(id === undefined ? [] : [id]),
    )
    .then((text) => JSON.parse(text) as Answer);

async function timed(args: CliArguments) {
  const started = performance.now();
  const answer = query(args);
  const status = worker.call<{ state: string }>(OBJECT, "status");
  const answered = await answer;
  const ms = performance.now() - started;
  return { answer: answered, status: await status, ms };
}

const MEMORY_CASES: readonly [string, string, string?][] = [
  [
    "flat",
    'key.slice(0,1).repeat(110).split("").map(value.repeat(10000).split("")).flat().length > 0',
  ],
  ["join", 'key.repeat(5000).split("").map(index).join(",").length > 0'],
  [
    "nested join",
    'key.slice(0,1).repeat(25).split("").map(formula.child).join(",").length > 0',
    JSON.stringify({ child: 'key.slice(0,1).repeat(10000).split("")' }),
  ],
  [
    "list concatenation",
    'key.repeat(4).split("").reduce(acc + acc, [key]).length > 0',
  ],
  ["split", 'key.repeat(10000).repeat(6).split("").length > 0'],
];

const STOPPED: readonly [name: string, filter: string][] = [
  ["H4", 'title.repeat(100).split("").reduce(acc + value, "").length < 0'],
  [
    "H8",
    'title.repeat(1000).split("", 60000).reduce(acc + value, "").length < 0',
  ],
  ["map", 'title.repeat(1000).split("", 60000).map(value + "x").length < 0'],
  [
    "unique",
    'title.repeat(1000).split("", 60000).map(index).unique().length < 0',
  ],
  ["sort", 'title.repeat(1000).split("", 60000).sort().length < 0'],
  ["regexp", '("ab".repeat(5000) + key).replace(/(a)|b.*c/g, "").length < 0'],
];

function expectTimeLimit(answer: Answer, limitMs: number): void {
  expect(answer.ok).toBe(false);
  expect(answer.diagnostic?.code).toBe("query-time-limit");
  expect(answer.diagnostic?.message).toContain(`within ${limitMs / 1000} s`);
  expect(answer.diagnostic?.hint).toContain("Narrow the query");
}

describe("a query with no cancel that does more work than the work limit", () => {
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

test.each(MEMORY_CASES)(
  "%s stops at the memory limit and keeps serving the library",
  async (_name, filter, formulas) => {
    const { answer, status, ms } = await timed({
      filter,
      ...(formulas && { formulas }),
    });
    expect(ms).toBeLessThan(BOUND_MS);
    expect(answer.diagnostic?.code).toBe("query-memory-limit");
    expect(answer.diagnostic?.message).toContain("memory limit");
    expect(answer.diagnostic?.hint).toContain("Shorten");
    expect(status.state).toBe("ready");
    expect((await query({ filter: 'title.contains("a")' })).ok).toBe(true);
  },
);

const LONG: CliArguments = { filter: H3_FILTER, limit: "all" };
const SHORT: CliArguments = { filter: 'title.contains("a")', limit: "all" };

const statements = () =>
  worker.call<QueryStatements>(OBJECT, "queryStatements");

describe("a read with an id, with the clock of the object stopped", () => {
  afterEach(() => worker.call(OBJECT, "readInChunksOf", null));

  test("stops at the first pause after a cancel from a second caller, while status() and other reads answer", async () => {
    await worker.call(OBJECT, "readInChunksOf", 1);
    const { run: before } = await statements();
    const long = query(LONG, "long");
    while ((await statements()).run === before);
    await worker.call(OBJECT, "readInChunksOf", null);

    const status = await worker.call<{ state: string }>(OBJECT, "status");
    const other = await query({ filter: 'title.contains("model")' }, "other");
    const sameId = await query({ filter: 'title.contains("model")' }, "long");
    expect(await worker.call(OBJECT, "cancel", "long")).toEqual({
      state: "stopping",
    });

    expectTimeLimit(await long, QUERY_TIME_LIMIT_MS);
    const { run, atCancel } = await statements();
    expect(run - atCancel!).toBeLessThanOrEqual(QUERY_PAUSE_STATEMENTS);
    expect(status.state).toBe("ready");
    expect(other.ok, other.diagnostic?.message).toBe(true);
    expect(sameId.diagnostic?.code).toBe("query-id-in-use");
    expect(await worker.call(OBJECT, "cancel", "long")).toEqual({
      state: "not-running",
    });
  });

  test("a values read stops at the first pause after its cancel", async () => {
    await worker.call(OBJECT, "holdReadsAfterCheck");
    try {
      const values = worker
        .call<string>(OBJECT, "values", { kind: "tags", library: "all" }, "v")
        .then((text) => JSON.parse(text) as Answer);
      await worker.call(OBJECT, "readHeld");
      expect(await worker.call(OBJECT, "cancel", "v")).toEqual({
        state: "stopping",
      });
      await worker.call(OBJECT, "releaseReads");

      expectTimeLimit(await values, QUERY_TIME_LIMIT_MS);
      const { run, atCancel } = await statements();
      expect(run - atCancel!).toBeLessThanOrEqual(QUERY_PAUSE_STATEMENTS);
    } finally {
      await worker.call(OBJECT, "releaseReads");
    }
  });

  test("a cancel stops the read with its id and no other read", async () => {
    await worker.call(OBJECT, "readInChunksOf", 1);
    const alone = await query(SHORT, "alone");
    await worker.call(OBJECT, "holdReadsAfterCheck");
    try {
      const cancelled = query(LONG, "cancelled");
      const other = query(SHORT, "other");
      await worker.call(OBJECT, "readHeld", 2);
      expect(await worker.call(OBJECT, "cancel", "cancelled")).toEqual({
        state: "stopping",
      });
      await worker.call(OBJECT, "releaseReads");

      expectTimeLimit(await cancelled, QUERY_TIME_LIMIT_MS);
      expect(alone.ok, alone.diagnostic?.message).toBe(true);
      expect(await other).toEqual(alone);
    } finally {
      await worker.call(OBJECT, "releaseReads");
    }
  });

  test("a cancel of an id that no read holds answers and changes nothing", async () => {
    expect(await worker.call(OBJECT, "cancel", "no-read")).toEqual({
      state: "not-running",
    });
    expect(
      (await query({ filter: 'title.contains("model")' }, "no-read")).ok,
    ).toBe(true);
  });

  test("an id of another form answers invalid-argument, and its cancel invalid-request", async () => {
    const answer = await query({ filter: 'title.contains("model")' }, "a b");
    expect(answer.diagnostic?.code).toBe("invalid-argument");
    expect(await worker.call(OBJECT, "cancel", { id: "long" })).toMatchObject({
      state: "invalid-request",
    });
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
  [
    "unique",
    { filter: 'title.repeat(100).split("").map(index).unique().length < 0' },
  ],
  ["N0", { filter: 'title.contains("model")' }],
  ["H2", { sort: "title,-date,publicationTitle", limit: "100" }],
  [
    "H3",
    {
      filter: H3_FILTER,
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
