import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { Stretches } from "#__fixtures__/worker.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  copyDigest,
  serveCase,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import { STOPPED } from "#lifecycle.ts";
import { SLICES } from "#limits.ts";

const CASE = "small@1#1/bulk-tag";
const HELD = "a sync held at each wait for the confirm";
const ONE_STEP = "a sync with one step in each slice";
const ONE_ALARM_FOR_EACH_STEP_MS = 240_000;

let server: WorkloadServer;
let served: ServedCase;
let worker: ReplicaWorker;

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  for (const object of [HELD, ONE_STEP]) {
    await worker.call(object, "writeEachCommit");
    await worker.call(object, "spillAbove", 64 * 1024);
  }
  await worker.call(ONE_STEP, "sliceAt", { ...SLICES, rows: 1 });
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

interface HeldSync {
  readonly requestsAtEachWait: readonly number[];
  readonly requests: number;
  readonly stretches: Stretches;
}

async function syncHeldAtEachWait(object: string): Promise<HeldSync> {
  await worker.call(object, "takeStretches");
  await worker.call(object, "holdConfirms");
  const from = server.requests();
  await worker.call(object, "sync", served);
  const ended = waitForEnd(worker, object);
  const requestsAtEachWait: number[] = [];
  while (
    await Promise.race([
      worker.call(object, "confirmHeld").then(() => true),
      ended.then(() => false),
    ])
  ) {
    requestsAtEachWait.push(server.requests() - from);
    await worker.call(object, "passConfirm");
  }
  await worker.call(object, "releaseConfirms");
  expect((await ended).state).toBe("ready");
  return {
    requestsAtEachWait,
    requests: server.requests() - from,
    stretches: await worker.call<Stretches>(object, "takeStretches"),
  };
}

async function rowsOfEachStep(): Promise<number[]> {
  const before = await worker.call<number[]>(ONE_STEP, "alarmRows");
  await worker.call(ONE_STEP, "sync", served);
  expect(
    (await waitForEnd(worker, ONE_STEP, ONE_ALARM_FOR_EACH_STEP_MS)).state,
  ).toBe("ready");
  return (await worker.call<number[]>(ONE_STEP, "alarmRows")).slice(
    before.length,
  );
}

const longest = (rows: readonly number[]) => Math.max(...rows);

test("a sync waits for the confirm of each write before its next request, pause of the apply or of the unit build, and end, and never waits with no write", async () => {
  const first = await syncHeldAtEachWait(HELD);
  expect(first.stretches.waitsWithNoWrite).toBe(0);
  expect(longest(first.stretches.rows)).toBeLessThanOrEqual(
    longest(await rowsOfEachStep()),
  );

  await advanceCase(server, CASE);
  const later = await syncHeldAtEachWait(HELD);
  expect(later.stretches.waitsWithNoWrite).toBe(0);
  expect(longest(later.stretches.rows)).toBeLessThanOrEqual(
    longest(await rowsOfEachStep()),
  );
  expect(await copyDigest(worker, HELD)).toEqual(
    await copyDigest(worker, ONE_STEP),
  );
});

test("the first request waits for the write of no row at the open of the store, and a sync with no change sends each request with no wait and waits one time at its end for the commits that it held", async () => {
  const object = "a sync with no change";
  const first = await syncHeldAtEachWait(object);
  expect(first.requestsAtEachWait[0]).toBe(0);
  const unchanged = await syncHeldAtEachWait(object);
  expect(unchanged.requestsAtEachWait).toEqual([unchanged.requests]);
});

test.each(["refuseConfirms", "holdConfirms"])(
  "a confirm that fails (%s) stops the object before the next request, and the next life says that the sync stopped",
  async (fault) => {
    const object = `a sync that ${fault}`;
    const incarnation = await worker.call(object, "incarnation");
    await worker.call(object, "confirmWithin", 500);
    await worker.call(object, fault);
    const from = server.requests();
    await worker.call(object, "sync", served);
    await expect
      .poll(() => worker.call(object, "incarnation").catch(() => incarnation), {
        timeout: 30_000,
      })
      .not.toBe(incarnation);
    expect(await waitForEnd(worker, object)).toEqual({
      state: "failed",
      reason: STOPPED,
      copy: null,
    });
    expect(server.requests() - from).toBe(0);
  },
);
