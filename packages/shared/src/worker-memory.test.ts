import { expect, it } from "vitest";

import { workerMemoryBudgetBytes } from "./worker-memory.ts";

it.each([
  [0, 32],
  [4, 32],
  [8, 64],
  [16, 128],
  [32, 128],
])("selects a %s GiB host's working budget", (gib, mib) =>
  expect(workerMemoryBudgetBytes(gib * 1024 ** 3)).toBe(mib * 1024 ** 2),
);
