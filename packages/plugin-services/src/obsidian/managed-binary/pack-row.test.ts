import { describe, expect, it } from "vitest";

import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import { packRowText, packStatusTarget } from "./pack-row.ts";

const READY: PackBinaryStatus = { kind: "ready", version: "1.2.0" };

describe("the text of the row of a Managed Binary of the pack", () => {
  it("says the checking sentence of the binary where it names one", () => {
    expect(packRowText(null, { checking: "Looking for the reader." })).toBe(
      "Looking for the reader.",
    );
  });

  it("says the ready sentence of the binary in place of the version", () => {
    expect(packRowText(READY, { ready: "The reader is ready." })).toBe(
      "The reader is ready.",
    );
  });
});

describe("the page that the button of the row opens", () => {
  it("opens the page of the pack where the pack is absent", () => {
    expect(packStatusTarget({ kind: "pack-absent" })).toBe("pack-page");
  });

  it("opens the page of ZotLit for a pack newer than ZotLit reads", () => {
    expect(packStatusTarget({ kind: "plugin-outdated" })).toBe("plugin-page");
  });
});
