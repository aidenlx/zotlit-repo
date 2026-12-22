import { describe, expect, it } from "vitest";

import {
  citekeysToCiteTemplateData,
  resolveCitedItem,
} from "./zt-template-cite.ts";

import { makeItem } from "#__fixtures__/item.ts";

describe("citekeysToCiteTemplateData", () => {
  it.each([
    ["smith2024", "smith2024"],
    ["", null],
    [null, null],
  ])(
    "wraps the citekey %j in a stub item at default citation props",
    (citationKey, citekey) => {
      const { items, citations } = citekeysToCiteTemplateData(
        [{ citationKey }],
        "main",
      );

      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        citationKey: citekey,
        citekey,
        itemType: null,
        title: null,
        creators: [],
        date: null,
      });
      expect(citations[0]).toMatchObject({
        locator: null,
        label: null,
        labelShort: "p.",
        suppressAuthor: false,
        prefix: null,
        suffix: null,
      });
    },
  );

  it("carries the Citation Variant the caller named onto the root", () => {
    expect(
      citekeysToCiteTemplateData([{ citationKey: "smith2024" }], "alt").variant,
    ).toBe("alt");
    expect(
      citekeysToCiteTemplateData([{ citationKey: "smith2024" }], "main")
        .variant,
    ).toBe("main");
  });

  it("keeps citations[i].item identical to items[i] and in order", () => {
    const { items, citations } = citekeysToCiteTemplateData(
      [{ citationKey: "a2020" }, { citationKey: "b2021" }],
      "main",
    );

    expect(citations.map((c) => c.item.citationKey)).toEqual([
      "a2020",
      "b2021",
    ]);
    expect(citations[0]?.item).toBe(items[0]);
    expect(citations[1]?.item).toBe(items[1]);
  });

  it("threads a ref's citation-scoped props onto the Citation Item instead of stubbing defaults", () => {
    const { citations } = citekeysToCiteTemplateData(
      [
        {
          citationKey: "smith2024",
          locator: "62",
          label: "page",
          labelShort: "p.",
          suppressAuthor: true,
          prefix: "see",
          suffix: "n. 4",
        },
      ],
      "main",
    );

    expect(citations[0]).toMatchObject({
      locator: "62",
      label: "page",
      labelShort: "p.",
      suppressAuthor: true,
      prefix: "see",
      suffix: "n. 4",
    });
  });

  it("normalizes empty-string citation-scoped props to null", () => {
    const { citations } = citekeysToCiteTemplateData(
      [
        {
          citationKey: "smith2024",
          locator: "",
          label: "",
          prefix: "",
          suffix: "",
        },
      ],
      "main",
    );

    expect(citations[0]).toMatchObject({
      locator: null,
      label: null,
      prefix: null,
      suffix: null,
    });
  });

  describe("DB item data (9.2-CSL #03)", () => {
    it("narrows a full DB item to its citation data, without its library and vault context", () => {
      const item = makeItem({
        itemType: "journalArticle",
        title: "Stated choice methods",
        publicationTitle: "Transport Reviews",
        date: "2011",
      });

      const { items } = citekeysToCiteTemplateData(
        [{ citationKey: "Hensher2011", item }],
        "main",
      );

      expect(items[0]).toMatchObject({
        citationKey: "Hensher2011",
        citekey: "Hensher2011",
        itemType: "journalArticle",
        title: "Stated choice methods",
        containerTitle: "Transport Reviews",
      });
      expect(items[0]?.date).toMatchObject({ year: 2011 });
      expect(items[0]?.creators[0]).toMatchObject({
        family: "Hensher",
        given: "David",
      });
      for (const name of [
        "tags",
        "dateAdded",
        "dateModified",
        "libraryID",
        "groupID",
        "notePath",
        "noteLink",
        "collections",
      ])
        expect(items[0]).not.toHaveProperty(name);
    });

    it("exposes parsed Extra data from the live DB item", () => {
      const item = makeItem({
        itemType: "journalArticle",
        extra: "DOI: 10.1/example\nFreeform note",
      });

      const { items } = citekeysToCiteTemplateData(
        [{ citationKey: "Example2024", item }],
        "main",
      );

      expect(items[0]?.extra).toMatchObject({
        raw: "DOI: 10.1/example\nFreeform note",
        fields: { DOI: "10.1/example" },
      });
    });

    it("keeps the ref's resolved citekey even when the item itself has none (mixed legs: DB item + embedded-snapshot key)", () => {
      const item = makeItem({
        itemType: "journalArticle",
        title: "Stated choice methods",
        citationKey: null,
      });

      const { items } = citekeysToCiteTemplateData(
        [{ citationKey: "Embedded2020", item }],
        "main",
      );

      expect(items[0]).toMatchObject({
        citationKey: "Embedded2020",
        citekey: "Embedded2020",
        title: "Stated choice methods",
      });
    });
  });
});

describe("resolveCitedItem (three-tier Citation policy)", () => {
  const snapshot = {
    id: "http://zotero.org/users/local/x/items/XMPLITM3",
    type: "article-journal",
    title: "Embedded title",
    "citation-key": "SnapKey",
  };

  it("tier 1 — the live DB row wins over an embedded snapshot", () => {
    const item = makeItem({
      itemType: "journalArticle",
      title: "Live DB title",
    });

    const resolved = resolveCitedItem(item, snapshot, "Hensher2011");

    expect(resolved).toMatchObject({
      citationKey: "Hensher2011",
      citekey: "Hensher2011",
      title: "Live DB title",
    });
  });

  it("tier 2 — the embedded snapshot resolves when no DB row, ref citekey overrides the snapshot's own", () => {
    const resolved = resolveCitedItem(
      undefined,
      { ...snapshot, note: "DOI: 10.1/example\nFreeform note" },
      "RefKey",
    );

    expect(resolved).toMatchObject({
      title: "Embedded title",
      itemType: "journalArticle",
      citationKey: "RefKey",
      citekey: "RefKey",
      extra: {
        raw: "DOI: 10.1/example\nFreeform note",
        fields: { DOI: "10.1/example" },
      },
    });
  });

  it("tier 3 — a citekey-only stub when neither DB row nor snapshot is present", () => {
    const resolved = resolveCitedItem(undefined, undefined, "OnlyKey");

    expect(resolved).toMatchObject({
      citationKey: "OnlyKey",
      citekey: "OnlyKey",
      itemType: null,
      title: null,
      creators: [],
      date: null,
    });
  });
});
