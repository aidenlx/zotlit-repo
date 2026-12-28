import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { PassageReport } from "./passage.browser-test.ts";
import { cancelledNotice } from "./passage.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "opens a link at its passage and highlights it, and says so when the passage moved, changed, occurs again, or cannot be found",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "passage.browser-test.ts"),
      name: "pdfReaderPassageTrial",
      marker: "PDF_READER_PASSAGE_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as PassageReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });
    const replaced = "This PDF may have been updated or replaced.";
    const nothing = { passage: [], term: [], said: "" };
    const onFirstPage = {
      pageIndex: 0,
      firstMarkInView: true,
      passage: ["1: Rivers carry sand to the sea in each environment."],
      term: ["1: carry sand to the sea"],
    };
    const exact = { ...onFirstPage, said: "" };
    const moved = {
      ...onFirstPage,
      said: `Found on page 1 instead of page 4. ${replaced}`,
    };
    expect(report.states).toMatchObject({
      mount: exact,
      exact,
      overPageEnd: {
        ...onFirstPage,
        passage: ["1: The hills lose", "2: their soil to the wind."],
        term: ["1: hills lose", "2: their soil"],
        said: "",
      },
      moved,
      pageTooHigh: { ...moved, said: moved.said.replace("page 4", "page 40") },
      changed: {
        ...onFirstPage,
        term: ["1: Rivers carry sand to the sea"],
        said: `The wording here differs slightly from the link. Check that this is the passage you need. ${replaced}`,
      },
      textAroundChanged: {
        ...onFirstPage,
        said: `The wording here is the same as in the link, but the text around it is different. Check that this is the passage you need. ${replaced}`,
      },
      noText: {
        ...nothing,
        firstMarkInView: false,
        pageIndex: 2,
        said: "This page is a scanned image without selectable text, so the linked passage cannot be highlighted. Look for it on this page.",
      },
      notFound: {
        ...nothing,
        firstMarkInView: false,
        pageIndex: 1,
        said: `The linked passage was not found. The page from the link is shown. Look for the passage on this page, or search for a few of its words. ${replaced}`,
      },
      pastEnd: {
        ...nothing,
        firstMarkInView: false,
        pageIndex: 8,
        said: `The link is to page 40, but this PDF only has 9 pages, so the last page is shown. The linked passage was not found. ${replaced}`,
      },
    });
    expect(report.zoomed).toMatchObject(exact);

    const same = (current: number) =>
      `This PDF has the same text in 2 places. Use the arrows to find the one you need.${current} of 2`;
    const onPage2 = {
      passage: ["2: All samples were kept cold."],
      term: ["2: samples were kept"],
      firstMarkInView: true,
      said: same(1),
    };
    const onPage4 = {
      passage: ["4: All samples were kept cold."],
      term: ["4: samples were kept"],
      firstMarkInView: true,
      said: same(2),
    };
    expect(report.steps).toMatchObject([onPage4, onPage2, onPage4, onPage2]);

    expect(report.closed).toMatchObject({ ...onPage2, said: "" });
    expect(report.cancelled).toMatchObject({
      ...nothing,
      pageIndex: 1,
      said: "Search cancelled. The page from the link is shown.",
    });
    expect(report.lowOnPage).toMatchObject({
      passage: ["5: Glaciers move slowly down the valley."],
      term: ["5: move slowly"],
      pageIndex: 4,
      firstMarkInView: true,
    });
    expect(report.lowOnPage.height).toBeGreaterThan(0.3);
    const onPage9 = { term: ["9: move slowly"], pageIndex: 8, said: "" };
    expect(report.linkWithMd5).toMatchObject({
      sourceWithoutMd5: { ...onPage9, said: same(2) },
      sourceMd5: onPage9,
      sourceReadMd5: onPage9,
    });
    expect(report.escaped).toMatchObject(nothing);
    expect(report.left).toMatchObject({ ...nothing, pageIndex: 1 });
    expect(report.errors).toEqual([]);
  },
  90_000,
);

it.each([
  { link: "on the last page", pageIndex: 8, pastEnd: false },
  { link: "after the last page", pageIndex: 9, pastEnd: true },
])(
  "a cancelled search says whether the page of a link $link is past the end",
  ({ pageIndex, pastEnd }) => {
    const hint = { kind: "pdf" as const, pageIndex };
    const anchor = { exact: "", prefix: "", suffix: "", hint };
    expect(cancelledNotice(anchor, 9)).toEqual({ kind: "cancelled", pastEnd });
  },
);
