import { expect, it } from "vitest";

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

it("steps once for a held key, and keeps each repeat from what is behind it", () => {
  expect(historyStepOf(UNDO, ON_PAGES)).toBe("undo");
  expect(historyStepOf({ ...UNDO, repeat: true }, ON_PAGES)).toBe("held");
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
