import { expect, it } from "vitest";

import type { ExpressionOption } from "./expression-options.ts";
import { rankedOptions } from "./expression-options.ts";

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
