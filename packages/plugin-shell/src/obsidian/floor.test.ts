import { afterEach, expect, it, vi } from "vitest";

import { fillWindow } from "./floor.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("stops before the floor piece on a phone that lacks an API that the plugins call with no fill", async () => {
  vi.stubGlobal("window", { Math: {} });
  const piece = vi.fn(() => Promise.resolve(""));
  await expect(
    fillWindow({ "temporal-polyfill/global": ["Temporal"] }, piece),
  ).resolves.toBe(false);
  expect(piece).not.toHaveBeenCalled();
});
