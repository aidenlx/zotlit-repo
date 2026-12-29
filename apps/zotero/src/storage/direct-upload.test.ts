import type { LogRecord } from "@logtape/logtape";
import { configure, reset } from "@logtape/logtape";
import { Effect, Exit, Layer, Scope } from "effect";
import { around } from "monkey-around";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";

import { layerDirectUpload, signedPut, zipUpload } from "./direct-upload.ts";

import { layerZoteroHttpPatch } from "#kit/http-patch.ts";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {
    formatValue(id: string): Promise<string> {
      return Promise.resolve(`text of ${id}`);
    }
  };
});

const STORAGE = "https://storage-beta.zotlit.com";
const ZIP = `${STORAGE}/zotero/ABCD2345.zip`;
const BUCKET =
  "https://59e07522f32f1f75ab9c2b26c3fbcb57.r2.cloudflarestorage.com/zotlit-storage-beta";
const SIGNATURE = "X-Amz-Signature=5ec2e7";
const SIGNED = `${BUCKET}/stage/acct1/ABCD2345?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-SignedHeaders=content-length%3Bhost&${SIGNATURE}`;
const AUTHORIZATION = "Basic d2RfOGYyazpwdw==";

interface Call {
  readonly self: unknown;
  readonly args: unknown[];
}

interface FakeXhr {
  readonly opened: unknown[][];
  open(...args: unknown[]): void;
}

function fakeZotero(
  signAnswer: () => Promise<unknown> = async () => ({ url: SIGNED }),
) {
  const calls: Call[] = [];
  const xhrs: FakeXhr[] = [];
  const results: Promise<unknown>[] = [];
  const http: {
    request: (this: unknown, ...args: unknown[]) => Promise<unknown>;
  } = {
    request: function (this: unknown, ...args: unknown[]): Promise<unknown> {
      calls.push({ self: this, args });
      const [method, , options] = args as [
        string,
        unknown,
        { requestObserver?: (xhr: FakeXhr) => void } | undefined,
      ];
      const result =
        method === "POST"
          ? signAnswer().then((response) => ({ status: 200, response }))
          : Promise.resolve({ status: 201 });
      if (method === "PUT" && options?.requestObserver) {
        const xhr: FakeXhr = {
          opened: [],
          open(...openArgs) {
            this.opened.push(openArgs);
          },
        };
        xhrs.push(xhr);
        options.requestObserver(xhr);
      }
      results.push(result);
      return result;
    },
  };
  (globalThis as { Zotero?: unknown }).Zotero = { HTTP: http };
  return { http, original: http.request, calls, xhrs, results };
}

function registerDirectUpload(line: WorkerLine): Disposable {
  const scope = Scope.makeUnsafe();
  Effect.runSync(
    Layer.buildWithScope(
      layerDirectUpload(line).pipe(Layer.provide(layerZoteroHttpPatch)),
      scope,
    ),
  );
  return {
    [Symbol.dispose]: () => Effect.runSync(Scope.close(scope, Exit.void)),
  };
}

const zipFile = { size: 123_456 };
const zoteroPut = (observer = vi.fn()) => ({
  headers: { Authorization: AUTHORIZATION, "Content-Type": "application/zip" },
  body: zipFile,
  requestObserver: observer,
  errorDelayIntervals: [2500],
  errorDelayMax: 3000,
  timeout: 0,
  debug: true,
});

const logs: LogRecord[] = [];
beforeAll(async () => {
  await configure({
    reset: true,
    sinks: { memory: (record) => logs.push(record) },
    loggers: [
      { category: "zotlit", lowestLevel: "trace", sinks: ["memory"] },
      { category: ["logtape", "meta"], lowestLevel: "warning", sinks: [] },
    ],
  });
});
afterAll(async () => {
  await reset();
  delete (globalThis as { Localization?: unknown }).Localization;
});
beforeEach(() => {
  logs.length = 0;
});
afterEach(() => {
  delete (globalThis as { Zotero?: unknown }).Zotero;
});

