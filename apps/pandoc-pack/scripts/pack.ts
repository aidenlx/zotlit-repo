import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import { pinOf } from "@zotlit/scripts/shell/pack-build";

const PANDOC_BINARY = "src/pandoc.wasm";
const PANDOC_VERSION = "pandoc-version.txt";
const LICENCES = resolve(import.meta.dirname, "../licences");
const LICENCE_FILES = [
  "pandoc-COPYRIGHT.txt",
  "pandoc-COPYING.txt",
  "haskell-packages.txt",
] as const;

/** GHC writes `<name>-<version>-<hash>` of its package beside the type information of a module. */
const HASKELL_PACKAGE =
  /[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*)*-\d+(?:\.\d+)+(?=-[0-9a-f]{4,})/g;

function missingHaskellNotices(binary: Buffer, notice: string): string[] {
  const packages = new Set(binary.toString("latin1").match(HASKELL_PACKAGE));
  return [...packages]
    .filter((name) => !notice.includes(`\n${name} (`))
    .toSorted();
}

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
  const licences = await Promise.all(
    LICENCE_FILES.map((file) => readFile(join(LICENCES, file), "utf8")),
  );
  const binary = await readFile(join(pandocWasm, PANDOC_BINARY));
  const missing = missingHaskellNotices(binary, licences.join("\n"));
  if (missing.length > 0) {
    throw new Error(
      `Pandoc ${version} links Haskell packages with no licence notice: ${missing.join(", ")}. Add the licence file of each from https://hackage.haskell.org/package/<name>-<version>/src/ to ${join(LICENCES, "haskell-packages.txt")}`,
    );
  }
  return {
    notice: [
      "The Pandoc Pack redistributes the binary below under its own licence.",
      `${name}: Pandoc ${version}, GPL-2.0-or-later. Source code: https://github.com/jgm/pandoc/tree/${version}`,
      `Packaged for WebAssembly by pandoc-wasm, https://github.com/pandoc/pandoc-wasm`,
      licence.trim(),
      ...licences.map((text) => text.trim()),
    ].join("\n\n"),
    entries: [
      {
        name,
        bytes: new Uint8Array(binary),
        sha256: pin.sha256,
        upstreamVersion: pin.version,
      },
    ],
  };
}
