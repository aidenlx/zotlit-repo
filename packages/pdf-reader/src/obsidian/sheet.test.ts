import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { SheetReport } from "./__fixtures__/sheet.browser.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "__fixtures__/sheet.browser.ts");

it("stands where a pull leaves it, stays open when the reader refuses to close it, tells the reader what closed it, and in a phone sidebar, a window of its own, takes the whole screen and shows its focused field above the keyboard until a person scrolls", async () => {
  const report = (await runInElectron({
    entry,
    name: "pdfReaderSheetTrial",
    marker: "PDF_READER_SHEET_RESULT",
    focused: true,
    plugins: [binaryAssets, obsidianSetup(entry)],
    alias: { ...readerAlias, ...obsidianStandIn },
    timeoutMs: 60_000,
  })) as SheetReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  const { opened, held, pulledUp, refused, withField } = report.topShares;
  expect(opened).toBeCloseTo(0.5, 2);
  expect(held).toBeCloseTo(0.6, 2);
  expect(pulledUp).toBeLessThan(0.2);
  expect(withField).toBe(pulledUp);
  expect(refused).toBe(pulledUp);
  const closed = (...calls: string[]) => ({ calls, focusBack: true });
  expect(report.closes).toEqual({
    drag: closed("drag", "hidden"),
    escape: closed("escape", "hidden"),
    back: closed("back", "hidden"),
    sidebar: closed("sidebar", "hidden"),
    outside: closed("outside", "hidden"),
    hide: closed("hidden"),
  });
  expect(report.heldBackPresses).toBe(1);
  expect(report.scrolledByHandTo).toBe(0);
  expect(report.sidebarModals).toEqual({
    open: 1,
    hide: 0,
    back: 0,
    sidebar: 0,
  });
  expect(report.left).toEqual({ menus: 0, scopes: 0 });
}, 90_000);
