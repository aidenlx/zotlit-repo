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

const CASE = "small@2#1/scattered-edits";
// The sync of its edits reads four or more stored chunks inside its commits. The
// sync of CASE reads only one.
const LARGER_CASE = "small@4#1/scattered-edits";
const STOPPED =
  "The sync stopped before it finished. Call sync again: it continues from the last write.";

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

const expectEqualCopies = async (object: string) => {
  const clean = await copyDigest(worker, "clean");
  expect(clean.rows).toBeGreaterThan(0);
  expect(await copyDigest(worker, object)).toEqual(clean);
};

test("a sync that stops when workerd stops continues on the next sync", async () => {
  const before = server.requests();
  await syncToEnd(worker, "clean", served);
  const clean = server.requests() - before;

  const start = server.requests();
  const third = Promise.withResolvers<void>();
  let seen = 0;
  const release = server.api.hold(() => {
    if (++seen < clean / 3) return false;
    third.resolve();
    return true;
  });
  try {
    await worker.call("stopped", "sync", served);
    await answered("a third of the requests of the sync", third.promise);
    await worker.restart();
  } finally {
    release();
  }
  expect(server.requests() - start).toBeLessThan(clean);
  const stopped = await waitForEnd(worker, "stopped");
  expect(stopped).toMatchObject({ state: "failed", reason: STOPPED });

  const resumed = await syncToEnd(worker, "stopped", served);
  expect(resumed.state).toBe("ready");
  await expectEqualCopies("stopped");
});

test("a read that fails inside a commit of a sync ends the object, and after the restart the copy is whole", async () => {
  const fresh = await serveCase(server, LARGER_CASE);
  await syncToEnd(worker, "commit-read", fresh);
  const last = await copyDigest(worker, "commit-read");
  await advanceCase(server, LARGER_CASE);
  await worker.restart();
  const incarnation = await worker.call("commit-read", "incarnation");
  await worker.call("commit-read", "failCommitRead", 1);
  await worker.call("commit-read", "sync", fresh);
  const failed = await waitForEnd(worker, "commit-read");
  expect(failed).toMatchObject({ state: "failed", reason: STOPPED });
  expect(failed.state === "failed" && failed.copy).not.toBeNull();
  expect(await worker.call("commit-read", "incarnation")).not.toBe(incarnation);
  expect(await copyDigest(worker, "commit-read")).toEqual(last);

  const again = await syncToEnd(worker, "commit-read", fresh);
  const clean = await syncToEnd(worker, "commit-clean", fresh);
  expect(again.state).toBe("ready");
  expect(copyVersions(again)).toEqual(copyVersions(clean));
  const digest = await copyDigest(worker, "commit-clean");
  expect(digest.rows).toBeGreaterThan(0);
  expect(await copyDigest(worker, "commit-read")).toEqual(digest);
});

test("a failed staged write ends the object, and after the restart the copy is the last write", async () => {
  const fresh = await serveCase(server, CASE);
  await worker.call("staged", "spillAbove", 16 * 1024);
  await syncToEnd(worker, "staged", fresh);
  const last = await copyDigest(worker, "staged");
  await advanceCase(server, CASE);
  const incarnation = await worker.call("staged", "incarnation");
  await worker.call("staged", "failStagedWrites");
  await worker.call("staged", "sync", fresh);
  const failed = await waitForEnd(worker, "staged");
  expect(failed).toMatchObject({ state: "failed", reason: STOPPED });
  expect(await worker.call("staged", "incarnation")).not.toBe(incarnation);
  expect(await copyDigest(worker, "staged")).toEqual(last);

  const again = await syncToEnd(worker, "staged", fresh);
  const clean = await syncToEnd(worker, "staged-clean", fresh);
  expect(again.state).toBe("ready");
  expect(copyVersions(again)).toEqual(copyVersions(clean));
});

test("a step that fails ends the object, and after the restart the next sync ends", async () => {
  const fresh = await serveCase(server, CASE);
  await syncToEnd(worker, "step", fresh);
  const last = await copyDigest(worker, "step");
  const incarnation = await worker.call("step", "incarnation");
  await worker.call("step", "stopAt", { effect: "start-sync", when: "fails" });
  await worker.call("step", "sync", fresh);
  const failed = await waitForEnd(worker, "step");
  expect(failed).toMatchObject({ state: "failed", reason: STOPPED });
  expect(await worker.call("step", "incarnation")).not.toBe(incarnation);
  expect(await copyDigest(worker, "step")).toEqual(last);

  expect((await syncToEnd(worker, "step", fresh)).state).toBe("ready");
});

const copyVersions = (status: ReplicaStatus) =>
  status.state === "ready" ? status.copy.libraries : null;
