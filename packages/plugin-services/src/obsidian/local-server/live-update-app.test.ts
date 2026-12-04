import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import {
  acceptedSourceIds,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
  SOURCE_MISMATCH_STATUS,
  sourceIdFromUris,
} from "@zotlit/protocol";

import type { LiveUpdateAppDeps } from "./live-update-app.ts";
import { liveUpdateApp } from "./live-update-app.ts";

const SOURCE_ID = "a1b2c3d4";

function createLiveUpdateApp(deps: LiveUpdateAppDeps) {
  const app = liveUpdateApp(deps);
  return {
    request: async (path: string, init?: RequestInit) => {
      const request = new Request(new URL(path, "http://localhost"), init);
      const url = new URL(request.url);
      const response = await Effect.runPromise(
        app({
          method: request.method,
          url: url.pathname + url.search,
          headers: Object.fromEntries(request.headers),
          text: Effect.promise(() => request.text()),
        }),
      );
      return new Response(
        request.method === "HEAD" ? null : (response.body ?? null),
        { status: response.status, headers: response.headers },
      );
    },
  };
}

function headers(
  overrides: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
    [SOURCE_ID_HEADER]: SOURCE_ID,
  };
  return Object.assign(base, overrides);
}

function makeDeps(
  overrides: Partial<LiveUpdateAppDeps> = {},
): LiveUpdateAppDeps {
  return {
    enabled: () => true,
    hostname: () => "127.0.0.1",
    acceptedSourceIds: () => [SOURCE_ID],
    localItemIds: () => true,
    refusedForSource: vi.fn(),
    noteIndex: {
      whenIndexed: () => Promise.resolve(true),
      getIndexedItemKeys: () => ["ABCD2345", "ZZZ99999g17"],
    },
    onNotify: vi.fn(),
    onUpdateMany: vi.fn(),
    onImportNotes: vi.fn(),
    ...overrides,
  };
}

describe("the Live updates toggle", () => {
  it("answers 404 on every route while it is off", async () => {
    const app = createLiveUpdateApp(makeDeps({ enabled: () => false }));

    const status = await Promise.all(
      [
        app.request("/literature-notes", { headers: headers() }),
        app.request("/notify", {
          method: "POST",
          headers: { ...headers(), "content-type": "application/json" },
          body: JSON.stringify({ event: "db/updated" }),
        }),
      ].map(async (res) => (await res).status),
    );

    expect(status).toEqual([404, 404]);
  });
});

describe("the online library as the source", () => {
  it("discards each request that names items of Zotero on this computer, and still answers the note status", async () => {
    const onNotify = vi.fn();
    const onUpdateMany = vi.fn();
    const onImportNotes = vi.fn();
    const refusedForSource = vi.fn();
    const app = createLiveUpdateApp(
      makeDeps({
        localItemIds: () => false,
        refusedForSource,
        onNotify,
        onUpdateMany,
        onImportNotes,
      }),
    );
    const json = { ...headers(), "content-type": "application/json" };

    const update = await app.request("/literature-notes", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ items: [1, 2] }),
    });
    const notes = await app.request("/zotero-notes", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ items: [1], mode: "child" }),
    });
    const notify = await app.request("/notify", {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        event: "reader/active",
        itemID: 1,
        attachmentID: 2,
      }),
    });
    const status = await app.request("/literature-notes", {
      headers: headers(),
    });

    expect([update.status, notes.status, notify.status]).toEqual([
      SOURCE_MISMATCH_STATUS,
      SOURCE_MISMATCH_STATUS,
      204,
    ]);
    expect([await update.json(), await notes.json()]).toEqual([
      { reason: "online-library" },
      { reason: "online-library" },
    ]);
    expect(notify.body).toBeNull();
    expect(onUpdateMany).not.toHaveBeenCalled();
    expect(onImportNotes).not.toHaveBeenCalled();
    expect(onNotify).not.toHaveBeenCalled();
    expect(refusedForSource).toHaveBeenCalledTimes(2);
    expect(status.status).toBe(200);
  });
});

