import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import type { Binary, TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import {
  SQLITE_ENGINE,
  TOKENIZER_BINARIES,
} from "@zotlit/search-tokenizer/libraries.ts";

const SOURCE =
  "https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer";

export interface BinaryEntries {
  readonly sources: readonly PackSource[];
  readonly notice: string;
}

export async function binarySources(
  binaries: readonly Binary[],
  pins: PackPins,
  tree: TreeBuild,
): Promise<PackSource[]> {
  const sources: PackSource[] = [];
  for (const target of binaries) {
    const pin = pins[target.name];
    const path = tree.find(target.file);
    if (path === null) {
      if (pin)
        throw new Error(
          `"${target.name}" has a pin, and the Tokenizer Build in libraries/ of the Search Tokenizer has no ${target.file}`,
        );
      continue;
    }
    if (!pin)
      throw new Error(`The pins of the pack have no pin for "${target.name}"`);
    sources.push({
      name: target.name,
      bytes: new Uint8Array(await readFile(path)),
      sha256: pin.sha256,
      upstreamVersion: pin.version,
    });
  }
  return sources;
}

export async function searchTokenizerEntries(
  pins: PackPins,
  {
    tree,
    packageDir,
  }: { readonly tree: TreeBuild; readonly packageDir: string },
): Promise<BinaryEntries> {
  const sources = await binarySources(TOKENIZER_BINARIES, pins, tree);
  const licence = await readFile(join(packageDir, "NOTICE"), "utf8");
  const { sqlite } = JSON.parse(
    await readFile(join(packageDir, "toolchain.json"), "utf8"),
  ) as { readonly sqlite: { readonly version: string } };
  const engine = sources.find(({ name }) => name === SQLITE_ENGINE.name);
  return {
    sources,
    notice: [
      `${sources.map(({ name }) => name).join(", ")}: the Search Tokenizer of ZotLit, a SQLite extension for each desktop platform${engine ? " and a part of the SQLite engine" : ""}, AGPL-3.0-or-later. Source code: ${SOURCE}`,
      ...(engine
        ? [
            `${engine.name}: SQLite ${sqlite.version}, built for WebAssembly from its source with the Search Tokenizer. SQLite is dedicated to the public domain: https://www.sqlite.org/copyright.html`,
          ]
        : []),
      licence.trim(),
    ].join("\n\n"),
  };
}
