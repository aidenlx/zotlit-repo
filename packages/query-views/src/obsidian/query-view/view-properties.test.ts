import { describe, expect, it } from "vitest";

import { fieldSearchTerms } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { DATASETS } from "./datasets.ts";
import {
  fieldLabel,
  isVaultPropertyName,
  ordersByRelevance,
  unusedNoteText,
  viewProperties,
} from "./view-properties.ts";

import { parseQueryFile } from "#core/query-view/query-file.ts";
import { LITERATURE_NOTE } from "#core/query-view/query-file.ts";

const FILE = parseQueryFile(`formulas:
  year: date.year
  pages: numPages * 2
properties:
  title:
    displayName: Work
  formula.year:
    displayName: Year of source
views:
  - type: table
    name: Items
    from: items
    order:
      - title
      - formula.pages
      - date
`);
const VIEW = FILE.views[0]!;

const entryOf = (path: string, faults = {}) =>
  viewProperties(FILE, VIEW, { formulaIssues: faults }).entries.find(
    (entry) => entry.path === path,
  );

describe("viewProperties search terms", () => {
  it("gives a field the search terms that the Item Query builds for it", () => {
    expect(entryOf("title")?.searchTerms).toBe(
      fieldSearchTerms("items", "title"),
    );
    expect(entryOf("formula.pages")?.searchTerms).toEqual([]);
  });
});

describe("viewProperties labels", () => {
  it("names a Property by its Display Name, else its field label, else its path", () => {
    expect(entryOf("title")?.label).toBe("Work");
    expect(entryOf("formula.year")?.label).toBe("Year of source");
    expect(entryOf("date")?.label).toBe("Date");
    expect(entryOf("formula.pages")?.label).toBe("formula.pages");
  });
});

describe("ordersByRelevance", () => {
  const view = (search: string, sort = "") =>
    parseQueryFile(`views:
  - type: table
    name: Items
    from: items
    search: ${JSON.stringify(search)}
${sort}`).views[0]!;

  it("is true for a view with a word in its search and no sort that its dataset uses", () => {
    expect(ordersByRelevance(view("memory"))).toBe(true);
    expect(ordersByRelevance(view("tag:review memory OR attention"))).toBe(
      true,
    );
    expect(
      ordersByRelevance(
        view(
          "memory",
          `    sort:
      - property: sortIndex
`,
        ),
      ),
    ).toBe(true);
  });

  it("is false for a search with no word to find, and for a view with a sort", () => {
    expect(ordersByRelevance(view("tag:review"))).toBe(false);
    expect(ordersByRelevance(view("-memory tag:review"))).toBe(false);
    expect(ordersByRelevance(view("- ()"))).toBe(false);
    expect(
      ordersByRelevance(
        view(
          "memory",
          `    sort:
      - property: date
`,
        ),
      ),
    ).toBe(false);
    expect(
      ordersByRelevance(
        view(
          "memory",
          `    sort:
      - property: vault.status
`,
        ),
      ),
    ).toBe(false);
  });
});

describe("viewProperties search columns", () => {
  const view = (search: string) =>
    parseQueryFile(`views:
  - type: table
    name: Items
    from: items
    search: ${JSON.stringify(search)}
    order:
      - title
      - matches
      - matchCount
`).views[0]!;
  const paths = (entries: readonly { readonly path: string }[]) =>
    entries.map(({ path }) => path);

  it("offers, shows and asks for the matches and their count when the search has a word", () => {
    const properties = viewProperties(null, view("memory tag:review"));
    expect(paths(properties.visible)).toEqual([
      "title",
      "matches",
      "matchCount",
    ]);
    expect(paths(properties.queried)).toEqual([
      "title",
      "matches",
      "matchCount",
    ]);
    expect(properties.entry("matches").label).toBe("Matches");
    expect(properties.entry("matchCount").label).toBe("Match count");

    const offered = viewProperties(null, { ...view("memory"), order: [] });
    expect(paths(offered.entries)).toEqual(
      expect.arrayContaining(["matches", "matchCount"]),
    );
  });

  it("leaves the match count out of a list, whose properties show no label, and keeps it in the order", () => {
    const list = viewProperties(null, { ...view("memory"), type: "list" });
    expect(paths(list.visible)).toEqual(["title", "matches"]);
    expect(paths(list.queried)).toEqual(["title", "matches"]);
    expect(paths(list.entries)).toContain("matches");
    expect(paths(list.entries)).not.toContain("matchCount");
    expect(list.withShown("date", true)).toEqual([
      "title",
      "matches",
      "date",
      "matchCount",
    ]);
    const cards = viewProperties(null, { ...view("memory"), type: "cards" });
    expect(paths(cards.visible)).toEqual(["title", "matches", "matchCount"]);
  });

  it("neither offers, shows nor asks for them when the search has no word, and keeps them in the order", () => {
    for (const search of ["tag:review", "", "-memory tag:review"]) {
      const properties = viewProperties(null, view(search));
      expect(paths(properties.visible), search).toEqual(["title"]);
      expect(paths(properties.queried), search).toEqual(["title"]);
      expect(paths(properties.entries), search).not.toContain("matches");
      expect(properties.unused.order, search).toEqual([]);
      expect(properties.withShown("date", true), search).toEqual([
        "title",
        "date",
        "matches",
        "matchCount",
      ]);
    }
  });
});

