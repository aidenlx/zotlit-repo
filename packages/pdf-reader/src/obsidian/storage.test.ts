import { expect, it } from "vitest";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";

import { hostStorage } from "#/obsidian/storage.ts";

it("keeps each value of the reader, also a falsy one, which Obsidian by itself forgets", () => {
  const device = new MemoryDeviceStorage();
  const storage = hostStorage(device, "zotlit-pdf:");
  expect(storage.get("setting")).toBeUndefined();
  for (const value of [false, 0, "", null, true, { open: false }]) {
    storage.set("setting", value);
    expect(hostStorage(device, "zotlit-pdf:").get("setting")).toEqual(value);
  }
});
