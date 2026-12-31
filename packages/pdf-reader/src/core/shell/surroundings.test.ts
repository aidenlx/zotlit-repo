import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { SurroundingsReport } from "./__fixtures__/surroundings.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "follows the size and the place of the pane, what covers its lower end, the pointer in use, and the way behind another tab and back",
  async () => {
    const report = (await runInElectron({
      entry: resolve(
        import.meta.dirname,
        "__fixtures__/surroundings.browser.ts",
      ),
      name: "pdfReaderSurroundingsTrial",
      marker: "PDF_READER_SURROUNDINGS_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
    })) as SurroundingsReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });
    expect(report).toEqual({
      wide: { form: "wide", lowerRoomPx: 30 },
      narrow: { form: "narrow", lowerRoomPx: 30 },
      inAnotherPlace: { form: "wide", lowerRoomPx: 0 },
      phone: { form: "phone", lowerRoomPx: 30 },
      onItsSide: { form: "side", lowerRoomPx: 30 },
      embed: { form: "wide", lowerRoomPx: 0 },
      input: { finger: "finger", mouseAtOnce: "finger", mouseLater: "mouse" },
      rootSaysTouch: { desktop: false, phone: true },
      link: {
        behindAnotherTab: { marked: false, said: false },
        inFront: { marked: true, said: true },
      },
    });
  },
  60_000,
);
