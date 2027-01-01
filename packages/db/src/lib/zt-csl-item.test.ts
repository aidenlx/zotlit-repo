import type { Creator, Item } from "#queries/items.ts";
import { describe, expect, it } from "vitest";

import type { ItemFields } from "@zotlit/zotero-types";

import { itemToCsl } from "./zt-csl-item.ts";

import { itemBaseFields } from "#__fixtures__/item.ts";
import { USER_LIBRARY_ID } from "#lib/constants.ts";
import { resolveVenue } from "#lib/zt-venue.ts";

const USER = {
  userID: 654321,
  localUserKey: "XmplKey8",
  username: "sample-reader",
};

const URI = "http://zotero.org/users/654321/items/ABC12345";

function makeItem(
  fields: { itemType: string } & Record<string, string | null>,
  base?: Partial<Omit<Item, "fields">>,
): Item {
  const baseFields = itemBaseFields(fields as ItemFields);
  return {
    itemID: 1,
    libraryID: USER_LIBRARY_ID,
    key: "ABC12345",
    indexedKey: "ABC12345",
    dateAdded: Temporal.Instant.from("2024-01-15T10:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-15T10:00:00Z"),
    creators: [],
    primaryCreatorType: null,
    customFields: new Map(),
    groupID: null,
    ...base,
    fields: fields as ItemFields,
    baseFields,
    venue: resolveVenue(baseFields),
  };
}

function creator(
  creatorType: string,
  lastName: string | null,
  opts?: { firstName?: string; fieldMode?: Creator["fieldMode"] },
): Creator {
  return {
    creatorType,
    lastName,
    firstName: opts?.firstName ?? null,
    fieldMode: opts?.fieldMode ?? 0,
  };
}

describe("itemToCsl: identity and type", () => {
  it("keys a group item by the group Item URI", () => {
    const item = makeItem(
      { itemType: "book" },
      { key: "XMPLITM3", indexedKey: "XMPLITM3g12345", groupID: 12345 },
    );
    expect(itemToCsl(item, USER).id).toBe(
      "http://zotero.org/groups/12345/items/XMPLITM3",
    );
  });

  it("falls back to the Indexed Key when the account carries no id", () => {
    const item = makeItem({ itemType: "book" });
    expect(itemToCsl(item, { userID: null, localUserKey: null }).id).toBe(
      "ABC12345",
    );
  });

  it("rejects an item type outside the CSL mapping", () => {
    expect(() => itemToCsl(makeItem({ itemType: "annotation" }), USER)).toThrow(
      'Unexpected Zotero Item type "annotation"',
    );
  });
});

describe("itemToCsl: text variables", () => {
  it("falls back past an empty earlier field candidate", () => {
    const csl = itemToCsl(
      makeItem({
        itemType: "journalArticle",
        seriesTitle: "",
        series: "Series B",
      }),
      USER,
    );
    expect(csl["collection-title"]).toBe("Series B");
  });

  it("keeps only the first ISBN, and text that holds none", () => {
    const isbn = (value: string): unknown =>
      itemToCsl(makeItem({ itemType: "book", ISBN: value }), USER).ISBN;
    expect(isbn("978-0-19-953556-9 0-19-953556-1")).toBe("978-0-19-953556-9");
    expect(isbn("0-19-953556-1 978-0-19-953556-9")).toBe("0-19-953556-1");
    expect(isbn("019953556x")).toBe("019953556x");
    expect(isbn("forthcoming")).toBe("forthcoming");
  });

  it("strips quotes only when they enclose the whole value", () => {
    const title = (value: string): unknown =>
      itemToCsl(makeItem({ itemType: "book", title: value }), USER).title;
    expect(title('"Quoted Title"')).toBe("Quoted Title");
    expect(title('"Quoted" Title"')).toBe('"Quoted" Title"');
    expect(title('He said "hi"')).toBe('He said "hi"');
  });

  it("omits empty and absent fields", () => {
    const csl = itemToCsl(
      makeItem({ itemType: "book", title: "", publisher: null }),
      USER,
    );
    expect(csl).toEqual({ id: URI, type: "book" });
  });

  it("reads a custom field a built-in field does not cover", () => {
    const csl = itemToCsl(
      makeItem(
        { itemType: "book" },
        {
          customFields: new Map([["citationKey", "smith2024"]]),
        },
      ),
      USER,
    );
    expect(csl["citation-key"]).toBe("smith2024");
  });

  it("normalizes Extra cheater syntax on its way to the note variable", () => {
    const csl = itemToCsl(
      makeItem({
        itemType: "book",
        extra:
          "Publication Title: Replacement title\nlowercase field: stays put\ndoi: 10.1234/example",
      }),
      USER,
    );
    expect(csl.note).toBe(
      "container-title: Replacement title\nlowercase field: stays put\nDOI: 10.1234/example",
    );
  });
});