describe("isVaultPropertyName", () => {
  it.each(["", "tags", "zotero-key", "aliases", "zotlit-profile"])(
    "refuses the reserved or system key %s",
    (name) => {
      expect(isVaultPropertyName(name)).toBe(false);
    },
  );

  it("accepts a researcher-defined property name", () => {
    expect(isVaultPropertyName("reading-status")).toBe(true);
  });
});

describe("viewProperties entries", () => {
  it("lists the Visible Properties in order, then the other Formula Properties, then the other dataset fields", () => {
    const { entries } = viewProperties(FILE, VIEW);
    expect(entries.slice(0, 4).map((entry) => entry.path)).toEqual([
      "title",
      "formula.pages",
      "date",
      "formula.year",
    ]);
    expect(entries.slice(0, 4).map((entry) => entry.place)).toEqual([
      0,
      1,
      2,
      null,
    ]);
    expect(entries.map((entry) => entry.path)).toContain("itemType");
    expect(entries.find((entry) => entry.path === "itemType")?.place).toBe(
      null,
    );
  });

  it("finds a Property that is not visible by its Display Name", () => {
    expect(entryOf("formula.year")).toMatchObject({
      label: "Year of source",
      place: null,
      formula: "year",
    });
  });

  it("marks a Formula Property with the message of its fault", () => {
    const faults = { pages: { message: "numPages is not a field of Items." } };
    expect(entryOf("formula.pages", faults)).toMatchObject({
      formula: "pages",
      issue: "numPages is not a field of Items.",
    });
    expect(entryOf("formula.year", faults)?.issue).toBe(null);
    expect(entryOf("title", faults)).toMatchObject({
      formula: null,
      issue: null,
    });
  });

  it("marks a Formula in the Visible Properties that the file does not define with its fault", () => {
    const view = { from: "items" as const, order: ["formula.gone"] };
    const properties = viewProperties(FILE, view, {
      formulaIssues: {
        gone: { message: "The formula gone has no definition." },
      },
    });
    expect(properties.entries[0]).toMatchObject({
      path: "formula.gone",
      formula: "gone",
      issue: "The formula gone has no definition.",
      fits: true,
      place: 0,
    });
  });

  it("says whether the view's dataset can read a Property, and shows only those it can", () => {
    const view = {
      from: "items" as const,
      order: ["comment", "title", 'custom["Reading status"]'],
    };
    const properties = viewProperties(FILE, view);
    expect(properties.entry("comment").fits).toBe(false);
    expect(properties.entries.map((entry) => entry.path)).not.toContain(
      "comment",
    );
    expect(properties.visible.map((entry) => entry.path)).toEqual([
      "title",
      'custom["Reading status"]',
    ]);
    expect(properties.unused.order).toEqual(["comment"]);
  });
});

