import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { ReplicaStatus } from "#interface.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { FakeRequest } from "@zotlit/web-library/fake-zotero-api";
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
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import { SLICES } from "#limits.ts";

const CASE = "small@2#1/scattered-edits";
const AT_ONCE_MS = 10_000;
const QUERY = { fields: '["key"]', limit: "1" };

const REQUESTS: Readonly<Record<string, (request: FakeRequest) => boolean>> = {
  "the key": ({ path }) => path.endsWith("/keys/current"),
  "the versions": ({ query }) => query.format === "versions",
  "a page of objects": ({ query }) =>
    query.itemKey !== undefined || query.collectionKey !== undefined,
  "the settings": ({ path }) => path.endsWith("/settings"),
};

let server: WorkloadServer;
let worker: ReplicaWorker;

beforeAll(async () => {
  server = await startWorkloadServer();
  worker = await startReplicaWorker({
    api: (await serveCase(server, CASE)).baseUrl,
  });
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

const queryAnswer = async (object: string) =>
  JSON.parse(
    await answered(
      `query of ${object}`,
      worker.call<string>(object, "query", QUERY),
      AT_ONCE_MS,
    ),
  ) as { ok: boolean; diagnostic?: { code: string } };

function hold(match: (request: FakeRequest) => boolean) {
  const reached = Promise.withResolvers<void>();
  const release = server.api.hold((request) => {
    if (!match(request)) return false;
    reached.resolve();
    return true;
  });
  return { reached: answered("the held request", reached.promise), release };
}

async function changedCopy(object: string): Promise<ServedCase> {
  const served = await serveCase(server, CASE);
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  await advanceCase(server, CASE);
  return served;
}

test.each(Object.entries(REQUESTS))(
  "when the request of %s gets no answer, status, a read and erase answer at once",
  async (name, match) => {
    const object = `hang at ${name}`;
    const served = await changedCopy(object);
    const held = hold(match);
    try {
      await worker.call(object, "sync", served);
      await held.reached;
      expect(
        await answered(
          "status",
          worker.call<ReplicaStatus>(object, "status"),
          AT_ONCE_MS,
        ),
      ).toMatchObject({ state: "syncing", copy: expect.anything() as unknown });
      expect(await queryAnswer(object)).toMatchObject({ ok: true });
      await answered("erase", worker.call(object, "erase"), AT_ONCE_MS);
      expect(await worker.call(object, "status")).toEqual({
        state: "never-synced",
      });
    } finally {
      held.release();
    }
  },
);

test("an erase while a read waits for a sync whose request gets no answer answers at once, and so does the read", async () => {
  const object = "hang after the store is emptied";
  await changedCopy(object);
  const userID = 90_000;
  const apiKey = newApiKey();
  server.api.addKey(
    apiKey,
    { user: READ_ALL_ACCESS.user },
    { userID, username: `u${userID}` },
  );
  const key = hold(({ path }) => path.endsWith("/keys/current"));
  const library = hold(({ path }) => path.startsWith(`/users/${userID}/`));
  try {
    await worker.call(object, "holdReadsAfterCheck");
    await worker.call(object, "sync", { userID, apiKey });
    await key.reached;
    const read = worker.call<string>(object, "query", QUERY);
    await answered("the read after its check", worker.call(object, "readHeld"));
    key.release();
    await library.reached;
    await worker.call(object, "releaseReads");
    await answered("erase", worker.call(object, "erase"), AT_ONCE_MS);
    expect(
      JSON.parse(await answered("the waiting read", read, AT_ONCE_MS)),
    ).toMatchObject({ ok: false, diagnostic: { code: "source-unavailable" } });
    expect(await worker.call(object, "status")).toEqual({
      state: "never-synced",
    });
  } finally {
    key.release();
    library.release();
  }
});

async function endAfterRetryWaits(object: string): Promise<ReplicaStatus> {
  let now = 0;
  await expect
    .poll(
      async () => {
        const waits = await worker.call<number[]>(object, "syncDeadlines");
        const next = Math.min(...waits);
        if (next < SLICES.wallMs) {
          await worker.call(object, "advanceSyncTime", next - now);
          now = next;
        }
        return (await worker.call<ReplicaStatus>(object, "status")).state;
      },
      { timeout: 60_000 },
    )
    .not.toBe("syncing");
  return worker.call<ReplicaStatus>(object, "status");
}

test("a request with no answer, or a body that stops after its headers, ends at its limit: the sync fails, keeps the copy, and the next sync ends ready", async () => {
  const served = await serveCase(server, CASE);
  const bodyKey = newApiKey();
  server.api.addKey(bodyKey, READ_ALL_ACCESS);
  const cases = [
    {
      object: "hang past the limit",
      request: served,
      stop: () => worker.holdKey(served.apiKey),
    },
    {
      object: "body stops past the limit",
      request: { ...served, apiKey: bodyKey },
      stop: () =>
        worker.stallBody(
          bodyKey,
          ({ searchParams }) =>
            searchParams.has("itemKey") || searchParams.has("collectionKey"),
        ),
    },
  ];
  for (const { object, request } of cases)
    expect((await syncToEnd(worker, object, request)).state).toBe("ready");
  await advanceCase(server, CASE);
  const before = await Promise.all(
    cases.map(async ({ object }) => {
      await worker
        .call(object, "restartWithRequestLimit", 500)
        .catch(() => undefined);
      await worker.call(object, "simulateSyncTime");
      return copyDigest(worker, object);
    }),
  );
  const stops = cases.map(({ stop }) => stop());
  try {
    await Promise.all(
      cases.map(async ({ object, request }, index) => {
        await worker.call(object, "sync", request);
        await answered(`the stopped request of ${object}`, stops[index]!.held);
        expect(await endAfterRetryWaits(object)).toMatchObject({
          state: "failed",
          reason: expect.stringContaining("TimeoutError") as unknown,
          copy: expect.anything() as unknown,
        });
        expect(await copyDigest(worker, object)).toEqual(before[index]);
      }),
    );
  } finally {
    for (const { release } of stops) release();
  }
  for (const { object, request } of cases)
    expect((await syncToEnd(worker, object, request)).state).toBe("ready");
});
