import { afterEach, expect, it, vi } from "vitest";

import { fillWindow } from "./floor.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["on a phone that lacks an API that the plugins call with no fill", {}],
  [
    "on such a phone after the PDF viewer of Obsidian has filled the API",
    { sumPrecise: (values: number[]) => values.reduce((a, b) => a + b, 0) },
  ],
])("stops before the floor piece %s", async (_, math) => {
  vi.stubGlobal("window", { Math: math });
  const piece = vi.fn(() => Promise.resolve(""));
  await expect(
    fillWindow({ "temporal-polyfill/global": ["Temporal"] }, piece),
  ).resolves.toBe(false);
  expect(piece).not.toHaveBeenCalled();
});
