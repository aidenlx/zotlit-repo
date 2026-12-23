import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type {
  Copy,
  InvalidSyncRequest,
  ReplicaStatus,
  SourceOffer,
} from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import { SYNC_REQUEST_RULES } from "#interface.ts";
import { buildFacts } from "#scripts/bundle.ts";

const CASE = "small@2#1/scattered-edits";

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

const copyOf = (status: ReplicaStatus): Copy => {
  if (status.state !== "ready") throw new Error(JSON.stringify(status));
  return status.copy;
};

const versions = (copy: Copy) =>
  copy.libraries.map(({ library, version }) => [
    `${library.type}:${library.id}`,
    version,
  ]);

const itemCount = async (object: string) =>
  (
    JSON.parse(
      await worker.call<string>(object, "query", {
        limit: "all",
        fields: '["key"]',
      }),
    ) as {
      rows: unknown[];
    }
  ).rows.length;

describe("the Replica", () => {
  test("the script answers 404 to each request", async () => {
    expect(await worker.productionStatus()).toBe(404);
  });

  test("source() gives the repository and the commit of the build", async () => {
    expect(await worker.call<SourceOffer>("source", "source")).toEqual({
      repository: "https://github.com/aidenlx/zotlit-repo",
      commit: buildFacts().commit,
    });
  });

  test("a first sync, a later sync and a sync with no change", async () => {
    expect(await worker.call("library", "status")).toEqual({
      state: "never-synced",
    });
    const started = await worker.call<ReplicaStatus>("library", "sync", served);
    expect(started.state).toBe("syncing");
    const first = copyOf(await waitForEnd(worker, "library"));
    expect(first.libraries.length).toBeGreaterThan(0);
    const items = await itemCount("library");
    expect(items).toBeGreaterThan(0);

    await advanceCase(server, CASE);
    const later = copyOf(await syncToEnd(worker, "library", served));
    expect(versions(later)).not.toEqual(versions(first));
    expect(
      Temporal.Instant.compare(
        Temporal.Instant.from(later.syncedAt),
        Temporal.Instant.from(first.syncedAt),
      ),
    ).toBeGreaterThan(0);

    const before = server.requests();
    const unchanged = copyOf(await syncToEnd(worker, "library", served));
    expect(versions(unchanged)).toEqual(versions(later));
    expect(server.requests() - before).toBeLessThan(10);
  });

  test("two sync calls at once run one sync", async () => {
    const before = server.requests();
    await syncToEnd(worker, "alone", served);
    const one = server.requests() - before;

    const start = server.requests();
    const answers = await Promise.all([
      worker.call<ReplicaStatus>("together", "sync", served),
      worker.call<ReplicaStatus>("together", "sync", served),
    ]);
    expect(answers.map(({ state }) => state)).toEqual(["syncing", "syncing"]);
    copyOf(await waitForEnd(worker, "together"));
    expect(server.requests() - start).toBe(one);
  });

  test("sync refuses a request with a wrong field, gives the rule of the field, and does not change the object", async () => {
    const before = server.requests();
    expect(
      await worker.call<InvalidSyncRequest>("invalid", "sync", {
        ...served,
        userID: -7,
      }),
    ).toEqual({ state: "invalid-request", reason: SYNC_REQUEST_RULES.userID });
    expect(await worker.call("invalid", "status")).toEqual({
      state: "never-synced",
    });
    expect(server.requests()).toBe(before);
  });

  test("a refused key keeps the copy readable", async () => {
    const apiKey = newApiKey();
    server.api.addKey(apiKey, READ_ALL_ACCESS);
    const copy = copyOf(
      await syncToEnd(worker, "refused", { ...served, apiKey }),
    );
    const items = await itemCount("refused");
    server.api.revokeKey(apiKey);
    const refused = await syncToEnd(worker, "refused", { ...served, apiKey });
    expect(refused).toMatchObject({ state: "refused", copy });
    expect(await itemCount("refused")).toBe(items);
    expect(await worker.call("refused", "status")).toEqual(refused);
  });

  test("a sync with a good key after a refused first sync ends ready", async () => {
    const object = "refused first";
    expect(
      await syncToEnd(worker, object, { ...served, apiKey: newApiKey() }),
    ).toMatchObject({ state: "refused", copy: null });
    copyOf(await syncToEnd(worker, object, served));
    expect(await itemCount(object)).toBeGreaterThan(0);
  });

  test("erase() leaves no row", async () => {
    copyOf(await syncToEnd(worker, "erased", served));
    expect(await worker.call<number>("erased", "storedRows")).toBeGreaterThan(
      0,
    );
    await worker.call("erased", "erase");
    expect(await worker.call<number>("erased", "storedRows")).toBe(0);
    expect(await worker.call("erased", "status")).toEqual({
      state: "never-synced",
    });
  });
});
