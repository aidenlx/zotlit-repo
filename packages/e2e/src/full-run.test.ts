import { afterEach, describe, expect, it, vi } from "vitest";

import { FULL_RUN_ENV, fullRunRefusal } from "./full-run.ts";

const focused = 'pnpm e2e --project=desktop src/<file>.e2e.ts -t "<case>"';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("fullRunRefusal", () => {
  it.each([
    [[]],
    [["--project=desktop"]],
    [["--project", "desktop"]],
    [["--project=desktop", "--shard=1/2"]],
    [["--reporter", "verbose"]],
    [["-t", ""]],
  ])(
    "refuses %j, which names no journey, and gives the focused form",
    (args) => {
      vi.stubEnv(FULL_RUN_ENV, "");
      expect(fullRunRefusal(args, focused)).toContain(focused);
    },
  );

  it.each([
    [["--project", "desktop", "src/reader.e2e.ts"]],
    [["src/reader.e2e.ts", "-t", "R-2"]],
    [["--project=desktop", "-t", "R-2"]],
    [["--testNamePattern=R-2"]],
  ])("starts %j", (args) => {
    vi.stubEnv(FULL_RUN_ENV, "");
    expect(fullRunRefusal(args, focused)).toBeUndefined();
  });

  it("starts all journeys only for a release or a request of the maintainer", () => {
    for (const reason of ["release", "maintainer"]) {
      vi.stubEnv(FULL_RUN_ENV, reason);
      expect(fullRunRefusal(["--project=desktop"], focused)).toBeUndefined();
    }
    vi.stubEnv(FULL_RUN_ENV, "1");
    expect(fullRunRefusal(["--project=desktop"], focused)).toBeDefined();
  });
});
