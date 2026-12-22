import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments, ReplicaStatus } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  answered,
  copyDigest,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import { expectNoCopy } from "#__fixtures__/no-copy.ts";
import { OUTDATED } from "#lifecycle.ts";

const CASE = "small@0.02#1/scattered-edits";
const AT_ONCE_MS = 10_000;
const ALL_ROWS = [""];

const READS: readonly [method: string, args: CliArguments][] = [
  ["query", { fields: '["key"]', limit: "1" }],
  ["values", { kind: "tags" }],
  ["schema", {}],
];

let server: WorkloadServer;
let served: ServedCase;
let worker: ReplicaWorker;
let fresh: Awaited<ReturnType<typeof copyDigest>>;

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  expect((await syncToEnd(worker, "fresh", served)).state).toBe("ready");
  fresh = await copyDigest(worker, "fresh", ALL_ROWS);
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

const restart = (object: string) =>
  worker.call(object, "restart").catch(() => undefined);

async function readyThenOutdated(object: string, restarted: boolean) {
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  await worker.call(object, "restartAsBuild").catch(() => undefined);
  if (restarted) await restart(object);
}

async function expectNoCopyReads(object: string, status: ReplicaStatus) {
  for (const [method, args] of READS) {
    const text = await answered(
      `${method} of ${object}`,
      worker.call<string>(object, method, args),
      AT_ONCE_MS,
    );
    expectNoCopy(text, status);
  }
}

describe.each([false, true])(
  "a saved copy with the replica stamp of another build (restarted: %s)",
  (restarted) => {
    test("each read answers at once and says so, erase() answers, and a sync makes the copy again", async () => {
      const object = `outdated, ${String(restarted)}, erase`;
      await readyThenOutdated(object, restarted);
      expect(await worker.call(object, "status")).toEqual(OUTDATED);
      await expectNoCopyReads(object, OUTDATED);

      await answered("erase", worker.call(object, "erase"), AT_ONCE_MS);
      expect(await worker.call<number>(object, "storedRows")).toBe(0);
      expect((await syncToEnd(worker, object, served)).state).toBe("ready");
      expect(await copyDigest(worker, object, ALL_ROWS)).toEqual(fresh);
      await restart(object);
      expect((await worker.call<ReplicaStatus>(object, "status")).state).toBe(
        "ready",
      );
    });

    test("a sync with no erase ends ready, and a read during it answers at once", async () => {
      const object = `outdated, ${String(restarted)}, sync`;
      await readyThenOutdated(object, restarted);
      await expectNoCopyReads(object, OUTDATED);
      const release = server.api.hold(() => true);
      try {
        await answered("sync", worker.call(object, "sync", served), AT_ONCE_MS);
        await expectNoCopyReads(object, {
          state: "syncing",
          progress: null,
          copy: null,
        });
      } finally {
        release();
      }
      expect((await waitForEnd(worker, object)).state).toBe("ready");
      expect(await copyDigest(worker, object, ALL_ROWS)).toEqual(fresh);
    });
  },
);
