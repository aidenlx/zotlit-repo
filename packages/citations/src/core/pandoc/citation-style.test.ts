import { describe, expect, it } from "vitest";

import {
  citationStyleLabel,
  referencesStyleOptions,
  STYLE_DEFAULT,
} from "./citation-style.ts";

const APA = { id: "http://www.zotero.org/styles/apa", title: "APA" };
const NATURE = { id: "http://www.zotero.org/styles/nature", title: "Nature" };

it("names the built-in renderer default for both settings and picker values", () => {
  expect(citationStyleLabel(null)).toBe("Default (Chicago author-date)");
  expect(citationStyleLabel("")).toBe("Default (Chicago author-date)");
});

it("uses installed style titles and preserves unknown identifiers", () => {
  expect(
    citationStyleLabel("apa", [{ id: "apa", title: "APA Style 7th edition" }]),
  ).toBe("APA Style 7th edition");
  expect(citationStyleLabel("uninstalled-style")).toBe("uninstalled-style");
});

describe("referencesStyleOptions", () => {
  it("offers the embedded default ahead of the installed styles", () => {
    expect(
      referencesStyleOptions([APA, NATURE], STYLE_DEFAULT).map(
        ({ value }) => value,
      ),
    ).toEqual([STYLE_DEFAULT, APA.id, NATURE.id]);
  });

  it("lists an installed selection once", () => {
    expect(
      referencesStyleOptions([APA], APA.id).map(({ value }) => value),
    ).toEqual([STYLE_DEFAULT, APA.id]);
  });

  it("keeps a selection Zotero no longer has", () => {
    const removed = "http://www.zotero.org/styles/removed";
    expect(
      referencesStyleOptions([APA], removed).map(({ value }) => value),
    ).toEqual([STYLE_DEFAULT, APA.id, removed]);
  });

  it("offers only the default when Zotero installed no styles", () => {
    expect(
      referencesStyleOptions([], STYLE_DEFAULT).map(({ value }) => value),
    ).toEqual([STYLE_DEFAULT]);
  });
});
