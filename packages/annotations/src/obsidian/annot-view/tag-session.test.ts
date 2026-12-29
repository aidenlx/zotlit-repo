import { expect, it } from "vitest";

import { tagEscapeAction, tagLeaveAction } from "./tag-session.ts";

it.each([
  {
    options: { movedWithin: true, savesOnLeave: true },
    action: "stay",
  },
  {
    options: { movedWithin: false, savesOnLeave: true },
    action: "leave",
  },
  {
    options: { movedWithin: false, savesOnLeave: false },
    action: "close",
  },
] as const)(
  "chooses $action for tag leave options $options",
  ({ options, action }) => {
    expect(tagLeaveAction(options)).toBe(action);
  },
);

it("leaves a composing Escape to the input method and closes for a plain Escape", () => {
  expect(tagEscapeAction(true)).toBe("stay");
  expect(tagEscapeAction(false)).toBe("close");
});
