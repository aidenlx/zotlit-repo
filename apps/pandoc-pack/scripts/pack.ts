import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import { pinOf } from "@zotlit/scripts/shell/pack-build";

const PANDOC_BINARY = "src/pandoc.wasm";
const PANDOC_VERSION = "pandoc-version.txt";
const PANDOC_COPYING = join(
  resolve(import.meta.dirname, ".."),
  "licences",
  "pandoc-COPYING.txt",
);

export async function pandocPackContents(
  pins: PackPins,
  pandocWasm: string,
): Promise<PackContents> {
  const name = "pandoc-engine";
  const pin = pinOf(pins, name);
  const version = (
    await readFile(join(pandocWasm, PANDOC_VERSION), "utf8")
  ).trim();
  if (version !== pin.version) {
    throw new Error(
      `The installed pandoc-wasm holds Pandoc ${version}, and the pin of "${name}" is ${pin.version}`,
    );
  }
  const licence = await readFile(join(pandocWasm, "LICENSE"), "utf8");
  const copying = await readFile(PANDOC_COPYING, "utf8");
  return {
    notice: [
      "The Pandoc Pack redistributes the binary below under its own licence.",
      `${name}: Pandoc ${version}, GPL-2.0-or-later. Source code: https://github.com/jgm/pandoc/tree/${version}`,
      `Packaged for WebAssembly by pandoc-wasm, https://github.com/pandoc/pandoc-wasm`,
      licence.trim(),
      copying.trim(),
    ].join("\n\n"),
    entries: [
      {
        name,
        bytes: new Uint8Array(await readFile(join(pandocWasm, PANDOC_BINARY))),
        sha256: pin.sha256,
        upstreamVersion: pin.version,
      },
    ],
  };
}