describe("itemToCsl: dates in Extra", () => {
  it.each([
    ["ca. 1499", { "date-parts": [[1499]], circa: true }],
    ["1876-1879", { "date-parts": [[1876], [1879]] }],
    ["1499", { "date-parts": [[1499]] }],
  ])("uses Issued: %s instead of Date", (value, expected) => {
    const csl = itemToCsl(
      makeItem({
        itemType: "book",
        date: "2020-00-00 2020",
        extra: `Issued: ${value}`,
      }),
      USER,
    );
    expect(csl.issued).toEqual(expected);
    expect(csl.note).toBe("");
  });

  it("reads dates in the opening fields and preserves the rest of the note", () => {
    const csl = itemToCsl(
      makeItem({
        itemType: "book",
        extra:
          "First line\n\nDOI: 10.1234/example\nOriginal Date: “in press”\naccessed: 2020\nissued: Spring 2021\nMore text\nissued: 2022",
      }),
      USER,
    );
    expect(csl["original-date"]).toEqual({ literal: "in press" });
    expect(csl.note).toBe(
      "First line\n\nDOI: 10.1234/example\n\naccessed: 2020\nissued: Spring 2021\nMore text\nissued: 2022",
    );
    expect(csl.issued).toBeUndefined();
  });
});

describe("itemToCsl: name variables", () => {
  it("splits creator particles and suffixes into CSL name parts", () => {
    const csl = itemToCsl(
      makeItem(
        { itemType: "book" },
        {
          creators: [
            creator("author", "la Fontaine", { firstName: "Jean de, Jr." }),
            creator("author", '"van Gogh"', { firstName: "Vincent de" }),
          ],
        },
      ),
      USER,
    );
    expect(csl.author).toEqual([
      {
        family: "Fontaine",
        given: "Jean",
        "non-dropping-particle": "la",
        "dropping-particle": "de",
        suffix: "Jr.",
      },
      { family: "van Gogh", given: "Vincent de" },
    ]);
  });
});

describe("itemToCsl: date variables", () => {
  it("maps an unparseable date to a literal", () => {
    const csl = itemToCsl(
      makeItem({ itemType: "book", date: "0000-00-00 in press" }),
      USER,
    );
    expect(csl.issued).toEqual({ literal: "in press" });
  });

  it("keeps the month and day of an access date stored as a bare SQL date", () => {
    const csl = itemToCsl(
      makeItem({ itemType: "webpage", accessDate: "2024-03-01" }),
      USER,
    );
    expect(csl.accessed).toEqual({ "date-parts": [[2024, 3, 1]] });
  });

  it("converts timestamp access dates to the local calendar day", () => {
    const raw = "2024-03-01T00:30:00Z";
    const local = Temporal.Instant.from(raw)
      .toZonedDateTimeISO(Temporal.Now.timeZoneId())
      .toPlainDate();
    const csl = itemToCsl(
      makeItem({ itemType: "webpage", accessDate: raw }),
      USER,
    );
    expect(csl.accessed).toEqual({
      "date-parts": [[local.year, local.month, local.day]],
    });
  });

  it.each([
    ["1499-00-00 ca. 1499", { "date-parts": [[1499]], circa: true }],
    ["circa 1999", { "date-parts": [[1999]], circa: true }],
    ["1876-00-00 1876-1879", { "date-parts": [[1876], [1879]] }],
    ["0000-00-00 0000", { "date-parts": [[0]] }],
    ["0000-00-00 -0001/0000", { "date-parts": [[-1], [0]] }],
    [
      "0000-00-00 Summer 1200 BCE",
      { "date-parts": [[-1200]], season: "Summer" },
    ],
    ["0000-00-00 Summer 429 BCE", { "date-parts": [[-429]], season: "Summer" }],
    ["0000-01-10 January 10, 200 BCE", { "date-parts": [[-200, 1, 10]] }],
    ["0000-08-15 15 août 200 BCE", { "date-parts": [[-200, 8, 15]] }],
    ["0000-01-15 15 enero 44 BCE", { "date-parts": [[-44, 1, 15]] }],
    ["0000-11-15 15 marraskuu 200 CE", { "date-parts": [[200, 11, 15]] }],
    ['1637-00-00 "1637 and 1662"', { literal: "1637 and 1662" }],
    ["1637-00-00 “1637 and 1662”", { literal: "1637 and 1662" }],
    ["2026-00-00 2026/2021", { literal: "2026/2021" }],
    [
      "2021-01-01 2021-01-01/2021-02-03~",
      {
        "date-parts": [
          [2021, 1, 1],
          [2021, 2, 3],
        ],
        circa: true,
      },
    ],
    ["2004-06-00 2004-06", { "date-parts": [[2004, 6]] }],
    ["1999-00-00 Summer 1999", { "date-parts": [[1999]], season: "Summer" }],
    ["2014-00-00 2014", { "date-parts": [[2014]] }],
    ["2003-00-01 01 2003", { "date-parts": [[2003]] }],
    ["2013-01-00 January 2013", { "date-parts": [[2013, 1]] }],
  ])("maps %j to the CSL issue date", (date, expected) => {
    const item = makeItem({ itemType: "book", date });
    expect(itemToCsl(item, USER).issued).toEqual(expected);
  });
});
