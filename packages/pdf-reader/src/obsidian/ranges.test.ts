import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import { rangeAnswers } from "@zotlit/plugin-kernel/__fixtures__/range-answers.ts";

import { servesRanges } from "#/obsidian/ranges.ts";
import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

it.skipIf(!testElectron)(
  "charges the Reader layer's probes before ranged and whole reads",
  async () => {
    const entry = resolve(import.meta.dirname, "ranges.browser-test.ts");
    const report = await runInElectron({
      entry,
      name: "pdfReaderRangesTrial",
      marker: "PDF_READER_RANGES_RESULT",
      plugins: [binaryAssets, obsidianSetup(entry)],
      alias: { ...readerAlias, ...obsidianStandIn },
    });
    expect(report).toEqual({
      ranged: {
        asked: ["bytes=0-2047", "bytes=1024-2047"],
        reason: "too-large",
      },
      whole: { asked: ["bytes=0-2047"], reason: "too-large" },
    });
  },
);

const FILE = Uint8Array.from(
  { length: 8192 },
  (_, index) => (index * 31) % 251,
);
const URL_OF_FILE = "capacitor://localhost/_capacitor_file_/vault/book.pdf";

interface Served {
  readonly asked: string[];
  readonly cancelled: number;
}

function serve(answer: (range: readonly [number, number]) => Response): Served {
  const served = { asked: [] as string[], cancelled: 0 };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe(URL_OF_FILE);
    const header = new Headers(init.headers).get("Range") ?? "";
    served.asked.push(header);
    const [start = 0, end = 0] = header
      .slice("bytes=".length)
      .split("-")
      .map(Number);
    const response = answer([start, end + 1]);
    const { body } = response;
    if (body) {
      const cancel = body.cancel.bind(body);
      body.cancel = async (reason) => {
        served.cancelled++;
        return cancel(reason);
      };
    }
    return response;
  });
  return served;
}

/** A body that gives `bytes` in chunks of 1 KiB as the reader pulls them, and counts what it gave and each cancel of the rest. */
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

function partial([start, end]: readonly [number, number]): Response {
  return new Response(FILE.slice(start, end), {
    status: 206,
    headers: { "Content-Range": `bytes ${start}-${end - 1}/${FILE.length}` },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("servesRanges", () => {
  it("rejects a repeated prefix, even with matching bytes and plausible headers", async () => {
    serve(
      ([start, end]) =>
        new Response(new Uint8Array(2048), {
          status: 206,
          headers: { "Content-Range": `bytes ${start}-${end - 1}/8192` },
        }),
    );
    expect(await servesRanges(URL_OF_FILE)).toBe(false);
  });

  it("checks the second interval and total even when the overlap matches", async () => {
    for (const { header, length, valid } of rangeAnswers(
      1024,
      2048,
      FILE.length,
    )) {
      serve(([start, end]) =>
        start === 0
          ? partial([start, end])
          : new Response(FILE.slice(start, start + length), {
              status: 206,
              headers: header ? { "Content-Range": header } : {},
            }),
      );
      expect(await servesRanges(URL_OF_FILE), header).toBe(valid);
    }
  });

  it("finds ranges when two overlapping ranges give the same bytes", async () => {
    const served = serve(partial);

    expect(await servesRanges(URL_OF_FILE)).toBe(true);
    expect(served.asked).toEqual(["bytes=0-2047", "bytes=1024-2047"]);
  });

  it("finds ranges when the server sends the rest of the file after the range, as on Android, reads only the bytes it asks for, and cancels the rest", async () => {
    const bodies: { given: number; cancelled: number }[] = [];
    serve(([start, end]) => {
      const { body, counted } = pulled(FILE.slice(start));
      bodies.push(counted);
      return new Response(body, {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${end - 1}/${FILE.length}`,
        },
      });
    });

    expect(await servesRanges(URL_OF_FILE)).toBe(true);
    expect(bodies).toEqual([
      { given: 2048, cancelled: 1 },
      { given: 1024, cancelled: 1 },
    ]);
  });

  it("finds none when the server answers with the whole file, and reads no more of it", async () => {
    const served = serve(() => new Response(FILE, { status: 200 }));

    expect(await servesRanges(URL_OF_FILE)).toBe(false);
    expect(served.asked).toEqual(["bytes=0-2047"]);
    expect(served.cancelled).toBe(1);
  });

  it("finds none when the server says 206 but sends the file from its first byte", async () => {
    serve(
      ([start, end]) =>
        new Response(FILE.slice(0, end - start), {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end - 1}/${FILE.length}`,
          },
        }),
    );

    expect(await servesRanges(URL_OF_FILE)).toBe(false);
  });

  it("finds none when a range comes back short", async () => {
    serve(([start, end]) => partial([start, end - 1]));

    expect(await servesRanges(URL_OF_FILE)).toBe(false);
  });
});

describe("servesRanges, when the server sends nothing", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fails after 30 s with no answer, and ends the request", async () => {
    let ended = 0;
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const { signal } = init;
          signal?.addEventListener(
            "abort",
            () => {
              ended++;
              reject(signal.reason as Error);
            },
            { once: true },
          );
        }),
    );
    let outcome: unknown = "pending";
    void servesRanges(URL_OF_FILE).then(
      (served) => {
        outcome = served;
      },
      (error: unknown) => {
        outcome = error;
      },
    );

    await vi.advanceTimersByTimeAsync(30_000 - 1);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    await vi.runAllTimersAsync();
    expect(outcome).toMatchObject({ reason: "failed" });
    expect(ended).toBe(1);
  });
});
