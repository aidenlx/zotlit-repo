import { expect, test } from "vitest";

import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const MAX_ROWS = 13_000;

test("a first sync of typical@2#1 writes at most 13,000 rows", async () => {
  await using server = await startWorkloadServer();
  const served = await serveCase(server, "typical@2#1/scattered-edits");
  await using worker = await startReplicaWorker({ api: served.baseUrl });
  const status = await syncToEnd(worker, "typical", served);
  expect(status.state).toBe("ready");
  const { written } = await worker.call<{ written: number }>(
    "typical",
    "rowCounts",
  );
  expect(written).toBeGreaterThan(0);
  expect(written).toBeLessThanOrEqual(MAX_ROWS);
});
