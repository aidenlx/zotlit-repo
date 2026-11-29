import { describe, expect, it, vi } from "vitest";

import { cases } from "./container.browser-test.ts";
import { bytesRange, readPackEntry } from "./reader.ts";
import { sha256Hex } from "./sha256.ts";
import { writePack } from "./writer.ts";

describe("Pack container", () => {
  it.each(cases)("$name", async ({ run, expected }) => {
    expect(await run()).toEqual(expected);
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