describe("GET /literature-notes", () => {
  it("rejects an older protocol version with 426", async () => {
    const app = createLiveUpdateApp(makeDeps());

    const res = await app.request("/literature-notes", {
      headers: headers({ [PROTOCOL_VERSION_HEADER]: "3" }),
    });

    expect(res.status).toBe(426);
  });

  it("rejects a missing protocol version header with 426", async () => {
    const app = createLiveUpdateApp(makeDeps());
    const reqHeaders = headers();
    delete reqHeaders[PROTOCOL_VERSION_HEADER];

    const res = await app.request("/literature-notes", {
      headers: reqHeaders,
    });

    expect(res.status).toBe(426);
  });

  it("discards a request with a mismatched source id via 204", async () => {
    const app = createLiveUpdateApp(makeDeps());

    const res = await app.request("/literature-notes", {
      headers: headers({ [SOURCE_ID_HEADER]: "deadbeef" }),
    });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("discards a request when the install has no configured source id", async () => {
    const app = createLiveUpdateApp(makeDeps({ acceptedSourceIds: () => [] }));

    const res = await app.request("/literature-notes", {
      headers: headers(),
    });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("awaits whenIndexed so a startup-time query reflects the post-scan keys", async () => {
    let resolveScan!: (indexed: boolean) => void;
    const scanned = new Promise<boolean>((resolve) => {
      resolveScan = resolve;
    });
    let keys: string[] = [];
    const app = createLiveUpdateApp(
      makeDeps({
        noteIndex: {
          whenIndexed: () => scanned,
          getIndexedItemKeys: () => keys,
        },
      }),
    );

    const pending = app.request("/literature-notes", { headers: headers() });
    keys = ["ABCD2345"];
    resolveScan(true);

    const res = await pending;
    await expect(res.json()).resolves.toEqual({ keys: ["ABCD2345"] });
  });

  it("answers 404, not the keys so far, when the server stops before the scan ends", async () => {
    const app = createLiveUpdateApp(
      makeDeps({
        noteIndex: {
          whenIndexed: () => Promise.resolve(false),
          getIndexedItemKeys: () => ["ABCD2345"],
        },
      }),
    );

    const res = await app.request("/literature-notes", { headers: headers() });

    expect(res.status).toBe(404);
  });
});

describe("POST /notify", () => {
  it("discards a foreign notification via 204", async () => {
    const onNotify = vi.fn();
    const app = createLiveUpdateApp(makeDeps({ onNotify }));

    const res = await app.request("/notify", {
      method: "POST",
      headers: {
        ...headers({ [SOURCE_ID_HEADER]: "deadbeef" }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ event: "db/updated" }),
    });

    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
    expect(onNotify).not.toHaveBeenCalled();
  });

  it("acks 204 to a db/updated event of an older Companion and dispatches nothing", async () => {
    const onNotify = vi.fn();
    const app = createLiveUpdateApp(makeDeps({ onNotify }));

    const res = await app.request("/notify", {
      method: "POST",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify({ event: "db/updated" }),
    });

    expect(res.status).toBe(204);
    expect(onNotify).not.toHaveBeenCalled();
  });

  it("dispatches a valid reader event and acks 204", async () => {
    const onNotify = vi.fn();
    const app = createLiveUpdateApp(makeDeps({ onNotify }));
    const event = { event: "reader/inactive" };

    const res = await app.request("/notify", {
      method: "POST",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });

    expect(res.status).toBe(204);
    expect(onNotify).toHaveBeenCalledWith(event);
  });

  it("rejects a malformed body with 400", async () => {
    const onNotify = vi.fn();
    const app = createLiveUpdateApp(makeDeps({ onNotify }));

    const res = await app.request("/notify", {
      method: "POST",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify({ event: "bogus" }),
    });

    expect(res.status).toBe(400);
    expect(onNotify).not.toHaveBeenCalled();
  });
});

describe.each([
  { path: "/literature-notes", body: { items: [1, 2], scope: "full" } },
  { path: "/zotero-notes", body: { items: [1, 2], mode: "note" } },
])("PUT $path source gate", ({ path, body }) => {
  it.each([
    {
      scenario: "a different source",
      accepted: [SOURCE_ID],
      received: "deadbeef",
    },
    { scenario: "no configured source", accepted: [], received: SOURCE_ID },
  ])("discards a batch with $scenario", async ({ accepted, received }) => {
    const onUpdateMany = vi.fn();
    const onImportNotes = vi.fn();
    const app = createLiveUpdateApp(
      makeDeps({
        acceptedSourceIds: () => accepted,
        onUpdateMany,
        onImportNotes,
      }),
    );

    const res = await app.request(path, {
      method: "PUT",
      headers: {
        ...headers({ [SOURCE_ID_HEADER]: received }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    await yieldToMain();
    expect(onUpdateMany).not.toHaveBeenCalled();
    expect(onImportNotes).not.toHaveBeenCalled();
    expect(res.status).toBe(SOURCE_MISMATCH_STATUS);
    expect(await res.json()).toEqual({ reason: "other-database" });
  });

  it("names the online library when it is the source and the source id differs", async () => {
    const app = createLiveUpdateApp(
      makeDeps({ acceptedSourceIds: () => [], localItemIds: () => false }),
    );

    const res = await app.request(path, {
      method: "PUT",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(res.status).toBe(SOURCE_MISMATCH_STATUS);
    expect(await res.json()).toEqual({ reason: "online-library" });
  });
});

describe("PUT /literature-notes", () => {
  it("fires onUpdateMany with the parsed batch after decoupling", async () => {
    const onUpdateMany = vi.fn();
    const app = createLiveUpdateApp(makeDeps({ onUpdateMany }));
    const body = { items: [1, 2, 3], scope: "full" };

    const res = await app.request("/literature-notes", {
      method: "PUT",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(res.status).toBe(204);
    await vi.waitFor(() =>
      expect(onUpdateMany).toHaveBeenCalledWith({
        items: [1, 2, 3],
        scope: "full",
      }),
    );
  });
});

describe("PUT /literature-notes from an install with an accented folder name", () => {
  const toFileUri = (path: string) => `file://${encodeURI(path)}`;
  const profile =
    "/Users/me/Library/Application Support/Zotero/Profiles/abcd.default";
  const composed = "/Users/me/Caf\u00e9/Zotero";
  const decomposed = "/Users/me/Cafe\u0301/Zotero";
  const writer = (dataPath: string) =>
    sourceIdFromUris(toFileUri(profile), toFileUri(dataPath));

  it.each([
    {
      scenario: "a composed folder and a decomposed sender",
      local: composed,
      sender: decomposed,
    },
    {
      scenario: "a decomposed folder and a composed sender",
      local: decomposed,
      sender: composed,
    },
  ])("accepts the batch for $scenario", async ({ local, sender }) => {
    const onUpdateMany = vi.fn();
    const app = createLiveUpdateApp(
      makeDeps({
        acceptedSourceIds: () => acceptedSourceIds(profile, local, toFileUri),
        onUpdateMany,
      }),
    );

    const res = await app.request("/literature-notes", {
      method: "PUT",
      headers: {
        ...headers({ [SOURCE_ID_HEADER]: writer(sender) }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ items: [1], scope: "full" }),
    });

    expect(res.status).toBe(204);
    await vi.waitFor(() =>
      expect(onUpdateMany).toHaveBeenCalledWith({ items: [1], scope: "full" }),
    );
  });

  it("answers a sender from an unrelated folder with the source mismatch status", async () => {
    const onUpdateMany = vi.fn();
    const app = createLiveUpdateApp(
      makeDeps({
        acceptedSourceIds: () =>
          acceptedSourceIds(profile, composed, toFileUri),
        onUpdateMany,
      }),
    );

    const res = await app.request("/literature-notes", {
      method: "PUT",
      headers: {
        ...headers({ [SOURCE_ID_HEADER]: writer("/Users/me/Other/Zotero") }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ items: [1], scope: "full" }),
    });

    await yieldToMain();
    expect(onUpdateMany).not.toHaveBeenCalled();
    expect(res.status).toBe(SOURCE_MISMATCH_STATUS);
  });
});

describe("requests outside the four routes", () => {
  const json = () => ({ ...headers(), "Content-Type": "application/json" });

  it.each([
    {
      scenario: "an unknown path",
      path: "/unknown",
      init: {},
      status: 404,
      text: "404 Not Found",
    },
    {
      scenario: "an unsupported method",
      path: "/notify",
      init: { method: "DELETE" },
      status: 404,
      text: "404 Not Found",
    },
    {
      scenario: "a trailing slash",
      path: "/literature-notes/?x=1",
      init: {},
      status: 200,
      text: '{"keys":["ABCD2345","ZZZ99999g17"]}',
    },
    {
      scenario: "HEAD on the note status",
      path: "/literature-notes",
      init: { method: "HEAD" },
      status: 200,
      text: "",
    },
    {
      scenario: "malformed JSON",
      path: "/notify",
      init: { method: "POST", body: "{" },
      status: 400,
      text: "Malformed JSON in request body",
    },
  ])("answers $scenario as before", async ({ path, init, status, text }) => {
    const app = createLiveUpdateApp(makeDeps());

    const res = await app.request(path, { headers: json(), ...init });

    expect([res.status, await res.text()]).toEqual([status, text]);
  });

  it("validates a body without a JSON content type as an empty object", async () => {
    const onNotify = vi.fn();
    const app = createLiveUpdateApp(makeDeps({ onNotify }));

    const res = await app.request("/notify", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ event: "db/updated" }),
    });

    expect(res.status).toBe(400);
    expect(onNotify).not.toHaveBeenCalled();
  });
});

describe("browser and Companion requests", () => {
  it("refuses a browser update before checking the source or updating notes", async () => {
    const onUpdateMany = vi.fn();
    const enabled = vi.fn(() => true);
    const app = createLiveUpdateApp(makeDeps({ enabled, onUpdateMany }));
    const res = await app.request("/literature-notes", {
      method: "PUT",
      headers: {
        ...headers(),
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ items: [1], scope: "full" }),
    });
    await yieldToMain();
    expect([res.status, await res.text()]).toEqual([403, ""]);
    expect(enabled).not.toHaveBeenCalled();
    expect(onUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses a fetch metadata header before reading the note index", async () => {
    const whenIndexed = vi.fn(async () => true);
    const getIndexedItemKeys = vi.fn(() => []);
    const app = createLiveUpdateApp(
      makeDeps({ noteIndex: { whenIndexed, getIndexedItemKeys } }),
    );
    const res = await app.request("/literature-notes", {
      headers: { ...headers(), "Sec-Fetch-Site": "same-origin" },
    });
    expect([res.status, await res.text()]).toEqual([403, ""]);
    expect(whenIndexed).not.toHaveBeenCalled();
    expect(getIndexedItemKeys).not.toHaveBeenCalled();
  });

  it.each([
    ["OPTIONS", "Origin", "https://example.org"],
    ["HEAD", "Origin", ""],
    ["GET", "Sec-Fetch-Site", ""],
  ])("refuses %s with %s on an unknown path", async (method, header, value) => {
    const app = createLiveUpdateApp(makeDeps());
    const res = await app.request("/unknown", {
      method,
      headers: { [header]: value },
    });
    expect([res.status, await res.text()]).toEqual([403, ""]);
  });

  it.each([
    ["attacker.example:47999", "127.0.0.1"],
    ["attacker.example", "127.0.0.1"],
    ["mypc.local:9091", "0.0.0.0"],
  ])(
    "refuses Host %s when bound to %s before reading the index",
    async (host, hostname) => {
      const whenIndexed = vi.fn(async () => true);
      const getIndexedItemKeys = vi.fn(() => []);
      const enabled = vi.fn(() => true);
      const app = createLiveUpdateApp(
        makeDeps({
          enabled,
          hostname: () => hostname,
          noteIndex: { whenIndexed, getIndexedItemKeys },
        }),
      );
      const res = await app.request("/literature-notes", {
        headers: headers({ Host: host }),
      });
      expect([res.status, await res.text()]).toEqual([403, ""]);
      expect(enabled).not.toHaveBeenCalled();
      expect(whenIndexed).not.toHaveBeenCalled();
      expect(getIndexedItemKeys).not.toHaveBeenCalled();
    },
  );

  it.each([
    "127.0.0.1",
    "127.0.0.1:9091",
    "localhost",
    "localhost:9091",
    "[::1]",
    "[::1]:9091",
    "192.168.1.20",
    "192.168.1.20:9091",
    "mypc.local",
    "mypc.local:9091",
    "LOCALHOST:9091",
    "localhost.:9091",
    "MyPC.Local.",
  ])("accepts Companion Host %s", async (host) => {
    const app = createLiveUpdateApp(makeDeps({ hostname: () => "mypc.local" }));
    const res = await app.request("/literature-notes", {
      headers: headers({ Host: host }),
    });
    expect(res.status).toBe(200);
  });

  it("normalizes the configured hostname on each request", async () => {
    let hostname = "MyPC.Local.";
    const app = createLiveUpdateApp(makeDeps({ hostname: () => hostname }));
    const request = () =>
      app.request("/literature-notes", {
        headers: headers({ Host: "mypc.local" }),
      });
    expect((await request()).status).toBe(200);
    hostname = "other.local";
    expect((await request()).status).toBe(403);
  });

  const loopback = "127.0.0.1:47999";
  it.each([
    {
      method: "POST",
      path: "/notify",
      body: JSON.stringify({ event: "db/updated" }),
      host: loopback,
    },
    {
      method: "GET",
      path: "/literature-notes",
      body: undefined,
      host: loopback,
    },
    {
      method: "PUT",
      path: "/literature-notes",
      body: JSON.stringify({ items: [1], scope: "full" }),
      host: loopback,
    },
    {
      method: "PUT",
      path: "/zotero-notes",
      body: JSON.stringify({ items: [1], mode: "child" }),
      host: loopback,
    },
    {
      method: "GET",
      path: "/literature-notes",
      body: undefined,
      host: "192.168.1.20:9091",
    },
  ])(
    "accepts Companion $method $path at $host",
    async ({ method, path, body, host }) => {
      const app = createLiveUpdateApp(makeDeps());
      const res = await app.request(path, {
        method,
        body,
        headers: {
          Host: host,
          "User-Agent":
            "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0 Zotero/10.0.8",
          Accept: "*/*",
          "Accept-Language": "en-US,en;q=0.5",
          "Accept-Encoding": "gzip, deflate, br, zstd",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...headers(),
          ...(body === undefined
            ? {}
            : {
                "Content-Length": String(
                  new TextEncoder().encode(body).byteLength,
                ),
              }),
          Connection: "keep-alive",
          Priority: "u=4",
        },
      });
      const expected =
        method === "GET"
          ? [200, JSON.stringify({ keys: ["ABCD2345", "ZZZ99999g17"] })]
          : [204, ""];
      expect([res.status, await res.text()]).toEqual(expected);
    },
  );
});
