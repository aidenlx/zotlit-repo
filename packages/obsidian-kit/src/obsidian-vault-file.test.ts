import type { App, DataAdapter } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { nodeAdapter } from "#__fixtures__/node-adapter.ts";
import { openVaultFile, vaultFileRanges } from "#obsidian-vault-file.ts";

const FILE = Uint8Array.from(
  { length: 8192 },
  (_, index) => (index * 31) % 251,
);
const PACK = "plugins/pack/main.js";
const PROBE = "plugins/reader/main.js";
const signal = new AbortController().signal;

type Asked = readonly [number, number];
type Answer = (range: Asked | null) => Response | Promise<Response>;

function mobile(answer: Answer) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const header = new Headers(init.headers).get("Range");
    asked.push(`${url.slice("http://localhost/".length)} ${header ?? "whole"}`);
    if (header === null) return answer(null);
    const [start = 0, end = 0] = header
      .slice("bytes=".length)
      .split("-")
      .map(Number);
    return answer([start, end + 1]);
  });
  const adapter = {
    fs: { dir: "DOCUMENTS" },
    getResourcePath: (path: string) => `http://localhost/${path}`,
    stat: async () => ({
      type: "file" as const,
      size: FILE.length,
      mtime: 0,
      ctime: 0,
    }),
  };
  return { app: appOf(adapter), adapter, asked };
}

type PhoneAdapter = Partial<DataAdapter & { fs: { dir: string } }>;

const appOf = (adapter: PhoneAdapter) =>
  stubService<App>("App", {
    vault: stubService<App["vault"]>("Vault", {
      adapter: stubService<DataAdapter>("DataAdapter", adapter),
    }),
  });

const partial = ([start, end]: Asked, body: BodyInit | null = null) =>
  new Response(body ?? FILE.slice(start, end), {
    status: 206,
    headers: { "Content-Range": `bytes ${start}-${end - 1}/${FILE.length}` },
  });

const ranges: Answer = (range) => (range ? partial(range) : new Response(FILE));

async function readsByRange(answer: Answer): Promise<boolean> {
  const { app } = mobile(answer);
  const file = await openVaultFile(app, "a.pdf", { signal, probe: PROBE });
  return file.readRange !== undefined;
}

function pulled(bytes: Uint8Array): {
  readonly body: ReadableStream<Uint8Array>;
  readonly counted: { given: number; cancelled: number };
} {
  const counted = { given: 0, cancelled: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        const chunk = bytes.subarray(counted.given, counted.given + 1024);
        if (chunk.length === 0) {
          controller.close();
          return;
        }
        counted.given += chunk.length;
        controller.enqueue(chunk.slice());
      },
      cancel: () => {
        counted.cancelled++;
      },
    },
    { highWaterMark: 0 },
  );
  return { body, counted };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a pack on desktop", () => {
  const desktop = (bytes?: Uint8Array) =>
    appOf({
      ...nodeAdapter((path) => (path === PACK ? bytes : undefined)),
      getResourcePath: (path: string) => `app://vault/${path}`,
    });

  // Electron's `protocol.handle` answers 206, and a page of another origin cannot read its Content-Range.
  it("comes from the disk with no request to app://, whose ranges the page may not be able to read", async () => {
    const fetch = vi.fn(async () => new Response(FILE, { status: 206 }));
    vi.stubGlobal("fetch", fetch);
    const read = vaultFileRanges(desktop(FILE), PACK);

    expect(await read(1024, 2048)).toEqual(FILE.slice(1024, 3072));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is missing when the disk has no such file", async () => {
    const read = vaultFileRanges(desktop(), PACK);
    await expect(read(0, 1)).rejects.toMatchObject({ reason: "missing" });
  });
});

