import { expect, it } from "vitest";

import type { ExpressionOption } from "./expression-options.ts";
import { ranked, rankedOptions } from "./expression-options.ts";

it("finds a value with accents by its plain letters", () => {
  expect(ranked(["Doe", "Müller"], "muller", (value) => [value])).toEqual([
    "Müller",
  ]);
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
