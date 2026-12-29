import { expect, it } from "vitest";

import { annotationTarget } from "./annotation-target.ts";

it("is the annotation that the user right-clicks on the page", () => {
  expect(annotationTarget({ ids: ["PUPR5FG5"] })).toBe("PUPR5FG5");
});

it("is no annotation for a selection of several on the page", () => {
  expect(annotationTarget({ ids: ["PUPR5FG5", "Q8ZR4TDH"] })).toBeUndefined();
});

it("is the right-clicked annotation of a selection in the sidebar", () => {
  expect(
    annotationTarget({
      ids: ["PUPR5FG5", "Q8ZR4TDH"],
      currentID: "Q8ZR4TDH",
    }),
  ).toBe("Q8ZR4TDH");
});
