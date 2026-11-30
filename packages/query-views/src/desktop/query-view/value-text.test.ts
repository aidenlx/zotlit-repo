import type { QueryViewValue } from "#worker/item-query/query-view.ts";
import { expect, it } from "vitest";

import { cellContentModel } from "./value-text.ts";

it("presents each Error Value in a list with its warning code and message", () => {
  const error = (text: string): QueryViewValue => ({
    kind: "error",
    code: "unparseable-text",
    message: `number() cannot read "${text}" as a number.`,
  });

  expect(
    cellContentModel(
      [1, error("a"), null, error("b")],
      '1, Error: number() cannot read "a" as a number., Error: number() cannot read "b" as a number.',
    ),
  ).toEqual({
    kind: "list",
    entries: [
      { kind: "text", text: "1" },
      {
        kind: "error",
        code: "unparseable-text",
        message: 'number() cannot read "a" as a number.',
      },
      {
        kind: "error",
        code: "unparseable-text",
        message: 'number() cannot read "b" as a number.',
      },
    ],
  });
});
