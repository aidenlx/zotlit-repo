import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { ContentsReport } from "./__fixtures__/contents.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let contentsRun: Promise<ContentsReport> | null = null;

const trial = async () => {
  contentsRun ??= runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/contents.browser.ts"),
    name: "pdfReaderContentsTrial",
    marker: "PDF_READER_CONTENTS_RESULT",
    focused: true,
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  }) as Promise<ContentsReport>;
  const report = await contentsRun;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  return report;
};

const ROWS = ["Introduction", "Methods", "Sampling", "Analyse", "Résultats"];
const CHAPTERS = ["Introduction", "Methods", "Résultats"];

it("shows each outline that is offered while a section is marked or a chapter is folded, says so when it is taken back, and still closes", async () => {
  const { outlineChanges } = await trial();
  expect(outlineChanges).toEqual({
    marked: expect.stringContaining("Résultats") as string,
    shorter: ["Introduction"],
    folded: CHAPTERS,
    replaced: ["Preface", "Part", "Inside"],
    takenBack: expect.stringContaining("This PDF has no contents") as string,
    offeredAgain: ROWS,
    closed: true,
    thrown: [],
  });
}, 150_000);

it("folds and unfolds all from the menu, and goes to the row of the current section in a folded chapter", async () => {
  const { menu } = await trial();
  expect(menu.open).toMatchObject({
    "expand-all": false,
    "collapse-all": true,
    "show-section": true,
  });
  expect(menu.collapsed).toEqual(CHAPTERS);
  expect(menu.whileCollapsed).toMatchObject({
    "expand-all": true,
    "collapse-all": false,
  });
  expect(menu.shownSection).toEqual(ROWS);
  expect(menu.focus).toContain("Sampling");
  expect(menu.expanded).toEqual(ROWS);
}, 150_000);

it("keeps the marked section in sight in a pane and in a card of half the size", async () => {
  const { follows } = await trial();
  expect(follows).toEqual({ inPane: true, inCard: true });
}, 150_000);

it("leads to the pages from a paper with no contents, and back to all entries from a search with no hit", async () => {
  const { none, nothingFound } = await trial();
  expect(none.text).toContain("This PDF has no contents");
  expect(none.panel).toBe("thumbnails");
  expect(nothingFound.text).toContain("Nothing in the contents for “zebra”");
  expect(nothingFound.rows).toEqual(ROWS);
  expect(nothingFound.focus).toBe("contents-search");
}, 150_000);

it("goes from the search field to the first entry by Arrow Down, marks the entry that was pressed on the last page, and opens a web address", async () => {
  const { firstByArrow, pressedOnLastPage, address } = await trial();
  expect(firstByArrow).toContain("Methods");
  expect(pressedOnLastPage).toContain("Thanks");
  expect(address).toEqual({
    opened: ["https://example.org/zotlit"],
    pageIndex: 0,
  });
}, 150_000);
