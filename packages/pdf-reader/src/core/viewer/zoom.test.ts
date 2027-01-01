import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { Zoom } from "./__fixtures__/zoom.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("keeps the text under the cursor, or between two fingers that move, when a person zooms in and out, also near the right side, at the end of the PDF and below its last page", async () => {
  const zooms = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/zoom.browser.ts"),
    name: "pdfReaderZoomTrial",
    marker: "PDF_READER_ZOOM_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  })) as Readonly<Record<string, Zoom>>;

  for (const [name, { movedPoints, scales }] of Object.entries(zooms)) {
    expect.soft(movedPoints, name).toBeLessThan(1);
    expect.soft(scales, name).toBeGreaterThan(1);
  }
}, 150_000);
