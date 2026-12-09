import { describe, expect, it } from "vitest";

import type { Loc, LocFacts } from "./locator.ts";
import { WalkError, locate } from "./locator.ts";

const SHOW_STEPS: Loc = { role: "button", name: "Show steps" };
const BUTTON = '<button role="button" name="Show steps">';

const attempt = (loc: Loc, facts: LocFacts) => {
  try {
    return locate(loc, facts);
  } catch (error) {
    if (error instanceof WalkError)
      return { kind: error.kind, message: error.message };
    throw error;
  }
};

describe("the walk locator", () => {
  it("aims at the centre of a visible match that takes the click", () => {
    expect(
      attempt(SHOW_STEPS, {
        matched: 1,
        visible: 1,
        target: { element: BUTTON, x: 60, y: 20, covering: null },
      }),
    ).toEqual({ x: 60, y: 20 });
  });

  it("reports Missing when no element matches", () => {
    expect(attempt(SHOW_STEPS, { matched: 0, visible: 0 })).toEqual({
      kind: "missing",
      message:
        'Missing: {"role":"button","name":"Show steps"} (no element matches)',
    });
  });

  it("reports Not visible with the reason when the only match is hidden", () => {
    expect(
      attempt(SHOW_STEPS, {
        matched: 1,
        visible: 0,
        hidden: { element: BUTTON, reason: "display: none" },
      }),
    ).toEqual({
      kind: "hidden",
      message: `Not visible: {"role":"button","name":"Show steps"} (${BUTTON}: display: none)`,
    });
  });

  it("reports Covered with the element on top when another element takes the click", () => {
    expect(
      attempt(SHOW_STEPS, {
        matched: 1,
        visible: 1,
        target: {
          element: BUTTON,
          x: 60,
          y: 20,
          covering: '<div class="modal-bg">',
        },
      }),
    ).toEqual({
      kind: "covered",
      message: `Covered: {"role":"button","name":"Show steps"} (${BUTTON} is under <div class="modal-bg">)`,
    });
  });

  it("names the element whose name differs only in spaces", () => {
    expect(
      attempt(
        { role: "option", name: "Titletitle" },
        { matched: 0, visible: 0, near: "Title title" },
      ),
    ).toEqual({
      kind: "missing",
      message:
        'Missing: {"role":"option","name":"Titletitle"} (no element matches; one is named "Title title": an accessible name has a space between the texts of its child elements)',
    });
  });
});
