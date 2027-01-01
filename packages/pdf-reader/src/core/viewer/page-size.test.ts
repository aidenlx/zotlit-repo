import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("does not move the text when pdf.js draws a page that is too large for one canvas", async () => {
  const movedPixels = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/page-size.browser.ts"),
    name: "pdfReaderPageSizeTrial",
    marker: "PDF_READER_PAGE_SIZE_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  })) as Readonly<Record<string, number>>;

  for (const [zoom, moved] of Object.entries(movedPixels)) {
    expect.soft(Math.abs(moved), `zoom ${zoom}`).toBeLessThan(0.5);
  }
}, 150_000);
