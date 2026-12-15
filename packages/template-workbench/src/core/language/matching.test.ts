import { expect, it } from "vitest";

import type { ExpressionOption } from "./expression-options.ts";
import { ranked, rankedOptions } from "./expression-options.ts";

it("ranks the values that hold the typed letters, ignoring accents in either direction", () => {
  const values = ["Doe", "Müller", "Łódź", "Muller"];
  const self = (value: string) => [value];
  expect(ranked(values, "muller", self)).toEqual(["Müller", "Muller"]);
  expect(ranked(values, "Müller", self)).toEqual(["Müller", "Muller"]);
  expect(ranked(values, "lodz", self)).toEqual(["Łódź"]);
});

it("ranks first the option whose Search Term is the typed word, ignoring accents", () => {
  const options: ExpressionOption[] = [
    { label: "editeurs", insert: "editeurs", kind: "field" },
    {
      label: "publisher",
      insert: "publisher",
      kind: "field",
      searchTerms: ["éditeur"],
    },
  ];
  expect(rankedOptions(options, "editeur").map(({ label }) => label)).toEqual([
    "publisher",
    "editeurs",
  ]);
});
