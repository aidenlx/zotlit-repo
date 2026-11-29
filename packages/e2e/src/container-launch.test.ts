import { describe, expect, it } from "vitest";

import { parseLauncherArgs } from "./container-launch.ts";

describe("parseLauncherArgs", () => {
  it("passes Vitest arguments through and runs once by default", () => {
    expect(
      parseLauncherArgs(["--project=desktop", "src/a.e2e.ts", "-t", "case"]),
    ).toEqual({
      kind: "run",
      repeat: 1,
      vitestArgs: ["--project=desktop", "src/a.e2e.ts", "-t", "case"],
    });
  });

  it("takes --repeat out of the Vitest arguments in both forms", () => {
    expect(parseLauncherArgs(["--repeat=3", "src/a.e2e.ts"])).toEqual({
      kind: "run",
      repeat: 3,
      vitestArgs: ["src/a.e2e.ts"],
    });
    expect(parseLauncherArgs(["src/a.e2e.ts", "--repeat", "2"])).toEqual({
      kind: "run",
      repeat: 2,
      vitestArgs: ["src/a.e2e.ts"],
    });
  });

  it("refuses a count that is not a whole number of 1 or more", () => {
    for (const argv of [
      ["--repeat=0"],
      ["--repeat=1.5"],
      ["--repeat=x"],
      ["--repeat"],
    ]) {
      expect(parseLauncherArgs(argv)).toMatchObject({ kind: "usage" });
    }
  });
});
