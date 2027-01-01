import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { FocusRingReport } from "./__fixtures__/focus-ring.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("paints a ring on all four sides of each link, highlight and underline that Tab reaches, of one line or of two", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/focus-ring.browser.ts"),
    name: "pdfReaderFocusRingTrial",
    marker: "PDF_READER_FOCUS_RING_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as FocusRingReport;

  const accentSides = ["top", "right", "bottom", "left"];
  expect(report).toEqual([
    { kind: "linkAnnotation", accentSides },
    { kind: "linkAnnotation", accentSides },
    { kind: "highlightAnnotation", accentSides },
    { kind: "highlightAnnotation", accentSides },
    { kind: "underlineAnnotation", accentSides },
  ]);
}, 90_000);
