import { describe, expect, it } from "vitest";

import { contentSlugs } from "./content-scan.ts";

describe("contentSlugs", () => {
  it("reads the slugs of a content file that a Windows glob names with backslashes", () => {
    expect(contentSlugs("how-to\\cite-in-pandoc.zh-CN.mdx")).toEqual([
      "how-to",
      "cite-in-pandoc",
    ]);
  });
});
