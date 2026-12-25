import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { PassageReport } from "./passage.browser-test.ts";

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
    const nothing = { passage: [], term: [], said: "" };
    const onFirstPage = { pageIndex: 0, inView: true, term: [] };
    const exact = {
      ...onFirstPage,
      passage: ["1: carry sand to the sea"],
      term: ["1: sand", "1: sea"],
      said: "",
    };
    const moved = {
      ...onFirstPage,
      passage: ["1: carry sand to the sea"],
      said: "The linked passage is on page 1 of this PDF, not on page 4. The PDF may have changed since the link was made.",
    };
    expect(report.states).toEqual({
      mount: exact,
      exact,
      overPageEnd: {
        ...onFirstPage,
        passage: ["1: hills lose", "2: their soil"],
        said: "",
      },
      moved,
      pageTooHigh: { ...moved, said: moved.said.replace("page 4", "page 40") },
      changed: {
        ...onFirstPage,
        passage: ["1: Rivers carry sand to the sea"],
        said: "The text here is not quite the same as in the link. The PDF may have changed since the link was made.",
      },
      noText: {
        ...nothing,
        inView: false,
        pageIndex: 2,
        said: "This page is a scanned image with no text, so the linked passage cannot be highlighted. Look for it on this page.",
      },
      notFound: {
        ...nothing,
        inView: false,
        pageIndex: 1,
        said: "The linked passage was not found in this PDF. The PDF may be a different version from the one the link was made from.",
      },
    });
    expect(report.zoomed).toEqual(exact);

    const same = (current: number) =>
      `This PDF has the same passage in 2 places. Use the arrows to find the one you need.${current} of 2`;
    const onPage2 = {
      passage: ["2: samples were kept"],
      inView: true,
      said: same(1),
    };
    const onPage4 = {
      passage: ["4: samples were kept"],
      inView: true,
      said: same(2),
    };
    expect(report.steps).toMatchObject([onPage4, onPage2, onPage4, onPage2]);

    expect(report.closed).toMatchObject(nothing);
    expect(report.escaped).toMatchObject(nothing);
    expect(report.left).toMatchObject({ ...nothing, pageIndex: 1 });
    expect(report.errors).toEqual([]);
  },
  90_000,
);
