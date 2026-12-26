import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { LifecycleProbe } from "#__fixtures__/worker.ts";
import type { ReplicaStatus, SyncRequest } from "#interface.ts";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  answered,
  copyDigest,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import { noProgress, STOPPED } from "#lifecycle.ts";
import { ALARM_LOST_AFTER_MS } from "#limits.ts";

const CASE = "small@2#1/scattered-edits";
const STOPPED_CLOCK = Temporal.Instant.from(
  "2099-01-01T00:00:00Z",
).epochMilliseconds;
const SLICE = {
  requests: 2,
  rows: Number.MAX_SAFE_INTEGER,
  wallMs: 60_000,
  slicesWithoutProgress: 3,
};

let server: WorkloadServer;
let served: ServedCase;
let worker: ReplicaWorker;
let clean: Awaited<ReturnType<typeof copyDigest>>;
let cleanRequests: number;

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  const before = server.requests();
  expect((await syncToEnd(worker, "clean", served)).state).toBe("ready");
  cleanRequests = server.requests() - before;
  clean = await copyDigest(worker, "clean");
  expect(clean.rows).toBeGreaterThan(0);
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

const probe = (object: string) =>
  worker.call<LifecycleProbe>(object, "lifecycleProbe");

async function settled(object: string): Promise<LifecycleProbe> {
  let now = await probe(object);
  await vi
    .waitFor(
      async () => {
        now = await probe(object);
        if (now.alarmAt !== null || now.alarmRuns !== 0)
          throw new Error(`${object} has an alarm: ${JSON.stringify(now)}`);
      },
      { timeout: 30_000, interval: 100 },
    )
    .catch(() => undefined);
  return now;
}

function ownKey(): SyncRequest & { readonly apiKey: string } {
  const apiKey = newApiKey();
  server.api.addKey(apiKey, READ_ALL_ACCESS);
  return { userID: served.userID, apiKey };
}

function answerEach(
  apiKey: string,
  answer: {
    readonly status: number;
    readonly headers?: Record<string, string>;
  },
) {
  return worker.answerKey(apiKey, answer);
}

const PLANS = [
  { name: "two requests", plan: SLICE, perSlice: { requests: 2 } },
  {
    name: "300 rows of the row store",
    plan: { ...SLICE, requests: Number.MAX_SAFE_INTEGER, rows: 300 },
    perSlice: { rows: 300 },
  },
] as const;

test.each(PLANS)(
  "a first sync in slices of $name ends ready with no sync call after the first one, with the copy of a sync in one slice, in a bounded count of alarms",
  async ({ name, plan, perSlice }) => {
    const object = `sliced by ${name}`;
    await worker.call(object, "writeEachCommit");
    await worker.call(object, "sliceAt", plan);
    const before = server.requests();
    const rowsBefore = await worker.call<{ read: number; written: number }>(
      object,
      "rowCounts",
    );
    await worker.call(object, "sync", served);
    const seen: ReplicaStatus["state"][] = [];
    let status: ReplicaStatus;
    do {
      status = await worker.call<ReplicaStatus>(object, "status");
      seen.push(status.state);
      await new Promise((resolve) => setTimeout(resolve, 20));
    } while (status.state === "syncing");
    const requests = server.requests() - before;
    const rowsAfter = await worker.call<{ read: number; written: number }>(
      object,
      "rowCounts",
    );
    const work =
      "requests" in perSlice
        ? requests / perSlice.requests
        : (rowsAfter.read +
            rowsAfter.written -
            rowsBefore.read -
            rowsBefore.written) /
          perSlice.rows;
    const { alarms, alarmAt } = await settled(object);

    expect(status.state).toBe("ready");
    expect(new Set(seen)).toEqual(new Set(["syncing", "ready"]));
    expect(requests).toBe(cleanRequests);
    expect(alarms).toBeGreaterThan(1);
    expect(alarms).toBeLessThanOrEqual(Math.ceil(work) + 1);
    expect(alarmAt).toBeNull();
    expect(await copyDigest(worker, object)).toEqual(clean);
  },
);

test("each alarm of a sync is after the clock and after the alarm before it, also when the clock does not move: workerd drops an alarm that a handler sets to the time of that handler, and some alarms that it sets to the current time", async () => {
  const object = "sliced with a clock that does not move";
  const stopped = STOPPED_CLOCK;
  await worker.call(object, "sliceAt", SLICE);
  await worker.call(object, "stopClock", stopped);
  await worker.call(object, "sync", served);
  const alarms: number[] = [];
  let now = await probe(object);
  while (now.status.state === "syncing") {
    alarms.push(now.alarmAt!);
    await worker.call(object, "runAlarm");
    now = await probe(object);
  }
  const gaps = alarms.slice(1).map((at, slice) => at - alarms[slice]!);

  expect(now.status.state).toBe("ready");
  expect(gaps.length).toBeGreaterThan(1);
  expect(alarms[0]).toBeGreaterThan(stopped);
  expect(Math.min(...gaps)).toBeGreaterThan(0);
});

