import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { constants, gzip } from "node:zlib";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";
import type { TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";

import { PDF_OUTLINE_NOTICE, pdfOutlineEntries } from "./pdf-outline.ts";
import { pdfjsEntries } from "./pdfjs.ts";
import { pinOf } from "./pins.ts";
import { searchTokenizerEntries } from "./search-tokenizer.ts";

const packageRoot = resolve(import.meta.dirname, "..");

interface PinnedSource {
  readonly source: PackSource;
  readonly notice: string;
}

const PANDOC_BINARY = "src/pandoc.wasm";
const PANDOC_VERSION = "pandoc-version.txt";
const PANDOC_COPYING = join(packageRoot, "licences", "pandoc-COPYING.txt");

async function pandocEngine(
  pins: PackPins,
  packageDir: string,
): Promise<PinnedSource> {
  const name = "pandoc-engine";
  const pin = pinOf(pins, name);
  const version = (
    await readFile(join(packageDir, PANDOC_VERSION), "utf8")
  ).trim();
  if (version !== pin.version) {
    throw new Error(
      `The installed pandoc-wasm holds Pandoc ${version}, and the pin of "${name}" is ${pin.version}`,
    );
  }
  const licence = await readFile(join(packageDir, "LICENSE"), "utf8");
  const copying = await readFile(PANDOC_COPYING, "utf8");
  return {
    source: {
      name,
      bytes: new Uint8Array(await readFile(join(packageDir, PANDOC_BINARY))),
      sha256: pin.sha256,
      upstreamVersion: pin.version,
    },
    notice: [
      `${name}: Pandoc ${version}, GPL-2.0-or-later. Source code: https://github.com/jgm/pandoc/tree/${version}`,
      `Packaged for WebAssembly by pandoc-wasm, https://github.com/pandoc/pandoc-wasm`,
      licence.trim(),
      copying.trim(),
    ].join("\n\n"),
  };
}

const gzipSmallest = promisify(gzip);

/** Mobile reads these at start, and iOS reads the whole file up to the end of a range, so they come first. A desktop read takes only its range. */
const MOBILE_FIRST = [
  "citation-parse-worker",
  "zotero-reads-web-worker",
  "attachment-store-worker",
];

export interface ResourcePackOptions {
  readonly pins: PackPins;
  /** The worker scripts and the Lua filter of the ZotLit build. Empty for a development pack, unless ZOTLIT_PACK_SCRIPTS=1. */
  readonly zotlit: readonly PackSource[];
  readonly pandocWasm: string;
  readonly pdfOutline: string;
  readonly pdfReader: string;
  readonly pdfjs: string;
  readonly searchTokenizer: string;
  readonly tree: TreeBuild;
}

export async function buildResourcePack(
  options: ResourcePackOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  const pdfjs = await pdfjsEntries(options.pins, options);
  const sources = [await pandocEngine(options.pins, options.pandocWasm)];
  const tokenizer = await searchTokenizerEntries(options.pins, {
    tree: options.tree,
    packageDir: options.searchTokenizer,
  });
  const outline = await pdfOutlineEntries(options.pins, options.pdfOutline);
  return writePack({
    notice: [
      PDF_OUTLINE_NOTICE,
      pdfjs.notice,
      "The Resource Pack redistributes the binaries below under their own licences.",
      ...sources.map(({ notice }) => notice),
      ...(tokenizer.sources.length > 0 ? [tokenizer.notice] : []),
    ].join("\n\n"),
    entries: [
      ...MOBILE_FIRST.flatMap((first) =>
        options.zotlit.filter(({ name }) => name === first),
      ),
      ...pdfjs.sources,
      ...sources.map(({ source }) => source),
      ...tokenizer.sources,
      ...outline,
      ...options.zotlit.filter(({ name }) => !MOBILE_FIRST.includes(name)),
    ],
    gzip: (bytes) =>
      gzipSmallest(bytes, { level: constants.Z_BEST_COMPRESSION }),
  });
}
