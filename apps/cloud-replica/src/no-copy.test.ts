import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments, ReplicaStatus, SyncRequest } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { expectDescription } from "@zotlit/query-views/__fixtures__/item-query/operational-diagnostic.ts";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  answered,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@2#1/scattered-edits";
const STOPPED =
  "The sync stopped before it finished. Call sync again: it continues from the last write.";

const READS: readonly [method: string, command: string, args: CliArguments][] =
  [
    ["query", "zotlit:query", { fields: '["key"]', limit: "1" }],
    ["values", "zotlit:query-values", { kind: "tags" }],
    ["schema", "zotlit:query-schema", {}],
  ];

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

async function expectNoCopyAnswers(object: string, replica: ReplicaStatus) {
  for (const [method, command, args] of READS) {
    const answer = JSON.parse(
      await answered(method, worker.call<string>(object, method, args)),
    ) as { diagnostic: unknown };
    expectDescription(answer.diagnostic);
    const reason = expect.any(String) as unknown;
    expect(answer).toMatchObject({
      command,
      ok: false,
      diagnostic: {
        code: "source-unavailable",
        replica:
          "reason" in replica
            ? {
                state: replica.state,
                copy: null,
                reason,
              }
            : replica,
      },
    });
  }
}

async function stopFirstSync(object: string) {
  const held = Promise.withResolvers<void>();
  const release = server.api.hold(() => {
    held.resolve();
    return true;
  });
  try {
    await worker.call(object, "sync", served);
    await answered("the first request of the sync", held.promise);
    await worker.restart();
  } finally {
    release();
  }
}

let otherUsers = 0;

async function readyThenRefusedUser(object: string): Promise<SyncRequest> {
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  const userID = served.userID + 10_000 + ++otherUsers;
  const apiKey = newApiKey();
  server.api.addKey(
    apiKey,
    { user: READ_ALL_ACCESS.user },
    { userID, username: `user ${userID}` },
  );
  server.api.inject({
    match: ({ path }) => path.includes(`/users/${userID}/`),
    times: Number.MAX_SAFE_INTEGER,
    answer: {
      status: 400,
      headers: { "Zotero-API-Version": "3" },
      body: "Bad Request",
    },
  });
  return { userID, apiKey };
}

async function emptyThenFail(object: string) {
  const request = await readyThenRefusedUser(object);
  expect(await syncToEnd(worker, object, request)).toMatchObject({
    state: "failed",
    copy: null,
  });
  await worker.restart();
}

async function emptyThenStop(object: string) {
  const request = await readyThenRefusedUser(object);
  await worker.restart();
  await worker.call(object, "writeEachCommit");
  const reached = Promise.withResolvers<void>();
  const release = server.api.hold(({ path }) => {
    if (!path.includes(`/users/${request.userID}/`)) return false;
    reached.resolve();
    return true;
  });
  try {
    await worker.call(object, "sync", request);
    await answered("the first download of the other user", reached.promise);
    await worker.restart();
  } finally {
    release();
  }
}

describe("an object with no copy", () => {
  test.each<
    [string, (object: string) => Promise<void>, Partial<ReplicaStatus>]
  >([
    ["no sync ran", async () => {}, { state: "never-synced" }],
    [
      "Zotero refused the key of the first sync",
      async (object) => {
        await syncToEnd(worker, object, {
          ...served,
          apiKey: "a key that Zotero does not know",
        });
      },
      { state: "refused", copy: null },
    ],
    [
      "the first sync stopped",
      async (object) => {
        await stopFirstSync(object);
        await waitForEnd(worker, object);
      },
      { state: "failed", reason: STOPPED, copy: null },
    ],
    [
      "a sync for another Zotero user emptied the copy and failed, and the object started again",
      emptyThenFail,
      { state: "failed", copy: null },
    ],
    [
      "a sync for another Zotero user emptied the copy in storage and stopped with the object",
      emptyThenStop,
      { state: "failed", reason: STOPPED, copy: null },
    ],
  ])(
    "when %s, each read answers at once, then erase() and sync() answer",
    async (name, setUp, expected) => {
      const object = `no-copy: ${name}`;
      await setUp(object);
      const status = await worker.call<ReplicaStatus>(object, "status");
      expect(status).toMatchObject(expected);
      await expectNoCopyAnswers(object, status);

      await answered("erase", worker.call(object, "erase"));
      expect(await worker.call<number>(object, "storedRows")).toBe(0);
      await answered("sync", worker.call(object, "sync", served));
      expect((await waitForEnd(worker, object)).state).toBe("ready");
      expect(
        JSON.parse(await worker.call<string>(object, "query", READS[0]![2])),
      ).toMatchObject({ ok: true });
    },
  );

  test("a read during the first sync answers at once with its progress", async () => {
    const release = server.api.hold(() => true);
    try {
      await worker.call("first-sync", "sync", served);
      const status = await worker.call<ReplicaStatus>("first-sync", "status");
      expect(status).toMatchObject({ state: "syncing", copy: null });
      await expectNoCopyAnswers("first-sync", status);
    } finally {
      release();
    }
    expect((await waitForEnd(worker, "first-sync")).state).toBe("ready");
  });
});
