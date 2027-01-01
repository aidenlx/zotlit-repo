import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";
import { obsidianSetup, obsidianStandIn } from "@zotlit/pdf-reader/test/vite";

import type { HistoryKeysReport } from "./__fixtures__/history-keys.browser.ts";
import { historyStepOf } from "./reader-keymap.ts";

const UNDO = {
  altKey: false,
  ctrlKey: true,
  key: "z",
  metaKey: false,
  repeat: false,
  shiftKey: false,
};
const REDO = { ...UNDO, key: "y" };
const ON_PAGES = { inText: false, isMacOS: false };

it("holds each repeat of the undo key of macOS", () => {
  const repeated = { ...UNDO, ctrlKey: false, metaKey: true, repeat: true };
  expect(historyStepOf(repeated, { inText: false, isMacOS: true })).toBe(
    "held",
  );
});

it("leaves the history keys to the text that holds the focus", () => {
  const inText = { ...ON_PAGES, inText: true };
  expect(historyStepOf(UNDO, inText)).toBeNull();
  expect(historyStepOf(REDO, inText)).toBeNull();
  expect(historyStepOf(REDO, ON_PAGES)).toBe("redo");
});

it("leaves a key that is no history key", () => {
  expect(historyStepOf({ ...UNDO, ctrlKey: false }, ON_PAGES)).toBeNull();
});

it("steps from the pages and the cards, and leaves the key to text that is written in them", async () => {
  const entry = resolve(
    import.meta.dirname,
    "__fixtures__/history-keys.browser.ts",
  );
  const report = await runInElectron({
    entry,
    name: "historyKeysTrial",
    marker: "HISTORY_KEYS_RESULT",
    plugins: [obsidianSetup(entry)],
    alias: obsidianStandIn,
  });

  const stepped = { steps: 1, taken: true };
  const held = { steps: 0, taken: true };
  const left = { steps: 0, taken: false };
  expect(report).toEqual({
    reader: {
      surface: stepped,
      held,
      textarea: left,
      editor: left,
      body: stepped,
      outside: stepped,
    },
    cards: {
      surface: stepped,
      held,
      textarea: left,
      editor: left,
      body: stepped,
      outside: left,
    },
  } satisfies HistoryKeysReport);
}, 60_000);