describe("unusedNoteText", () => {
  it("names properties the dataset cannot use, show or sort", () => {
    const view = {
      from: "items" as const,
      order: ["tags"],
      sort: [
        { property: "tags", direction: "ASC" as const },
        { property: "pageIndex", direction: "ASC" as const },
      ],
      groupBy: { property: "item.indexedKey", direction: "ASC" as const },
    };
    expect(unusedNoteText(view, viewProperties(null, view))).toBe(
      "Items have none of these properties, so this view does not use them: Page, Parent item. Views of Items cannot show these properties: Tag. Views of Items cannot sort by these properties: Tag.",
    );
  });

  it("returns no note when the dataset can use every setting", () => {
    const view = {
      from: "annotations" as const,
      order: ["tags"],
      sort: [{ property: "pageIndex", direction: "ASC" as const }],
      groupBy: { property: "item.indexedKey", direction: "ASC" as const },
    };
    expect(unusedNoteText(view, viewProperties(null, view))).toBe("");
  });
});

const ticked = ({ entries }: ReturnType<typeof viewProperties>) =>
  entries
    .filter((entry) => entry.place !== null)
    .toSorted((a, b) => a.place! - b.place!)
    .map((entry) => entry.path);

describe("viewProperties visible", () => {
  const paths = (properties: ReturnType<typeof viewProperties>) =>
    properties.visible.map((entry) => entry.path);

  it("shows the default fields for a view without order, and ticks them", () => {
    const properties = viewProperties(null, { from: "items" });
    expect(paths(properties)).toEqual(["itemType", "title", "dateModified"]);
    expect(ticked(properties)).toEqual(paths(properties));
    expect(properties.entries[3]).toMatchObject({
      path: "abstractNote",
      place: null,
    });
    expect(properties.orderOf(["title"])).toEqual(["title"]);
  });

  it("writes the order that shows or hides one Property, after the others", () => {
    const properties = viewProperties(null, {
      from: "items",
      order: ["title", "date"],
    });
    expect(properties.withShown("date", false)).toEqual(["title"]);
    expect(properties.withShown("itemType", true)).toEqual([
      "title",
      "date",
      "itemType",
    ]);
    expect(properties.withShown("title", true)).toEqual(["title", "date"]);
    const one = viewProperties(null, { from: "items", order: ["title"] });
    expect(one.withShown("title", false)).toEqual([]);
  });

  it("shows and ticks nothing for an empty order, as Hide all leaves it", () => {
    const properties = viewProperties(null, { from: "items", order: [] });
    expect(properties.visible).toEqual([]);
    expect(ticked(properties)).toEqual([]);
  });

  it("shows and ticks the default fields for an order of another dataset, and keeps that order on a change", () => {
    const view = { from: "annotations" as const, order: ["title"] };
    const properties = viewProperties(null, view);
    const columns = paths(properties);
    expect(columns.slice(0, 3)).toEqual(["type", "text", "comment"]);
    expect(columns).toContain("item.title");
    expect(ticked(properties)).toEqual(columns);
    expect(properties.unused.order).toEqual(["title"]);

    const order = properties.orderOf(["text"]);
    expect(order).toEqual(["text", "title"]);
    expect(paths(viewProperties(null, { ...view, order }))).toEqual(["text"]);
    expect(properties.orderOf([])).toEqual([]);
  });

  it("shows and ticks the Properties of a mixed order that the dataset can read, in order", () => {
    const view = {
      from: "items" as const,
      order: ["comment", "title", "formula.pages", "title"],
    };
    const properties = viewProperties(FILE, view);
    expect(paths(properties)).toEqual(["title", "formula.pages"]);
    expect(ticked(properties)).toEqual(paths(properties));
    expect(properties.visible.map((entry) => entry.place)).toEqual([0, 1]);

    const order = properties.orderOf(["formula.pages", "title", "date"]);
    expect(order).toEqual(["formula.pages", "title", "date", "comment"]);
    const next = viewProperties(FILE, { ...view, order });
    expect(paths(next)).toEqual(["formula.pages", "title", "date"]);
    expect(ticked(next)).toEqual(paths(next));
  });
});

describe("viewProperties entry", () => {
  it("names a Property it does not list, such as a sort of another dataset", () => {
    const properties = viewProperties(FILE, VIEW);
    expect(properties.entry("pageIndex")).toMatchObject({
      path: "pageIndex",
      fits: false,
      place: null,
    });
    expect(properties.entry("title").label).toBe("Work");
  });
});

