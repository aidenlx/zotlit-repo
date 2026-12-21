import { describe, expect, it } from "vitest";

import { outcomeOf } from "#mutate";

describe("outcomeOf", () => {
  it("counts a signal as a runner error even with a failed test", () => {
    for (const exitCode of [null, 143])
      expect(outcomeOf({ exitCode, timedOut: false, failed: 1 })).toBe("error");
  });

  it("counts a mutant as killed only when the report names a failed test or test file", () => {
    expect(outcomeOf({ exitCode: 1, timedOut: false, failed: 2 })).toBe(
      "killed",
    );
    expect(outcomeOf({ exitCode: 0, timedOut: false, failed: 0 })).toBe(
      "survived",
    );
    expect(outcomeOf({ exitCode: 0, timedOut: false, failed: undefined })).toBe(
      "error",
    );
    expect(outcomeOf({ exitCode: 1, timedOut: false, failed: 0 })).toBe(
      "error",
    );
    expect(outcomeOf({ exitCode: 1, timedOut: false, failed: undefined })).toBe(
      "error",
    );
    expect(
      outcomeOf({ exitCode: null, timedOut: true, failed: undefined }),
    ).toBe("timeout");
  });
});
