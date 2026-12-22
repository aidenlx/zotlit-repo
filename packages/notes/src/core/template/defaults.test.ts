import { describe, expect, it } from "vitest";

import {
  normalizePartialName,
  partialFilename,
  partialNameRefusal,
} from "./defaults.ts";

describe("the Shared Partial name rule", () => {
  it("folds what the reader types into the name the file carries", () => {
    expect(normalizePartialName("  Venue line  ")).toBe("venue-line");
    expect(partialFilename(normalizePartialName("Venue line"))).toBe(
      "zotlit-partial.venue-line.md",
    );
  });

  it("accepts letters, digits, and hyphens and refuses everything else", () => {
    expect(partialNameRefusal("venue-line", [])).toBeNull();
    expect(partialNameRefusal("", [])).toBe("empty");
    expect(partialNameRefusal("venue.line", [])).toBe("characters");
  });

  it("refuses a name another ZotLit template already answers to", () => {
    expect(partialNameRefusal("annotation", [])).toBe("reserved");
  });

  it("refuses a name the vault already holds", () => {
    expect(partialNameRefusal("authors", ["authors", "venue-line"])).toBe(
      "duplicate",
    );
    expect(partialNameRefusal("editors", ["authors", "venue-line"])).toBeNull();
  });

  it("reads a hand-made uppercase file as the same name", () => {
    expect(partialNameRefusal("authors", ["Authors"])).toBe("duplicate");
    expect(partialNameRefusal("Authors", ["authors"])).toBe("duplicate");
  });
});