const VALID_ARGS: Readonly<Record<string, readonly unknown[]>> = {
  missingPdfTexts: ["no sync", 0, []],
  searchPdfPages: [{ search: "words" }],
  keepPdfText: [
    {
      syncId: "no sync",
      recordVersion: 0,
      md5: "0".repeat(32),
      pageCount: 0,
      textPages: 0,
      attachments: [],
      parts: [],
    },
  ],
};

test.each(["first", "after erase"])(
  "each progress call repairs each lost wakeup of a sync (%s) once",
  async (start) => {
    const methods = await worker.call<string[]>("inventory", "progressMethods");
    expect(methods).toContain("status");
    for (const method of methods) {
      const object = `${method} repairs ${start}`;
      const before = server.requests();
      await worker.call(object, "sliceAt", SLICE);
      await worker.call(object, "stopClock", STOPPED_CLOCK);
      if (start === "first") await worker.call(object, "sync", served);
      else
        await worker.call(object, "inOneTurn", {
          calls: ["erase", "sync"],
          request: served,
          query: {},
          limitMs: 30_000,
        });

      const call = () =>
        worker.call(
          object,
          method,
          ...(method === "sync" ? [served] : (VALID_ARGS[method] ?? [{}])),
        );
      const stored = () => worker.call<number | null>(object, "storedAlarm");
      let now = await probe(object);
      while (now.status.state === "syncing") {
        const label = `${object} after ${now.alarms} slices`;
        expect(now.alarms, label).toBeLessThan(cleanRequests);
        const due = now.alarmAt!;
        const clock = due + ALARM_LOST_AFTER_MS;
        await worker.call(object, "stopClock", clock);
        await call();
        expect(await stored(), label).toBe(due);

        await worker.call(object, "stopClock", clock + 1);
        await Promise.all([call(), call()]);
        expect(await stored(), label).toBe(clock + 2);

        await worker.call(object, "loseAlarm");
        await worker.call(object, "stopClock", clock - 100);
        await call();
        expect(await stored(), label).toBe(clock + 3);
        await worker.call(object, "runAlarm");
        now = await probe(object);
      }
      expect(now.status.state, object).toBe("ready");
      expect(now.alarms).toBeGreaterThan(1);
      expect(server.requests() - before).toBe(cleanRequests);
      expect(await copyDigest(worker, object)).toEqual(clean);
    }
  },
);

test("progress calls leave an active slice in charge of the next alarm", async () => {
  const object = "active slice";
  const request = ownKey();
  await worker.call(object, "sliceAt", SLICE);
  const hold = worker.holdKey(request.apiKey);
  try {
    await worker.call(object, "sync", request);
    await answered("the first request", hold.held);
    const methods = await worker.call<string[]>(object, "progressMethods");
    await Promise.all(
      methods.map((method) =>
        worker.call(object, method, method === "sync" ? request : {}),
      ),
    );
    expect(await worker.call(object, "storedAlarm")).toBeNull();
    expect((await probe(object)).alarms).toBe(1);
  } finally {
    hold.release();
  }
  expect((await waitForEnd(worker, object)).state).toBe("ready");
});

const START_POINTS = [
  { at: "before the first slice", slices: 0 },
  { at: "between two slices", slices: 1 },
] as const;

async function syncingAfter(object: string, slices: number): Promise<number> {
  await worker.call(object, "sliceAt", SLICE);
  await worker.call(object, "stopClock", STOPPED_CLOCK);
  await worker.call(object, "sync", served);
  for (let slice = 0; slice < slices; slice++)
    await worker.call(object, "runAlarm");
  const { status, alarmAt } = await probe(object);
  expect(status.state).toBe("syncing");
  return alarmAt!;
}

async function runEachStoredAlarm(object: string): Promise<LifecycleProbe> {
  let now = await probe(object);
  while (now.status.state === "syncing" && now.alarmAt !== null) {
    await worker.call(object, "runAlarm");
    now = await probe(object);
  }
  return now;
}

