import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { ReplicaStatus } from "#interface.ts";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  answered,
  nodeCopy,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@2#1/bulk-tag";
const NEW_TAG = "to read 2026";
const ALL = { fields: '["key","tags"]', sort: "key", limit: "all" };

let server: WorkloadServer;
let served: ServedCase;
let worker: ReplicaWorker;

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

const rows = async (object = "copy"): Promise<unknown[]> => {
  const answer = JSON.parse(
    await answered(
      "a search beside the sync",
      worker.read(object, "query", ALL),
    ),
  ) as { ok: boolean; rows: unknown[] };
  expect(answer).toMatchObject({ ok: true });
  return answer.rows;
};

const movesLeft = (object = "copy") =>
  worker.call<{ moves: number; staged: number }>(object, "movesLeft");

test("a search during the apply of a sync gets the whole library of the last sync, and one that meets the commit gets the old library or the new one, never a part of both", async () => {
  await worker.call("copy", "writeEachCommit");
  await worker.call("copy", "spillAbove", 64 * 1024);
  await syncToEnd(worker, "copy", served);
  const before = await rows();
  expect(before.length).toBeGreaterThan(0);
  expect(JSON.stringify(before)).not.toContain(NEW_TAG);
  await advanceCase(server, CASE);

  await worker.call("copy", "holdConfirms");
  await worker.call("copy", "sync", served);
  const ended = waitForEnd(worker, "copy");
  const duringTheApply: unknown[][] = [];
  const meetTheCommit: Promise<unknown[]>[] = [];
  const besideTheMoves: unknown[][] = [];
  while (
    await Promise.race([
      worker.call("copy", "confirmHeld").then(() => true),
      ended.then(() => false),
    ])
  ) {
    const status = await worker.call<ReplicaStatus>("copy", "status");
    const progress = status.state === "syncing" ? status.progress : null;
    if (progress?.phase === "apply" && progress.done > 0) {
      duringTheApply.push(await rows());
      meetTheCommit.push(rows());
    }
    if ((await movesLeft()).moves > 0) besideTheMoves.push(await rows());
    await worker.call("copy", "passConfirm");
  }
  await worker.call("copy", "releaseConfirms");
  expect((await ended).state).toBe("ready");
  expect(duringTheApply.length).toBeGreaterThan(0);
  for (const answer of duringTheApply) expect(answer).toEqual(before);

  const after = await rows();
  expect(JSON.stringify(after)).toContain(NEW_TAG);
  for (const answer of await Promise.all(meetTheCommit))
    expect([before, after]).toContainEqual(answer);
  expect(besideTheMoves.length).toBeGreaterThan(1);
  for (const answer of besideTheMoves) expect(answer).toEqual(after);
  expect(await movesLeft()).toEqual({ moves: 0, staged: 0 });
});

test("an object that stops in the commit of a sync, or in a move after it, starts with the whole old library or the whole new one, and the next sync ends the moves", async () => {
  const syncWithMoves = async (object: string, stopAt: number) => {
    await worker.call(object, "writeEachCommit");
    await worker.call(object, "spillAbove", 64 * 1024);
    const request = await serveCase(server, CASE);
    await syncToEnd(worker, object, request);
    const old = await rows(object);
    await advanceCase(server, CASE);
    await worker.call(object, "stopAtMoveCall", stopAt);
    await worker.call(object, "sync", request);
    const ended = await waitForEnd(worker, object).catch(() =>
      waitForEnd(worker, object),
    );
    return { request, old, ended };
  };
  const whole = await syncWithMoves("moves", -1);
  expect(whole.ended.state).toBe("ready");
  const updated = await rows("moves");
  expect(updated).not.toEqual(whole.old);
  const { marks, moves } = await worker.call<{ marks: number; moves: number }>(
    "moves",
    "moveCalls",
  );
  expect(marks).toBeGreaterThan(4);

  const starts: string[] = [];
  for (const stopAt of [1, marks + 5, marks + moves - 4]) {
    const object = `stop at ${stopAt}`;
    const { request, old, ended } = await syncWithMoves(object, stopAt);
    expect(ended.state).toBe("failed");
    const read = await rows(object);
    expect([old, updated]).toContainEqual(read);
    const left = (await movesLeft(object)).moves > 0;
    starts.push(
      `${isDeepStrictEqual(read, old) ? "old" : "new"}, ${left ? "moves left" : "no move left"}`,
    );

    expect((await syncToEnd(worker, object, request)).state).toBe("ready");
    expect(await rows(object)).toEqual(updated);
    expect(await movesLeft(object)).toEqual({ moves: 0, staged: 0 });
  }
  expect(starts).toEqual([
    "old, no move left",
    "new, moves left",
    "new, no move left",
  ]);
});

test.each([
  {
    name: "a sync that stopped",
    leaveMoves: async (object: string, request: ServedCase) => {
      await worker.call(object, "holdConfirms");
      await worker.call(object, "sync", request);
      while ((await movesLeft(object)).moves === 0) {
        await answered("a pause", worker.call(object, "confirmHeld"));
        await worker.call(object, "passConfirm");
      }
      await expect(worker.call(object, "restart")).rejects.toThrow("again");
    },
  },
  {
    name: "a sync in which another library failed",
    leaveMoves: async (object: string, request: ServedCase) => {
      let failing = true;
      server.api.inject({
        match: ({ path }) => failing && path.startsWith("/groups/"),
        times: Number.MAX_SAFE_INTEGER,
        answer: { status: 400, body: "Bad request" },
      });
      const { state } = await syncToEnd(worker, object, request);
      failing = false;
      expect(state).toBe("failed");
    },
  },
])(
  "after $name, the next sync ends the moves that are left, a few at each pause, before its first write",
  async ({ name, leaveMoves }) => {
    const object = `moves left by ${name}`;
    await worker.call(object, "writeEachCommit");
    await worker.call(object, "spillAbove", 64 * 1024);
    const request = await serveCase(server, CASE);
    await syncToEnd(worker, object, request);
    await advanceCase(server, CASE);
    await leaveMoves(object, request);
    const updated = await rows(object);
    expect(JSON.stringify(updated)).toContain(NEW_TAG);

    const staged = [(await movesLeft(object)).staged];
    await worker.call(object, "holdConfirms");
    await worker.call(object, "sync", request);
    while (staged.at(-1)! > 0) {
      await answered("a pause", worker.call(object, "confirmHeld"));
      staged.push((await movesLeft(object)).staged);
      await worker.call(object, "passConfirm");
    }
    await worker.call(object, "releaseConfirms");
    expect(staged[0]).toBeGreaterThan(8);
    const ended = staged.slice(1).map((left, pause) => staged[pause]! - left);
    expect(Math.min(...ended)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ended)).toBeLessThanOrEqual(4);
    expect((await waitForEnd(worker, object)).state).toBe("ready");
    expect(await rows(object)).toEqual(updated);
  },
);

test("a word search ends when a sync starts to wait for it between two of its reads, and then the sync gets its turn", async () => {
  await using node = await nodeCopy(served);
  await node.sync();
  const { search, sync } = node.searchWhileWriterWaits({
    search: "model",
    fields: '["title","matches"]',
  });
  expect(
    JSON.parse(await answered("the word search", search, 10_000)),
  ).toMatchObject({ ok: true });
  await answered("the sync", sync, 10_000);
});
