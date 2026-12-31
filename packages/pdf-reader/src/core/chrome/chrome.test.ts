import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { ChromeReport } from "./__fixtures__/chrome.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "asks for a password in the reader, offers Load anyway for a PDF too large to read whole, and opens a changed PDF again",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/chrome.browser.ts"),
      name: "pdfReaderChromeTrial",
      marker: "PDF_READER_CHROME_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 120_000,
    })) as ChromeReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    const anyString: unknown = expect.any(String);
    expect(report.password).toEqual({
      asked: { status: "password", passwordRetry: false },
      promptShown: true,
      focused: true,
      wrong: { status: "password", passwordRetry: true },
      right: { status: "ready", pageCount: 1 },
      promptGone: true,
      reloadStatuses: ["loading", "ready"],
      cancelled: {
        status: "failed",
        failure: {
          reason: "password-cancelled",
          message: anyString,
        },
      },
      cancelledReady: null,
      cancelledNavigate: "no-document",
      cancelledRender: null,
      reloadAfterCancel: { status: "password", passwordRetry: false },
    });

    expect(report.changed).toEqual({ reason: "changed", reopened: true });
    expect(report.large).toEqual({
      refused: {
        status: "failed",
        failure: { reason: "too-large", message: anyString },
      },
      loaded: { status: "ready", pageCount: report.large.loaded.pageCount },
      cardGone: true,
      reloadStatuses: ["loading", "ready"],
      picks: [false, true, true],
    });
    expect(report.large.loaded.pageCount).toBeGreaterThan(0);
  },
  150_000,
);