test("a query restores a lost alarm before it waits for an apply to finish", async () => {
  await using api = await startWorkloadServer();
  const request = await serveCase(api, CASE);
  await using replica = await startReplicaWorker({ api: request.baseUrl });
  const object = "apply";
  expect((await syncToEnd(replica, object, request)).state).toBe("ready");
  await advanceCase(api, CASE);
  await replica.call(object, "sliceAt", { ...SLICE, rows: 10 });
  await replica.call(object, "stopClock", STOPPED_CLOCK);
  await replica.call(object, "sync", request);
  const reads: Promise<string>[] = [];
  const stored = () => replica.call<number | null>(object, "storedAlarm");
  const next = async () => {
    await replica.call(object, "runAlarm");
    return replica.call<ReplicaStatus>(object, "status");
  };
  let status = await next();
  for (const phase of ["download", "apply"]) {
    while (status.state === "syncing" && status.progress?.phase !== phase)
      status = await next();
    expect(status).toMatchObject({ state: "syncing", progress: { phase } });
    const due = await stored();
    await replica.call(object, "loseAlarm");
    reads.push(replica.read(object, "query", { limit: "1" }));
    await expect.poll(stored).toBe(due! + 1);
  }
  while (status.state === "syncing") status = await next();
  expect(status.state).toBe("ready");
  for (const read of reads)
    expect(JSON.parse(await read)).toMatchObject({ ok: true });
});

test.each(START_POINTS)(
  "an alarm that comes late, after a sync call $at set it again, opens no second slice: the sync makes the requests of one sync and ends ready with a clean copy",
  async ({ at, slices }) => {
    const object = `late alarm ${at}`;
    const before = server.requests();
    const late = await syncingAfter(object, slices);
    await worker.call(object, "holdAlarms");
    const lateRun = worker.call(object, "runAlarm");
    await answered("the late alarm", worker.call(object, "alarmHeld"));
    await worker.call(object, "stopClock", late + ALARM_LOST_AFTER_MS + 1);
    await worker.call(object, "sync", served);
    const { alarmAt } = await probe(object);
    const setAgainRun = worker.call(object, "runAlarm");
    while ((await probe(object)).alarmRuns < 2)
      await new Promise((resolve) => setTimeout(resolve, 20));
    await worker.call(object, "releaseAlarms");
    await Promise.all([lateRun, setAgainRun]);
    const end = await runEachStoredAlarm(object);

    expect(alarmAt).toBeGreaterThan(late);
    expect(end.status.state).toBe("ready");
    expect(server.requests() - before).toBe(cleanRequests);
    expect(await copyDigest(worker, object)).toEqual(clean);
  },
);

test("a first sync that does only row work in many slices takes the same alarms with the no-progress stop as with none, ends ready, and the stop lets no alarm do more rows", async () => {
  const runs = [];
  for (const slicesWithoutProgress of [Number.MAX_SAFE_INTEGER, 3]) {
    const object = `row work, stop after ${slicesWithoutProgress}`;
    await worker.call(object, "writeEachCommit");
    await worker.call(object, "sliceAt", {
      requests: Number.MAX_SAFE_INTEGER,
      rows: 4,
      wallMs: 60_000,
      slicesWithoutProgress,
    });
    const end = await syncToEnd(worker, object, served);
    const { alarms } = await settled(object);
    runs.push({
      end,
      alarms,
      mostRows: Math.max(...(await worker.call<number[]>(object, "alarmRows"))),
      copy: await copyDigest(worker, object),
    });
  }
  const [never, three] = runs;

  expect(never!.alarms).toBeGreaterThan(3 * 3);
  expect(three!.end.state).toBe("ready");
  expect(three!.alarms).toBe(never!.alarms);
  expect(three!.mostRows).toBeLessThanOrEqual(never!.mostRows);
  expect(three!.copy).toEqual(clean);
});

test("a restart between two slices ends the sync with the stop reason, because the key is not stored, and the next sync continues from the last write", async () => {
  await worker.call("restarted", "sliceAt", { ...SLICE, requests: 4 });
  await worker.call("restarted", "holdAlarms");
  await worker.call("restarted", "sync", served);
  for (let slice = 0; slice < 8; slice++) {
    await answered(
      `the alarm of slice ${slice + 1}`,
      worker.call("restarted", "alarmHeld"),
    );
    await worker.call("restarted", "passAlarm");
  }
  await answered("the alarm of slice 9", worker.call("restarted", "alarmHeld"));
  await worker.call("restarted", "restart").catch(() => undefined);

  const stopped = await waitForEnd(worker, "restarted");
  expect(stopped).toMatchObject({ state: "failed", reason: STOPPED });
  const before = server.requests();
  const again = await syncToEnd(worker, "restarted", served);
  expect(again.state).toBe("ready");
  expect(server.requests() - before).toBeLessThan(cleanRequests);
  expect(await copyDigest(worker, "restarted")).toEqual(clean);
});

