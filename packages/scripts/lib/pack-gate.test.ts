import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { writePack } from "@zotlit/resource-pack/writer.ts";

import { checkPack, checkStatedSize } from "./pack-gate.ts";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const pin = (bytes: Uint8Array) => ({
  version: "1.0.0",
  sha256: sha256(bytes),
});

const ALPHA = new TextEncoder().encode("\0asm alpha");
const BETA = new TextEncoder().encode("\0asm beta");

async function pack(...entries: [name: string, bytes: Uint8Array][]) {
  return new TextDecoder().decode(
    await writePack({
      entries: entries.map(([name, bytes]) => ({
        name,
        bytes: new Uint8Array(bytes),
        sha256: sha256(bytes),
        upstreamVersion: "1.0.0",
      })),
    }),
  );
}

describe("checkPack", () => {
  it("passes a pack whose entries read back as their pins after Obsidian's install", async () => {
    expect(
      await checkPack(await pack(["alpha", ALPHA], ["beta", BETA]), {
        alpha: pin(ALPHA),
        beta: pin(BETA),
      }),
    ).toEqual({
      lines: [
        "alpha 10 B, read back as its pin",
        "beta 9 B, read back as its pin",
      ],
      failures: [],
    });
  });

  it("fails an entry whose bytes differ from its pin", async () => {
    const report = await checkPack(await pack(["alpha", BETA]), {
      alpha: pin(ALPHA),
    });
    expect(report.failures).toEqual([
      `Pack Entry "alpha" does not read back as its pin: entry-damaged: The entry holds ${sha256(BETA)}, and ZotLit accepts ${sha256(ALPHA)}`,
    ]);
  });

  it("fails an entry whose packed text holds other content than its pin", async () => {
    const built = await writePack({
      entries: [
        {
          name: "alpha",
          bytes: ALPHA,
          sha256: sha256(ALPHA),
          upstreamVersion: "1.0.0",
        },
      ],
      gzip: async () => gzipSync(BETA),
    });
    const report = await checkPack(new TextDecoder().decode(built), {
      alpha: pin(ALPHA),
    });
    expect(report.failures).toEqual([
      'Pack Entry "alpha" holds other content than its pin',
    ]);
  });

  it("fails a pinned entry that the pack does not hold", async () => {
    const report = await checkPack(await pack(["alpha", ALPHA]), {
      alpha: pin(ALPHA),
      beta: pin(BETA),
    });
    expect(report.failures).toEqual([
      'Pack Entry "beta" does not read back as its pin: entry-missing',
    ]);
  });

  it("fails an entry that has no pin", async () => {
    const report = await checkPack(
      await pack(["alpha", ALPHA], ["beta", BETA]),
      {
        alpha: pin(ALPHA),
      },
    );
    expect(report.failures).toEqual(['Pack Entry "beta" has no pin']);
  });

  it("fails an entry that Obsidian's install would damage", async () => {
    const built = await pack(["alpha", ALPHA]);
    const report = await checkPack(
      built.replace(
        "/* Pack Entries",
        "//# sourceMappingURL=data:application/json;base64,e30=\n/* Pack Entries",
      ),
      { alpha: pin(ALPHA) },
    );
    expect(report.failures).toEqual([
      expect.stringMatching(
        /^Pack Entry "alpha" does not read back as its pin: entry-damaged: The packed text hashes to /,
      ),
    ]);
  });

  it("fails a main.js that is not valid JavaScript", async () => {
    const built = await pack(["alpha", ALPHA]);
    const report = await checkPack(
      built.replace("module.exports =", "module.exports )"),
      {
        alpha: pin(ALPHA),
      },
    );
    expect(report.failures).toEqual([
      "main.js is not valid JavaScript: Unexpected token ')'",
    ]);
  });

  it("fails a main.js that does not start with a pack index", async () => {
    const report = await checkPack("module.exports = class {};\n", {});
    expect(report.failures).toEqual([
      "main.js does not start with a pack index",
    ]);
  });
});

describe("checkStatedSize", () => {
  it("accepts a small drift from the stated size, and names the size to state after a larger one", () => {
    expect(checkStatedSize("é".repeat(515), 1000)).toEqual([]);
    expect(checkStatedSize("é".repeat(550), 1000)).toEqual([
      expect.stringContaining("set mainBytes to 1100"),
    ]);
  });
});
