import { expect, it } from "vitest";

import { searchFinds, searchNeedle } from "./record-rows.tsx";

it("finds a row whose cell holds the search, ignoring letter case and accents in either direction", () => {
  const finds = (cells: string[], query: string) =>
    searchFinds(cells, searchNeedle(query));
  expect(finds(["Müller", "2024"], "muller")).toBe(true);
  expect(finds(["Łódź"], "LODZ")).toBe(true);
  expect(finds(["Straße"], "strasse")).toBe(true);
  expect(finds(["Muller"], "Müller")).toBe(true);
  expect(finds(["Doe"], "muller")).toBe(false);
  expect(finds(["Doe"], "  ")).toBe(true);
});
