import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { KeysReport } from "./keys.browser-test.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "keys.browser-test.ts");

let run: Promise<KeysReport> | null = null;

async function trial(): Promise<KeysReport> {
  run ??= runInElectron({
    entry,
    name: "pdfReaderKeysTrial",
    marker: "PDF_READER_KEYS_RESULT",
    plugins: [binaryAssets, obsidianSetup(entry)],
    alias: { ...readerAlias, ...obsidianStandIn },
    timeoutMs: 90_000,
  }) as Promise<KeysReport>;
  const report = await run;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  return report;
}

it.skipIf(!testElectron)(
  "makes the sidebar wider with an arrow key on its handle and stays on the page, and turns the page with the same key on the pages",
  async () => {
    const { arrowRight } = await trial();
    expect(arrowRight).toEqual({
      onSidebarHandle: { pageIndex: 0, sidebarGrew: true },
      onPages: { pageIndex: 1 },
    });
  },
  120_000,
);

it.skipIf(!testElectron)(
  "takes a tool with Alt and its number, and says why a tool is blocked at each press until another key",
  async () => {
    const reason = "This library is read-only.";
    const { altDigits } = await trial();
    expect(altDigits).toEqual({
      held: ["two taken"],
      reasonAfterEachPress: [reason, reason, reason, reason],
      reasonAfterAnotherKey: null,
    });
  },
  120_000,
);
