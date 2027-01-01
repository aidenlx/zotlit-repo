import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { EmbedReport } from "./__fixtures__/embed.browser.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "__fixtures__/embed.browser.ts");

it("gives an embed the keys of its open search, paints a static embed, stops the paint and its render task when the embed unloads during the render, disposes a document that loads just before the embed unloads, and says why it shows no page for a large PDF on Obsidian Mobile", async () => {
  const report = (await runInElectron({
    entry,
    name: "pdfReaderEmbedTrial",
    marker: "PDF_READER_EMBED_RESULT",
    plugins: [binaryAssets, obsidianSetup(entry)],
    alias: { ...readerAlias, ...obsidianStandIn },
    timeoutMs: 90_000,
  })) as EmbedReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  expect(report.searched).toEqual({
    scopesAtRest: 0,
    composing: { current: 1, open: true },
    afterF3: 2,
    open: false,
    scopesAfterwards: 0,
  });
  expect(report.painted).toEqual({ images: 1, reports: 0 });
  expect(report.unloaded).toEqual({
    steps: ["RenderingCancelledException", "disposed"],
    images: 0,
    reports: 0,
  });
  expect(report.tooLarge).toEqual({
    images: 0,
    reports: 0,
    text: "pdf_reader_error_too_large",
  });
  expect(report.acquired).toEqual({
    steps: ["loaded", "disposed"],
    images: 0,
    reports: 0,
  });
}, 120_000);
