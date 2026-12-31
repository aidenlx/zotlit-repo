import { describe, expect, it } from "vitest";

import { formulaCheck } from "./property-page.tsx";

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
});
