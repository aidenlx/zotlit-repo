import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { SpacesAtEdge } from "./__fixtures__/covered-bottom.browser.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

it(
  "keeps the Close of the passage line and page number and the Done of the tools clear of the round button that an iPhone draws while its keyboard is open",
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
    })) as SpacesAtEdge;
    const buttonPx = 52;
    for (const { noKeyboard, ...typing } of [
      spaces.pageRow,
      spaces.underPassageClose,
      spaces.underToolsDone,
    ])
      expect(typing).toEqual({
        iphoneKeyboard: noKeyboard + buttonPx,
        androidKeyboard: noKeyboard,
      });
    const { noKeyboard, ...typing } = spaces.besideToolsDoneOnSide;
    expect(typing).toEqual({
      iphoneKeyboard: buttonPx,
      androidKeyboard: noKeyboard,
    });
}, 60_000);
