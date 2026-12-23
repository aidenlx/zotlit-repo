import { describe, expect, it } from "vitest";

import { moduleTiming } from "./run-timings.ts";

const module = {
  file: "src/reader.e2e.ts",
  project: "desktop",
  ms: 30_000,
  collectMs: 400,
  setupMs: 100,
  prepareMs: 50,
};

describe("the End-to-end Run timings", () => {
  it("gives a file its hook and test totals and lists its slowest test first", () => {
    const timing = moduleTiming(
      module,
      [
        { scope: "reader", name: "beforeAll", ms: 900 },
        { scope: "(each test)", name: "afterEach", ms: 40 },
      ],
      [
        { name: "reader > opens", state: "passed", ms: 100 },
        { name: "reader > scrolls", state: "failed", ms: 700 },
      ],
    );
    expect(timing).toMatchObject({ hookMs: 900, eachHookMs: 40, testMs: 800 });
    expect(timing.tests.map(({ name }) => name)).toEqual([
      "reader > scrolls",
      "reader > opens",
    ]);
  });
});
