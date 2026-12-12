import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { ReplicaStatus } from "#interface.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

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
import { STOPPED } from "#lifecycle.ts";

const CASE = "small@0.02#1/scattered-edits";
const LARGER_CASE = "small@2#1/scattered-edits";
const ALL_ROWS = [""];
const QUERY = { fields: '["key"]', limit: "1" };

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

const queryAnswer = async (object: string) =>
  JSON.parse(await worker.call<string>(object, "query", QUERY)) as {
    ok: boolean;
  };

test("a store read that fails one time when the object checks its copy after a stopped sync keeps the copy", async () => {
  const object = "check-copy read";
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  const before = await copyDigest(worker, object, ALL_ROWS);
  const reached = Promise.withResolvers<void>();
  const release = server.api.hold(() => {
    reached.resolve();
    return true;
  });
  try {
    await worker.call(object, "sync", served);
    await answered("a request of the sync", reached.promise);
    await worker
      .call(object, "restartWithStoreReadFailures", 1)
      .catch(() => undefined);
  } finally {
    release();
  }
  expect(await worker.call<ReplicaStatus>(object, "status")).toMatchObject({
    state: "failed",
    reason: STOPPED,
    copy: expect.anything() as unknown,
  });
  expect(await queryAnswer(object)).toMatchObject({ ok: true });
  expect(await copyDigest(worker, object, ALL_ROWS)).toEqual(before);
});

test("after a store read that fails one time at the first read, the next read opens the store again and answers", async () => {
  const object = "first read";
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  const before = await copyDigest(worker, object, ALL_ROWS);
  await worker
    .call(object, "restartWithStoreReadFailures", 1)
    .catch(() => undefined);
  await queryAnswer(object);
  expect(await queryAnswer(object)).toMatchObject({ ok: true });
  expect(await worker.call<ReplicaStatus>(object, "status")).toMatchObject({
    state: "ready",
  });
  expect(await copyDigest(worker, object, ALL_ROWS)).toEqual(before);
});

test("a failed write of the tables of the store, when a read opens it, ends the object, and a read after it answers from the same copy", async () => {
  const object = "tables";
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  const before = await copyDigest(worker, object, ALL_ROWS);
  await worker.call(object, "restart").catch(() => undefined);
  await worker.call(object, "refuseStoreTables");
  const incarnation = await worker.call(object, "incarnation");
  await worker.call(object, "query", QUERY).catch(() => undefined);
  expect(await worker.call(object, "incarnation")).not.toBe(incarnation);
  await worker.call(object, "allowStoreTables");
  expect(await queryAnswer(object)).toMatchObject({ ok: true });
  expect(await copyDigest(worker, object, ALL_ROWS)).toEqual(before);
});

test("when the store fails its first read as a sync opens it, a read during the sync does not stop the sync, and the sync ends ready", async () => {
  const object = "read during a sync";
  const larger = await serveCase(server, LARGER_CASE);
  expect((await syncToEnd(worker, object, larger)).state).toBe("ready");
  await advanceCase(server, LARGER_CASE);
  await worker
    .call(object, "restartWithStoreReadFailures", 1)
    .catch(() => undefined);
  const reached = Promise.withResolvers<void>();
  const release = server.api.hold(() => {
    reached.resolve();
    return true;
  });
  try {
    await worker.call(object, "sync", larger);
    await answered("a request of the sync", reached.promise);
    await answered("a read during the sync", queryAnswer(object));
  } finally {
    release();
  }
  expect(await waitForEnd(worker, object)).toMatchObject({ state: "ready" });
  expect(await queryAnswer(object)).toMatchObject({ ok: true });
});
