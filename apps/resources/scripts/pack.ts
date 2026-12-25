import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import type { TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";

import { PDF_OUTLINE_NOTICE, pdfOutlineEntries } from "./pdf-outline.ts";
import { pdfjsEntries } from "./pdfjs.ts";
import { searchTokenizerEntries } from "./search-tokenizer.ts";

export interface ResourcePackOptions {
  readonly pins: PackPins;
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
    entries: [...pdfjs.sources, ...tokenizer.sources, ...outline],
  };
}
