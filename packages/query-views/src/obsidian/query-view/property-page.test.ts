import { describe, expect, it } from "vitest";

import { parseExpression } from "@zotlit/filter-expression";

import { formulaCheck, SYNTAX_WORDS } from "./property-page.tsx";

describe("what the formula page reports", () => {
  it("reports an engine Fault without a span and gives the field no place", () => {
    const text = "formula.gone";
    const check = formulaCheck(text, {
      saved: text,
      message: "The formula gone has no definition.",
    });
    expect(check).toEqual({
      issue: "The formula gone has no definition.",
      syntax: "valid",
    });
  });

  it("has its own words for what the parser expects in place of a sign", () => {
    const words = ["year +", "[1", "1 1", "a."].flatMap(
      (text) =>
        parseExpression(text).error?.expected.filter((word) =>
          /^(?:an? |end )/u.test(word),
        ) ?? [],
    );
    expect(new Set(words)).toEqual(new Set(SYNTAX_WORDS.keys()));
  });
});
