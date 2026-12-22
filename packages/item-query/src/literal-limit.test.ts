import { expect, it } from "vitest";

import { planFilter } from "./filter-plan.ts";
import { LITERAL_BYTES } from "./literal-limit.ts";

it.each([
  ["tags.contains", "value"],
  ["tags.containsAny", "values"],
  ["tags.containsAll", "values"],
  ["title.contains", "text"],
  ["title.containsAny", "texts"],
])(
  "names the parameter of %s for an oversized literal",
  (method, parameter) => {
    const result = planFilter(`${method}("${"a".repeat(LITERAL_BYTES + 1)}")`);
    expect(result).toMatchObject({
      code: "invalid-filter",
      reason: ["literal", `${parameter} of ${method.split(".")[1]}()`],
    });
  },
);

it("accepts exactly the UTF-8 byte limit and rejects one more byte", () => {
  const text = "é".repeat(LITERAL_BYTES / 2);
  expect(planFilter(`title == "${text}"`)).toHaveProperty("root");
  expect(planFilter(`title == "${text}a"`)).toMatchObject({
    code: "invalid-filter",
  });
});
