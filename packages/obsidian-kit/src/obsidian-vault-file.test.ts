import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchRange, servesRanges } from "#obsidian-vault-file.ts";

const FILE = Uint8Array.from(
  { length: 8192 },
  (_, index) => (index * 31) % 251,
);
const URL_OF_FILE = "capacitor://localhost/_capacitor_file_/vault/main.js";

function serve(answer: (range: readonly [number, number]) => Response): {
  readonly asked: string[];
} {
  const served = { asked: [] as string[] };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe(URL_OF_FILE);
    const header = new Headers(init.headers).get("Range") ?? "";
    served.asked.push(header);
    const [start = 0, end = 0] = header
      .slice("bytes=".length)
      .split("-")
      .map(Number);
    return answer([start, end + 1]);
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
  it("finds ranges when two overlapping ranges give the same bytes", async () => {
    const served = serve(partial);

    expect(await servesRanges(URL_OF_FILE)).toBe(true);
    expect(served.asked).toEqual(["bytes=0-2047", "bytes=1024-2047"]);
  });

  it("rejects overlapping ranges with different totals even if their bytes agree", async () => {
    serve(
      ([start, end]) =>
        new Response(FILE.slice(start, end), {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end - 1}/${FILE.length + start}`,
          },
        }),
    );
    expect(await servesRanges(URL_OF_FILE)).toBe(false);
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
    const { body, counted } = pulled(FILE);
    const served = serve(() => new Response(body, { status: 200 }));

    expect(await servesRanges(URL_OF_FILE)).toBe(false);
    expect(served.asked).toEqual(["bytes=0-2047"]);
    expect(counted).toEqual({ given: 0, cancelled: 1 });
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

describe("fetchRange", () => {
  const read = () => fetchRange(URL_OF_FILE)(1024, 2048);

  it.each([
    [
      "a 206 answer that runs to the end of the file, as on Android",
      ([start, end]: readonly [number, number]) =>
        new Response(FILE.slice(start), {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end - 1}/${FILE.length}`,
          },
        }),
    ],
    [
      "a 200 answer with the full file, as on iOS",
      () => new Response(FILE, { status: 200 }),
    ],
    [
      "a 200 answer with the range, as on desktop",
      ([start, end]: readonly [number, number]) =>
        new Response(FILE.slice(start, end), { status: 200 }),
    ],
  ])("gives the range from %s", async (_name, answer) => {
    serve(answer);
    expect(await read()).toEqual(FILE.slice(1024, 3072));
  });

  it("refuses an answer whose Content-Range is for another range", async () => {
    serve(() => partial([2048, 4096]));
    await expect(read()).rejects.toMatchObject({ reason: "failed" });
  });

  it.each([
    [404, "missing"],
    [500, "failed"],
  ])("fails for status %i as %s", async (status, reason) => {
    serve(() => new Response(null, { status }));
    await expect(read()).rejects.toMatchObject({ reason });
  });
});
