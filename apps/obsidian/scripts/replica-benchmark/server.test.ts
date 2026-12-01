import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { anyOf, objectContaining } from "@zotlit/shared/__fixtures__/matchers";

import {
  BENCH_KEY,
  BENCH_USER_ID,
} from "../../bench/replica-benchmark/account.ts";
import { desktopCases, startBenchServer } from "./server.ts";
import { serveBenchWorkloads } from "./workloads.ts";

it("serves the benchmark manifest, seed, changes and assets at the printed addresses", async () => {
  await using assets = await mkdtempDisposable(join(tmpdir(), "zt-bench-"));
  const workerText = "export const fixture = true;";
  await writeFile(join(assets.path, "benchmark.mjs"), workerText);
  const cases = desktopCases({ items: 3, changed: 2, daily: 1 });
  await using server = await startBenchServer({
    host: "127.0.0.1",
    port: 0,
    pluginDir: assets.path,
    cases,
  });
  const control = (path: string) =>
    fetch(`${server.controlUrl}/__fixture/${path}`);
  const items = (key = BENCH_KEY, path = "") =>
    fetch(`${server.apiUrl}/users/${BENCH_USER_ID}/items${path}`, {
      headers: {
        Origin: "capacitor://localhost",
        "Zotero-API-Key": key,
        "Zotero-API-Version": "3",
      },
    });
  expect((await items()).status).toBe(503);
  expect(await (await control("ctl/manifest")).json()).toEqual({ cases });
  expect((await control("ctl/change?items=1&round=1")).status).toBe(409);
  const reset = await control("ctl/step?case=desktop-measure&index=0");
  expect(await reset.json()).toEqual({ apiUrl: server.apiUrl });
  const first = await items(BENCH_KEY, "?limit=1");
  const firstBody = await first.text();
  expect(JSON.parse(firstBody)).toEqual([
    objectContaining({
      data: objectContaining({
        title: "Seeded study 1 of reading habits",
      }),
    }),
  ]);
  expect(first.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(first.headers.get("Link")).toContain(server.apiUrl);
  expect(first.headers.get("Total-Results")).toBe("3");
  const version = first.headers.get("Last-Modified-Version");
  expect(await (await control("ctl/stats")).json()).toEqual({
    requests: 1,
    bytes: Buffer.byteLength(firstBody),
  });
  expect((await items("invalid")).status).toBe(403);
  expect(
    await (await control("ctl/step?case=desktop-measure&index=2")).json(),
  ).toEqual({ ok: true });
  const changed = await items(BENCH_KEY, `?since=${version}`);
  expect(await changed.json()).toEqual([
    objectContaining({
      data: objectContaining({
        title: "Seeded study 1 of reading habits, revision 1",
      }),
    }),
    objectContaining({
      data: objectContaining({
        title: "Seeded study 2 of reading habits, revision 1",
      }),
    }),
  ]);
  const before = await (await control("ctl/stats")).json();
  const asset = await control("worker/benchmark.mjs");
  expect(await asset.text()).toBe(workerText);
  expect(asset.headers.get("Access-Control-Allow-Origin")).toBe("*");
  const preflight = await fetch(`${server.controlUrl}/__fixture/ctl/reset`, {
    method: "OPTIONS",
    headers: {
      Origin: "capacitor://localhost",
      "Access-Control-Request-Method": "GET",
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(await (await control("ctl/stats")).json()).toEqual(before);
  expect(await (await control("ctl/reset?items=1")).json()).toEqual({
    apiUrl: server.apiUrl,
  });
  expect((await items()).headers.get("Total-Results")).toBe("1");
  expect(await (await control("ctl/change?items=1&round=3")).json()).toEqual({
    ok: true,
  });
  expect(await (await items()).json()).toEqual([
    objectContaining({
      data: objectContaining({
        title: "Seeded study 1 of reading habits, revision 3",
      }),
    }),
  ]);
});

it("uses the workload server's advertised address and case controls in workload mode", async () => {
  const name = "small@0.05#1/bulk-tag";
  const workload = await serveBenchWorkloads({
    host: "127.0.0.1",
    profiles: "small",
    scale: 0.05,
    selection: name,
  });
  try {
    await using server = await startBenchServer({
      host: "127.0.0.1",
      port: 0,
      pluginDir: import.meta.dirname,
      cases: workload.cases,
      workload,
    });
    const control = (index: number) =>
      fetch(
        `${server.controlUrl}/__fixture/ctl/step?case=${encodeURIComponent(name)}&index=${index}`,
      );
    const reset = await control(0);
    const { apiUrl, account } = (await reset.json()) as {
      apiUrl: string;
      account: { apiKey: string; userID: number };
    };
    expect(apiUrl).toBe(workload.url);
    expect(server.apiUrl).toBe(apiUrl);
    const endpoint = `${apiUrl}/users/${account.userID}/items?format=versions`;
    const preflight = await fetch(endpoint, {
      method: "OPTIONS",
      headers: {
        Origin: "capacitor://localhost",
        "Access-Control-Request-Method": "GET",
      },
    });
    expect(preflight.status).toBe(200);
    const response = await fetch(endpoint, {
      headers: {
        "Zotero-API-Key": account.apiKey,
        "Zotero-API-Version": "3",
      },
    });
    expect(response.status).toBe(200);
    expect(await workload.stats()).toMatchObject({ requests: 1 });
    expect(await (await control(2)).json()).toMatchObject({
      advanced: { changedObjects: anyOf(Number) },
    });
  } finally {
    await workload.close();
  }
});