describe("viewProperties kept", () => {
  it("keeps a field or a typed path the view no longer lists", () => {
    const properties = viewProperties(FILE, VIEW);
    expect(properties.kept("myField")).toMatchObject({
      path: "myField",
      fits: true,
      place: null,
    });
    expect(properties.kept("title")?.place).toBe(0);
  });

  it("keeps a Formula while the file defines it or the view shows it, and gives null once neither does", () => {
    const properties = viewProperties(FILE, VIEW);
    expect(properties.kept("formula.year")?.place).toBe(null);
    expect(properties.kept("formula.pages")?.place).toBe(1);
    expect(properties.kept("formula.gone")).toBe(null);
    const undefinedShown = viewProperties(FILE, {
      ...VIEW,
      order: ["formula.gone"],
    });
    expect(undefinedShown.kept("formula.gone")?.place).toBe(0);
  });
});

describe("viewProperties dataset fields", () => {
  const paths = (dataset: "annotations" | "items") =>
    viewProperties(null, { from: dataset }).entries.map((entry) => entry.path);

  it("lists the fields of Annotations and of their parent Item and Attachment", () => {
    expect(paths("annotations")).toEqual(
      expect.arrayContaining([
        "comment",
        "colorName",
        "pageLabel",
        "tags",
        "item.title",
        "item.date.year",
        "attachment.title",
      ]),
    );
  });

  it("leaves out records, list parts and positions, which have no single cell", () => {
    const properties = paths("annotations");
    for (const path of [
      "item",
      "attachment",
      "item.date",
      "item.creators",
      "tags[]",
    ])
      expect(properties).not.toContain(path);
    expect(properties.some((path) => path.endsWith(".length"))).toBe(false);
    expect(properties.some((path) => path.startsWith("position"))).toBe(false);
  });

  it("lists the Item fields of the items dataset", () => {
    expect(paths("items")).toEqual(
      expect.arrayContaining(["title", "itemType", "firstAuthor.fullName"]),
    );
    expect(paths("items")).not.toContain("creators");
  });
});

describe("fieldLabel", () => {
  it.each([
    ["title", "Title"],
    ["DOI", "DOI"],
    ["item.title", "Item title"],
    ["colorName", "Color"],
    ["attachment.title", "Attachment title"],
    ["tags", "Tag"],
    ["creators", "Creators"],
    ["date.year", "Year"],
    ["item.creators", "Item creators"],
    ["item.publicationTitle", "Item publication"],
    ["item.DOI", "Item DOI"],
    ["item.archiveID", "Item archive ID"],
    ["item.dateAdded", "Item date added"],
    ["item.itemType", "Item type"],
    ["vault.citekey", "citekey (note)"],
    ["vault.reading-status", "reading-status (note)"],
    ["attachment.contentType", "attachment.contentType"],
  ])("names %s as %s", (property, label) => {
    expect(fieldLabel(property)).toBe(label);
  });

  it.each(Object.entries(DATASETS))(
    "names every property %s sort and group by",
    (dataset, spec) => {
      const paths = [
        ...spec.sort.map(([path, label]) => [path, label()] as const),
        ...spec.group.map(({ path, label }) => [path, label()] as const),
      ].filter(([path]) =>
        viewProperties(null, {
          from: dataset as keyof typeof DATASETS,
        }).entries.some((entry) => entry.path === path),
      );
      expect(paths.length).toBeGreaterThan(0);
      for (const [path] of paths) expect(fieldLabel(path)).not.toBe(path);
    },
  );
});

describe("viewProperties kinds", () => {
  it.each([
    ["title", "field", false],
    ["date.year", "field", true],
    ["item.title", "field", true],
    ['custom["Reading status"]', "field", false],
    ["formula.year", "formula", false],
    [LITERATURE_NOTE, "vault", false],
    ["vault.reading-status", "vault", false],
    ["vault.Reading status", "vault", false],
  ])(
    "names %s a %s, nested: %s; only a field's Projection Path nests by its dots",
    (path, kind, nested) => {
      const properties = viewProperties(FILE, {
        type: "table",
        from: "items",
      });
      expect(properties.entry(path)).toMatchObject({ kind, nested });
    },
  );

  it("asks ZotLit Query for the Visible Properties but the vault properties", () => {
    const properties = viewProperties(FILE, {
      type: "table",
      from: "items",
      order: [LITERATURE_NOTE, "title", "vault.reading-status", "formula.year"],
    });
    expect(properties.queried.map((entry) => entry.path)).toEqual([
      "title",
      "formula.year",
    ]);
  });
});

