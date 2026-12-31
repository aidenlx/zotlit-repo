import { expect, it } from "vitest";

import { moved, reorderSteps } from "./reorder.tsx";

it("moves an entry one place up or down, and stops at both ends of the list", () => {
  const list = ["a", "b", "c"];
  const orders = list.map((_, index) => {
    const { up, down } = reorderSteps(index, list.length);
    return {
      up: up === null ? null : moved(list, index, up).join(""),
      down: down === null ? null : moved(list, index, down).join(""),
    };
  });
  expect(orders).toEqual([
    { up: null, down: "bac" },
    { up: "bac", down: "acb" },
    { up: "acb", down: null },
  ]);
});
