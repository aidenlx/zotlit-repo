import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { PDFJS_PACK_ENTRIES } from "@zotlit/pdf-reader/pack-entries";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import { pinOf } from "@zotlit/scripts/shell/pack-build";

const FILES = {
  [PDFJS_PACK_ENTRIES.worker]: "pdfjs-worker.js",
  [PDFJS_PACK_ENTRIES.data]: "pdfjs-data.bin",
};

const LICENCES = [
  ["the PDF.js worker", "LICENSE"],
  ["Adobe CMaps", "dist/cmaps/LICENSE"],
  ["Foxit standard fonts", "dist/standard_fonts/LICENSE_FOXIT"],
  ["Liberation fonts", "dist/standard_fonts/LICENSE_LIBERATION"],
  ["JBIG2 decoder (PDFium)", "dist/wasm/LICENSE_JBIG2"],
  ["JBIG2 decoder of PDF.js", "dist/wasm/LICENSE_PDFJS_JBIG2"],
  ["OpenJPEG", "dist/wasm/LICENSE_OPENJPEG"],
  ["OpenJPEG of PDF.js", "dist/wasm/LICENSE_PDFJS_OPENJPEG"],
] as const;

export interface ReaderPackOptions {
  readonly pins: PackPins;
  /** The Pack Entries of the ZotLit Reader build. */
  readonly reader: readonly PackSource[];
  readonly pdfReader: string;
  readonly pdfjs: string;
}

/** The Language Packs come first: a start on mobile reads one, and iOS reads the whole file up to the end of a range. The PDF.js entries are the files that `pnpm --filter @zotlit/pdf-reader generate` writes to `src/generated/pack/`. */
export async function readerPackContents({
  pins,
  reader,
  pdfReader,
  pdfjs,
}: ReaderPackOptions): Promise<PackContents> {
  const { version } = JSON.parse(
    await readFile(join(pdfjs, "package.json"), "utf8"),
  ) as { readonly version: string };
  const sources = await Promise.all(
    Object.entries(FILES).map(async ([name, file]) => {
      const pin = pinOf(pins, name);
      if (pin.version !== version) {
        throw new Error(
          `The installed @zotlit/pdfjs is ${version}, and the pin of "${name}" is ${pin.version}`,
        );
      }
      return {
        name,
        bytes: new Uint8Array(
          await readFile(join(pdfReader, "src", "generated", "pack", file)),
        ),
        sha256: pin.sha256,
        upstreamVersion: pin.version,
      };
    }),
  );
  const licences = await Promise.all(
    LICENCES.map(
      async ([title, file]) =>
        `${title}:\n\n${(await readFile(join(pdfjs, file), "utf8")).trim().replaceAll("*/", "* /")}`,
    ),
  );
  return {
    entries: [...reader, ...sources],
    notice: [
      `${Object.keys(FILES).join(", ")}: the PDF.js worker and the CMaps, standard fonts and image decoders with which ZotLit Reader opens a PDF. They come from @zotlit/pdfjs ${version}, ZotLit's fork of Mozilla PDF.js, Copyright Mozilla Foundation, Apache-2.0. Source code: https://github.com/aidenlx/pdf.js-zotlit`,
      ...licences,
    ].join("\n\n"),
  };
}
