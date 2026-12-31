import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { FirstPage } from "./__fixtures__/first-page.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "draws page 1 of a fixture paper in one round trip of reads, and in three of the 3.8 MB Rougier 2014 and of a PDF whose page dicts sit in 14 chunks under two /Pages nodes",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/first-page.browser.ts"),
      name: "pdfReaderFirstPage",
      marker: "PDF_READER_FIRST_PAGE",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 600_000,
    })) as FirstPage[];
    expect(
      Object.fromEntries(
        report.map(({ name, roundTrips }) => [name, roundTrips]),
      ),
    ).toEqual({
      "sandve-2013/sandve-2013.pdf": 1,
      "rougier-2014.pdf": 3,
      "nested-pages.pdf": 3,
    });
  },
  120_000,
);
