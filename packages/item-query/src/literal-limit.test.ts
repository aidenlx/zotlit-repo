import { expect, it } from "vitest";

import { parseExpressionAst } from "@zotlit/filter-expression";

import { SCENARIO_QUERIES } from "./__fixtures__/scenario-queries.ts";
import { WORK_CASES } from "./__fixtures__/work-cases.ts";
import { literalProblem } from "./literal-limit.ts";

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
