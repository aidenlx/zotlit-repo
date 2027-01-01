import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { OpenWithKeyReport } from "./__fixtures__/open-with-key.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("opens the comment of the highlight, the underline or the note that Tab reaches with Enter or Space, and gives it the focus back after Escape", async () => {
  const report = (await runInElectron({
    entry: resolve(
      import.meta.dirname,
      "__fixtures__/open-with-key.browser.ts",
    ),
    name: "pdfReaderOpenWithKeyTrial",
    marker: "PDF_READER_OPEN_WITH_KEY_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as OpenWithKeyReport;

  const shown = {
    isCardOfFocused: true,
    cardHasFocus: true,
    scrolled: 0,
    closed: true,
  };
  expect(report.cards).toEqual([
    {
      key: "Enter",
      focused: "highlightAnnotation",
      ...shown,
      focusedAfter: "highlightAnnotation",
    },
    {
      key: "Space",
      focused: "underlineAnnotation",
      ...shown,
      focusedAfter: "underlineAnnotation",
    },
    {
      key: "Enter",
      focused: "textAnnotation",
      ...shown,
      focusedAfter: "textAnnotation",
    },
  ]);
  expect(report.link).toEqual({
    followed: ["https://example.com/"],
    card: false,
  });
  expect(report.focusedAfterZoom).toBe("textAnnotation");
}, 90_000);
