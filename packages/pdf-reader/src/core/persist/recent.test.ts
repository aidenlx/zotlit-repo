import { expect, it } from "vitest";

import { readRecent, withRecent, writeRecent } from "#/core/persist/recent.ts";
import { testStorage } from "#test/storage.ts";

it("keeps the last five searches of each paper", () => {
  const host = { storage: testStorage() };
  const words = ["a", "b", "c", "a", "d", "e", "a"].reduce(
    withRecent,
    [] as readonly string[],
  );
  expect(words).toEqual(["a", "e", "d", "c", "b"]);
  writeRecent(host, "paper", words);
  writeRecent(host, "other", ["x"]);
  expect(readRecent(host, "paper")).toEqual(words);
  expect(readRecent(host, "other")).toEqual(["x"]);
  writeRecent(host, "paper", []);
  expect(readRecent(host, "paper")).toEqual([]);
  expect(readRecent(host, "other")).toEqual(["x"]);
});
