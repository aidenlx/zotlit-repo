import { readFileSync } from "node:fs";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";

import type { TreeBuild } from "./libraries.ts";
import { BINARIES, LIBRARIES_DIR, treeBuild } from "./libraries.ts";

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
  const pack = packVersion(manifest);
  return {
    ...pins,
    ...Object.fromEntries(
      BINARIES.flatMap(({ name, file }) => {
        const sha256 = build.sha256[file];
        return sha256 === undefined
          ? []
          : [[name, { version: pack, sha256, tokenizerVersion }]];
      }),
    ),
  };
}
