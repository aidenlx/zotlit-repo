import { describe, expect, it, vi } from "vitest";

import { lazyClasses } from "./tw.ts";

describe("lazyClasses", () => {
  it("computes the value at its first read, and only once", () => {
    const make = vi.fn(() => ({ classes: "a" }));
    const classes = lazyClasses(make);
    expect(make).not.toHaveBeenCalled();
    expect(classes()).toBe(classes());
    expect(make).toHaveBeenCalledOnce();
  });
});
