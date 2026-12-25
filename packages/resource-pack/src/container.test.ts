import { describe, expect, it, vi } from "vitest";

import { cases } from "./container.browser-test.ts";
import type { ReadRange } from "./reader.ts";
import { bytesRange, readPackEntries, readPackEntry } from "./reader.ts";
import { sha256Hex } from "./sha256.ts";
import { writePack } from "./writer.ts";

describe("Pack container", () => {
  it.each(cases)("$name", async ({ run, expected }) => {
    expect(await run()).toEqual(expected);
  });

  it("decodes an entry without the base64 methods of Uint8Array", async () => {
    const bytes = new TextEncoder().encode("\0asm floor ".repeat(40));
    const sha256 = await sha256Hex(bytes);
    const read = bytesRange(
      await writePack({
        entries: [{ name: "floor", bytes, sha256, upstreamVersion: "1.0.0" }],
      }),
    );
    using methods = new DisposableStack();
    for (const [owner, name] of [
      [Uint8Array, "fromBase64"],
      [Uint8Array.prototype, "setFromBase64"],
    ] as const) {
      const native: unknown = Reflect.get(owner, name);
      methods.defer(() => void Reflect.set(owner, name, native));
      Reflect.set(owner, name, () => {
        throw new Error(
          `Decode base64 through fetch of a data: URL: ${name} is a slow polyfill on WebView 124 and absent in its Worker`,
        );
      });
    }
    const result = await readPackEntry(read, {
      name: "floor",
      version: "1.0.0",
      sha256,
    });
    expect(result.ok || result.failure).toBe(true);
  });

  it("hashes an entry one time for a read", async () => {
    const bytes = new TextEncoder().encode("\0asm once ".repeat(4000));
    const sha256 = await sha256Hex(bytes);
    const read = bytesRange(
      await writePack({
        entries: [{ name: "once", bytes, sha256, upstreamVersion: "1.0.0" }],
      }),
    );
    using digest = vi.spyOn(crypto.subtle, "digest");
    const result = await readPackEntry(read, {
      name: "once",
      version: "1.0.0",
      sha256,
    });
    expect(result.ok).toBe(true);
    expect(digest).toHaveBeenCalledTimes(1);
  });

  it("reads several entries with the index and one more read", async () => {
    const entries = await Promise.all(
      ["first", "second", "third"].map(async (name) => {
        const bytes = new TextEncoder().encode(`\0asm ${name} `.repeat(50));
        return {
          name,
          bytes,
          sha256: await sha256Hex(bytes),
          upstreamVersion: "1.0.0",
        };
      }),
    );
    const pack = await writePack({ entries });
    const reads: [number, number][] = [];
    const read: ReadRange = async (offset, length) => {
      reads.push([offset, length]);
      return bytesRange(pack)(offset, length);
    };
    const result = await readPackEntries(
      read,
      [entries[0]!, entries[2]!].map(({ name, sha256 }) => ({
        name,
        sha256,
        version: "1.0.0",
      })),
    );

    expect(result.ok && [...result.entries.keys()]).toEqual(["first", "third"]);
    expect(reads).toHaveLength(2);
  });

  it("names the first accepted entry that the pack lacks", async () => {
    const bytes = new TextEncoder().encode("\0asm alone");
    const sha256 = await sha256Hex(bytes);
    const read = bytesRange(
      await writePack({
        entries: [{ name: "alone", bytes, sha256, upstreamVersion: "1.0.0" }],
      }),
    );
    const result = await readPackEntries(read, [
      { name: "alone", version: "1.0.0", sha256 },
      { name: "added", version: "1.0.0", sha256 },
    ]);

    expect(result.ok || result.failure).toEqual({
      kind: "entry-missing",
      name: "added",
    });
  });
});
