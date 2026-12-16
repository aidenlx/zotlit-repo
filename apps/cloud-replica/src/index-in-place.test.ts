import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { ReplicaStatus } from "#interface.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { copyDigest, serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@0.02#1/scattered-edits";
const ALL_ROWS = [""];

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

const stampOf = (status: ReplicaStatus) =>
  "copy" in status ? status.copy?.stamp : undefined;

const copyFacts = async (object: string) => ({
  rows: await copyDigest(worker, object, ALL_ROWS),
  versions: await worker.call(object, "itemIndexMeta"),
  hits: await worker.call<string[]>(object, "search", "a*"),
});

test.each([
  [
    "another tokenizer version",
    "update itemIndexMeta set value = 0 where key = 'tokenizer'",
  ],
  [
    "another item index version",
    "update itemIndexMeta set value = 0 where key = 'index'",
  ],
])(
  "keeps a copy whose item index has %s with its stamp, and the next sync builds the index again in the copy with the requests of a sync with no change",
  async (name, change) => {
    const object = `item index in place, ${name}`;
    expect((await syncToEnd(worker, object, served)).state).toBe("ready");
    const fresh = await copyFacts(object);
    const before = server.requests();
    const ready = await syncToEnd(worker, object, served);
    const unchanged = server.requests() - before;
    expect(stampOf(ready)).toBeTypeOf("number");

    await worker.call(object, "changeStoredCopy", change);
    await worker.call(object, "restart").catch(() => undefined);
    expect(await worker.call(object, "itemIndexMeta")).not.toEqual(
      fresh.versions,
    );
    expect(await worker.call<ReplicaStatus>(object, "status")).toEqual(ready);

    const requests = server.requests();
    const synced = await syncToEnd(worker, object, served);
    expect({
      requests: server.requests() - requests,
      stamp: stampOf(synced),
      ...(await copyFacts(object)),
    }).toEqual({ requests: unchanged, stamp: stampOf(ready), ...fresh });
  },
);
