import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import type { Provenance } from "@zotlit/search-tokenizer/libraries.ts";
import {
  LIBRARY_TARGETS,
  LOCAL_BUILD,
  readProvenance,
  SQLITE_ENGINE,
} from "@zotlit/search-tokenizer/libraries.ts";

const SOURCE =
  "https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer";

const BINARIES = [...LIBRARY_TARGETS, SQLITE_ENGINE];

export interface SearchTokenizerEntries {
  readonly sources: readonly PackSource[];
  readonly notice: string;
}

export async function searchTokenizerEntries(
  pins: PackPins,
  packageDir: string,
): Promise<SearchTokenizerEntries> {
  const libraries = join(packageDir, "libraries");
  const provenance = readProvenance(libraries);
  const sources: PackSource[] = [];
  for (const target of BINARIES) {
    const pin = pins[target.name];
    if (provenance[target.name] == null) {
      if (pin)
        throw new Error(
          `"${target.name}" has a pin, and libraries/provenance.json of the Search Tokenizer records no library for it`,
        );
      continue;
    }
    if (!pin) throw new Error(`package.json has no pin for "${target.name}"`);
    sources.push({
      name: target.name,
      bytes: new Uint8Array(await readFile(join(libraries, target.file))),
      sha256: pin.sha256,
      upstreamVersion: pin.version,
    });
  }
  const licence = await readFile(join(packageDir, "NOTICE"), "utf8");
  const engine = sources.find(({ name }) => name === SQLITE_ENGINE.name);
  return {
    sources,
    notice: [
      `${sources.map(({ name }) => name).join(", ")}: the Search Tokenizer of ZotLit, a SQLite extension for each desktop platform${engine ? " and a part of the SQLite engine" : ""}, AGPL-3.0-or-later. Source code: ${SOURCE}`,
      ...(engine
        ? [
            `${engine.name} ${engine.upstreamVersion}: SQLite, built for WebAssembly from its source with the Search Tokenizer. SQLite is dedicated to the public domain: https://www.sqlite.org/copyright.html`,
          ]
        : []),
      licence.trim(),
    ].join("\n\n"),
  };
}

export function releaseGaps(provenance: Provenance): string[] {
  const builds = new Set<string>();
  const gaps = BINARIES.flatMap(({ name }) => {
    const built = provenance[name];
    if (built == null) return [`${name}: no library`];
    if (built === LOCAL_BUILD)
      return [`${name}: built on a local machine, not by CI`];
    builds.add(`${built.run} at ${built.revision}`);
    return [];
  });
  return builds.size > 1
    ? [
        ...gaps,
        `the libraries come from ${builds.size} runs, not one: ${[...builds].join(", ")}`,
      ]
    : gaps;
}
