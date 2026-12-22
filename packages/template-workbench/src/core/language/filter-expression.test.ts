import { describe, expect, it } from "vitest";

import {
  filterExpressionLanguage,
  highlightFilterExpression,
} from "./filter-expression.ts";

function hooks(source: string): [string, string][] {
  const tokens: [string, string][] = [];
  highlightFilterExpression(
    filterExpressionLanguage.parser.parse(source),
    (from, to, classes) => tokens.push([source.slice(from, to), classes]),
  );
  return tokens;
}

describe("filter expression highlighting", () => {
  it("colors a method after `.` as a function, and a property path as properties", () => {
    expect(hooks("title.lower()")).toEqual([
      ["title", "zt-template-property"],
      [".", "zt-template-punctuation"],
      ["lower", "zt-template-filter"],
      ["(", "zt-template-punctuation"],
      [")", "zt-template-punctuation"],
    ]);
    expect(hooks("f(a.b)[0]")).toEqual([
      ["f", "zt-template-filter"],
      ["(", "zt-template-punctuation"],
      ["a", "zt-template-property"],
      [".", "zt-template-punctuation"],
      ["b", "zt-template-property"],
      [")", "zt-template-punctuation"],
      ["[", "zt-template-punctuation"],
      ["0", "zt-template-value"],
      ["]", "zt-template-punctuation"],
    ]);
  });

  it("keeps an escape inside a string in the string color", () => {
    expect(hooks(String.raw`"a\nb"`)).toEqual([
      [String.raw`"a\nb"`, "zt-template-string"],
    ]);
  });

  it("colors a regular expression with the regexp hook", () => {
    expect(hooks("/ab+c/i.matches(title)")).toEqual([
      ["/ab+c/i", "zt-template-value zt-template-regexp"],
      [".", "zt-template-punctuation"],
      ["matches", "zt-template-filter"],
      ["(", "zt-template-punctuation"],
      ["title", "zt-template-property"],
      [")", "zt-template-punctuation"],
    ]);
  });
});
