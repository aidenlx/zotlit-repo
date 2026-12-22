import { describe, expect, it } from "vitest";

import { packStatusTarget } from "./pack-row.ts";

describe("the page that the button of the row opens", () => {
  it("opens the page of the pack where the pack is absent", () => {
    expect(packStatusTarget({ kind: "pack-absent" })).toBe("pack-page");
  });

  it("opens the page of ZotLit for a pack newer than ZotLit reads", () => {
    expect(packStatusTarget({ kind: "plugin-outdated" })).toBe("plugin-page");
  });
});
