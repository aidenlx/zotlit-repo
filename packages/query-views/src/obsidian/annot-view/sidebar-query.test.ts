import type { QueryFileViewEdit } from "#core/query-view/query-file.ts";
import type { Menu } from "obsidian";
import { describe, expect, it } from "vitest";

import { Menu as MockMenu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";

import {
  addSidebarQueryMenu,
  savedQueryFileText,
  sidebarSortOptions,
} from "./sidebar-query.ts";

import { parseQueryFile } from "#core/query-view/query-file.ts";

const SIDEBAR = `filters: attachment == this.attachment
views:
  - type: annotations
    name: Zotero annotations
    from: annotations
    filters:
      and:
        - comment != null
    sort:
      - property: dateAdded
        direction: DESC
    groupBy:
      property: colorName
      direction: ASC
`;

const NO_FILTER = { query: "", colors: [], tags: [] };

const asMenu = (menu: object): Menu => menu as Menu;

it("offers top-level Annotation properties for sorting, including Date added and no parent Item field", () => {
  const options = sidebarSortOptions();
  expect(options.map(({ path }) => path)).toContain("dateAdded");
  expect(options.find(({ path }) => path === "dateAdded")?.label).toBe(
    "Date added",
  );
  expect(options.some(({ path }) => path.includes("."))).toBe(false);
});

it("sorts by Date added, New to old through the sidebar menu", () => {
  const edits: QueryFileViewEdit[] = [];
  const openFilter = () => {};
  const edit = (value: QueryFileViewEdit) => void edits.push(value);
  const view = parseQueryFile(SIDEBAR).views[0]!;
  const menu = new MockMenu();
  addSidebarQueryMenu(asMenu(menu), {
    view,
    edit,
    openFilter,
  });
  const sort = menu.items.find(({ title }) => title === "Sort")!.submenu!;
  sort.items.find(({ title }) => title === "Date added")!.click();
  expect(edits.pop()).toEqual({
    sort: [{ property: "dateAdded", direction: "DESC" }],
  });

  const direction = new MockMenu();
  addSidebarQueryMenu(asMenu(direction), {
    view: {
      ...view,
      sort: [{ property: "dateAdded", direction: "ASC" }],
    },
    edit,
    openFilter,
  });
  direction.items
    .find(({ title }) => title === "Sort")!
    .submenu!.items.find(({ title }) => title === "New to old")!
    .click();
  expect(edits).toEqual([
    { sort: [{ property: "dateAdded", direction: "DESC" }] },
  ]);
});

it("offers no Query controls while the Item has no Attachment", () => {
  const menu = new MockMenu();
  addSidebarQueryMenu(asMenu(menu), {
    view: null,
    edit: () => {},
    openFilter: () => {},
  });
  expect(menu.items).toEqual([]);
});

function saved(
  input: Partial<Parameters<typeof savedQueryFileText>[0]> = {},
): string {
  const file = parseQueryFile(SIDEBAR);
  return savedQueryFileText({
    file,
    view: file.views[0]!,
    filter: NO_FILTER,
    records: "this-item",
    itemKey: "RUGIER24",
    attachmentKey: "RGRPDF24",
    ...input,
  });
}

describe("savedQueryFileText", () => {
  it("saves 'This item only' as a filter on the followed Attachment, with the sort, grouping and full filter", () => {
    expect(saved()).toBe(`filters: attachment.indexedKey == "RGRPDF24"
views:
  - type: annotations
    name: Zotero annotations
    from: annotations
    filters:
      and:
        - comment != null
    sort:
      - property: dateAdded
        direction: DESC
    groupBy:
      property: colorName
      direction: ASC
`);
  });

  it("saves 'This item only' as a filter on the Item when no Attachment is followed", () => {
    expect(saved({ attachmentKey: null })).toMatch(
      /^filters: item\.indexedKey == "RUGIER24"$/m,
    );
  });

  it("saves 'The item of the note that shows it' as item == this.item", () => {
    expect(saved({ records: "note-item" })).toMatch(
      /^filters: item == this\.item$/m,
    );
  });

  it("adds the colour, tag and search filters to the view's own filters", () => {
    const text = saved({
      filter: {
        query: 'Fig "2"',
        colors: ["#FFD400", "#2EA8E5"],
        tags: ["figure", "method"],
      },
    });
    expect(parseQueryFile(text).views[0]!.filters).toEqual({
      and: [
        "comment != null",
        { or: ['colorName == "yellow"', 'colorName == "blue"'] },
        'tags.containsAny("figure", "method")',
        'text.replace(/<\\/?(?:b|i|sub|sup)>/gi, "").fold().contains("fig \\"2\\"") || comment.replace(/<\\/?(?:b|i|sub|sup)>/gi, "").fold().contains("fig \\"2\\"") || !tags.filter(value.fold().contains("fig \\"2\\"")).isEmpty() || pageLabel.fold().contains("fig \\"2\\"")',
      ],
    });
  });

  it("saves the search folded, so that a saved search for Müller finds Muller and Müller", () => {
    const text = saved({ filter: { ...NO_FILTER, query: "Müller" } });
    expect(text).toContain(
      'text.replace(/<\\/?(?:b|i|sub|sup)>/gi, "").fold().contains("muller")',
    );
    expect(text).not.toContain("lower()");
  });

  it("saves one colour as one condition, and a colour without one name by its hex code", () => {
    expect(saved({ filter: { ...NO_FILTER, colors: ["#FFD400"] } })).toContain(
      `        - colorName == "yellow"\n`,
    );
    expect(saved({ filter: { ...NO_FILTER, colors: ["#F19837"] } })).toContain(
      `        - color.lower() == "#f19837"\n`,
    );
    expect(saved({ filter: { ...NO_FILTER, colors: ["#123456"] } })).toContain(
      `        - color.lower() == "#123456"\n`,
    );
  });

  it("gives a view with no filters of its own the colour filter alone", () => {
    const file = parseQueryFile(
      "filters: attachment == this.attachment\nviews:\n  - type: annotations\n    name: Zotero annotations\n    from: annotations\n",
    );
    expect(
      savedQueryFileText({
        file,
        view: file.views[0]!,
        filter: { ...NO_FILTER, colors: ["#FF6666"] },
        records: "note-item",
        itemKey: "RUGIER24",
        attachmentKey: "RGRPDF24",
      }),
    ).toBe(`filters: item == this.item
views:
  - type: annotations
    name: Zotero annotations
    from: annotations
    filters: colorName == "red"
`);
  });
});
