import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { expectDescription } from "@zotlit/query-views/__fixtures__/item-query/operational-diagnostic.ts";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@0.02#1/scattered-edits";
const OBJECT = "reads";
const METHODS = ["query", "values", "schema", "guide"] as const;

let server: WorkloadServer;
let worker: ReplicaWorker;

beforeAll(async () => {
  server = await startWorkloadServer();
  const served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  expect((await syncToEnd(worker, OBJECT, served)).state).toBe("ready");
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

interface Envelope {
  readonly command: string;
  readonly ok: unknown;
  readonly diagnostic?: { readonly code: string };
}

const answer = async (method: string, input: unknown) =>
  JSON.parse(await worker.call<string>(OBJECT, method, input)) as Envelope;

describe("each read answers a JSON envelope", () => {
  test.each<[string, unknown, string | null]>([
    [
      "a filter in 2,000 parentheses",
      { filter: `${"(".repeat(2_000)}key == "A"${")".repeat(2_000)}` },
      "invalid-filter",
    ],
    [
      "a replace() that builds a text past the limit of V8",
      {
        filter:
          '"a".repeat(1000).replace("a", "a".repeat(1000)).replace("a", "a".repeat(1000)) == "x"',
        fields: '["key"]',
        limit: "1",
      },
      null,
    ],
  ])("query of %s", async (_name, input, code) => {
    const envelope = await answer("query", input);
    expect(envelope.command).toBe("zotlit:query");
    expect(typeof envelope.ok).toBe("boolean");
    expect(envelope.diagnostic?.code).not.toBe("internal-error");
    expect(envelope).toMatchObject(
      code === null ? {} : { ok: false, diagnostic: { code } },
    );
  });

  test.each(METHODS)(
    "%s refuses an argument that is not an object of texts, and names no value of it",
    async (method) => {
      const envelope = await answer(method, {
        filter: "SECRET-VALUE",
        limit: 3,
      });
      expect(envelope).toMatchObject({
        ok: false,
        diagnostic: { code: "invalid-argument" },
      });
      expectDescription(envelope.diagnostic);
      expect(JSON.stringify(envelope)).not.toContain("SECRET-VALUE");
      expect(await answer(method, null)).toMatchObject({
        ok: false,
        diagnostic: { code: "invalid-argument" },
      });
    },
  );

  test("a defect of the query code answers internal-error with no part of the query, and the log holds the detail", async () => {
    const formulas = JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 20_000 }, (_, index) => [
          `f${index}`,
          index === 0 ? '"SECRET-TEXT"' : `formula.f${index - 1}`,
        ]),
      ),
    );
    const envelope = await answer("query", {
      formulas,
      fields: '["formula.f19999"]',
      limit: "1",
    });
    expect(envelope).toMatchObject({
      command: "zotlit:query",
      ok: false,
      diagnostic: { code: "internal-error" },
    });
    expectDescription(envelope.diagnostic);
    expect(JSON.stringify(envelope)).not.toContain("SECRET-TEXT");
    expect(worker.logs.join("\n")).toContain(
      "ZotLit Query failed with an internal error",
    );
  });
});
