import { resolve } from "node:path";
import { beforeAll, expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { run } from "./__fixtures__/back-chip.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

type Report = Awaited<ReturnType<typeof run>>;
let report: Report;

beforeAll(async () => {
  report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/back-chip.browser.ts"),
    name: "pdfReaderBackTrial",
    marker: "PDF_READER_BACK_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
  })) as Report;
}, 60_000);

it("keeps Back within reach as the linked heading reaches the lower edge", () => {
  expect(report.atEdge.visible).toBe(true);
  expect(report.atEdge.gap).toBeGreaterThanOrEqual(8);
  expect(report.atEdge.line).toBeGreaterThanOrEqual(0);
});

it("tracks the destination at its new position after zoom", () => {
  expect(report.afterZoom).toBe(true);
});

it("stops listening for scrolls when the destination page leaves the embed", () => {
  expect(report.offPage).toBeLessThan(report.onPage);
});

it("uses the printed source page until page labels are turned off", () => {
  expect(report.pages).toEqual(["i", "1"]);
});
