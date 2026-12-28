import type { LogRecord } from "@logtape/logtape";
import { configure, reset } from "@logtape/logtape";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";

const dirError = new Error("Zotero data directory unavailable");
const readDataDir = vi.fn(() => {
  throw dirError;
});
const fetch = vi.fn();
const records: LogRecord[] = [];
let enabled: boolean;

beforeEach(async () => {
  vi.resetModules();
  readDataDir.mockClear();
  fetch.mockClear();
  records.length = 0;
  enabled = true;
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("Localization", class {});
  vi.stubGlobal("Zotero", {
    Prefs: {
      get(key: string) {
        if (key === "extensions.zotlit.notify") return enabled;
        if (key === "extensions.zotlit.notify-url") return "http://localhost";
      },
    },
    Profile: { dir: "/profile" },
    DataDirectory: {
      get dir() {
        return readDataDir();
      },
    },
    File: { pathToFileURI: (path: string) => `file://${path}` },
  });
  await import("#prefs/index.ts");
  await configure({
    sinks: { memory: (record) => void records.push(record) },
    loggers: [
      {
        category: ["zotlit", "zotero"],
        lowestLevel: "debug",
        sinks: ["memory"],
      },
      { category: ["logtape", "meta"], lowestLevel: "error", sinks: [] },
    ],
  });
});

afterEach(async () => {
  await reset();
  vi.unstubAllGlobals();
});

async function senderFactory() {
  const { Effect, Layer, ManagedRuntime } = await import("effect");
  const { NotifySender, layerNotifySender } = await import("./send.ts");
  const { layerCompanionHttpClient } = await import("#kit/http.ts");
  const runtime = ManagedRuntime.make(
    layerNotifySender.pipe(Layer.provide(layerCompanionHttpClient)),
  );
  const { send } = await runtime.runPromise(Effect.service(NotifySender));
  return () => (event: Parameters<typeof send>[0]) =>
    runtime.runPromise(send(event));
}

it("logs a preparation failure and resolves without sending", async () => {
  const createSender = await senderFactory();

  await expect(
    createSender()({ event: "db/updated" }),
  ).resolves.toBeUndefined();

  expect(fetch).not.toHaveBeenCalled();
  expect(records).toContainEqual(
    expect.objectContaining({
      level: "warning",
      properties: objectContaining({ error: dirError }),
    }),
  );
});

it("skips notification preparation when notifications are disabled", async () => {
  enabled = false;
  const createSender = await senderFactory();

  await expect(
    createSender()({ event: "db/updated" }),
  ).resolves.toBeUndefined();

  expect(readDataDir).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(records).toEqual([]);
});
