import { expect, it } from "vitest";

import { commentCaretPoint, commentClickEdits } from "./comment-entry.ts";

it("places a pointer-opened comment editor at the press, and a keyboard-opened editor at the end", () => {
  expect(commentCaretPoint({ detail: 1, clientX: 12, clientY: 34 })).toEqual({
    x: 12,
    y: 34,
  });
  expect(
    commentCaretPoint({ detail: 0, clientX: 12, clientY: 34 }),
  ).toBeUndefined();
});

it("keeps a comment read while its text is selected or its link is pressed", () => {
  expect(commentClickEdits({ onLink: false, selectionWithin: true })).toBe(
    false,
  );
  expect(commentClickEdits({ onLink: true, selectionWithin: false })).toBe(
    false,
  );
  expect(commentClickEdits({ onLink: false, selectionWithin: false })).toBe(
    true,
  );
});
