import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { PagesReport } from "./__fixtures__/pages.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let pagesRun: Promise<PagesReport> | null = null;

const trial = async () => {
  pagesRun ??= runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/pages.browser.ts"),
    name: "pdfReaderPagesTrial",
    marker: "PDF_READER_PAGES_RESULT",
    focused: true,
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  }) as Promise<PagesReport>;
  const report = await pagesRun;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  return report;
};

it("names each page by its label, and offers the menu of the current page below its picture", async () => {
  const { labels } = await trial();
  expect(labels).toEqual({
    captions: ["i", "1", "2"],
    names: ["Page i", "Page 1", "Page 2"],
    menuOf: "i",
    menuOfNext: "1",
    link: "[[document.pdf#page=2|chrome, page 2]]",
  });
}, 150_000);

it("draws the marks of an extension at their place in the picture of their page", async () => {
  const { marks } = await trial();
  expect(marks).toEqual([
    {
      page: "2",
      box: ["10.0", "80.0", "40.0", "10.0"],
      color: "rgb(255, 212, 0)",
    },
  ]);
}, 150_000);

it("brings the picture of the page that is read into sight", async () => {
  const { follows } = await trial();
  expect(follows).toBe(true);
}, 150_000);

it("moves the pictures by exactly what the hand scrolls, for A4 pages and for slides, and keeps the box of a picture that leaves", async () => {
  const { steps, kept } = await trial();
  expect(steps).toEqual({
    a4: { down: [-60], up: [60] },
    slides: { down: [-60], up: [60] },
  });
  expect(kept.drawn).toBeLessThan(kept.before);
  expect(kept.left).toBe(kept.drawn);
}, 150_000);
