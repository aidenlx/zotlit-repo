import { readFileSync } from "node:fs";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";
import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";

import type { Binary, TreeBuild } from "./libraries.ts";
import {
  ADDON_TARGETS,
  LIBRARIES_DIR,
  TOKENIZER_BINARIES,
  treeBuild,
} from "./libraries.ts";

const VERSION_LINE = regex("^pub const VERSION: u32 = (\\d+);$", "mu");

export function readTokenizerVersion(
  source: string = join(LIBRARIES_DIR, "..", "src", "lib.rs"),
): number {
  const version = VERSION_LINE.exec(readFileSync(source, "utf8"))?.[1];
  if (version === undefined)
    throw new Error(`${source} states no VERSION of the Search Tokenizer`);
  return Number(version);
}

function packVersion(manifest: unknown): string {
  const version =
    typeof manifest === "object" && manifest !== null
      ? (manifest as Record<string, unknown>).version
      : undefined;
  if (typeof version !== "string")
    throw new Error("the package.json of the Resource Pack states no version");
  return version;
}

export function packPins(
  manifest: unknown,
  {
    tree = treeBuild(),
    tokenizerVersion = readTokenizerVersion(),
  }: { readonly tree?: TreeBuild; readonly tokenizerVersion?: number } = {},
): PackPins {
  const pins = parsePackPins(manifest);
  const { build } = tree;
  if (build === null) return pins;
  const version = packVersion(manifest);
  const pinned = (
    binaries: readonly Binary[],
    facts: Pick<PackEntryPin, "tokenizerVersion"> = {},
  ): PackPins =>
    Object.fromEntries(
      binaries.flatMap(({ name, file }) => {
        const sha256 = build.sha256[file];
        return sha256 === undefined
          ? []
          : [[name, { version, sha256, ...facts }]];
      }),
    );
  return {
    ...pins,
    ...pinned(TOKENIZER_BINARIES, { tokenizerVersion }),
    ...pinned(ADDON_TARGETS),
  };
}
