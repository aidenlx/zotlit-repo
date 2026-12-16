import { expect, it } from "vitest";

import { chipValues } from "./match.chips.tsx";

it("keeps the value of a choice that a person types or picks by its name, in any letter case", () => {
  const colors = [
    ["red", "红色"],
    ["yellow", "Yellow"],
  ] as const;
  expect(chipValues(["红色", "YELLOW", "red", "#ff6666"], colors)).toEqual([
    "red",
    "yellow",
    "#ff6666",
  ]);
});
