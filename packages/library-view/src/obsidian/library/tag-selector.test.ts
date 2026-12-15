import { expect, it } from "vitest";

import { shownTags } from "./tag-selector.tsx";

it("shows the Tags whose name holds the filter, ignoring letter case and accents", () => {
  const names = ["Müller", "Łódź", "Straße", "Muller", "methods"];
  expect(shownTags(names, [], "muller")).toEqual(["Müller", "Muller"]);
  expect(shownTags(names, [], "Müller")).toEqual(["Müller", "Muller"]);
  expect(shownTags(names, [], "lodz")).toEqual(["Łódź"]);
  expect(shownTags(names, [], "strasse")).toEqual(["Straße"]);
});
