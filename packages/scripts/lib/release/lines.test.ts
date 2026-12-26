import { describe, expect, it } from "vitest";

import { packVersionProblem } from "./lines.ts";

describe("packVersionProblem", () => {
  it("takes one version for ZotLit and its Resource Pack", () => {
    expect(
      packVersionProblem({
        obsidian: "2.3.0-beta.1",
        resources: "2.3.0-beta.1",
      }),
    ).toBeNull();
  });

  it.each([
    ["2.3.0-beta.1", "2.3.0-beta.0"],
    ["2.3.0-beta.0", "2.3.0-beta.1"],
  ])(
    "refuses ZotLit %s with the pack %s, and names the command that sets both",
    (obsidian, resources) => {
      expect(packVersionProblem({ obsidian, resources })).toMatch(
        /pnpm release --obsidian/,
      );
    },
  );
});
