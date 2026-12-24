// @vitest-environment happy-dom
import { expect, it } from "vitest";

import { appendExcerptText } from "./excerpt-parts.tsx";

it("makes elements of the four formats and of nothing else", () => {
  const text = "<i>a<sub>1</sub></i> p < 0.05, x<y; List<String> $5 and $6";
  const el = appendExcerptText(document.body, text);
  expect(Array.from(el.childNodes, (node) => node.nodeName)).toEqual([
    "I",
    "#text",
  ]);
  expect(el.querySelectorAll("i > sub")).toHaveLength(1);
  expect(el.textContent).toBe("a1 p < 0.05, x<y; List<String> $5 and $6");
});
