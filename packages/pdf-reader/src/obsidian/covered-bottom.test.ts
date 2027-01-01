import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { SpacesUnderClose } from "./__fixtures__/covered-bottom.browser.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

it("keeps the Close of the passage line and of the page number above the round button that an iPhone draws while its keyboard is open", async () => {
  const entry = resolve(
    import.meta.dirname,
    "__fixtures__/covered-bottom.browser.ts",
  );
  const { passage, pageRow } = (await runInElectron({
    entry,
    name: "pdfReaderCoveredBottomTrial",
    marker: "PDF_READER_COVERED_BOTTOM_RESULT",
    plugins: [binaryAssets, obsidianSetup(entry)],
    alias: { ...readerAlias, ...obsidianStandIn },
  })) as SpacesUnderClose;
  for (const { noKeyboard, ...typing } of [passage, pageRow])
    expect(typing).toEqual({
      iphoneKeyboard: noKeyboard + 52,
      androidKeyboard: noKeyboard,
    });
}, 60_000);
