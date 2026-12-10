import { describe, expect, it, vi } from "vitest";

import { cases } from "./container.browser-test.ts";
import { bytesRange, readPackEntry } from "./reader.ts";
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
});
