import type { PdfjsDataSource } from "#/core/index.ts";

import { decodeFileGroup } from "@zotlit/resource-pack/file-group.ts";

import group from "#/generated/pack/pdfjs-data.bin?inline";
import worker from "#/generated/pack/pdfjs-worker.js?raw";
import { inlineBytes } from "#test/data.ts";

/** The PDF.js data from the files that the Resource Pack holds as its `pdfjs-worker` and `pdfjs-data` entries. */
export const TEST_PDFJS_DATA: PdfjsDataSource = {
  read: async () => ({
    worker: new TextEncoder().encode(worker),
    files: decodeFileGroup(inlineBytes(group)),
  }),
};
