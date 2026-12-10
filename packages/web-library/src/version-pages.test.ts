import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";

import type { VersionPages } from "./version-pages.ts";
import { readVersionPages } from "./version-pages.ts";

function fragments(text: string, width: number) {
  const bytes = new TextEncoder().encode(text);
  return Stream.fromIterable(
    Array.from({ length: Math.ceil(bytes.length / width) }, (_, i) =>
      bytes.subarray(i * width, (i + 1) * width),
    ),
  );
}

const read = (body: Stream.Stream<Uint8Array>, pages: VersionPages) =>
  Effect.runPromise(readVersionPages(body, pages));

describe("streamed version manifest", () => {
  it("decodes an escaped key and split UTF-8 into bounded pages", async () => {
    const expected = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`名"{,}\\${i}`, i]),
    );
    const pages: Readonly<Record<string, number>>[] = [];
    let starts = 0;
    await read(fragments(JSON.stringify(expected), 1), {
      pageBytes: 256,
      begin: () => {
        starts++;
      },
      append: (page) => pages.push(page),
    });
    expect(starts).toBe(1);
    expect(pages.length).toBeGreaterThan(1);
    expect(Object.assign({}, ...pages)).toEqual(expected);
  });

  it.each([
    [32, 6],
    [64, 3],
    [128, 2],
  ])(
    "preserves versions across %i MiB parse windows",
    async (mib, pageCount) => {
      const expected = Object.fromEntries(
        Array.from({ length: 15_000 }, (_, i) => [
          `K${String(i).padStart(7, "0")}`,
          1,
        ]),
      );
      const pages: Readonly<Record<string, number>>[] = [];
      await read(fragments(JSON.stringify(expected), 16_384), {
        pageBytes: (mib * 1024 ** 2) / 256,
        begin() {},
        append: (page) => pages.push(page),
      });
      expect(pages).toHaveLength(pageCount);
      expect(Object.assign({}, ...pages)).toEqual(expected);
    },
  );
  it.each([
    '{"a":1, }',
    '{"a":1',
    '{"a":1.5}',
    '{"a":[1]}',
    "{} x",
    "{\u00a0}",
  ])("rejects malformed manifest %s", async (text) => {
    await expect(
      read(fragments(text, 2), {
        pageBytes: 128,
        begin() {},
        append() {},
      }),
    ).rejects.toMatchObject({ _tag: "VersionMapInvalid" });
  });

  it.each([32, 64, 128])(
    "rejects the same oversized entry at %i MiB",
    async (mib) => {
      await expect(
        read(fragments(JSON.stringify({ ["k".repeat(65536)]: 1 }), 1024), {
          pageBytes: (mib * 1024 ** 2) / 256,
          begin() {},
          append() {},
        }),
      ).rejects.toMatchObject({
        _tag: "VersionMapInvalid",
        message: "A version entry exceeds the Worker memory budget",
      });
    },
  );
});
