import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { SpaceAroundBar } from "./covered-bottom.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "puts the passage bar at the end of its pane, beside the round button of an iPhone, while the keyboard of a phone is open",
  async () => {
    const spaces = (await runInElectron({
      entry: resolve(import.meta.dirname, "covered-bottom.browser-test.ts"),
      name: "pdfReaderCoveredBottomTrial",
      marker: "PDF_READER_COVERED_BOTTOM_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
    })) as SpaceAroundBar;
    expect(spaces).toEqual({
      desktop: spaces.desktop,
      iphoneKeyboard: {
        under: spaces.desktop.under,
        right: spaces.desktop.right + 52,
      },
      androidKeyboard: spaces.desktop,
    });
  },
  60_000,
);
