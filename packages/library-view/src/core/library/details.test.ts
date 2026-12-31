import { expect, it } from "vitest";

import { detailsChange } from "./details.ts";

it("opens the details in a sheet at half height, and stores nothing when that sheet closes", () => {
  expect(detailsChange("sheet", true)).toEqual({ in: "sheet", detent: "half" });
  expect(detailsChange("sheet", false)).toEqual({
    in: "sheet",
    detent: "closed",
  });
});

it("stores whether the details beside the list are closed", () => {
  expect(detailsChange("beside", true)).toEqual({
    in: "document",
    cardClosed: false,
  });
  expect(detailsChange("beside", false)).toEqual({
    in: "document",
    cardClosed: true,
  });
});
