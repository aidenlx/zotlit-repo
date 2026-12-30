import { readFile } from "node:fs/promises";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import { pinOf } from "@zotlit/scripts/shell/pack-build";

export const PDF_OUTLINE_RUNTIME = "pdf-outline-runtime";

const FILES = {
  [PDF_OUTLINE_RUNTIME]: "@zotlit/pdf-outline/model/pageline.wasm",
  "pdf-outline-net": "@zotlit/pdf-outline-model/net.bin",
  "pdf-outline-tree": "@zotlit/pdf-outline-model/tree.bin",
};

export const PDF_OUTLINE_NOTICE = `${Object.keys(FILES).join(", ")}: the model with which the ZotLit plugin generates the outline of a PDF that has no bookmarks, on desktop.`;

export async function pdfOutlineEntries(pins: PackPins): Promise<PackSource[]> {
  return Promise.all(
    Object.entries(FILES).map(async ([name, file]) => {
      const pin = pinOf(pins, name);
      return {
        name,
        bytes: new Uint8Array(
          await readFile(new URL(import.meta.resolve(file))),
        ),
        sha256: pin.sha256,
        upstreamVersion: pin.version,
      };
    }),
  );
}
