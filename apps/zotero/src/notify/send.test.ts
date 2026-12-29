import type { LogRecord } from "#kit/log.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { anyOf, objectContaining } from "@zotlit/shared/__fixtures__/matchers";

const dirError = new Error("Zotero data directory unavailable");
const readDataDir = vi.fn((): string => {
  throw dirError;
});
const fetch = vi.fn();
const records: LogRecord[] = [];
let enabled: boolean;
let url: string;

beforeEach(async () => {
  vi.resetModules();
  readDataDir.mockClear();
  fetch.mockClear();
  records.length = 0;
  enabled = true;
  url = "http://localhost";
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("Localization", class {});
  vi.stubGlobal("Zotero", {
    Prefs: {
      get(key: string) {
        if (key === "extensions.zotlit.notify") return enabled;
        if (key === "extensions.zotlit.notify-url") return url;
      },
    },
    File: {
      pathToFileURI: (path: string) =>
        `file://${path === "/data" ? readDataDir() : path}`,
    },
  });
  const { replaceLogSink } = await import("#kit/log.ts");
  replaceLogSink((record) => void records.push(record));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function senderFactory() {
  const { Effect, Layer, ManagedRuntime } = await import("effect");
  const { NotifySender, layerNotifySender } = await import("./send.ts");
  const { layerCompanionHttpClient } = await import("#kit/http.ts");
  const { ZoteroEnv } = await import("#kit/env.ts");
  const { layerZoteroFiles } = await import("#kit/files.ts");
  const { layerZoteroPrefs } = await import("#kit/prefs.ts");
  const { layerCompanionPrefs } = await import("#prefs/index.ts");
  const env = Layer.succeed(ZoteroEnv, {
    profileDir: "/profile",
    dataDir: "/data",
    locale: "en-US",
    hostName: Effect.succeed("host"),
  });
  const runtime = ManagedRuntime.make(
    layerNotifySender.pipe(
      Layer.provide(
        Layer.mergeAll(
          env,
          layerZoteroFiles,
          layerCompanionPrefs.pipe(Layer.provide(layerZoteroPrefs)),
          layerCompanionHttpClient,
        ),
      ),
    ),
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

it("stops a request that the listener does not answer in 10 seconds", async () => {
  vi.useFakeTimers();
  readDataDir.mockImplementationOnce(() => "/data");
  let signal: AbortSignal | undefined;
  fetch.mockImplementationOnce(
    (_url: URL, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        signal = init.signal ?? undefined;
        signal?.addEventListener("abort", () =>
          reject(new Error("request aborted")),
        );
      }),
  );
  const createSender = await senderFactory();

  const sent = createSender()({ event: "db/updated" });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);

  await expect(sent).resolves.toBeUndefined();
  expect(signal?.aborted).toBe(true);
  expect(records).toContainEqual(
    expect.objectContaining({
      level: "warning",
      message: ["failed to notify listener"],
    }),
  );
});

it("logs a warning and sends nothing for a notify URL with no scheme", async () => {
  readDataDir.mockImplementationOnce(() => "/data");
  url = "127.0.0.1:9091";
  const createSender = await senderFactory();

  await expect(
    createSender()({ event: "db/updated" }),
  ).resolves.toBeUndefined();

  expect(fetch).not.toHaveBeenCalled();
  expect(records).toContainEqual(
    expect.objectContaining({
      level: "warning",
      message: ["failed to notify listener"],
      properties: objectContaining({ error: anyOf(TypeError) }),
    }),
  );
});
