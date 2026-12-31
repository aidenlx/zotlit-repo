import type { PDFDocumentProxy, PDFPageProxy, TextContent } from "#/pdfjs.ts";
import { resolve } from "node:path";
import { expect, it, vi, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { DocumentReport } from "./__fixtures__/document.browser.ts";
import type { LifetimeReport } from "./__fixtures__/lifetime.browser.ts";
import { manageDocument } from "./document.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "gives every text item of a Form XObject page the same chars as the page drawn directly",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/document.browser.ts"),
      name: "pdfReaderDocumentTrial",
      marker: "PDF_READER_DOCUMENT_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as DocumentReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.form.items).toBeGreaterThan(0);
    expect(report.form.withChars).toBe(report.form.items);
    expect(report.form).toEqual(report.direct);
    expect(report.sameChars).toBe(true);
    expect(report.cached).toBe(true);
    expect(report.retired).toEqual({ current: false, text: false });
  },
  90_000,
);

it.skipIf(!testElectron)(
  "answers the waiters of a document that becomes ready, fails, is disposed or reloads, records its open and close at debug, disposes a document that loads just before a reload, stops the load, a render wait and the annotation popup of a document that reloads during them, and cancels the render of a thumbnail that hides and starts no render for the thumbnails that hide with it, and tells each time that it holds the first page of a document that is covered before it draws one, but not after it drew one or closed",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/lifetime.browser.ts"),
      name: "pdfReaderLifetimeTrial",
      marker: "PDF_READER_LIFETIME_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 90_000,
    })) as LifetimeReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.waiters).toEqual({
      ready: {
        ready: "document",
        rendered: "page 1",
        settled: "resolved",
        navigate: "shown",
      },
      failed: {
        ready: "null",
        rendered: "null",
        settled: "resolved",
        navigate: "no-document",
      },
      disposed: {
        ready: "null",
        rendered: "null",
        settled: "AbortError",
        navigate: "no-document",
      },
      reloaded: {
        ready: "document",
        rendered: "null",
        settled: "resolved",
        navigate: "shown",
      },
    });
    expect(report.load).toEqual({
      outcome: "no-document",
      lookups: 1,
      ready: 0,
    });
    expect(report.renderWait).toEqual({ answer: "null" });
    expect(report.records).toEqual([
      "debug Reading the page labels",
      "debug Laying out the pages",
      "debug Opened a PDF",
      "debug Closed a PDF",
    ]);
    expect(report.reload).toEqual(["read", "released", "read"]);
    expect(report.disposal).toEqual({ loaded: 2, ready: [1], closed: [1, 2] });
    expect(report.popup).toEqual({ shown: true, linked: 0, reports: [] });
    expect(report.hiddenThumbnails.tasks.length).toBeGreaterThan(0);
    expect(new Set(report.hiddenThumbnails.tasks)).toEqual(
      new Set(["RenderingCancelledException"]),
    );
    expect(report.hiddenThumbnails.painted).toBe(0);
    expect(report.hiddenThumbnails.scales.map(Number.isFinite)).toEqual([true]);
    expect(report.covered).toEqual({
      whileCovered: ["waiting 2", "waiting 2"],
      firstDrawn: "drawn 2",
      pageIndex: 2,
      waitingAfterDraw: [],
      observersAfterDraw: 0,
    });
    expect(report.closedWhileCovered).toEqual({ open: 1, closed: 0 });
  },
  120_000,
);

it("reads a page's text again after a failed read and keeps the text that succeeded", async () => {
  const failure = new Error("Text extraction failed");
  const text = { items: [], styles: {}, lang: null } as TextContent;
  const getTextContent = vi
    .fn<() => Promise<TextContent>>()
    .mockRejectedValueOnce(failure)
    .mockResolvedValue(text);
  const page = Object.assign(
    {} satisfies Partial<PDFPageProxy> as PDFPageProxy,
    { getTextContent },
  );
  const proxy = Object.assign(
    {} satisfies Partial<PDFDocumentProxy> as PDFDocumentProxy,
    {
      fingerprints: ["fingerprint"],
      getPage: () => Promise.resolve(page),
    },
  );
  const { document } = manageDocument(
    proxy,
    { ownerDocument: {} satisfies Partial<Document> as Document, key: "key" },
    async () => null,
  );
  const { textContent } = document;
  await expect(textContent(0)).rejects.toBe(failure);
  const [first, second] = await Promise.all([textContent(0), textContent(0)]);
  expect(first).toBe(text);
  expect(second).toBe(text);
  expect(await textContent(0)).toBe(text);
  expect(getTextContent).toHaveBeenCalledTimes(2);
});
