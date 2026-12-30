import { expect, it } from "vitest";

import { readThemed, writeThemed } from "#/core/persist/settings.ts";

it("adapts the page to a dark theme until the user chooses, and keeps the choice in both themes", () => {
  const values = new Map<string, unknown>();
  const host = {
    storage: {
      get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => {
        values.set(key, value);
      },
    },
  };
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
