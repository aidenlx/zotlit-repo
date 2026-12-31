import { expect, it } from "vitest";

import { isEditKey } from "./edit-gesture.ts";

const press = (key: string, modifier: object = {}) =>
  isEditKey({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...modifier,
  });

it.each([
  ["h", true],
  ["u", true],
  ["c", true],
  ["1", true],
  ["8", true],
  ["H", true],
  ["9", false],
  ["0", false],
])("reads %s as an edit key: %s", (key, edits) => {
  expect(press(key)).toBe(edits);
});

it.each(["ctrlKey", "metaKey", "altKey"])(
  "leaves h with %s to its command",
  (modifier) => {
    expect(press("h", { [modifier]: true })).toBe(false);
  },
);
