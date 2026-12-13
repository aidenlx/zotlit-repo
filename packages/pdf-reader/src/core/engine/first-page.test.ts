import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { FirstPage } from "./first-page.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

const bench = process.env.ZPR_FIRST_PAGE_BENCH;
const engine = process.env.ZPR_OPEN_BENCH_ENGINE;
const worker = process.env.ZPR_FIRST_PAGE_WORKER;
const files = bench
  ? (process.env.ZPR_FIRST_PAGE_FILES ?? "").split(",").filter(Boolean)
  : [];

const firstPages = async () =>
  (await runInElectron({
    entry: resolve(import.meta.dirname, "first-page.browser-test.ts"),
    name: "pdfReaderFirstPage",
    marker: "PDF_READER_FIRST_PAGE",
    plugins: [binaryAssets],
    alias: {
      ...readerAlias,
      ...(engine ? { "#/core/engine/engine.ts": resolve(engine) } : {}),
      ...(worker ? { "#/generated/worker-source.ts": resolve(worker) } : {}),
    },
    define: {
      ZPR_FIRST_PAGE: JSON.stringify({
        files: files.map((path) => ({
          name: basename(path),
          base64: readFileSync(path).toString("base64"),
        })),
      }),
    },
    timeoutMs: 600_000,
  })) as FirstPage[];

it.skipIf(!testElectron || bench !== undefined)(
  "draws page 1 of each fixture paper in one round trip of reads, and in three of the 3.8 MB Rougier 2014 and of a PDF whose page dicts sit in 14 chunks under two /Pages nodes",
  async () => {
    const report = await firstPages();
    expect(
      Object.fromEntries(
        report.map(({ name, roundTrips }) => [name, roundTrips]),
      ),
    ).toEqual({
      "sandve-2013/sandve-2013.pdf": 1,
      "sakimas-song/sakimas-song.pdf": 1,
      "rougier-2014.pdf": 3,
      "nested-pages.pdf": 3,
    });
  },
  120_000,
);

it.skipIf(!testElectron || bench === undefined)(
  "counts the round trips of reads before page 1 of each PDF (bench: ZPR_FIRST_PAGE_BENCH=<label> ZPR_FIRST_PAGE_FILES=<paths> writes packages/pdf-reader/.scratch/first-page-<label>.json)",
  async () => {
    const report = await firstPages();
    const folder = resolve(import.meta.dirname, "../../../.scratch");
    await mkdir(folder, { recursive: true });
    await writeFile(
      resolve(folder, `first-page-${bench}.json`),
      JSON.stringify(report, null, 1),
    );
    expect(report.length).toBeGreaterThan(0);
  },
  700_000,
);
