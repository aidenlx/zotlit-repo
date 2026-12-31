import { describe, expect, it } from "vitest";

import { readerWriting } from "@zotlit/config/oxlint-package-writing";

import { importantRules } from "./important-rules.ts";

describe("importantRules", () => {
  it("names the class prefix of the package that owns the stylesheet", () => {
    expect(
      importantRules(
        "a.css",
        ".a {\n  color: red !important;\n  @apply p-1 m-1!;\n}",
        readerWriting,
      ),
    ).toEqual([
      expect.stringMatching(
        /^a\.css:2 declares "color: red" with !important.+with a zpr- class/,
      ),
      expect.stringMatching(
        /^a\.css:3 applies "m-1!" with the important modifier.+with a zpr- class/,
      ),
    ]);
  });
});
