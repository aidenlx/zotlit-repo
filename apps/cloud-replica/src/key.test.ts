import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { TextHits } from "#__fixtures__/worker.ts";
import { afterAll, beforeAll, expect, test } from "vitest";

import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { advanceCase, serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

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

test("no key reaches storage, a log line, an error or an answer", async () => {
  const answers: string[] = [];
  const call = async (method: string, ...args: unknown[]) => {
    try {
      answers.push(JSON.stringify(await worker.call("keys", method, ...args)));
    } catch (error) {
      answers.push(String(error));
    }
  };
  let failing = false;
  server.api.inject({
    match: ({ path }) => failing && path !== "/keys/current",
    times: Number.MAX_SAFE_INTEGER,
    answer: { status: 400, body: "Bad request" },
  });
  const revoked = newApiKey();
  server.api.addKey(revoked, READ_ALL_ACCESS);
  const keys = [
    served.apiKey,
    revoked,
    "a key that Zotero does not know",
    "with\nnew line",
  ];

  await syncToEnd(worker, "keys", served);
  await advanceCase(server, CASE);
  await call("sync", served);
  await call("sync", served);
  await syncToEnd(worker, "keys", served);
  await call("query", { fields: '["key","title"]', limit: "5" });
  await call("query", { filter: "title ==" });
  await call("values", { kind: "tags" });
  await call("schema", {});
  await call("guide", {});
  failing = true;
  expect((await syncToEnd(worker, "keys", served)).state).toBe("failed");
  failing = false;
  await call("status");
  await call("sync", { userID: String(served.userID), apiKey: served.apiKey });
  server.api.revokeKey(revoked);
  await syncToEnd(worker, "keys", { ...served, apiKey: revoked });
  await syncToEnd(worker, "keys", { ...served, apiKey: keys[2]! });
  await call("sync", { ...served, apiKey: keys[3]! });
  await call("status");
  await call("source");

  const title = (
    JSON.parse(
      await worker.call<string>("keys", "query", {
        fields: '["title"]',
        limit: "1",
      }),
    ) as { rows: { values: { title: string } }[] }
  ).rows[0]!.values.title;
  const findText = (text: string) =>
    worker.call<TextHits>("keys", "findText", text);
  expect((await findText(title)).copyRows).toBeGreaterThan(0);
  expect((await findText("syncedAt")).storageRows).toBeGreaterThan(0);
  expect(answers.join("\n")).toContain("zotlit:query-guide");

  const seen = [...answers, ...worker.answers, ...worker.logs].join("\n");
  for (const key of keys.flatMap((key) => [
    key,
    JSON.stringify(key).slice(1, -1),
  ])) {
    expect(await findText(key)).toEqual({
      storageRows: 0,
      copyRows: 0,
      tables: [],
    });
    expect(seen).not.toContain(key);
  }
});
