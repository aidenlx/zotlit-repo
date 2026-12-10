import { describe, expect, it } from "vitest";

import { parseReleaseArgs, RELEASE_EXAMPLES, RELEASE_USAGE } from "./args.ts";
import { resolveVersionSpec } from "./bump.ts";

describe("parseReleaseArgs", () => {
  it("defaults to base next, no dry run, no help and no app", () => {
    expect(parseReleaseArgs([])).toEqual({ base: "next", "dry-run": false });
  });

  it("reads each app flag, --base and --dry-run", () => {
    expect(
      parseReleaseArgs([
        "--obsidian",
        "prerelease",
        "--zotero",
        "2.3.0-beta.0",
        "--reader",
        "minor",
        "--resources",
        "prerelease",
        "--base",
        "stable",
        "--dry-run",
      ]),
    ).toEqual({
      obsidian: "prerelease",
      zotero: "2.3.0-beta.0",
      reader: "minor",
      resources: "prerelease",
      base: "stable",
      "dry-run": true,
    });
  });

  it("reads --help and -h", () => {
    expect(parseReleaseArgs(["--help"]).help).toBe(true);
    expect(parseReleaseArgs(["-h"]).help).toBe(true);
  });

  it.each(RELEASE_EXAMPLES)("reads the example %s of the help", (example) => {
    const {
      base,
      "dry-run": dryRun,
      ...apps
    } = parseReleaseArgs(example.split(" "));
    expect({ base, dryRun }).toEqual({ base: "next", dryRun: false });
    for (const spec of Object.values(apps))
      expect(resolveVersionSpec("2.2.4", String(spec))).not.toBeNull();
    expect(RELEASE_USAGE).toContain(`pnpm release ${example}`);
  });

  it("refuses an unknown flag", () => {
    expect(() => parseReleaseArgs(["--obsidan", "prerelease"])).toThrow();
  });

  it("refuses a flag without its value", () => {
    expect(() => parseReleaseArgs(["--obsidian"])).toThrow();
  });

  it("refuses an argument after --", () => {
    expect(() => parseReleaseArgs(["--", "--obsidian"])).toThrow();
  });

  it("refuses --dry-run after --, so the release does not run for real", () => {
    expect(() =>
      parseReleaseArgs(["--obsidian", "prerelease", "--", "--dry-run"]),
    ).toThrow();
  });

  it("takes the last value of a flag given twice", () => {
    expect(
      parseReleaseArgs(["--obsidian", "minor", "--obsidian", "prerelease"])
        .obsidian,
    ).toBe("prerelease");
  });
});
