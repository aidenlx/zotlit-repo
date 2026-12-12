import { describe, expect, it } from "vitest";

import { driftSkip } from "./drift-skip.ts";

describe("driftSkip", () => {
  it("skips the drift step on the stable line", () => {
    for (const branch of ["stable", "hotfix/2.3.1"]) {
      expect(driftSkip(branch)).toBe(
        "stable: the copies come from the promotion of next",
      );
    }
  });

  it("skips the drift step on a release branch, which pnpm release cuts from next or stable", () => {
    expect(driftSkip("release/obsidian-2.3.1")).toBe(
      "release: the copies of a release branch are the copies of its base",
    );
  });

  it("runs the drift step on next, on another branch and on a detached HEAD", () => {
    for (const branch of [
      "next",
      "build/vendor-stable-line",
      "stable-fix",
      null,
    ]) {
      expect(driftSkip(branch)).toBeUndefined();
    }
  });
});
