import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { EngineReport } from "./__fixtures__/engine.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("keeps each engine's fonts apart, decodes JBIG2 and JPX through the wasm of its PDF.js data, draws the rest of a page whose large picture is damaged, reads that data once at the first load, settles every load as a PdfLoadError, records a password prompt at debug, and stops its worker a second after its last document closes", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/engine.browser.ts"),
    name: "pdfReaderEngineTrial",
    marker: "PDF_READER_ENGINE_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as EngineReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  expect(report.fonts.a.length).toBeGreaterThan(0);
  expect(report.fonts.b.length).toBeGreaterThan(0);
  expect(report.fonts.a.every((family) => family.startsWith("g_a"))).toBe(true);
  expect(report.fonts.b.every((family) => family.startsWith("g_b"))).toBe(true);
  expect(report.jbig2.dark).toBeGreaterThan(5000);
  expect(report.jbig2.dark).toBeLessThan(7000);
  expect(report.jpx.gray).toBeGreaterThan(24_000);
  const mobile = {
    minPixels: 1e6,
    picturePixels: 8e6,
    pagePixels: 16e6,
    documentPixels: 16e6,
    browserJpegPixels: 12e6,
  };
  expect(report.imageReduction).toEqual({
    android: mobile,
    ios: mobile,
    mac: {
      minPixels: 1e6,
      picturePixels: 32e6,
      pagePixels: 64e6,
      documentPixels: 64e6,
      browserJpegPixels: 64e6,
    },
  });
  expect(report.damagedPicture).toEqual({
    pdfjs: "MissingImagesException",
    dark: 10_000,
  });
  expect(report.failures).toEqual({
    unreadable: "unreadable",
    invalid: "invalid",
    passwordRequired: "password-required",
    passwordIncorrect: "password-incorrect",
    aborted: "aborted",
    afterDispose: "engine-disposed",
  });
  expect(
    report.failureRecords.filter((record) => record.includes("password")),
  ).toEqual([
    "debug The PDF asks for a password",
    "debug The PDF asks for a password",
  ]);
  expect(report.interrupted).toEqual({
    disposedDuringRead: "engine-disposed",
    disposedDuringLoad: "engine-disposed",
    abortedDuringLoad: "aborted",
    terminatedOnAbort: true,
    loadAfterAbort: "loaded",
    currentAfterDispose: false,
  });
  expect(report.assets).toEqual({
    readsAtCreate: 0,
    readsAfterLoads: 1,
    concurrentFirstLoads: { workers: 1, reads: 1 },
  });
  expect(report.idleWorker).toEqual({
    workersForQuickLoads: 1,
    stoppedWhileOpen: 0,
    stoppedWhenIdle: 1,
    stoppedOnClose: 1,
    workersAfterIdle: 2,
    loadAfterIdle: "loaded",
  });
}, 90_000);
