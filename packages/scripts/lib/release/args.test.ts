import { describe, expect, it } from "vitest";

import { releaseArgs, RELEASE_EXAMPLES } from "./args.ts";
import { resolveVersionSpec } from "./bump.ts";
import type { Product } from "./lines.ts";
import { PACK_PAIRS, PRODUCTS } from "./lines.ts";

const parse = (args: readonly string[]) =>
  releaseArgs(args).fail(false).parseSync();
const NO_FLAGS = {
  _: [],
  $0: "pnpm release",
  base: "next",
  "dry-run": false,
  dryRun: false,
};

describe("releaseArgs", () => {
  it("defaults to base next, no dry run, no help and no app", () => {
    expect(parse([])).toEqual(NO_FLAGS);
  });

  it("reads each app flag, --base and --dry-run", () => {
    expect(
      parse([
        "--obsidian",
        "prerelease",
        "--zotero",
        "2.3.0-beta.0",
        "--reader",
        "minor",
        "--pandoc",
        "prepatch",
        "--base",
        "stable",
        "--dry-run",
      ]),
    ).toEqual({
      ...NO_FLAGS,
      obsidian: "prerelease",
      zotero: "2.3.0-beta.0",
      reader: "minor",
      pandoc: "prepatch",
      base: "stable",
      "dry-run": true,
      dryRun: true,
    });
  });

  it.each(["--help", "-h"])("prints the help for %s", async (flag) => {
    let printed = "";
    await releaseArgs([]).parse(flag, {}, (_error, _argv, output) => {
      printed = output;
    });
    expect(printed).toBe(await releaseArgs([]).getHelp());
  });

  it.each(RELEASE_EXAMPLES)(
    "reads the example %s of the help",
    async (example) => {
      const flags = parse(example.split(" "));
      expect(flags).toMatchObject(NO_FLAGS);
      const specs = Object.keys(PRODUCTS).flatMap(
        (name) => flags[name as Product] ?? [],
      );
      expect(specs).not.toHaveLength(0);
      for (const spec of specs)
        expect(resolveVersionSpec("2.2.4", spec)).not.toBeNull();
      expect(await releaseArgs([]).getHelp()).toContain(
        `pnpm release ${example}`,
      );
    },
  );

  it.each(PACK_PAIRS)(
    "refuses a version of the $packName alone, and names the command that sets it",
    ({ host, pack }) => {
      for (const flags of [
        [`--${pack}`, "prerelease"],
        [`--${host}`, "prerelease", `--${pack}`, "prerelease"],
      ])
        expect(() => parse(flags)).toThrow(`pnpm release --${host} `);
    },
  );

  it("refuses an unknown flag", () => {
    expect(() => parse(["--obsidan", "prerelease"])).toThrow();
  });

  it("refuses a flag without its value", () => {
    expect(() => parse(["--obsidian"])).toThrow();
  });

  it("refuses --dry-run after --, so the release does not run for real", () => {
    expect(() =>
      parse(["--obsidian", "prerelease", "--", "--dry-run"]),
    ).toThrow();
  });

  it("takes the last value of a flag given twice", () => {
    expect(
      parse(["--obsidian", "minor", "--obsidian", "prerelease"]).obsidian,
    ).toBe("prerelease");
  });
});
