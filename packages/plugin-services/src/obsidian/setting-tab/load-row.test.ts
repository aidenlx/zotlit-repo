import { Cause } from "effect";
import { expect, it } from "vitest";

import { loadRows } from "./load-row.ts";

it("says in the row of a value that it loads, or why it did not load, and gives no row once the value is there", () => {
  const row = { id: "folders", name: "Folders" };
  const cause = Cause.fail(new Error("The disk is full"));

  const [loading] = loadRows({ state: "running" }, row);
  expect(loading?.desc).toBe("Loading…");
  const [failed] = loadRows({ state: "failed", cause }, row);
  expect(failed?.desc).toMatch("The disk is full");
  expect(loadRows({ state: "ready", value: [] }, row)).toEqual([]);
});
