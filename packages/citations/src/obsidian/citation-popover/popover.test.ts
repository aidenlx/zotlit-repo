import { describe, expect, it } from "vitest";

import {
  CITATION_POPOVER_WAIT_TIME,
  citationPopoverPlacement,
} from "./popover.ts";

describe("Citation Hover Popover presentation", () => {
  it("uses Obsidian's hover delay", () => {
    expect(CITATION_POPOVER_WAIT_TIME).toBe(300);
  });

  it.each([
    [{ top: "40px", bottom: "" }, "below"],
    [{ top: "", bottom: "40px" }, "above"],
    [{ top: "", bottom: "" }, undefined],
  ] as const)("maps the positioned edges %o to %s", (style, placement) => {
    expect(citationPopoverPlacement(style)).toBe(placement);
  });
});
