import { expect, it } from "vitest";

import { typedSize } from "./sizes.ts";

it("takes a typed size with a point or a comma, at the nearest step and the nearest end", () => {
  const typed = ["6.5", "6,5", " 3.3 pt", "99", "0", "-2"];
  expect(typed.map((text) => typedSize("ink", text))).toEqual([
    6.5, 6.5, 3.5, 12, 0.5, 0.5,
  ]);
});

it.each(["", "thick"])("takes no size from %j", (text) => {
  expect(typedSize("text", text)).toBeNull();
});
