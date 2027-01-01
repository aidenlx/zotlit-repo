import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { FocusRingReport } from "./__fixtures__/focus-ring.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("draws a ring around the link and the highlight that Tab reaches", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/focus-ring.browser.ts"),
    name: "pdfReaderFocusRingTrial",
    marker: "PDF_READER_FOCUS_RING_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as FocusRingReport;

  expect(report).toEqual({
    linkAnnotation: "2px solid",
    highlightAnnotation: "2px solid",
  });
}, 90_000);
