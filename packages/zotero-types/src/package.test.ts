import { describe, expect, it } from "vitest";

import manifest from "@zotlit/zotero-types/package.json" with { type: "json" };

describe("@zotlit/zotero-types", () => {
  it("depends on no workspace package but @zotlit/config, so the key grammar stays at the root of the package graph", () => {
    const workspace = Object.entries(manifest)
      .filter(([field]) => /dependencies$/iu.test(field))
      .flatMap(([, packages]) => Object.keys(packages))
      .filter((name) => name.startsWith("@zotlit/"));
    expect(workspace).toEqual(["@zotlit/config"]);
  });
});
