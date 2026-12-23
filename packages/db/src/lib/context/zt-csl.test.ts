import { describe, expect, it } from "vitest";

import { cslToTemplateItem } from "./zt-csl.ts";

function csl(data: Record<string, unknown>): Record<string, unknown> {
  return { id: "http://zotero.org/users/local/x/items/XMPLITM3", ...data };
}

describe("cslToTemplateItem", () => {
  it("maps the type and the text variables onto the Zotero names", () => {
    expect(
      cslToTemplateItem(
        csl({
          type: "chapter",
          title: "Stated choice methods",
          "container-title": "Transport Reviews",
          abstract: "A short summary.",
          page: "62-80",
          "publisher-place": "London",
          DOI: "10.1000/xyz",
          "citation-key": "Hensher2011",
        }),
      ),
    ).toMatchObject({
      itemType: "bookSection",
      title: "Stated choice methods",
      containerTitle: "Transport Reviews",
      abstract: "A short summary.",
      pages: "62-80",
      place: "London",
      DOI: "10.1000/xyz",
      citationKey: "Hensher2011",
      citekey: "Hensher2011",
    });
  });

  it("leaves absent variables empty", () => {
    expect(cslToTemplateItem(csl({}))).toMatchObject({
      title: null,
      containerTitle: null,
      abstract: null,
      creators: [],
      date: null,
      citationKey: null,
      citekey: null,
    });
  });

  it("maps CSL name variables to creators carrying their Zotero role", () => {
    const item = cslToTemplateItem(
      csl({
        author: [{ family: "Hensher", given: "David" }],
        editor: [{ literal: "World Health Organization" }],
      }),
    );
    expect(item.primaryCreatorType).toBe("author");
    expect(item.creators).toMatchObject([
      { family: "Hensher", given: "David", literal: null, role: "author" },
      {
        family: "",
        given: "",
        literal: "World Health Organization",
        role: "editor",
      },
    ]);
  });

  it.each([
    [
      "2011-03-15",
      { "date-parts": [[2011, 3, 15]] },
      { kind: "date", year: 2011, month: 3, day: 15 },
    ],
    ["2011", { "date-parts": [[2011]] }, { kind: "year", year: 2011 }],
    ["Spring 2011", { literal: "Spring 2011" }, { kind: "text", year: 2011 }],
  ])("reads the issued date %s", (text, issued, expected) => {
    const { date } = cslToTemplateItem(csl({ issued }));
    expect(date).toMatchObject(expected);
    expect(String(date)).toBe(text);
  });
});
