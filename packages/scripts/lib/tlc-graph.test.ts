import { expect, it } from "vitest";

import { tlaValue } from "./tlc-graph.ts";

it("reads a TLA+ value as JSON", () => {
  expect(
    tlaValue(
      '<<[ open |-> {"a", "b"},\n  at |-> [n |-> -1, done |-> FALSE] ], TRUE, {}, "[x |-> TRUE]">>',
    ),
  ).toEqual([
    { open: ["a", "b"], at: { n: -1, done: false } },
    true,
    [],
    "[x |-> TRUE]",
  ]);
});
