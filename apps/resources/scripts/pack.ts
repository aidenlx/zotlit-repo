import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import type { TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";

import { PDF_OUTLINE_NOTICE, pdfOutlineEntries } from "./pdf-outline.ts";
import { pdfjsEntries } from "./pdfjs.ts";
import { searchTokenizerEntries } from "./search-tokenizer.ts";

/** Mobile reads these at start, and iOS reads the whole file up to the end of a range, so they come first. A desktop read takes only its range. */
const MOBILE_FIRST = [
  "reader-language-zh-cn",
  "zotlit-language-zh-cn",
  "citation-parse-worker",
  "zotero-reads-web-worker",
  "attachment-store-worker",
];

export interface ResourcePackOptions {
  readonly pins: PackPins;
  /** The Pack Entries of the ZotLit and ZotLit Reader builds. Empty for a development pack, unless ZOTLIT_PACK_SCRIPTS=1. */
  readonly zotlit: readonly PackSource[];
  readonly pdfOutline: string;
  readonly pdfReader: string;
  readonly pdfjs: string;
  readonly searchTokenizer: string;
  readonly tree: TreeBuild;
}

export async function resourcePackContents(
  options: ResourcePackOptions,
): Promise<PackContents> {
  const pdfjs = await pdfjsEntries(options.pins, options);
  const tokenizer = await searchTokenizerEntries(options.pins, {
    tree: options.tree,
    packageDir: options.searchTokenizer,
  });
  const outline = await pdfOutlineEntries(options.pins, options.pdfOutline);
  return {
    notice: [
      PDF_OUTLINE_NOTICE,
      pdfjs.notice,
      ...(tokenizer.sources.length > 0
        ? [
            "The Resource Pack redistributes the binaries below under their own licences.",
            tokenizer.notice,
          ]
        : []),
    ].join("\n\n"),
    entries: [
      ...MOBILE_FIRST.flatMap((first) =>
        options.zotlit.filter(({ name }) => name === first),
      ),
      ...pdfjs.sources,
      ...tokenizer.sources,
      ...outline,
      ...options.zotlit.filter(({ name }) => !MOBILE_FIRST.includes(name)),
    ],
  };
}
