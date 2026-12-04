import { expect, it } from "vitest";

import { keepsLastQuerySurface } from "./card-focus-state.ts";

it("keeps the last Query View through modal focus and forgets it for note focus", () => {
  expect(keepsLastQuerySurface(true, true)).toBe(true);
  expect(keepsLastQuerySurface(true, false)).toBe(false);
  expect(keepsLastQuerySurface(false, false)).toBe(true);
});
