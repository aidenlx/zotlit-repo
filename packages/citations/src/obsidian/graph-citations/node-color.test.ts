import { afterEach, describe, expect, it, vi } from "vitest";

import { parseGraphColor } from "./node-color.ts";

// @vitest-environment happy-dom
import { themeStatesNothing } from "#__fixtures__/graph-citations/test-stub.ts";

afterEach(() => {
  themeStatesNothing();
  document.body.classList.remove("theme-dark");
  vi.unstubAllGlobals();
});

describe("parseGraphColor", () => {
  it.each([
    ["rgb(1, 2, 3)", "1", { a: 1, rgb: 0x010203 }],
    ["rgba(0, 0, 255, 0.4)", "0.5", { a: 0.2, rgb: 0x0000ff }],
    ["rgb(120, 82, 238)", "", { a: 1, rgb: 0x7852ee }],
  ])("reads %s at opacity %s", (color, opacity, expected) => {
    expect(parseGraphColor(color, opacity)).toEqual(expected);
  });

  it("states no colour for a value with no channels to read", () => {
    expect(parseGraphColor("", "1")).toBeNull();
  });
});
