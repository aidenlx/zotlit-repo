import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  copyDigest,
  serveCase,
  syncToEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@1#1/bulk-tag";
const BUDGET = 400;
const AT_EACH_PAUSE = "a wait for the confirm at each pause";
const AFTER_BUDGET = "a wait for the confirm after the budget";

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

async function syncedStretches(
  object: string,
  budget: number,
): Promise<number[]> {
  await worker.call(object, "writeEachCommit");
  await worker.call(object, "spillAbove", 64 * 1024);
  await worker.call(object, "confirmAt", budget);
  await worker.call(object, "takeStretches");
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  return worker.call<number[]>(object, "takeStretches");
}

const longest = (stretches: readonly number[]) => Math.max(...stretches);

async function expectBoundedStretches(): Promise<void> {
  const steps = await syncedStretches(AT_EACH_PAUSE, 0);
  const budgeted = await syncedStretches(AFTER_BUDGET, BUDGET);
  const work = budgeted.reduce((total, rows) => total + rows, 0);

  expect(
    work,
    "the rows of the sync against the budget and the longest stretch with a wait at each pause",
  ).toBeGreaterThan(BUDGET + longest(steps));
  expect(longest(budgeted)).toBeLessThanOrEqual(BUDGET + longest(steps));
  expect(await copyDigest(worker, AFTER_BUDGET)).toEqual(
    await copyDigest(worker, AT_EACH_PAUSE),
  );
}

test("a first sync waits for the confirm of its writes after each budget of rows, so no stretch from a write to its confirm passes the budget by more than one step of the sync", async () => {
  await expectBoundedStretches();
});

test("a later sync of a tag on many items waits for the confirm of its writes after each budget of rows, so no stretch from a write to its confirm passes the budget by more than one step of the sync", async () => {
  await advanceCase(server, CASE);
  await expectBoundedStretches();
});
