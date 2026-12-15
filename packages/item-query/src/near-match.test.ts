import { expect, it } from "vitest";

import { nearCollectionMatches } from "./near-match.ts";

it("suggests first the Collection whose name differs from the typed one only in letter case and accents", () => {
  expect(
    nearCollectionMatches("Thesis/Etudes", [
      "Thesis/Etude",
      "Thesis/Études",
    ])[0],
  ).toBe("Thesis/Études");
});
