import { describe, expect, it } from "vitest";

import { PACK_INDEX_BYTES } from "@zotlit/resource-pack/format.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import type { PackVariant } from "./pack-variant.ts";
import { packVariantPatch } from "./pack-variant.ts";

const ENGINE = Uint8Array.from({ length: 20_000 }, (_, index) =>
  Math.trunc(Math.abs(Math.sin(index + 1)) * 256),
);

async function variantOutcome(
  version: string,
  variant: PackVariant,
): Promise<string> {
  const sha256 = await sha256Hex(ENGINE);
  const pack = await writePack({
    entries: [
      {
        name: "sqlite-engine",
        bytes: ENGINE,
        sha256,
        upstreamVersion: version,
      },
    ],
  });
  const patch = packVariantPatch(
    new TextDecoder().decode(pack.subarray(0, PACK_INDEX_BYTES)),
    variant,
  );
  pack.set(new TextEncoder().encode(patch.head), 0);
  pack[patch.flip] = pack[patch.flip] === 0x41 ? 0x42 : 0x41;
  const read = await readPackEntry(bytesRange(pack), {
    name: "sqlite-engine",
    version,
    sha256,
  });
  return read.ok ? "accepted" : read.failure.kind;
}

describe("packVariantPatch", () => {
  it.each(["1.0.0-beta.0", "1.2.3-build4", "3.10", "2.4.0"])(
    "makes the older, newer and damaged packs of %s",
    async (version) => {
      expect({
        older: await variantOutcome(version, "older"),
        newer: await variantOutcome(version, "newer"),
        damaged: await variantOutcome(version, "damaged"),
      }).toEqual({
        older: "entry-older",
        newer: "entry-newer",
        damaged: "entry-damaged",
      });
    },
  );
});
