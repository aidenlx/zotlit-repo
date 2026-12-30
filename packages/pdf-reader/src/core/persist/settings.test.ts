import { expect, it } from "vitest";

import { readThemed, writeThemed } from "#/core/persist/settings.ts";
import { testStorage } from "#test/storage.ts";

it("adapts the page to a dark theme until the user chooses, and keeps the choice in both themes", () => {
  const host = { storage: testStorage() };
  const themed = () => ({
    dark: readThemed(host, true),
    light: readThemed(host, false),
  });
  expect(themed()).toEqual({ dark: true, light: false });
  writeThemed(host, false);
  expect(themed()).toEqual({ dark: false, light: false });
  writeThemed(host, true);
  expect(themed()).toEqual({ dark: true, light: true });
});
