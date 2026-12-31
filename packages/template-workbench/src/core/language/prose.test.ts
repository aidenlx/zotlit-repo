import { expect, it } from "vitest";

import { proseParts } from "./prose.ts";

it("reads a text in backticks as code", () => {
  expect(proseParts("`any` names every type; `all` too.")).toEqual([
    { text: "any", code: true },
    { text: " names every type; ", code: false },
    { text: "all", code: true },
    { text: " too.", code: false },
  ]);
});