describe("which call of zotero.http.request is a ZIP upload to ZotLit Cloud", () => {
  const zip = { body: zipFile };
  const other = (path: string) => `${STORAGE}${path}`;
  it.each([
    ["the ZIP of the storage origin", ["PUT", ZIP, zip], true],
    ["an nsIURI of that ZIP", ["PUT", { spec: ZIP }, zip], true],
    [
      "another WebDAV host",
      ["PUT", "https://dav.example.org/zotero/ABCD2345.zip", zip],
      false,
    ],
    [
      "the storage host over http",
      ["PUT", "http://storage-beta.zotlit.com/zotero/ABCD2345.zip", zip],
      false,
    ],
    [
      "the storage host on another port",
      ["PUT", "https://storage-beta.zotlit.com:8443/zotero/ABCD2345.zip", zip],
      false,
    ],
    [
      "the storage origin of another line",
      ["PUT", "https://storage.zotlit.com/zotero/ABCD2345.zip", zip],
      false,
    ],
    ["a .prop", ["PUT", other("/zotero/ABCD2345.prop"), zip], false],
    ["a GET of the ZIP", ["GET", ZIP, zip], false],
    ["a POST to the ZIP", ["POST", ZIP, zip], false],
    ["a DELETE of the ZIP", ["DELETE", ZIP, zip], false],
    ["a key with an O", ["PUT", other("/zotero/ABCDO345.zip"), zip], false],
    ["a key in lower case", ["PUT", other("/zotero/abcd2345.zip"), zip], false],
    [
      "a key of nine letters",
      ["PUT", other("/zotero/ABCD23456.zip"), zip],
      false,
    ],
    ["a path below the ZIP", ["PUT", `${ZIP}/x`, zip], false],
    ["a ZIP outside /zotero/", ["PUT", other("/ABCD2345.zip"), zip], false],
    ["a body with no size", ["PUT", ZIP, { body: "zip" }], false],
    ["no options", ["PUT", ZIP], false],
    [
      "text that is no address",
      ["PUT", "storage-beta.zotlit.com/zotero/ABCD2345.zip", zip],
      false,
    ],
  ] as const)("%s", (_, call, matches) => {
    expect(zipUpload(STORAGE, call) !== undefined).toBe(matches);
  });
});

describe("the signed address", () => {
  it.each([
    ["in the bucket of the line", SIGNED, true],
    [
      "in the bucket of another line",
      SIGNED.replace("zotlit-storage-beta", "zotlit-storage"),
      false,
    ],
    [
      "in a bucket whose name starts with the line's",
      SIGNED.replace("zotlit-storage-beta/", "zotlit-storage-beta-x/"),
      false,
    ],
    [
      "in another Cloudflare account",
      SIGNED.replace(
        "59e07522f32f1f75ab9c2b26c3fbcb57",
        "0123456789abcdef0123456789abcdef",
      ),
      false,
    ],
    [
      "on a host that ends with the R2 host",
      SIGNED.replace(
        ".r2.cloudflarestorage.com",
        ".r2.cloudflarestorage.com.evil.example",
      ),
      false,
    ],
    ["over http", SIGNED.replace("https:", "http:"), false],
    ["with user info", SIGNED.replace("https://", "https://someone@"), false],
    ["out of the bucket by ..", `${BUCKET}/../zotlit-storage/stage/x`, false],
    ["on the storage origin", `${STORAGE}/stage/acct1/ABCD2345`, false],
  ])("%s: %s", (_, url, accepted) => {
    expect(signedPut("beta", { url }) !== undefined).toBe(accepted);
  });

  it("is refused when the answer has no address", () => {
    expect(signedPut("beta", null)).toBeUndefined();
    expect(signedPut("beta", { url: 5 })).toBeUndefined();
    expect(signedPut("beta", "text")).toBeUndefined();
  });
});

