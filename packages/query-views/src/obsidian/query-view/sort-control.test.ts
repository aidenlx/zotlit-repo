import { expect, it } from "vitest";

import { sortOf } from "./sort-control.tsx";

it.each([
  { property: "citingPaperCount", chosen: null, direction: "DESC" },
  { property: "citingPaperCount", chosen: "ASC", direction: "ASC" },
  { property: "title", chosen: null, direction: "ASC" },
] as const)(
  "starts a sort by $property with $direction when a person chose $chosen",
  ({ property, chosen, direction }) => {
    expect(sortOf(property, chosen)).toEqual({ property, direction });
  },
);
