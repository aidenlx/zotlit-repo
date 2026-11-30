import { describe, expect, it } from "vitest";

import { acceptedTokenizerVersion, parsePackPins } from "./pins.ts";

describe("parsePackPins", () => {
  it("gives the pins that package.json states under packEntries", () => {
    expect(
      parsePackPins({
        name: "@zotlit/resources",
        packEntries: {
          "pandoc-engine": { version: "1.0.0", sha256: "ab".repeat(32) },
        },
      }),
    ).toEqual({
      "pandoc-engine": { version: "1.0.0", sha256: "ab".repeat(32) },
    });
  });

  it.each([
    ["no packEntries", { name: "@zotlit/resources" }],
    ["an entry without a hash", { packEntries: { alpha: { version: "1" } } }],
  ])("refuses a package.json with %s", (_case, packageJson) => {
    expect(() => parsePackPins(packageJson)).toThrow(
      "package.json needs `packEntries`",
    );
  });
});

describe("acceptedTokenizerVersion", () => {
  it("gives the Search Tokenizer version of an accepted entry, and names an entry that states none", () => {
    const sha256 = "ab".repeat(32);
    expect(
      acceptedTokenizerVersion({
        name: "sqlite-engine",
        version: "1.0.0",
        sha256,
        tokenizerVersion: 2,
      }),
    ).toBe(2);
    expect(() =>
      acceptedTokenizerVersion({
        name: "sqlite-engine",
        version: "1.0.0",
        sha256,
      }),
    ).toThrow(
      "The accepted sqlite-engine entry states no Search Tokenizer version",
    );
  });
});
