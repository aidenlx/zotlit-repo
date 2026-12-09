// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Loc, Locator } from "./locator.ts";
import { WalkError, installLocator, locate } from "./locator.ts";

const box = {
  left: 10,
  top: 10,
  width: 100,
  height: 20,
  right: 110,
  bottom: 30,
  x: 10,
  y: 10,
};

let locator: Locator;

beforeEach(() => {
  document.body.innerHTML = [
    '<div data-type="zotlit-library">',
    '  <button id="show">Show steps</button>',
    '  <button id="folded" style="display: none">Hide steps</button>',
    '  <input id="search" placeholder="Search">',
    "</div>",
    '<div id="overlay" class="modal-bg"></div>',
  ].join("");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    ...box,
    toJSON: () => box,
  });
  HTMLElement.prototype.scrollIntoView = () => undefined;
  document.elementFromPoint = () => document.getElementById("show");
  locator = installLocator();
});

const attempt = (loc: Loc) => {
  try {
    return locate(loc, locator.probe(loc));
  } catch (error) {
    if (error instanceof WalkError)
      return { kind: error.kind, message: error.message };
    throw error;
  }
};

describe("the walk locator", () => {
  it("finds a native button by its role and accessible name and aims at its centre", () => {
    expect(attempt({ role: "button", name: "Show steps" })).toEqual({
      x: 60,
      y: 20,
    });
    document.elementFromPoint = () => document.getElementById("search");
    expect(attempt({ role: "textbox", name: "Search" })).toEqual({
      x: 60,
      y: 20,
    });
  });

  it("reports Missing when no element matches", () => {
    expect(attempt({ role: "button", name: "Dismiss" })).toEqual({
      kind: "missing",
      message:
        'Missing: {"role":"button","name":"Dismiss"} (no element matches)',
    });
  });

  it("reports Not visible with the reason when the only match is hidden", () => {
    expect(attempt({ role: "button", name: "Hide steps" })).toEqual({
      kind: "hidden",
      message:
        'Not visible: {"role":"button","name":"Hide steps"} (<button role="button" name="Hide steps">: display: none)',
    });
  });

  it("reports Covered with the element on top when another element takes the click", () => {
    document.elementFromPoint = () => document.getElementById("overlay");
    expect(attempt({ role: "button", name: "Show steps" })).toEqual({
      kind: "covered",
      message:
        'Covered: {"role":"button","name":"Show steps"} (<button role="button" name="Show steps"> is under <div>)',
    });
  });
});
