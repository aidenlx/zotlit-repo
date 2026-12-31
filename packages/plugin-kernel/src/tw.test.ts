import { describe, expect, it, vi } from "vitest";

import { cn, lazyClasses } from "./tw.ts";

describe("cn", () => {
  it.each([
    "zt:decoration-(--text-error) zt:decoration-1",
    "zt:decoration-1 zt:decoration-(--text-error)",
    "zt:decoration-(color:--text-error) zt:decoration-1",
    "zt:decoration-(--text-error) zt:decoration-(length:--border-width)",
  ])("keeps the colour and the thickness of a line in %s", (classes) => {
    expect(cn(classes)).toBe(classes);
  });

  it.each([
    ["zt:decoration-(--text-error)", "zt:decoration-current"],
    ["zt:decoration-(length:--border-width)", "zt:decoration-1"],
  ])("replaces %s with a later %s", (earlier, later) => {
    expect(cn(earlier, later)).toBe(later);
  });
});

describe("lazyClasses", () => {
  it("computes the value at its first read, and only once", () => {
    const make = vi.fn(() => ({ classes: "a" }));
    const classes = lazyClasses(make);
    expect(make).not.toHaveBeenCalled();
    expect(classes()).toBe(classes());
    expect(make).toHaveBeenCalledOnce();
  });
});
