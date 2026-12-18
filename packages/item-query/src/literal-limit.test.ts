import { expect, it } from "vitest";

import { parseExpressionAst } from "@zotlit/filter-expression";

import { SCENARIO_QUERIES } from "./__fixtures__/scenario-queries.ts";
import { WORK_CASES } from "./__fixtures__/work-cases.ts";
import { planFilter } from "./filter-plan.ts";
import { literalProblem, LITERAL_BYTES } from "./literal-limit.ts";

it("accepts the literal arguments in every scenario and work fixture", () => {
  const expressions = new Set([
    ...SCENARIO_QUERIES.flatMap(({ request }) => [
      request.filter,
      ...Object.values(request.formulas ?? {}),
    ]),
    ...WORK_CASES.map(({ filter }) => filter),
  ]);
  const rejected = [...expressions].filter((text) => {
    if (!text) return false;
    const { ast } = parseExpressionAst(text);
    return ast === null || literalProblem(ast) !== undefined;
  });
  expect(rejected).toEqual([]);
});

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
      message: `The literal for ${parameter} of ${method.split(".")[1]}() exceeds the limit of ${LITERAL_BYTES} UTF-8 bytes.`,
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
