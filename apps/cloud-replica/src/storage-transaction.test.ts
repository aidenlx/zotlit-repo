import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { StorageWork } from "#__fixtures__/worker.ts";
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

test("a later sync above the spill limit and below the commit limit stages no chunk of a commit, writes the copy only inside storage transactions, and reads no chunk or staged page inside one", async () => {
  await worker.call("spilled", "spillAbove", 16 * 1024);
  await syncToEnd(worker, "spilled", served);
  await advanceCase(server, CASE);
  await worker.call<StorageWork>("spilled", "storageWork");

  const later = await syncToEnd(worker, "spilled", served);
  const work = await worker.call<StorageWork>("spilled", "storageWork");

  expect(later.state).toBe("ready");
  expect(work).toEqual({
    writesOutside: 0,
    readsInside: 0,
    stagedInCommit: 0,
  });
  await syncToEnd(worker, "clean", served);
  expect(await copyDigest(worker, "spilled")).toEqual(
    await copyDigest(worker, "clean"),
  );
});
