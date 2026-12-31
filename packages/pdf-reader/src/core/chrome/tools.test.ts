import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { ToolsReport } from "./tools.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let run: Promise<ToolsReport> | null = null;

async function trial(): Promise<ToolsReport> {
  run ??= runInElectron({
    entry: resolve(import.meta.dirname, "tools.browser-test.ts"),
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

it.skipIf(!testElectron)(
  "takes a tool with one Tab stop and the arrow keys, says why a tool is blocked, leaves a press on the page to the tool that takes it, and slides the tool that is taken into the row of a phone",
  async () => {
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
  },
  180_000,
);

it.skipIf(!testElectron)(
  "tells the name of a tool while a finger holds it, and leaves the tool in the hand",
  async () => {
    const { heldTool } = await trial();
    expect(heldTool).toEqual({
      whileHeld: { kind: "held-name", text: "four" },
      afterLift: { kind: "name", text: "four" },
      inHand: "one",
    });
  },
  180_000,
);

it.skipIf(!testElectron)(
  "keeps the name of a tool over the tool while its row opens and slides",
  async () => {
    const { nameIsOverTool } = (await trial()).row;
    expect(nameIsOverTool).toEqual({
      afterSlide: true,
      openedSlid: true,
      openedWhole: true,
    });
  },
  180_000,
);

it.skipIf(!testElectron)(
  "takes the focus on a press on Tools, and leaves the note around the reader at its place",
  async () => {
    expect((await trial()).pressInScrolledNote).toEqual({
      focusInReader: true,
      noteMovedPx: 0,
    });
  },
  180_000,
);

const INSET_PX = 12;

it.skipIf(!testElectron)(
  "draws the bar at the place that an arrow key on its grip, the menu of the grip or a drop gives it",
  async () => {
    const { byArrow, byMenu, byDrop } = (await trial()).placed;
    expect(byArrow.stored).toEqual({ edge: "left", fractionAlongEdge: 0.5 });
    expect(byArrow.awayPx.left).toBeCloseTo(INSET_PX);
    expect(byArrow.awayPx.top).toBeCloseTo(byArrow.awayPx.bottom);
    expect(byMenu.stored).toEqual({ edge: "top", fractionAlongEdge: 0.5 });
    expect(byMenu.awayPx.top).toBeCloseTo(INSET_PX);
    // The bar ends at the rail, which stands 4 px farther from its edge.
    expect(byMenu.awayPx.left).toBeCloseTo(byMenu.awayPx.right - 4);
    expect(byDrop.stored).toEqual({ edge: "left", fractionAlongEdge: 1 });
    expect(byDrop.awayPx.left).toBeCloseTo(INSET_PX);
    expect(byDrop.awayPx.bottom).toBeCloseTo(INSET_PX);
  },
  180_000,
);

it.skipIf(!testElectron)(
  "keeps the passage line above a bar at the lower edge, and at the lower edge when the bar is elsewhere",
  async () => {
    const { overBarPx, overLowerEdgePx } = (await trial()).passageLine;
    expect(overBarPx).toBeGreaterThanOrEqual(0);
    expect(overLowerEdgePx.barAway).toBeCloseTo(INSET_PX);
    expect(overLowerEdgePx.barAtBottom).toBeGreaterThan(
      overLowerEdgePx.barAway,
    );
  },
  180_000,
);
