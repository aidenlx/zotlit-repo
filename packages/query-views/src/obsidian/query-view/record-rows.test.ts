import { expect, it } from "vitest";

import { searchFinds, searchNeedle } from "./record-rows.tsx";

it("finds the rows with a cell that holds the search in another letter case and with no accents", () => {
  const needle = searchNeedle(" MULLER ");
  expect(searchFinds(["2024", "Müller"], needle)).toBe(true);
  expect(searchFinds(["2024", "Doe"], needle)).toBe(false);
});