test("a sync that Zotero answers with an error for each request ends failed with that reason, sets no more alarms, and the next sync starts again", async () => {
  const request = ownKey();
  const stop = answerEach(request.apiKey, { status: 400 });
  await worker.call("refused-each", "sliceAt", SLICE);
  const failed = await syncToEnd(worker, "refused-each", request);
  const { alarms, alarmAt } = await settled("refused-each");
  stop();

  expect(failed.state).toBe("failed");
  expect(failed.state === "failed" && failed.reason).not.toBe(STOPPED);
  expect(alarms).toBeLessThanOrEqual(2);
  expect(alarmAt).toBeNull();
  expect((await syncToEnd(worker, "refused-each", request)).state).toBe(
    "ready",
  );
});

test("a sync that makes no progress stops after exactly the stated count of slices, with that reason, and sets no more alarms; the next sync starts again", async () => {
  const request = ownKey();
  const stop = answerEach(request.apiKey, {
    status: 429,
    headers: { "Retry-After": "600" },
  });
  const idle = {
    requests: 4,
    rows: Number.MAX_SAFE_INTEGER,
    wallMs: 300,
    slicesWithoutProgress: 2,
  };
  await worker.call("no-progress", "sliceAt", idle);
  const failed = await syncToEnd(worker, "no-progress", request);
  const { alarms, alarmAt } = await settled("no-progress");
  stop();

  expect(failed).toMatchObject({
    state: "failed",
    reason: noProgress(idle.slicesWithoutProgress * idle.wallMs),
  });
  expect(alarms).toBe(idle.slicesWithoutProgress);
  expect(alarmAt).toBeNull();
  await worker.call("no-progress", "sliceAt", SLICE);
  expect((await syncToEnd(worker, "no-progress", request)).state).toBe("ready");
});

test("a sync that makes no progress and whose source refuses the stop ends failed with the stop reason, because the object stops itself after two times the stated count, and sets no more alarms; the next sync starts again", async () => {
  const request = ownKey();
  const stop = answerEach(request.apiKey, {
    status: 429,
    headers: { "Retry-After": "600" },
  });
  const idle = {
    requests: 4,
    rows: Number.MAX_SAFE_INTEGER,
    wallMs: 300,
    slicesWithoutProgress: 2,
  };
  await worker.call("refused-stop", "sliceAt", idle);
  await worker.call("refused-stop", "refuseStops");
  const incarnation = await worker.call<number>("refused-stop", "incarnation");
  const failed = await syncToEnd(worker, "refused-stop", request);
  const { alarmAt, alarmRuns } = await settled("refused-stop");
  stop();

  expect(failed).toMatchObject({ state: "failed", reason: STOPPED });
  expect(await worker.call<number>("refused-stop", "incarnation")).not.toBe(
    incarnation,
  );
  expect(alarmAt).toBeNull();
  expect(alarmRuns).toBe(0);
  await worker.call("refused-stop", "sliceAt", SLICE);
  expect((await syncToEnd(worker, "refused-stop", request)).state).toBe(
    "ready",
  );
});

test("a sync whose source refuses the stop, and which Zotero then refuses, ends with the reason of Zotero and not with the no-progress reason", async () => {
  const object = "refused-then-403";
  const request = ownKey();
  const stop = answerEach(request.apiKey, {
    status: 429,
    headers: { "Retry-After": "0" },
  });
  const wallMs = 3_000;
  await worker.call(object, "sliceAt", {
    ...SLICE,
    wallMs,
    slicesWithoutProgress: 2,
  });
  await worker.call(object, "simulateSyncTime");
  await worker.call(object, "refuseStops");
  await worker.call(object, "sync", request);
  const deadlines = () => worker.call<number[]>(object, "syncDeadlines");
  for (const at of [3_000, 6_000, 9_000]) {
    await expect.poll(deadlines).toEqual([at, 10_000]);
    await worker.call(object, "advanceSyncTime", wallMs);
  }
  await expect.poll(deadlines).toEqual([10_000, 12_000]);
  expect(await worker.call(object, "refusedStops")).toBeGreaterThan(0);
  stop();
  const refuse = answerEach(request.apiKey, { status: 403 });
  await worker.call(object, "advanceSyncTime", 1_000);
  const end = await waitForEnd(worker, object);
  refuse();

  expect(end.state).toBe("refused");
});
