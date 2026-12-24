// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { appendExcerptText, pageLocator } from "./excerpt-parts.tsx";

describe("appendExcerptText", () => {
  it("makes elements of the four formats and of nothing else", () => {
    const text = "<i>a<sub>1</sub></i> x<y; List<String>";
    const el = appendExcerptText(document.body, text);
    expect(Array.from(el.childNodes, (node) => node.nodeName)).toEqual([
      "I",
      "#text",
    ]);
    expect(el.querySelectorAll("i > sub")).toHaveLength(1);
  });
});

describe("pageLocator", () => {
  it("gives a named page label as it is, and puts the page word on a page number", () => {
    expect(pageLocator("Chapter 1")).toBe("Chapter 1");
    expect(pageLocator("12")).not.toBe("12");
  });
});
