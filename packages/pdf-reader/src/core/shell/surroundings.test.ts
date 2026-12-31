import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { SurroundingsReport } from "./surroundings.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "follows the size and the place of the pane, what covers its lower end, and the pointer in use",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "surroundings.browser-test.ts"),
      name: "pdfReaderSurroundingsTrial",
      marker: "PDF_READER_SURROUNDINGS_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
    })) as SurroundingsReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });
    expect(report).toEqual({
      wide: { form: "wide", room: 30 },
      narrow: { form: "narrow", room: 30 },
      inAnotherPlace: { form: "wide", room: 0 },
      phone: { form: "phone", room: 30 },
      onItsSide: { form: "side", room: 30 },
      embed: { form: "wide", room: 0 },
      input: { finger: "finger", mouseAtOnce: "finger" },
    });
  },
  60_000,
);
