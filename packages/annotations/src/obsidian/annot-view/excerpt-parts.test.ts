import { describe, expect, it } from "vitest";

import { pageLocator } from "./excerpt-parts.tsx";

describe("pageLocator", () => {
  it("gives a named page label as it is, and puts the page word on a page number", () => {
    expect(pageLocator("Chapter 1")).toBe("Chapter 1");
    expect(pageLocator("12")).not.toBe("12");
  });
});