describe("the one check of the local server", () => {
  it("serves all files, and reads by range when the server gives ranges", async () => {
    const { app, asked } = mobile(ranges);
    const read = vaultFileRanges(app, PACK);
    const [bytes, pdf] = await Promise.all([
      read(1024, 2048),
      openVaultFile(app, "a.pdf", { signal, probe: PROBE }),
    ]);

    expect(bytes).toEqual(FILE.slice(1024, 3072));
    expect(await pdf.readRange?.(10, 20, signal)).toEqual(FILE.slice(10, 30));
    expect(asked).toEqual([
      `${PACK} bytes=0-2047`,
      `${PACK} bytes=1024-2047`,
      `${PACK} bytes=1024-3071`,
      "a.pdf bytes=10-29",
    ]);
  });

  it("reads a pack whole, one time, when the server gives the full file for a range, as on iOS", async () => {
    const { body, counted } = pulled(FILE);
    const { app, asked } = mobile((range) => new Response(range ? body : FILE));
    const read = vaultFileRanges(app, PACK);

    expect(await read(1024, 2048)).toEqual(FILE.slice(1024, 3072));
    expect(await read(0, 16)).toEqual(FILE.slice(0, 16));
    expect(asked).toEqual([`${PACK} bytes=0-2047`, `${PACK} whole`]);
    expect(counted).toEqual({ given: 0, cancelled: 1 });
  });

  it("runs again after it failed", async () => {
    let status = 500;
    const { app } = mobile((range) =>
      status === 200 ? ranges(range) : new Response(null, { status }),
    );
    const read = vaultFileRanges(app, PACK);

    await expect(read(0, 16)).rejects.toMatchObject({ reason: "failed" });
    status = 404;
    await expect(read(0, 16)).rejects.toMatchObject({ reason: "missing" });
    status = 200;
    expect(await read(0, 16)).toEqual(FILE.slice(0, 16));
  });

  it("reads a PDF whole when the check fails, and asks again for the next PDF", async () => {
    let failures = 1;
    const { app } = mobile((range) =>
      range && failures-- > 0
        ? new Response(null, { status: 500 })
        : ranges(range),
    );
    const open = () => openVaultFile(app, "a.pdf", { signal, probe: PROBE });

    const first = await open();
    expect(first.readRange).toBeUndefined();
    expect(await first.readWhole(signal)).toEqual(FILE);
    expect((await open()).readRange).toBeDefined();
  });

  it("logs a failed check one time, with its cause, for all PDFs that wait for it", async () => {
    using logs = captureLogRecords();
    const { app } = mobile(() => new Response(null, { status: 500 }));
    const open = (path: string) =>
      openVaultFile(app, path, { signal, probe: PROBE });

    await Promise.all([open("a.pdf"), open("b.pdf")]);

    expect(logs.records).toMatchObject([
      {
        level: "warning",
        properties: { probe: PROBE, error: { reason: "failed" } },
      },
    ]);
  });

  it("finds ranges when the server sends the rest of the file after the range, as on Android, reads only the bytes it asks for, and cancels the rest", async () => {
    const bodies: { given: number; cancelled: number }[] = [];
    const found = await readsByRange((range) => {
      const { body, counted } = pulled(FILE.slice(range![0]));
      bodies.push(counted);
      return partial(range!, body);
    });

    expect(found).toBe(true);
    expect(bodies).toEqual([
      { given: 2048, cancelled: 1 },
      { given: 1024, cancelled: 1 },
    ]);
  });

  it.each<[string, (range: Asked) => Response]>([
    [
      "gives overlapping ranges with different totals",
      ([start, end]) =>
        new Response(FILE.slice(start, end), {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end - 1}/${FILE.length + start}`,
          },
        }),
    ],
    [
      "says 206 but sends the file from its first byte",
      ([start, end]) => partial([start, end], FILE.slice(0, end - start)),
    ],
    [
      "sends a short range",
      ([start, end]) => partial([start, end], FILE.slice(start, end - 1)),
    ],
  ])("finds none when the server %s", async (_name, answer) => {
    expect(await readsByRange((range) => answer(range!))).toBe(false);
  });
});

describe("a server that sends nothing", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fails the read after 30 s, and ends the request", async () => {
    let ended = 0;
    const { app } = mobile(ranges);
    const read = vaultFileRanges(app, PACK);
    await read(0, 16);
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const { signal: stalled } = init;
          stalled?.addEventListener(
            "abort",
            () => {
              ended++;
              reject(stalled.reason as Error);
            },
            { once: true },
          );
        }),
    );
    let outcome: unknown = "pending";
    void read(0, 16).then(
      (bytes) => {
        outcome = bytes;
      },
      (error: unknown) => {
        outcome = error;
      },
    );

    await vi.advanceTimersByTimeAsync(30_000 - 1);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toMatchObject({ reason: "failed" });
    expect(ended).toBe(1);
  });

  describe("during a whole read", () => {
    async function stalledRead(caller: AbortSignal) {
      const counted = { ended: 0 };
      const { app } = mobile(() => new Response(FILE));
      const file = await openVaultFile(app, "a.pdf", { signal, probe: PROBE });
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            controller.enqueue(FILE.slice(0, 1024));
            init.signal?.addEventListener("abort", () => {
              counted.ended++;
              controller.error(init.signal?.reason);
            });
          },
          cancel: () => {
            counted.ended++;
          },
        });
        return new Response(body);
      });
      const read = file.readWhole(caller);
      read.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(30_000 - 1);
      expect(counted.ended).toBe(0);
      return { read, counted };
    }

    it("fails the read 30 s after the last byte, and ends the request", async () => {
      const { read, counted } = await stalledRead(signal);
      await vi.advanceTimersByTimeAsync(1);
      await expect(read).rejects.toMatchObject({ reason: "failed" });
      expect(counted.ended).toBe(1);
    });

    it("ends the request when the caller aborts", async () => {
      const caller = new AbortController();
      const { read, counted } = await stalledRead(caller.signal);
      caller.abort("closed");
      await expect(read).rejects.toBe("closed");
      expect(counted.ended).toBe(1);
    });
  });
});

describe("a vault in iCloud", () => {
  const inICloud = (adapter: PhoneAdapter) =>
    appOf({ ...adapter, fs: { dir: "ICLOUD" } });

  it("names iCloud when the disk has no file", async () => {
    const app = inICloud({ stat: async () => null });
    await expect(
      openVaultFile(app, "a.pdf", { signal, probe: PROBE }),
    ).rejects.toMatchObject({ reason: "in-icloud" });
  });

  it("names iCloud when the disk cannot be asked", async () => {
    const app = inICloud({ stat: () => Promise.reject(new Error("EIO")) });
    await expect(
      openVaultFile(app, "a.pdf", { signal, probe: PROBE }),
    ).rejects.toMatchObject({ reason: "in-icloud" });
  });

  it("names iCloud when the local server cannot give the file", async () => {
    const { adapter } = mobile(() =>
      Promise.reject(new TypeError("Load failed")),
    );
    await expect(
      vaultFileRanges(inICloud(adapter), PACK)(0, 16),
    ).rejects.toMatchObject({ reason: "in-icloud" });
  });

  it("ends a read that its caller stops as an abort", async () => {
    const { adapter } = mobile(() => new Response(FILE));
    const app = inICloud(adapter);
    const file = await openVaultFile(app, "a.pdf", { signal, probe: PROBE });
    const caller = new AbortController();
    mobile(() => {
      caller.abort("closed");
      return Promise.reject(new TypeError("Load failed"));
    });
    await expect(file.readWhole(caller.signal)).rejects.toBe("closed");
  });
});

it("refuses an answer whose Content-Range is for another range", async () => {
  let mixed = false;
  const { app } = mobile((range) =>
    mixed ? partial([2048, 4096]) : ranges(range),
  );
  const read = vaultFileRanges(app, PACK);
  await read(0, 16);
  mixed = true;
  await expect(read(1024, 2048)).rejects.toMatchObject({ reason: "failed" });
});
