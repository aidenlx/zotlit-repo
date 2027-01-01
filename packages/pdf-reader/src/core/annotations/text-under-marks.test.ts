import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { TextUnderMarksReport } from "./__fixtures__/text-under-marks.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("selects the text under a highlight and an underline of the PDF with a drag that starts on it, and plain text with a drag that ends on a link, and opens only the card of a mark with a click, also over a link", async () => {
  const report = (await runInElectron({
    entry: resolve(
      import.meta.dirname,
      "__fixtures__/text-under-marks.browser.ts",
    ),
    name: "pdfReaderTextUnderMarksTrial",
    marker: "PDF_READER_TEXT_UNDER_MARKS_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as TextUnderMarksReport;

  const line = (text: string, cardAfterClick: boolean) => ({
    text,
    selectedByDrag: text,
    cardAfterClick,
    linksClicked: 0,
  });
  expect(report.scaled).toEqual([
    { scale: 0.5, card: true, annotationMenu: true },
    { scale: 1.5, card: true, annotationMenu: true },
  ]);
  expect(report.lines).toEqual([
    line("A sentence with no mark", false),
    line("A highlight with a comment", true),
    line("A highlight with no comment", true),
    line("An underline with a comment", true),
    line("A highlight over a longer link", true),
    line("See https://example.com/web", true),
    line("A plain line that ends on https://example.org/end", false),
  ]);
  expect(report.linksClickedBesideMark).toBe(1);
  expect(report.doubleClick).toEqual({
    selected: "",
    card: true,
    cardStays: true,
    onPlainText: { selected: "sentence", card: false },
  });
  expect(report.inBoxOfTwoLineMark).toEqual({
    text: { card: false },
    link: { card: false, linksClicked: 1 },
  });
}, 90_000);
