import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments, ReplicaStatus } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { expectDescription } from "@zotlit/query-views/__fixtures__/item-query/operational-diagnostic.ts";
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
import { COPY_LOST, OUTDATED } from "#lifecycle.ts";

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

const LOSSES = {
  "a build with another replica stamp starts": {
    lose: (object: string) =>
      worker.call(object, "restartAsBuild").catch(() => undefined),
    before: OUTDATED,
    status: OUTDATED,
  },
  "the store loses the copy behind the saved state": {
    lose: (object: string) =>
      worker.call(object, "loseCopy").catch(() => undefined),
    before: { state: "ready" },
    status: { state: "failed", reason: COPY_LOST, copy: null },
  },
} as const satisfies Record<
  string,
  {
    lose: (object: string) => Promise<unknown>;
    before: Partial<ReplicaStatus>;
    status: ReplicaStatus;
  }
>;

const CASES = Object.entries(LOSSES).flatMap(([name, loss]) =>
  [false, true].map((restarted) => ({ name, ...loss, restarted })),
);

async function readyThenLost(
  object: string,
  { lose, restarted }: (typeof CASES)[number],
) {
  expect((await syncToEnd(worker, object, served)).state).toBe("ready");
  await lose(object);
  if (restarted) await restart(object);
}

async function expectNoCopyReads(object: string, status: ReplicaStatus) {
  for (const [method, args] of READS) {
    const answer = JSON.parse(
      await answered(
        `${method} of ${object}`,
        worker.call<string>(object, method, args),
        AT_ONCE_MS,
      ),
    ) as { diagnostic: unknown };
    expectDescription(answer.diagnostic);
    const reason = expect.any(String) as unknown;
    expect(answer).toMatchObject({
      ok: false,
      diagnostic: {
        code: "source-unavailable",
        message: expect.stringContaining("no copy of the library") as unknown,
        replica:
          "reason" in status
            ? {
                state: status.state,
                copy: null,
                reason,
              }
            : status,
      },
    });
  }
}

describe("a saved copy that the store does not hold", () => {
  test.each(CASES)(
    "when $name (restarted: $restarted), each read answers at once and says so, erase() answers, and a sync makes the copy again",
    async (lost) => {
      const object = `${lost.name}, ${String(lost.restarted)}, erase`;
      await readyThenLost(object, lost);
      expect(await worker.call(object, "status")).toMatchObject(lost.before);
      await expectNoCopyReads(object, lost.status);
      expect(await worker.call(object, "status")).toEqual(lost.status);

      await answered("erase", worker.call(object, "erase"), AT_ONCE_MS);
      expect(await worker.call<number>(object, "storedRows")).toBe(0);
      expect((await syncToEnd(worker, object, served)).state).toBe("ready");
      expect(await copyDigest(worker, object, ALL_ROWS)).toEqual(fresh);
      await restart(object);
      expect((await worker.call<ReplicaStatus>(object, "status")).state).toBe(
        "ready",
      );
    },
  );

  test.each(CASES)(
    "when $name (restarted: $restarted), a sync with no erase ends ready, and a read during it answers at once",
    async (lost) => {
      const object = `${lost.name}, ${String(lost.restarted)}, sync`;
      await readyThenLost(object, lost);
      await expectNoCopyReads(object, lost.status);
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
    },
  );
});
