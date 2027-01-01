import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { CardPlaceReport } from "./__fixtures__/card-place.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("keeps the card of an annotation whole in the free part of the pane, also in a narrow pane, over the bar and the keyboard of a phone and after the pane or the zoom changes, and closes it with its Close", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/card-place.browser.ts"),
    name: "pdfReaderCardPlaceTrial",
    marker: "PDF_READER_CARD_PLACE_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  })) as CardPlaceReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  const long = { crossedEdges: [], closeIsOnTop: true };
  const whole = { ...long, coversMark: false };
  expect(report.places).toMatchObject({
    "left margin of a narrow pane": whole,
    "right margin of a narrow pane": whole,
    "over the bar of a narrow pane": whole,
    "long comment in a narrow pane": long,
    "narrow pane at a fixed zoom": whole,
    "the pane is narrower now": whole,
    "the zoom is larger now": whole,
    "last line of an embed": whole,
    "right margin of a canvas card": whole,
    "left margin of a wide pane": whole,
    "right margin of a wide pane": whole,
    "last line of a wide pane": whole,
    "left margin of a phone": whole,
    "over the bar of a phone": whole,
    "over the keyboard of a phone": long,
  });
  expect(report.longComment).toEqual({ scrolls: true });
  expect(report.followsScrolledAwayMark).toBe(true);
  expect(report.close).toEqual({
    byMouse: { closed: true, readerHasFocus: true },
    byKey: { closed: true, focusedAfter: "highlightAnnotation" },
  });
}, 150_000);
