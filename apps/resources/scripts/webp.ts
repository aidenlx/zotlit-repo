import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import codec from "@zotlit/jsquash-webp/package.json" with { type: "json" };
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { pinOf } from "@zotlit/scripts/shell/pack-build";

const root = dirname(
  fileURLToPath(import.meta.resolve("@zotlit/jsquash-webp/package.json")),
);

export async function webpEntry(pins: PackPins) {
  const name = "webp-encoder-wasm";
  const pin = pinOf(pins, name);
  if (codec.version !== pin.version)
    throw new Error(
      `The installed @zotlit/jsquash-webp is ${codec.version}, and the pin of "${name}" is ${pin.version}`,
    );
  const licences = await Promise.all(
    ["NOTICE", "LICENSE", "LICENSE.codec.md"].map((file) =>
      readFile(join(root, file), "utf8"),
    ),
  );
  return {
    source: {
      name,
      bytes: new Uint8Array(await readFile(join(root, "webp_enc_simd.wasm"))),
      sha256: pin.sha256,
      upstreamVersion: pin.version,
    },
    notice: licences.join("\n\n"),
  };
}