describe("viewProperties Literature Note Property", () => {
  const paths = (properties: ReturnType<typeof viewProperties>) =>
    properties.visible.map((entry) => entry.path);
  const table = { type: "table", from: "items" as const };

  it("shows the Literature Note Property after the default fields of a Table without order", () => {
    const properties = viewProperties(null, table);
    expect(paths(properties)).toEqual([
      "itemType",
      "title",
      "dateModified",
      LITERATURE_NOTE,
    ]);
    expect(properties.entry(LITERATURE_NOTE)).toMatchObject({
      label: m.query_view_table_literature_note(),
      formula: null,
      fits: true,
      place: 3,
    });
  });

  it("shows the Literature Note Property where a Table's order places it, and hides it where the order leaves it out", () => {
    const first = viewProperties(null, {
      ...table,
      order: [LITERATURE_NOTE, "title"],
    });
    expect(paths(first)).toEqual([LITERATURE_NOTE, "title"]);
    const left = viewProperties(null, { ...table, order: ["title"] });
    expect(paths(left)).toEqual(["title"]);
    expect(left.entry(LITERATURE_NOTE).place).toBeNull();
    expect(left.entries.map((entry) => entry.path)).toContain(LITERATURE_NOTE);
  });

  it("shows only the Literature Note Property for a Table whose order holds it and fields of another dataset", () => {
    const properties = viewProperties(null, {
      ...table,
      order: ["comment", LITERATURE_NOTE],
    });
    expect(paths(properties)).toEqual([LITERATURE_NOTE]);
    expect(properties.unused.order).toEqual(["comment"]);
  });

  it("shows the default fields in a Layout that cannot show the Literature Note Property, for an order of only it", () => {
    const properties = viewProperties(null, {
      type: "list",
      from: "items",
      order: [LITERATURE_NOTE],
    });
    expect(paths(properties)).toEqual(["itemType", "title", "dateModified"]);
    expect(properties.orderOf(["title"])).toEqual(["title", LITERATURE_NOTE]);
  });

  it("keeps the Literature Note Property in the order of a Layout that does not show it, and names it no unused setting", () => {
    const cards = viewProperties(null, {
      type: "cards",
      from: "items",
      order: ["title", LITERATURE_NOTE],
    });
    expect(paths(cards)).toEqual(["title"]);
    expect(cards.entries.map((entry) => entry.path)).not.toContain(
      LITERATURE_NOTE,
    );
    expect(cards.unused.order).toEqual([]);
    expect(cards.orderOf(["title", "date"])).toEqual([
      "title",
      "date",
      LITERATURE_NOTE,
    ]);
    expect(cards.orderOf([])).toEqual([]);
  });
});

describe("viewProperties vault properties", () => {
  const paths = (properties: ReturnType<typeof viewProperties>) =>
    properties.visible.map((entry) => entry.path);

  it.each(["table", "list", "cards"])(
    "shows a vault property where the order of a %s of Items places it",
    (type) => {
      const properties = viewProperties(null, {
        type,
        from: "items",
        order: ["title", "vault.reading-status"],
      });
      expect(paths(properties)).toEqual(["title", "vault.reading-status"]);
      expect(properties.entry("vault.reading-status")).toMatchObject({
        label: m.query_view_vault_property_label({ name: "reading-status" }),
        formula: null,
        fits: true,
        place: 1,
      });
    },
  );

  it("keeps a vault property in the order of a view of another dataset, and names it no unused setting", () => {
    const properties = viewProperties(null, {
      type: "table",
      from: "annotations",
      order: ["comment", "vault.reading-status"],
    });
    expect(paths(properties)).toEqual(["comment"]);
    expect(properties.entry("vault.reading-status").fits).toBe(false);
    expect(properties.unused.order).toEqual([]);
    expect(properties.orderOf(["comment", "color"])).toEqual([
      "comment",
      "color",
      "vault.reading-status",
    ]);
  });
});
