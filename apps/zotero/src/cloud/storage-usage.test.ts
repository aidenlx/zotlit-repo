import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { MixedScheduler, Scheduler } from "effect/Scheduler";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FileSyncRecord } from "./zotero-storage.ts";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import { ZOTLIT_DAV_NAMESPACE } from "@zotlit/cloud-contract/lines";
import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";

import { decodeStorageUsage, layerCompanionCloud } from "./cloud-api.ts";
import { readStorageUsage } from "./storage-usage.ts";
import { ZoteroStorage } from "./zotero-storage.ts";

import { layerCompanionHttpClient } from "#kit/http.ts";
import { ZoteroSync } from "#kit/zotero-sync.ts";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const layerCloud = layerCompanionCloud("development", "2.3.0").pipe(
  Layer.provide(layerCompanionHttpClient),
);

const read = (zotero: Layer.Layer<ZoteroStorage | ZoteroSync>, fetch: Fetch) =>
  Effect.runPromise(
    readStorageUsage.pipe(
      Effect.provide(Layer.merge(layerCloud, zotero)),
      Effect.provideService(FetchHttpClient.Fetch, async (input, init) =>
        fetch((input as URL).href, {
          ...init,
          headers: { ...(init?.headers as Record<string, string>) },
          body: new TextDecoder().decode(init?.body as Uint8Array),
        }),
      ),
      Effect.provideService(Scheduler, new MixedScheduler("sync")),
    ),
  );

const QUOTA = 25_000_000_000;

const multistatus = (props: string) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:"><D:response><D:href>/zotero/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;

const quotaAnswer = (used: number, available = Math.max(QUOTA - used, 0)) =>
  multistatus(
    `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${available}</D:quota-available-bytes><Z:quota-bytes xmlns:Z="${ZOTLIT_DAV_NAMESPACE}">${QUOTA}</Z:quota-bytes>`,
  );

describe("the storage use", () => {
  it.each([
    {
      answer: "207 with space left",
      status: 207,
      body: quotaAnswer(2400),
      usage: { _tag: "Open", usedBytes: 2400, quotaBytes: QUOTA },
    },
    {
      answer: "207 over the quota",
      status: 207,
      body: quotaAnswer(25_400_000_000),
      usage: { _tag: "Open", usedBytes: 25_400_000_000, quotaBytes: QUOTA },
    },
    {
      answer: "207 in the month after the plan ended",
      status: 207,
      body: quotaAnswer(2400, 0),
      usage: { _tag: "Locked", usedBytes: 2400, quotaBytes: QUOTA },
    },
    {
      answer: "207 without the quota properties",
      status: 207,
      body: multistatus(""),
      usage: { _tag: "Failed" },
    },
    {
      answer: "403 of an account with no plan",
      status: 403,
      body: "",
      usage: { _tag: "NoPlan" },
    },
    {
      answer: "401 of a refused login",
      status: 401,
      body: "",
      usage: { _tag: "Failed" },
    },
    {
      answer: "502 of a Worker that is down",
      status: 502,
      body: "<html>Bad gateway</html>",
      usage: { _tag: "Failed" },
    },
  ])("reads the $answer", ({ status, body, usage }) => {
    expect(decodeStorageUsage(status, body)).toEqual(usage);
  });

  it("takes a full account in the month after its plan for full, as the account site does", () => {
    expect(decodeStorageUsage(207, quotaAnswer(QUOTA, 0))).toEqual({
      _tag: "Open",
      usedBytes: QUOTA,
      quotaBytes: QUOTA,
    });
  });
});

describe("readStorageUsage", () => {
  const record: FileSyncRecord = {
    line: "development",
    credentialName: "Zotero on lab-mac",
    username: "wd_8f2k",
    prior: {
      enabled: true,
      protocol: "zotero",
      scheme: "https",
      url: "",
      username: "",
    },
  };
  const port = (password: string | undefined) =>
    Layer.mergeAll(
      Layer.mock(ZoteroStorage, {
        settings: Effect.succeed({
          ...record.prior,
          username: record.username,
        }),
        record: Effect.succeed(record),
      }),
      Layer.mock(ZoteroSync, {
        password: Effect.succeed(
          password === undefined ? undefined : Redacted.make(password),
        ),
      }),
    );

  it("asks the storage Worker of the line with the WebDAV login that Zotero holds", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetch: Fetch = async (url, init) => {
      sent.push({ url, init });
      const asked =
        typeof init.body === "string" && init.body.includes("quota-");
      return new Response(asked ? quotaAnswer(2400) : multistatus(""), {
        status: 207,
      });
    };

    const answer = await read(port("pw-5e21"), fetch);

    expect(answer).toEqual({
      _tag: "Open",
      usedBytes: 2400,
      quotaBytes: QUOTA,
    });
    const [request] = sent;
    expect(sent).toHaveLength(1);
    expect({
      url: request?.url,
      method: request?.init.method,
      credentials: request?.init.credentials,
      headers: request?.init.headers,
    }).toEqual({
      url: "http://127.0.0.1:8896/zotero/",
      method: "PROPFIND",
      credentials: "omit",
      headers: {
        authorization: `Basic ${btoa("wd_8f2k:pw-5e21")}`,
        depth: "0",
        "content-type": "application/xml; charset=utf-8",
      },
    });
  });

  it("asks nothing when Zotero holds no password", async () => {
    let asked = false;
    const answer = await read(port(undefined), async () => {
      asked = true;
      return new Response(null, { status: 500 });
    });

    expect({ answer, asked }).toEqual({
      answer: { _tag: "Failed" },
      asked: false,
    });
  });

  describe("with a storage Worker that never answers", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(["headers", "body"])(
      "settles at the deadline when the %s ignore cancellation",
      async (stall) => {
        vi.useFakeTimers();
        let request: AbortSignal | undefined;
        const settled = vi.fn();
        void read(port("pw-5e21"), async (_url, init) => {
          request = init.signal ?? undefined;
          return stall === "headers"
            ? new Promise<Response>(() => {})
            : new Response(new ReadableStream(), { status: 207 });
        }).then(settled);
        await vi.advanceTimersByTimeAsync(CLOUD_REQUEST_DEADLINE_MS - 1);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(request?.aborted).toBe(true);
        expect(settled).toHaveBeenCalledWith({ _tag: "Failed" });
      },
    );

    let request: AbortSignal | undefined;
    const silent: Fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        request = init.signal ?? undefined;
        init.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });

    it("gives up at the deadline of the plugin's reads, ends the request and fails, and a later read asks again", async () => {
      vi.useFakeTimers();
      let settled = false;
      const pending = read(port("pw-5e21"), silent).finally(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(CLOUD_REQUEST_DEADLINE_MS - 1);
      expect({ settled, aborted: request?.aborted }).toEqual({
        settled: false,
        aborted: false,
      });
      await vi.advanceTimersByTimeAsync(1);
      expect({
        answer: await pending,
        aborted: request?.aborted,
      }).toEqual({
        answer: { _tag: "Failed" },
        aborted: true,
      });

      const later = await read(
        port("pw-5e21"),
        async () => new Response(quotaAnswer(2400), { status: 207 }),
      );
      expect(later).toEqual({
        _tag: "Open",
        usedBytes: 2400,
        quotaBytes: QUOTA,
      });
    });
  });
});
