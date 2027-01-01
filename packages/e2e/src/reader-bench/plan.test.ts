import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";

import type { Baseline } from "./baseline.ts";
import { deviceNameOf } from "./plan.ts";

it("gives a run for any iOS device the budgets of the device that it got", async () => {
  const stored = JSON.parse(
    await readFile(join(import.meta.dirname, "baseline.json"), "utf8"),
  ) as Baseline[];
  const ios = stored.filter(({ device }) => /^ip(?:hone|ad)$/.test(device));
  expect(new Set(ios.map(({ device }) => device)).size).toBe(2);
  expect(ios.map(({ model }) => deviceNameOf("ios", model))).toEqual(
    ios.map(({ device }) => device),
  );
});
