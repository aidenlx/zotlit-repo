import { expect, it } from "vitest";

import { vitestRunWidth } from "@zotlit/config/vitest-memory-gate";

const run = (maxWorkers: number, files: number) => ({
  globalConfig: { maxWorkers },
  vitest: {
    state: {
      getPaths: () => Array.from({ length: files }, (_, i) => `${i}.test.ts`),
    },
  },
});

it.each([
  { maxWorkers: 4, files: 1, width: 2 },
  { maxWorkers: 4, files: 2, width: 3 },
  { maxWorkers: 4, files: 3, width: 4 },
  { maxWorkers: 4, files: 40, width: 4 },
  { maxWorkers: 1, files: 1, width: 1 },
])(
  "takes $width CPU slots for $files test files and $maxWorkers workers",
  ({ maxWorkers, files, width }) => {
    expect(vitestRunWidth(run(maxWorkers, files))).toBe(width);
  },
);

it("takes the slots of all the workers when Vitest names no test files", () => {
  expect(vitestRunWidth(run(3, 0))).toBe(3);
  expect(vitestRunWidth({ globalConfig: { maxWorkers: 3 } })).toBe(3);
  expect(vitestRunWidth()).toBe(4);
});
