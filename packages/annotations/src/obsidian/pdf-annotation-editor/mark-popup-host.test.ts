import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";
import {
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "@zotlit/pdf-reader/test/vite";

import type { MarkPopupHostReport } from "./__fixtures__/mark-popup-host.browser.ts";

it("keeps one popup at the mark through a covered tab, a mark that leaves the view, the next highlight and the keyboard of a phone", async () => {
  const entry = resolve(
    import.meta.dirname,
    "__fixtures__/mark-popup-host.browser.ts",
  );
  const report = await runInElectron({
    entry,
    name: "markPopupHostTrial",
    marker: "MARK_POPUP_HOST_RESULT",
    plugins: [
      obsidianSetup(entry),
      {
        name: "codemirror-of-obsidian",
        config: () => ({
          build: { rolldownOptions: { shimMissingExports: true } },
        }),
      },
    ],
    alias: {
      ...obsidianStandIn,
      "react-dom/client": "preact/compat/client",
      "react-dom": "preact/compat",
      ...readerAlias,
    },
  });

  expect(report).toEqual({
    looksAtIdleScroll: 0,
    drawnForTheOtherTab: { covered: 0, back: 1, movedBy: 90 },
    opensOverTheOtherTab: false,
    leftTheView: {
      told: [{ wasOpen: true }, { wasOpen: false }],
      open: false,
    },
    nextHighlight: { typed: "about the first", next: "" },
    keyboard: {
      barAloneCoversMarkBefore: true,
      markIsAboveBarAfter: true,
      scrollOfTheUserStays: true,
      keepsTheOpenField: true,
      drawsAChangeAtTheLowerEdge: true,
      openAfterItCloses: false,
    },
  } satisfies MarkPopupHostReport);
}, 60_000);
