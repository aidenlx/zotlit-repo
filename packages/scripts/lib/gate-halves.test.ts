import { describe, expect, it } from "vitest";

import { gateSteps, verifyHalf } from "./gate-halves.ts";

describe("the gate halves", () => {
  it("gives the local half the checks that need no hosted runner, and the pr half the tests and bundles", () => {
    expect(gateSteps("local")).toEqual([
      "Format",
      "Generated artifacts",
      "Lint",
      "Snapshot size",
    ]);
    expect(gateSteps("pr")).toEqual(["Test", "Bundle"]);
  });

  it("checks the size of the agent guides on a branch that changes only agent docs", () => {
    expect(gateSteps("local", { agentDocsOnly: true })).toEqual([
      "Format",
      "Generated artifacts",
      "Agent guides",
    ]);
    expect(gateSteps("pr", { agentDocsOnly: true })).toEqual([]);
  });

  it("is the run line of each half", () => {
    expect(verifyHalf("local")).toEqual(["pnpm", "verify", "--local"]);
    expect(verifyHalf("pr")).toEqual(["pnpm", "verify", "--pr"]);
  });
});
