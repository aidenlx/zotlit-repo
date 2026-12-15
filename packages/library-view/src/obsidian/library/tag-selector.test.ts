import { describe, expect, it } from "vitest";

import { shownTags } from "./tag-selector.tsx";

const library = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `tag ${String(index).padStart(4, "0")}`,
  );

const LARGE = library(8017);
const OPEN = { selected: [], filter: "", shown: true, limit: 50 };

describe("shownTags — the tags the Tag Selector offers to render", () => {
  it("offers no tag while the facet is closed", () => {
    expect(shownTags(LARGE, { ...OPEN, shown: false })).toBeNull();
  });

  it("offers the first 50 tags of an open facet and 50 more behind Show more", () => {
    expect(shownTags(LARGE, OPEN)).toEqual({
      tags: LARGE.slice(0, 50),
      more: 50,
    });
  });

  it("offers 50 more tags after each Show more, and counts only the tags left", () => {
    expect(shownTags(LARGE, { ...OPEN, limit: 100 })).toEqual({
      tags: LARGE.slice(0, 100),
      more: 50,
    });
    expect(shownTags(library(120), { ...OPEN, limit: 100 })).toEqual({
      tags: library(100),
      more: 20,
    });
  });

  it("offers every tag of a small library and no Show more", () => {
    expect(shownTags(library(30), OPEN)).toEqual({
      tags: library(30),
      more: 0,
    });
  });

  it("keeps a selected tag past the first 50 in its place", () => {
    const picked = LARGE[7000]!;
    expect(shownTags(LARGE, { ...OPEN, selected: [picked] })).toEqual({
      tags: [...LARGE.slice(0, 50), picked],
      more: 50,
    });
  });

  it("windows the tags that match the filter", () => {
    const matching = LARGE.filter((name) => name.includes("12"));
    expect(matching.length).toBeGreaterThan(50);
    expect(shownTags(LARGE, { ...OPEN, filter: " 12 " })).toEqual({
      tags: matching.slice(0, 50),
      more: 50,
    });
    expect(shownTags(LARGE, { ...OPEN, filter: "tag 801" })).toEqual({
      tags: [
        "tag 8010",
        "tag 8011",
        "tag 8012",
        "tag 8013",
        "tag 8014",
        "tag 8015",
        "tag 8016",
      ],
      more: 0,
    });
  });

  it("offers the tags whose name holds the filter, ignoring letter case and accents", () => {
    const names = ["Müller", "Łódź", "Straße", "Muller", "methods"];
    const tags = (filter: string) =>
      shownTags(names, { ...OPEN, filter })?.tags;
    expect(tags("muller")).toEqual(["Müller", "Muller"]);
    expect(tags("Müller")).toEqual(["Müller", "Muller"]);
    expect(tags("lodz")).toEqual(["Łódź"]);
    expect(tags("strasse")).toEqual(["Straße"]);
  });
});
