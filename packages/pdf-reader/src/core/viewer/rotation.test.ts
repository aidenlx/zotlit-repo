import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "keeps the place near the end of a PDF when a phone turns to landscape and back, and follows a scroll of the person during the turn",
  async () => {
    const movedPixels = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/rotation.browser.ts"),
      name: "pdfReaderRotationTrial",
      marker: "PDF_READER_ROTATION_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 120_000,
    })) as Readonly<Record<string, number>>;

    for (const [name, moved] of Object.entries(movedPixels)) {
      expect.soft(moved, name).toBeLessThan(3);
    }
  },
  150_000,
);
