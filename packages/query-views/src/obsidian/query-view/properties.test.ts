import { describe, expect, it } from "vitest";

import { groupOptions, sortOptions } from "./properties.ts";

const paths = (options: { path: string }[]) => options.map(({ path }) => path);

describe("sortOptions and groupOptions", () => {
  it("offers the Item fields, without fields that belong only to parent records", () => {
    expect(paths(sortOptions("items"))).toContain("itemType");
    const groups = paths(groupOptions("items"));
    expect(groups).toContain("itemType");
    expect(groups).not.toContain("item.indexedKey");
    expect(groups).not.toContain("attachment.indexedKey");
  });
});
