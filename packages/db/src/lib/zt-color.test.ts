import { describe, expect, it } from "vitest";

import {
  annotationColorToName,
  highlightColorToName,
  textColorToName,
} from "./zt-color.ts";

describe("annotationColorToName", () => {
  it("names a stored hex in either letter case", () => {
    expect(annotationColorToName("#ffd400")).toBe("yellow");
    expect(annotationColorToName("#FFD400")).toBe("yellow");
  });

  it.each(["#123456", "", null])("returns null for %j", (raw) => {
    expect(annotationColorToName(raw)).toBeNull();
  });
});

describe("highlightColorToName", () => {
  it.each([
    ["the 50% opacity that Zotero stores", "#ffd40080"],
    ["a legacy opaque color", "#ffd400"],
    ["the rgba() that Firefox writes", "rgba(255, 212, 0, 0.5)"],
    ["space-separated rgba()", "rgba(255 212 0 / 0.5)"],
  ])("reads %s", (_name, raw) => {
    expect(highlightColorToName(raw)).toBe("yellow");
  });

  it.each(["#ffcb0080", "rgba(255, 203, 0, 0.5)", "", null])(
    "returns null for %j, which is no highlight color",
    (raw) => {
      expect(highlightColorToName(raw)).toBeNull();
    },
  );
});

describe("textColorToName", () => {
  it.each(["#ff2020", "rgb(255, 32, 32)"])("names %s", (raw) => {
    expect(textColorToName(raw)).toBe("red");
  });

  it.each(["#ffd400", "", null])(
    "returns null for %j, which is no text color",
    (raw) => {
      expect(textColorToName(raw)).toBeNull();
    },
  );
});
