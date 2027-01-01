import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { SearchReport } from "./__fixtures__/search.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("lists the matches by chapter with those of an extension, goes on from the match that was pressed, and keeps the place on the paper", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/search.browser.ts"),
    name: "pdfReaderSearchTrial",
    marker: "PDF_READER_SEARCH_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  })) as SearchReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  expect(report.canvas).toEqual([
    { scale: 0.5, aboveBar: true, secondPage: true },
    { scale: 1.5, aboveBar: true, secondPage: true },
  ]);
  const list = {
    groups: [
      "Start of the document1",
      "1 Methods2",
      "2 Results1",
      "References1",
    ],
    hits: [
      "Rivers carry sand to the sea. 1 Methods We weigh the sand of each river. The…p.\u00a01",
      "…sea. 1 Methods We weigh the sand of each river. The sand dries for a day.p.\u00a01",
      "…the sand of each river. The sand dries for a day.p.\u00a01",
      "2 Results The sand of the old river is fine.p.\u00a03",
    ],
  };
  expect(report.wide).toEqual({
    focusInField: true,
    list,
    third: 3,
    focusOnPaper: true,
    open: true,
    fourth: 4,
    moved: { near: false, far: true },
    page: 2,
    selected: "3",
  });
  expect(report.afterJump).toEqual({
    history: {
      open: true,
      page: 3,
      find: [2, 5],
      list,
      marked: list.hits[1],
    },
    link: {
      open: false,
      page: 3,
      find: [2, 5],
      list: { groups: [], hits: [] },
      marked: null,
    },
  });
  expect(report.long.panelHeight).toBeLessThanOrEqual(420);
  expect(report.long).toMatchObject({
    folded: { list: false, markIsCovered: false },
    currentIsClear: true,
    turned: ["true", "false"],
    focusAfter: {
      escape: "pages",
      close: "pages",
      recent: "search-field",
      clearRecent: "search-field",
    },
  });
  expect(report.inNote).toEqual({
    opened: { panelIsInSight: true, movedFar: false },
    inSight: { hasList: false, markIsInSight: true },
    outOfSight: { hasList: false, markIsInSight: true },
  });
  expect(report.small).toEqual({
    typed: ["sand", "sand"],
    list,
    composing: { query: "sand", field: "sand dries", current: 0, open: true },
    composed: "sand dries",
    listAfterHit: false,
    listAfterField: true,
  });
  expect(report.offered).toEqual({
    first: {
      groups: ["Comments1", "Start of the document1"],
      hits: ["CommentWhich sand is this?p.\u00a04"],
    },
    staleIsStopped: true,
    gone: { groups: ["Start of the document1"], hits: [] },
    shownPage: 3,
  });
}, 150_000);
