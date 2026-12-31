import type {
  QueryFile,
  QueryFileDataset,
} from "#core/query-view/query-file.ts";
import type {
  VaultHost,
  VaultValue,
} from "#obsidian/query-view/table-notes.ts";
import type { QueryViewRow } from "#worker/item-query/query-view.ts";
import { describe, expect, it } from "vitest";

import { anyOf, arrayContaining } from "@zotlit/shared/__fixtures__/matchers";
import {
  formatFilterRow,
  freshFilterRow,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";
import type { FilterField } from "@zotlit/template-workbench/core/filter-fields/index.ts";

import type { ViewPlanSources } from "./view-plan.ts";
import { ViewPlanner } from "./view-plan.ts";

import {
  newQueryFileText,
  parseQueryFile,
} from "#core/query-view/query-file.ts";
import { VAULT_SORT_CAP } from "#obsidian/query-view/vault-sort.ts";

function notes(byKey: Record<string, Record<string, unknown>>) {
  const reader = {
    scans: 0,
    itemKeys: () => {
      reader.scans++;
      return Object.keys(byKey);
    },
    read: (itemKey: string, name: string, host: VaultHost | null): VaultValue =>
      host?.itemKey === itemKey
        ? { note: true, value: `host ${host.path}` }
        : Object.hasOwn(byKey, itemKey)
          ? { note: true, value: byKey[itemKey]![name] ?? null }
          : { note: false },
  };
  return reader;
}

const LIBRARY = notes({
  ITEMAAAA: { status: "read", rating: 5, tags: ["x"] },
  ITEMBBBB: { status: "reading", rating: 2 },
  ITEMCCCC: { status: null },
  ITEMDDDD: {},
});

function planner(sources: Partial<ViewPlanSources> = {}) {
  return new ViewPlanner({
    context: () => undefined,
    host: () => null,
    notes: LIBRARY,
    ...sources,
  });
}

function plan(text: string | QueryFile, index = 0, sources = {}) {
  const file = typeof text === "string" ? parseQueryFile(text) : text;
  return planner(sources).plan(file, file.views[index]!);
}

const items = (filters: string) => `views:
  - type: table
    name: Items
    from: items
    filters: ${filters}
`;

const span = (text: string, needle: string) => {
  const from = text.indexOf(needle);
  return { from, to: from + needle.length };
};

const TWO_VIEWS = `filters: item.itemType == "journalArticle"
views:
  - type: annotations
    name: All annotations
    from: annotations
    filters:
      and:
        - colorName == "yellow"
        - or:
            - tags.contains("figure")
            - comment != null
  - type: annotations
    name: Second
    from: annotations
`;

describe("the filter of a view's request", () => {
  it("joins the filters for all views and the view's own filters with and", () => {
    const file = parseQueryFile(TWO_VIEWS);
    expect(plan(file, 0).request.filter).toBe(
      '(item.itemType == "journalArticle") && ((colorName == "yellow") && ((tags.contains("figure")) || (comment != null)))',
    );
    expect(plan(file, 1).request.filter).toBe(
      'item.itemType == "journalArticle"',
    );
  });

  it("applies the filters for all views only to views of the first view's dataset", () => {
    const file = parseQueryFile(`filters: item.title.contains("Rules")
views:
  - type: annotations
    name: Annotations
    from: annotations
  - type: table
    name: Items
    from: items
    filters: title != null
`);
    expect(plan(file, 0).request.filter).toBe('item.title.contains("Rules")');
    expect(plan(file, 1).request.filter).toBe("title != null");
  });

  it("gives no filter when the file and the view have none", () => {
    expect(
      plan(newQueryFileText({ items: "Items", annotations: "Annotations" }))
        .request,
    ).not.toHaveProperty("filter");
  });
});

describe("the count of citing papers in a list of papers", () => {
  const COUNT = "citingPaperCount";
  const papers = (sort: string) =>
    plan(`views:
  - type: papers
    name: Papers
    from: items
    sort:
      - property: ${sort}
        direction: DESC
`).request;

  it("is read only for a list that is sorted by it, so that another list costs nothing more", () => {
    expect(papers(COUNT)).toMatchObject({
      fields: arrayContaining([COUNT]),
      sort: [{ field: COUNT, direction: "desc" }],
    });
    expect(papers("title").fields).not.toContain(COUNT);
  });
});

describe("the search of a view's request", () => {
  const searching = (type: string, from: string, more = "") => `views:
  - type: ${type}
    name: Search
    from: ${from}
    search: memory OR attention
${more}`;

  it("sends the words of the view's search, and no search for a view without one or with a blank one", () => {
    expect(plan(searching("table", "items")).request.search).toBe(
      "memory OR attention",
    );
    expect(plan(items("title != null")).request).not.toHaveProperty("search");
    expect(
      plan(`views:
  - type: table
    name: Blank
    from: items
    search: "  "
`).request,
    ).not.toHaveProperty("search");
  });

  it("asks for no sort in each layout of a view without one, so that the engine puts the best match first", () => {
    for (const [type, from] of [
      ["table", "items"],
      ["papers", "items"],
      ["list", "attachments"],
      ["cards", "items"],
      ["annotations", "annotations"],
    ] as const)
      expect(plan(searching(type, from)).request, type).not.toHaveProperty(
        "sort",
      );
  });

  it("asks for the matches of the order only when the search has a word", () => {
    const order = `    order:
      - title
      - matches
      - matchCount
`;
    expect(plan(searching("table", "items", order)).request.fields).toEqual(
      expect.arrayContaining(["matches", "matchCount"]),
    );
    const conditions = plan(`views:
  - type: table
    name: Search
    from: items
    search: tag:review
${order}`).request;
    expect(conditions.search).toBe("tag:review");
    expect(conditions.fields).not.toContain("matches");
    expect(conditions.fields).not.toContain("matchCount");
  });
});

describe("the condition a fault in the request's filter marks", () => {
  const planned = plan(TWO_VIEWS);
  const text = planned.request.filter!;

  it("finds the condition of the filters for all views", () => {
    const condition = 'item.itemType == "journalArticle"';
    expect(planned.locate(span(text, "journalArticle"))).toEqual({
      section: "all",
      path: [0],
      fault: { text: condition, span: span(condition, "journalArticle") },
    });
  });

  it("finds a nested condition of the view's own filters", () => {
    expect(planned.locate(span(text, "comment"))).toEqual({
      section: "view",
      path: [1, 1],
      fault: {
        text: "comment != null",
        span: span("comment != null", "comment"),
      },
    });
    expect(planned.locate(span(text, "colorName"))).toMatchObject({
      section: "view",
      path: [0],
    });
  });

  it("finds no condition for a fault between conditions", () => {
    expect(planned.locate(span(text, ") && ("))).toBeNull();
  });
});

describe("the conditions the vault answers", () => {
  it("plans a contains row on a text vault property when notes hold lists", () => {
    const field: FilterField = {
      kind: "custom:status",
      path: 'vault["status"]',
      type: "text",
    };
    const condition = formatFilterRow(
      { ...freshFilterRow(field), operator: "contains", value: "read" },
      [field],
    )!;
    const planned = plan(items(`'${condition}'`), 0, {
      notes: notes({
        ITEMAAAA: { status: ["Read"] },
        ITEMBBBB: { status: ["Reading"] },
        ITEMCCCC: { status: "Reading" },
      }),
    });

    expect(planned.fault).toBeNull();
    expect(planned.keys).toBe('["ITEMAAAA","ITEMCCCC"].contains(indexedKey)');
  });

  it("takes each one that must hold for every row out of the request, and ZotLit Query reads its Items by key in its place", () => {
    const planned = plan(`filters:
  and:
    - itemType == "book"
    - vault["status"] == "read"
views:
  - type: table
    name: Items
    from: items
    filters:
      and:
        - vault.rating > 1
        - dat == 1
`);
    const keys = '["ITEMAAAA"].contains(indexedKey)';
    expect(planned.fault).toBeNull();
    expect(planned.keys).toBe(keys);
    expect(planned.request.filter).toBe(
      `((itemType == "book") && (dat == 1))\n&& (${keys})`,
    );
  });

  it("finds the conditions ZotLit Query runs at their places, past the key list", () => {
    const planned = plan(
      items(`
      and:
        - vault.rating > 1
        - or:
            - dat == 1
            - title != null
        - abstract != null`),
    );
    const text = planned.request.filter!;
    expect(planned.locate(span(text, "dat"))).toEqual({
      section: "view",
      path: [1, 0],
      fault: { text: "dat == 1", span: span("dat == 1", "dat") },
    });
    expect(planned.locate(span(text, "abstract"))).toEqual({
      section: "view",
      path: [2],
      fault: {
        text: "abstract != null",
        span: span("abstract != null", "abstract"),
      },
    });
    expect(planned.locate(span(text, "ITEMAAAA"))).toBeNull();
  });

  it("gives only the key list to ZotLit Query when every condition reads a vault property", () => {
    const planned = plan(items("vault.rating > 3"));
    expect(planned.request.filter).toBe('["ITEMAAAA"].contains(indexedKey)');
  });

  it("takes each top-level conjunct of a string as a condition of its own", () => {
    const planned = plan(
      items(`
      and:
        - 'vault["status"] == "read" && itemType == "book" && (vault.rating > 3)'
        - dat == 1`),
    );
    const text = planned.request.filter!;
    expect(text).toBe(
      '((itemType == "book") && (dat == 1))\n&& (["ITEMAAAA"].contains(indexedKey))',
    );
    const condition =
      'vault["status"] == "read" && itemType == "book" && (vault.rating > 3)';
    expect(planned.locate(span(text, "itemType"))).toEqual({
      section: "view",
      path: [0],
      fault: { text: condition, span: span(condition, "itemType") },
    });
    expect(planned.locate(span(text, "dat"))).toEqual({
      section: "view",
      path: [1],
      fault: { text: "dat == 1", span: span("dat == 1", "dat") },
    });
  });

  it("splits a filter that is one string", () => {
    expect(
      plan(items(`'itemType == "book" && vault.status == "read"'`)).request
        .filter,
    ).toBe('(itemType == "book")\n&& (["ITEMAAAA"].contains(indexedKey))');
  });

  it("keeps only the Items whose note passes, where the conditions fail for no value", () => {
    expect(
      plan(
        items(`
      and:
        - vault["status"] == "read"
        - vault.rating > 1`),
      ).keys,
    ).toBe('["ITEMAAAA"].contains(indexedKey)');
  });

  it("reads a value of any length, so one long abstract does not stop the view", () => {
    const abstract = `${"长".repeat(2000)} attention`;
    expect(
      plan(items(`'vault.abstract.contains("attention")'`), 0, {
        notes: notes({ ITEMAAAA: { abstract }, ITEMBBBB: { abstract: "x" } }),
      }).keys,
    ).toBe('["ITEMAAAA"].contains(indexedKey)');
  });

  it("keeps no Item where no note passes", () => {
    expect(plan(items(`'vault.status == "unknown"'`)).keys).toBe(
      "[].contains(indexedKey)",
    );
  });

  it("leaves out the Items whose note fails, where the condition holds for no value, so Items without a note stay", () => {
    expect(plan(items(`'vault["status"] != "read"'`)).keys).toBe(
      '!["ITEMAAAA"].contains(indexedKey)',
    );
    expect(plan(items("vault.status == null")).keys).toBe(
      '!["ITEMAAAA","ITEMBBBB"].contains(indexedKey)',
    );
  });

  it("adds no condition where every note passes a condition that holds for no value", () => {
    const planned = plan(items(`'vault.missing != "x"'`));
    expect(planned.keys).toBeNull();
    expect(planned.request).not.toHaveProperty("filter");
  });

  it("reads lists and methods on the value as ZotLit Query does", () => {
    expect(plan(items(`'vault.tags.contains("x")'`)).keys).toBe(
      '["ITEMAAAA"].contains(indexedKey)',
    );
    expect(plan(items("vault.status.isEmpty()")).keys).toBe(
      '!["ITEMAAAA","ITEMBBBB"].contains(indexedKey)',
    );
  });

  it("reads the Item of an Annotation or an Attachment by its Item's key", () => {
    expect(
      plan(`views:
  - type: annotations
    name: Annotations
    from: annotations
    filters: 'vault.status == "read"'
`).keys,
    ).toBe('["ITEMAAAA"].contains(item.indexedKey)');
  });

  it("reads the note that holds the view for its own Item", () => {
    expect(
      plan(items(`'vault.status == "host note.md"'`), 0, {
        host: () => ({ path: "note.md", itemKey: "ITEMBBBB" }),
      }).keys,
    ).toBe('["ITEMBBBB"].contains(indexedKey)');
  });
});

describe("a note whose property has a type that the condition cannot use", () => {
  const MIXED = notes({
    ITEMAAAA: { status: "read", rating: 5, limit: 3, due: "2026-01-02" },
    ITEMBBBB: { status: 5, rating: "high", limit: 3, due: "soon" },
    ITEMCCCC: { status: ["read"], rating: true, limit: 9, due: null },
    ITEMDDDD: {},
  });
  const mixed = (filters: string) => plan(items(filters), 0, { notes: MIXED });
  const skip = (itemKey: string) => (property: string, type: string) => ({
    itemKey,
    property,
    type,
  });
  const [A, B, C] = ["ITEMAAAA", "ITEMBBBB", "ITEMCCCC"].map(skip) as [
    ReturnType<typeof skip>,
    ReturnType<typeof skip>,
    ReturnType<typeof skip>,
  ];

  it.each([
    {
      operation: "a method",
      filter: `vault.status.contains("r")`,
      keys: '["ITEMAAAA"].contains(indexedKey)',
      skipped: [B("status", "number")],
    },
    {
      operation: "a method of one type",
      filter: "vault.status.lower() == 'read'",
      keys: '["ITEMAAAA"].contains(indexedKey)',
      skipped: [B("status", "number"), C("status", "list")],
    },
    {
      operation: "a property",
      filter: "vault.status.length > 3",
      keys: '["ITEMAAAA"].contains(indexedKey)',
      skipped: [B("status", "number")],
    },
    {
      operation: "an argument",
      filter: `"read, high".contains(vault.rating)`,
      keys: '["ITEMBBBB"].contains(indexedKey)',
      skipped: [A("rating", "number"), C("rating", "checkbox")],
    },
    {
      operation: "arithmetic",
      filter: "vault.rating * 2 > 3",
      keys: '["ITEMAAAA"].contains(indexedKey)',
      skipped: [B("rating", "text"), C("rating", "checkbox")],
    },
    {
      operation: "a comparison",
      filter: "vault.rating > 3",
      keys: '["ITEMAAAA"].contains(indexedKey)',
      skipped: [B("rating", "text"), C("rating", "checkbox")],
    },
    {
      operation: "a conversion to a date",
      filter: `date(vault.due) < date("2026-02-01")`,
      keys: '["ITEMAAAA"].contains(indexedKey)',
      skipped: [B("due", "text")],
    },
    {
      operation: "a comparison of two properties",
      filter: "vault.rating > vault.limit",
      keys: '["ITEMAAAA"].contains(indexedKey)',
      skipped: [B("rating", "text"), C("rating", "checkbox")],
    },
  ])(
    "is skipped for $operation, and the others stay",
    ({ filter, keys, skipped }) => {
      const planned = mixed(JSON.stringify(filter));
      expect(planned.fault).toBeNull();
      expect(planned.keys).toBe(keys);
      expect(planned.skipped?.notes).toEqual(skipped);
    },
  );

  it.each([
    [`!vault.status.contains("x")`, [B("status", "number")]],
    [
      "!(vault.rating >= 7 && vault.rating <= 9)",
      [B("rating", "text"), C("rating", "checkbox")],
    ],
  ])("is left out of %s too, which holds for no value", (filter, skipped) => {
    const planned = mixed(JSON.stringify(filter));
    const keys = JSON.stringify(skipped.map(({ itemKey }) => itemKey));
    expect(planned.keys).toBe(`!${keys}.contains(indexedKey)`);
    expect(planned.skipped?.notes).toEqual(skipped);
  });

  it.each([
    [
      `vault.status == 5 || vault.status.contains("r")`,
      '["ITEMAAAA","ITEMBBBB"].contains(indexedKey)',
    ],
    [
      `vault.status.contains("read") && vault.limit > 5`,
      '["ITEMCCCC"].contains(indexedKey)',
    ],
  ])("is not skipped where the rest of %s decides", (filter, keys) => {
    const planned = mixed(JSON.stringify(filter));
    expect(planned.keys).toBe(keys);
    expect(planned.skipped).toBeNull();
  });

  it("is told of by no equality, which every type answers", () => {
    const planned = mixed(`'vault.status == "read"'`);
    expect(planned.keys).toBe('["ITEMAAAA"].contains(indexedKey)');
    expect(planned.skipped).toBeNull();
  });

  it("is not blamed for an error that the condition gives for every value", () => {
    const planned = mixed(`'date(vault.due) < date("someday")'`);
    expect(planned.keys).toBe("[].contains(indexedKey)");
    expect(planned.skipped).toBeNull();
  });

  it("does not hide a mistake of a later condition", () => {
    const text = `vault.status == "none" && vault.rating.nope()`;
    expect(mixed(`'${text}'`).fault?.at).toEqual({
      section: "view",
      path: [0],
      fault: { text, span: span(text, "nope") },
    });
  });

  it("changes the run key when only the skipped notes change", () => {
    const filter = items(`'vault.status.contains("x")'`);
    const keyOf = (status: unknown) =>
      plan(filter, 0, { notes: notes({ ITEMAAAA: { status } }) }).key;
    expect(keyOf(5)).not.toBe(keyOf("read"));
  });

  it("is asked for with the search and the other conditions of the view, and with no limit", () => {
    const planned = plan(
      `formulas:
  short: title.slice(0, 10)
views:
  - type: annotations
    name: Annotations
    from: annotations
    search: rules
    filters:
      and:
        - colorName == "yellow"
        - 'vault.status.contains("r")'
    sort:
      - property: dateAdded
        direction: DESC
    limit: 2
`,
      0,
      { notes: MIXED },
    );
    expect(planned.skipped?.request).toEqual({
      from: "annotations",
      search: "rules",
      filter: `(colorName == "yellow")\n&& (["ITEMBBBB"].contains(item.indexedKey))`,
      fields: [],
      formulas: { short: "title.slice(0, 10)" },
      limit: null,
      rowsFrom: 0,
    });
  });

  it("does not stop a sort, which puts the types apart", () => {
    const file = `views:
  - type: table
    name: Items
    from: items
    sort:
      - property: vault.rating
        direction: ASC
`;
    const rows = ["ITEMBBBB", "ITEMDDDD", "ITEMCCCC", "ITEMAAAA"].map(
      (indexedKey): QueryViewRow => ({ indexedKey, values: {} }),
    );
    expect(
      plan(file, 0, { notes: MIXED })
        .layout(rows)
        .rows.map(({ annotationKey }) => annotationKey),
    ).toEqual(["ITEMCCCC", "ITEMAAAA", "ITEMBBBB", "ITEMDDDD"]);
  });
});

describe("a vault condition the vault cannot answer apart from ZotLit Query", () => {
  it("marks the first one inside an or or a not group, and keeps the view from running", () => {
    const planned = plan(`filters:
  or:
    - vault.rating > 3
    - itemType == "book"
views:
  - type: table
    name: Items
    from: items
    filters:
      and:
        - vault.status == "read"
        - not:
            - vault["reading-status"] == "read"
`);
    expect(planned.fault).toEqual({
      at: { section: "all", path: [0] },
      diagnostic: {
        code: "vault-filter-nested",
        message: anyOf(String),
        hint: anyOf(String),
      },
    });
  });

  it("marks one nested in the view's own filters at its place", () => {
    expect(
      plan(
        items(`
      and:
        - or:
            - vault.rating > 3
            - title != null
        - vault.rating > 3
        - dat == 1`),
      ).fault?.at,
    ).toEqual({ section: "view", path: [0, 0] });
  });

  it.each([
    `'vault.rating > 3 || itemType == "book"'`,
    "vault.status == this.item.title",
    `'vault[name] == "read"'`,
    "vault == null",
  ])("marks %s, which cannot be split from the Zotero part", (filters) => {
    expect(plan(items(filters)).fault).toEqual({
      at: { section: "view", path: [0] },
      diagnostic: {
        code: "vault-filter-mixed",
        message: anyOf(String),
        hint: anyOf(String),
      },
    });
  });

  it("marks one ZotLit Query cannot plan with its message", () => {
    const text = "vault.status.nope()";
    const { fault } = plan(items(text));
    expect(fault?.at).toEqual({
      section: "view",
      path: [0],
      fault: { text, span: span(text, "nope") },
    });
    expect(fault?.diagnostic.message).toBeTruthy();
  });

  it("places the fault of a vault conjunct in its condition's text", () => {
    const text = 'title != null && vault["status"].nope()';
    const { fault } = plan(items(`'${text}'`));
    expect(fault?.at).toEqual({
      section: "view",
      path: [0],
      fault: { text, span: span(text, "nope") },
    });
  });
});

describe("the request of a view", () => {
  const SORTED = `formulas:
  short: title.slice(0, 10)
views:
  - type: table
    name: Items
    from: items
    sort:
      - property: vault.rating
        direction: DESC
      - property: title
        direction: ASC
    limit: 2
    order:
      - title
      - vault.rating
`;
  const GROUPINGS: {
    dataset: QueryFileDataset;
    path: string;
    row: QueryViewRow;
    fields: string[];
    headings: string[];
  }[] = [
    {
      dataset: "annotations",
      path: "colorName",
      row: {
        indexedKey: "ANNOTAAA",
        attachmentIndexedKey: "PDFAAAAA",
        itemIndexedKey: "ITEMAAAA",
        values: { color: "#ffd400", colorName: "yellow" },
      },
      fields: ["color", "colorName"],
      headings: ["Yellow"],
    },
    {
      dataset: "annotations",
      path: "tags[]",
      row: {
        indexedKey: "ANNOTAAA",
        attachmentIndexedKey: "PDFAAAAA",
        itemIndexedKey: "ITEMAAAA",
        values: { tags: ["figure", "method"] },
      },
      fields: ["tags"],
      headings: ["figure", "method"],
    },
    {
      dataset: "attachments",
      path: "item.indexedKey",
      row: {
        indexedKey: "PDFAAAAA",
        itemIndexedKey: "ITEMAAAA",
        values: { "item.title": "Ten simple rules", title: "PDF" },
      },
      fields: ["item.title", "title"],
      headings: ["Ten simple rules"],
    },
    {
      dataset: "items",
      path: "itemType",
      row: {
        indexedKey: "ITEMAAAA",
        values: { itemType: "journalArticle" },
      },
      fields: ["itemType"],
      headings: ["Journal Article"],
    },
    {
      dataset: "items",
      path: "tags[]",
      row: {
        indexedKey: "ITEMAAAA",
        values: { tags: ["read-later"] },
      },
      fields: ["tags"],
      headings: ["read-later"],
    },
  ];

  it("leaves out a vault sort and asks for every match up to the cap, with the fields it sorts by", () => {
    const { request } = plan(SORTED);
    expect(request.sort).toEqual([{ field: "title", direction: "asc" }]);
    expect(request.limit).toBe(VAULT_SORT_CAP);
    expect(request.fields).toContain("title");
    expect(request.fields).not.toContain("vault.rating");
    expect(request.formulas).toEqual({ short: "title.slice(0, 10)" });
  });

  it("keeps the view's limit without a vault sort", () => {
    const planned = plan(`views:
  - type: table
    name: Items
    from: items
    limit: 2
    sort:
      - property: title
        direction: ASC
`);
    expect(planned.request.limit).toBe(2);
  });

  it("leaves out a sort that the dataset cannot use", () => {
    const planned = plan(`views:
  - type: table
    name: Tagged
    from: items
    sort:
      - property: tags
        direction: ASC
`);
    expect(planned.request).not.toHaveProperty("sort");
  });

  it("requests the visible properties in their order, and none for an empty order", () => {
    const shown = plan(`views:
  - type: list
    name: Sources
    from: items
    order:
      - date.year
      - title
`);
    expect(shown.request.from).toBe("items");
    expect(shown.request.fields).toEqual(
      expect.arrayContaining(["date.year", "title"]),
    );
    expect(shown.request.fields).not.toContain("color");

    const empty = plan(`views:
  - type: list
    name: Sources
    from: items
    order: []
`);
    expect(empty.request.fields).toEqual([]);
  });

  it("sends the Query Context, and the run key tells two contexts apart", () => {
    const context = { item: "ITEMAAAA" };
    const file = parseQueryFile(SORTED);
    const view = file.views[0]!;
    const planned = planner({ context: () => context }).plan(file, view);
    expect(planned.request.context).toEqual(context);
    expect(planned.key).not.toBe(planner().plan(file, view).key);
    expect(planned.key).toBe(
      planner({ context: () => ({ item: "ITEMAAAA" }) }).plan(file, view).key,
    );
  });

  it("lays the rows out again when a group gets a name", () => {
    const colors = (names: string) => `views:
  - type: annotations
    name: Colours
    from: annotations
    groupBy:
      property: colorName
      direction: ASC
${names}`;
    const named = plan(colors("    groupNames:\n      yellow: Claim\n"));
    expect(named.key).not.toBe(plan(colors("")).key);
    expect(named.request).toEqual(plan(colors("")).request);
  });

  it("sends the selected Libraries, and the run key tells two selections apart", () => {
    const personal = {
      mode: "selected" as const,
      libraries: [{ type: "personal" as const }],
    };
    const group = {
      mode: "selected" as const,
      libraries: [{ type: "group" as const, groupID: 4815 }],
    };
    const selected = plan(SORTED, 0, { libraries: () => personal });
    expect(selected.request.libraries).toEqual(personal);
    expect(selected.key).not.toBe(
      plan(SORTED, 0, { libraries: () => group }).key,
    );
    expect(plan(SORTED).request).not.toHaveProperty("libraries");
  });

  it.each(GROUPINGS)(
    "requests and lays out the fields that group $dataset by $path",
    ({ dataset, path, row, fields, headings }) => {
      const planned = plan(`views:
  - type: list
    name: Grouped
    from: ${dataset}
    groupBy:
      property: ${path}
      direction: ASC
    order:
      - dateAdded
`);

      expect(planned.request.fields).toEqual(expect.arrayContaining(fields));
      expect(planned.layout([row]).groups.map(({ label }) => label)).toEqual(
        headings,
      );
    },
  );

  it("lays the rows out sorted by the vault property, and keeps `limit` of them", () => {
    const row = (indexedKey: string, title: string): QueryViewRow => ({
      indexedKey,
      values: { title },
    });
    const shown = plan(SORTED).layout([
      row("ITEMBBBB", "b"),
      row("ITEMDDDD", "d"),
      row("ITEMAAAA", "a"),
    ]);
    expect(shown.rows.map(({ annotationKey }) => annotationKey)).toEqual([
      "ITEMAAAA",
      "ITEMBBBB",
    ]);
    expect(shown.dropped).toBe(true);
    const three = plan(SORTED.replace("limit: 2", "limit: 3"));
    expect(three.key).not.toBe(plan(SORTED).key);
    expect(
      three
        .layout([
          row("ITEMBBBB", "b"),
          row("ITEMDDDD", "d"),
          row("ITEMAAAA", "a"),
        ])
        .rows.map(({ annotationKey }) => annotationKey),
    ).toEqual(["ITEMAAAA", "ITEMBBBB", "ITEMDDDD"]);
  });
});

describe("a plan again", () => {
  const FILE = parseQueryFile(items(`'vault.status == "read"'`));
  const VIEW = FILE.views[0]!;

  it("reads the Literature Notes again only once they changed", () => {
    const counted = notes({ ITEMAAAA: { status: "read" } });
    let context = { item: "ITEMAAAA" };
    const planning = planner({ notes: counted, context: () => context });
    const first = planning.plan(FILE, VIEW);
    expect(counted.scans).toBe(1);
    context = { item: "ITEMBBBB" };
    expect(planning.plan(FILE, VIEW).key).not.toBe(first.key);
    expect(counted.scans).toBe(1);
    planning.notesChanged();
    planning.plan(FILE, VIEW);
    expect(counted.scans).toBe(2);
  });

  it("reads them again for another note that holds the view", () => {
    const counted = notes({ ITEMAAAA: { status: "read" } });
    let host: VaultHost | null = null;
    const planning = planner({ notes: counted, host: () => host });
    planning.plan(FILE, VIEW);
    host = { path: "note.md", itemKey: "ITEMBBBB" };
    planning.plan(FILE, VIEW);
    expect(counted.scans).toBe(2);
  });
});
