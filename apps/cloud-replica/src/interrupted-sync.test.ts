import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { ReplicaStatus } from "#interface.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@2#1/scattered-edits";
const STOPPED =
  "The sync stopped before it finished. Call sync again: it continues from the last write.";
const LISTING = {
  limit: "all",
  sort: "key",
  fields:
    '["key","title","date","creators","tags","collections","dateModified"]',
};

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

const listing = (object: string) =>
  worker.call<string>(object, "query", LISTING);

test("a sync that stops when workerd stops continues on the next sync", async () => {
  const before = server.requests();
  await syncToEnd(worker, "clean", served);
  const clean = server.requests() - before;

  const start = server.requests();
  await worker.call("stopped", "sync", served);
  while (server.requests() - start < clean / 3)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await worker.restart();
  expect(server.requests() - start).toBeLessThan(clean);
  const stopped = await waitForEnd(worker, "stopped");
  expect(stopped).toMatchObject({ state: "failed", reason: STOPPED });

  const resumed = await syncToEnd(worker, "stopped", served);
  expect(resumed.state).toBe("ready");
  expect(await listing("stopped")).toBe(await listing("clean"));
});

test("a failed chunk write ends the object, and the next sync continues from the last write", async () => {
  await syncToEnd(worker, "failing", served);
  await advanceCase(server, CASE);
  const incarnation = await worker.call("failing", "incarnation");
  await worker.call("failing", "failChunkWrites");
  await worker.call("failing", "sync", served);
  const failed = await waitForEnd(worker, "failing");
  expect(failed).toMatchObject({ state: "failed", reason: STOPPED });
  expect(failed.state === "failed" && failed.copy).not.toBeNull();

  expect(await worker.call("failing", "incarnation")).not.toBe(incarnation);
  const again = await syncToEnd(worker, "failing", served);
  const clean = await syncToEnd(worker, "clean", served);
  expect(again.state).toBe("ready");
  expect(copyVersions(again)).toEqual(copyVersions(clean));
  expect(await listing("failing")).toBe(await listing("clean"));
});

const copyVersions = (status: ReplicaStatus) =>
  status.state === "ready" ? status.copy.libraries : null;