describe("the patch on zotero.http.request", () => {
  it("passes a call that is not a ZIP upload to Zotero as it came, with no step between", () => {
    const zotero = fakeZotero();
    using _ = registerDirectUpload("beta");
    const options = {
      headers: { Authorization: AUTHORIZATION },
      body: zipFile,
    };

    const returned = zotero.http.request(
      "PUT",
      "https://dav.example.org/zotero/ABCD2345.zip",
      options,
    );

    expect(zotero.calls).toEqual([
      {
        self: zotero.http,
        args: ["PUT", "https://dav.example.org/zotero/ABCD2345.zip", options],
      },
    ]);
    expect(zotero.calls[0]?.args[2]).toBe(options);
    expect(returned).toBe(zotero.results[0]);
  });

  it("keeps the number of arguments of a call that is not ours", () => {
    const zotero = fakeZotero();
    using _ = registerDirectUpload("beta");

    void zotero.http.request("GET", "https://api.zotero.org/");

    expect(zotero.calls[0]?.args).toEqual(["GET", "https://api.zotero.org/"]);
  });

  it("passes the call to Zotero when its own match throws", () => {
    const zotero = fakeZotero();
    using _ = registerDirectUpload("beta");
    const url = {
      get spec(): string {
        throw new Error("a broken nsIURI");
      },
    };

    const returned = zotero.http.request("PUT", url, {
      body: zipFile,
    });

    expect(zotero.calls).toHaveLength(1);
    expect(zotero.calls[0]?.args[1]).toBe(url);
    expect(returned).toBe(zotero.results[0]);
  });

  it("asks ZotLit Cloud with Zotero's credential, gives Zotero's logged PUT the address without the signature, and opens the request with the signed address before Zotero's observer", async () => {
    const zotero = fakeZotero();
    using _ = registerDirectUpload("beta");
    const openedBeforeObserver: number[] = [];
    const observer = vi.fn((xhr: FakeXhr) => {
      openedBeforeObserver.push(xhr.opened.length);
    });
    const options = zoteroPut(observer);

    const answer = await zotero.http.request("PUT", ZIP, options);

    const [sign, put] = zotero.calls;
    expect(sign?.self).toBe(zotero.http);
    expect(sign?.args).toEqual([
      "POST",
      ZIP,
      {
        headers: {
          Authorization: AUTHORIZATION,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ size: zipFile.size }),
        responseType: "json",
        errorDelayIntervals: [2500],
        errorDelayMax: 3000,
      },
    ]);
    expect(put?.self).toBe(zotero.http);
    const [method, address, putOptions] = put?.args ?? [];
    expect(method).toBe("PUT");
    expect(address).toBe(`${BUCKET}/stage/acct1/ABCD2345`);
    expect(putOptions).toMatchObject({
      headers: { "Content-Type": "application/zip" },
      anon: true,
      timeout: 0,
      errorDelayIntervals: [2500],
      errorDelayMax: 3000,
    });
    expect(JSON.stringify(putOptions)).not.toContain(AUTHORIZATION);
    expect((putOptions as { body: unknown }).body).toBe(zipFile);
    const [xhr] = zotero.xhrs;
    expect(xhr?.opened).toEqual([["PUT", SIGNED, true]]);
    expect(observer).toHaveBeenCalledWith(xhr);
    expect(openedBeforeObserver).toEqual([1]);
    expect(answer).toEqual({ status: 201 });
    expect(zotero.calls).toHaveLength(2);
  });

  it("asks with the address object that Zotero gave, so Zotero 9 keeps the login out of its log", async () => {
    const zotero = fakeZotero();
    using _ = registerDirectUpload("beta");
    const uri = { spec: ZIP.replace("https://", "https://wd8f2k:pw@") };

    await zotero.http.request("PUT", uri, zoteroPut());

    expect(zotero.calls[0]?.args[0]).toBe("POST");
    expect(zotero.calls[0]?.args[1]).toBe(uri);
  });

  it("gives Zotero the refusal of the sign request as the error of its PUT, and sends no ZIP", async () => {
    const refusal = Object.assign(new Error("HTTP POST failed with 507"), {
      status: 507,
    });
    const zotero = fakeZotero(() => Promise.reject(refusal));
    using _ = registerDirectUpload("beta");

    await expect(zotero.http.request("PUT", ZIP, zoteroPut())).rejects.toBe(
      refusal,
    );
    expect(zotero.calls.map(({ args }) => args[0])).toEqual(["POST"]);
  });

  it("sends no ZIP to an address outside the bucket, and logs only its host", async () => {
    const zotero = fakeZotero(async () => ({
      url: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/b/k?X-Amz-Signature=5ec2e7",
    }));
    using _ = registerDirectUpload("beta");

    await expect(zotero.http.request("PUT", ZIP, zoteroPut())).rejects.toThrow(
      "text of zotlit-cloud-upload-address-refused",
    );
    expect(zotero.calls.map(({ args }) => args[0])).toEqual(["POST"]);
    expect(JSON.stringify(logs)).not.toContain("5ec2e7");
    expect(logs.at(-1)?.properties).toEqual({
      scheme: "https:",
      host: "0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    });
  });

  it("writes neither the signed address nor the credential to its log", async () => {
    const zotero = fakeZotero();
    using _ = registerDirectUpload("beta");

    await zotero.http.request("PUT", ZIP, zoteroPut());

    expect(logs.length).toBeGreaterThan(0);
    const logged = JSON.stringify(logs);
    expect(logged).not.toContain(SIGNATURE);
    expect(logged).not.toContain(AUTHORIZATION);
  });
});

describe("taking the patch off", () => {
  it("gives Zotero back its own function, and the next upload goes to the storage Worker", async () => {
    const zotero = fakeZotero();
    const patch = registerDirectUpload("beta");
    expect(zotero.http.request).not.toBe(zotero.original);

    patch[Symbol.dispose]();
    await zotero.http.request("PUT", ZIP, zoteroPut());

    expect(zotero.http.request).toBe(zotero.original);
    expect(zotero.calls.map(({ args }) => args.slice(0, 2))).toEqual([
      ["PUT", ZIP],
    ]);
  });

  it("lets an upload that runs end in the bucket", async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    const zotero = fakeZotero(() => promise);
    const patch = registerDirectUpload("beta");

    const upload = zotero.http.request("PUT", ZIP, zoteroPut());
    patch[Symbol.dispose]();
    resolve({ url: SIGNED });

    await expect(upload).resolves.toEqual({ status: 201 });
    expect(zotero.calls.map(({ args }) => args[0])).toEqual(["POST", "PUT"]);
    expect(zotero.http.request).toBe(zotero.original);
  });

  it("keeps a patch of another add-on that came after it working", async () => {
    const zotero = fakeZotero();
    const ours = registerDirectUpload("beta");
    const seen: unknown[] = [];
    const theirs = around(zotero.http, {
      request: (next) =>
        function (this: unknown, ...args: Parameters<typeof next>) {
          seen.push(args[1]);
          return next.apply(this, args);
        },
    });

    ours[Symbol.dispose]();
    await zotero.http.request("PUT", ZIP, zoteroPut());

    expect(seen).toEqual([ZIP]);
    expect(zotero.calls.map(({ args }) => args.slice(0, 2))).toEqual([
      ["PUT", ZIP],
    ]);
    theirs();
    await zotero.http.request("PUT", ZIP, zoteroPut());
    expect(zotero.calls.map(({ args }) => args[1])).toEqual([ZIP, ZIP]);
    expect(zotero.http.request).toBe(zotero.original);
  });

  it("gives Zotero back its own function when the other add-on's patch goes first", () => {
    const zotero = fakeZotero();
    const ours = registerDirectUpload("beta");
    const theirs = around(zotero.http, {
      request: (next) =>
        function (this: unknown, ...args: Parameters<typeof next>) {
          return next.apply(this, args);
        },
    });

    theirs();
    ours[Symbol.dispose]();

    expect(zotero.http.request).toBe(zotero.original);
  });
});
