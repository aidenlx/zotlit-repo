import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import type { TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";

import { citeprocEntry } from "./citeproc.ts";
import { nativeAddonEntries } from "./native-addon.ts";
import {
  PDF_OUTLINE_NOTICE,
  PDF_OUTLINE_RUNTIME,
  pdfOutlineEntries,
} from "./pdf-outline.ts";
import { searchTokenizerEntries } from "./search-tokenizer.ts";

/** Mobile reads these at start, and iOS reads the whole file up to the end of a range, so they come first. A desktop read takes only its range. */
const MOBILE_FIRST = [
  "zotlit-language-zh-cn",
  "citation-parse-worker",
  "zotero-reads-web-worker",
  "attachment-store-worker",
];

const LICENCES = resolve(import.meta.dirname, "../../../licences");

async function rustNotice(tokenizer: readonly PackSource[]): Promise<string> {
  const read = async (file: string) =>
    (await readFile(join(LICENCES, file), "utf8")).trim();
  const names = [PDF_OUTLINE_RUNTIME, ...tokenizer.map(({ name }) => name)];
  return [
    `${names.join(", ")}: these hold parts of the Rust standard library, https://github.com/rust-lang/rust, under the MIT licence.`,
    await read("rust-std-LICENSE.txt"),
    `${PDF_OUTLINE_RUNTIME}: it also holds dlmalloc 0.2.14, https://github.com/alexcrichton/dlmalloc-rs, under the MIT licence.`,
    await read("dlmalloc-LICENSE.txt"),
  ].join("\n\n");
}

export interface ResourcePackOptions {
  readonly pins: PackPins;
  readonly zotlit: readonly PackSource[];
  readonly citeproc: string;
  readonly pdfOutline: string;
  readonly searchTokenizer: string;
  readonly tree: TreeBuild;
}

export async function resourcePackContents(
  options: ResourcePackOptions,
): Promise<PackContents> {
  const { pins, tree } = options;
  const tokenizer = await searchTokenizerEntries(pins, {
    tree,
    packageDir: options.searchTokenizer,
  });
  const addon = await nativeAddonEntries(pins, tree);
  const built = [tokenizer, addon].filter(({ sources }) => sources.length > 0);
  const citeproc = await citeprocEntry(pins, options.citeproc);
  const outline = await pdfOutlineEntries(pins, options.pdfOutline);
  return {
    notice: [
      PDF_OUTLINE_NOTICE,
      ...(built.length > 0
        ? [
            "The Resource Pack redistributes the binaries below under their own licences.",
            ...built.map(({ notice }) => notice),
          ]
        : []),
      await rustNotice(tokenizer.sources),
      citeproc.notice,
    ].join("\n\n"),
    entries: [
      ...MOBILE_FIRST.flatMap((first) =>
        options.zotlit.filter(({ name }) => name === first),
      ),
      ...built.flatMap(({ sources }) => sources),
      citeproc.source,
      ...outline,
      ...options.zotlit.filter(({ name }) => !MOBILE_FIRST.includes(name)),
    ],
  };
}
