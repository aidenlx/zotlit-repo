import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { SpaceUnderClose } from "./__fixtures__/covered-bottom.browser.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

it.skipIf(!testElectron)(
  "keeps the Close of the passage line above the round button that an iPhone draws while its keyboard is open",
  async () => {
    const entry = resolve(
      import.meta.dirname,
      "__fixtures__/covered-bottom.browser.ts",
    );
    const spaces = (await runInElectron({
      entry,
      name: "pdfReaderCoveredBottomTrial",
      marker: "PDF_READER_COVERED_BOTTOM_RESULT",
      plugins: [binaryAssets, obsidianSetup(entry)],
      alias: { ...readerAlias, ...obsidianStandIn },
    })) as SpaceUnderClose;
    expect(spaces).toEqual({
      noKeyboard: spaces.noKeyboard,
      iphoneKeyboard: spaces.noKeyboard + 52,
      androidKeyboard: spaces.noKeyboard,
    });
  },
  60_000,
);
