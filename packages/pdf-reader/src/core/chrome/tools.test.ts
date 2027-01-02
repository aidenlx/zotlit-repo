import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { ToolsReport } from "./__fixtures__/tools.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let run: Promise<ToolsReport> | null = null;

async function trial(): Promise<ToolsReport> {
  run ??= runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/tools.browser.ts"),
    name: "pdfReaderToolsTrial",
    marker: "PDF_READER_TOOLS_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 150_000,
  }) as Promise<ToolsReport>;
  const report = await run;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  return report;
}

it("takes a tool with one Tab stop and the arrow keys, says why a tool is blocked, leaves a press on the page to the tool that takes it, and slides the tool that is taken into the row of a phone", async () => {
  expect(await trial()).toMatchObject({
    keys: {
      reachedByArrowRight: [
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "tools-done",
      ],
      tabStops: 1,
      arrowsHeardOutside: [],
      held: ["one taken", "one put down", "two taken"],
      reasons: ["This library is read-only.", "This library is read-only."],
    },
    pressOnAnnotation: { cardWhenTaken: false, cardWhenLeft: true },
    focusAfterDone: "tools",
    row: {
      focusAfterTools: "one",
      lastToolWholeAtFirst: false,
      lastToolWholeWhenTaken: true,
      doneStays: true,
    },
    reports: 0,
  });
}, 180_000);

it("tells the name of a tool while a finger holds it, and leaves the tool in the hand", async () => {
  const { heldTool } = await trial();
  expect(heldTool).toEqual({
    whileHeld: { kind: "held-name", text: "four" },
    afterLift: { kind: "name", text: "four" },
    inHand: "one",
  });
}, 180_000);

it("keeps the name of a tool over the tool while its row opens and slides", async () => {
  const { nameIsOverTool } = (await trial()).row;
  expect(nameIsOverTool).toEqual({
    afterSlide: true,
    openedSlid: true,
    openedWhole: true,
  });
}, 180_000);

it("takes the focus on a press on Tools, and leaves the note around the reader at its place", async () => {
  expect((await trial()).pressInScrolledNote).toEqual({
    focusInReader: true,
    noteMovedPx: 0,
  });
}, 180_000);

const INSET_PX = 12;
const RAIL_INSET_PX = 16;

it("draws the bar at the place that an arrow key on its grip, the menu of the grip or a drop gives it", async () => {
  const { byArrow, byMenu, byDrop } = (await trial()).placed;
  expect(byArrow.stored).toEqual({ edge: "left", fractionAlongEdge: 0.5 });
  expect(byArrow.insetPx.left).toBeCloseTo(INSET_PX);
  expect(byArrow.insetPx.top).toBeCloseTo(byArrow.insetPx.bottom);
  expect(byMenu.stored).toEqual({ edge: "top", fractionAlongEdge: 0.5 });
  expect(byMenu.insetPx.top).toBeCloseTo(INSET_PX);
  expect(byMenu.insetPx.left).toBeCloseTo(
    byMenu.insetPx.right - (RAIL_INSET_PX - INSET_PX),
  );
  expect(byDrop.stored).toEqual({ edge: "left", fractionAlongEdge: 1 });
  expect(byDrop.insetPx.left).toBeCloseTo(INSET_PX);
  expect(byDrop.insetPx.bottom).toBeCloseTo(INSET_PX);
}, 180_000);

it("keeps the passage line above a bar at the lower edge, and at the lower edge when the bar is elsewhere", async () => {
  const { overBarPx, overLowerEdgePx } = (await trial()).passageLine;
  expect(overBarPx).toBeGreaterThanOrEqual(0);
  expect(overLowerEdgePx.barAway).toBeCloseTo(INSET_PX);
  expect(overLowerEdgePx.barAtBottom).toBeGreaterThan(overLowerEdgePx.barAway);
}, 180_000);

it("opens the panel of a tool with a second press, keeps it while its color changes, and closes it for a press on the paper, for a tool with none and with Close", async () => {
  const { overBarPx, ...panel } = (await trial()).panel;
  expect(panel).toEqual({
    afterFirstPress: false,
    name: "pen",
    hasFocus: true,
    mounts: 1,
    mountsAfterNewColor: 1,
    afterPressOnPaper: { isOpen: false, inHand: "pen" },
    afterToolWithNoOptions: { isOpen: false, inHand: "plain" },
    afterClose: { isOpen: false, inHand: "pen" },
  });
  expect(overBarPx).toBeGreaterThanOrEqual(0);
}, 180_000);

it("grows the panel of a tool over the row of a phone, and gives the focus back to the tool, or to the paper that is pressed", async () => {
  const { overRowPx, ...panel } = (await trial()).panelInBar;
  expect(panel).toEqual({
    hasFocus: true,
    afterClose: { isOpen: false, inHand: "pen" },
    focusAfterClose: "pen",
    paperHasFocusAfterPressOnIt: true,
  });
  expect(overRowPx).toBeGreaterThanOrEqual(0);
}, 180_000);
