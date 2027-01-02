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
        if (key === "extensions.zotero.zotlit.localToken") return "test-token";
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
    layerNotifySender("2.3.0").pipe(
      Layer.provide(
        Layer.mergeAll(
          env,
          layerZoteroFiles,
          layerZoteroPrefs,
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

it("sends a notify event to ObsidianApi with the version and bearer token", async () => {
  readDataDir.mockImplementationOnce(() => "/data");
  fetch.mockImplementationOnce(() =>
    Promise.resolve(new Response(null, { status: 204 })),
  );
  const createSender = await senderFactory();

  await createSender()({
    event: "reader/active",
    itemID: 11,
    attachmentID: 22,
    selected: [33],
  });

  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0] as [URL, RequestInit];
  expect(url.toString()).toBe("http://localhost/zotlit/v1/notify");
  const headers = new Headers(init.headers);
  expect(headers.get("x-zotlit-client-version")).toBe("2.3.0");
  expect(headers.get("authorization")).toBe("Bearer test-token");
  const body = await new Response(init.body).text();
  expect(JSON.parse(body)).toEqual({
    event: "reader/active",
    itemID: 11,
    attachmentID: 22,
    selected: [33],
    profilePath: "/profile",
    dataPath: "/data",
  });
});
