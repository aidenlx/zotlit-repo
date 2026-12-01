import type { QueryFileSort } from "#core/query-view/query-file.ts";
import type {
  QueryViewRow,
  QueryViewValue,
} from "#worker/item-query/query-view.ts";
import { describe, expect, it } from "vitest";

import type { VaultValue } from "./table-notes.ts";
import { limitRows, sortByVault, vaultSortOptions } from "./vault-sort.ts";

function item(
  key: string,
  values: Record<string, QueryViewValue>,
): QueryViewRow {
  return { indexedKey: key, values };
}

function reader(vault: Record<string, Record<string, unknown> | null>) {
  return (row: QueryViewRow, name: string): VaultValue => {
    const frontmatter = vault[row.indexedKey];
    return frontmatter
      ? { note: true, value: frontmatter[name] ?? null }
      : { note: false };
  };
}

const keys = (rows: readonly QueryViewRow[]) => rows.map((r) => r.indexedKey);

describe("sortByVault", () => {
  const VAULT = {
    ITEMAAAA: { status: "reading" },
    ITEMBBBB: { status: "Done" },
    ITEMCCCC: { status: null },
    ITEMDDDD: null,
    ITEMEEEE: { status: "abandoned" },
    ITEMFFFF: { status: "" },
  };
  const ROWS = Object.keys(VAULT).map((key) => item(key, {}));

  it.each([
    ["ASC", ["ITEMEEEE", "ITEMBBBB", "ITEMAAAA"]],
    ["DESC", ["ITEMAAAA", "ITEMBBBB", "ITEMEEEE"]],
  ] as const)(
    "orders by a vault property %s in the engine's string order, with empty values last",
    (direction, valued) => {
      const sorted = sortByVault(
        ROWS,
        [{ property: "vault.status", direction }],
        reader(VAULT),
      );
      expect(keys(sorted).slice(0, 3)).toEqual(valued);
      expect(keys(sorted).slice(3)).toEqual([
        "ITEMCCCC",
        "ITEMDDDD",
        "ITEMFFFF",
      ]);
    },
  );

  it("orders numbers by value and lists by their text", () => {
    const sorted = sortByVault(
      [
        item("ITEMAAAA", {}),
        item("ITEMBBBB", {}),
        item("ITEMCCCC", {}),
        item("ITEMDDDD", {}),
      ],
      [{ property: "vault.pages", direction: "ASC" }],
      reader({
        ITEMAAAA: { pages: 10 },
        ITEMBBBB: { pages: 9 },
        ITEMCCCC: { pages: [] },
        ITEMDDDD: { pages: 100 },
      }),
    );
    expect(keys(sorted)).toEqual([
      "ITEMBBBB",
      "ITEMAAAA",
      "ITEMDDDD",
      "ITEMCCCC",
    ]);
  });

  const year = (y: number) => ({ kind: "year", year: y }) as QueryViewValue;
  const ENGINE_ROWS = [
    item("ITEMAAAA", { date: year(2001) }),
    item("ITEMBBBB", { date: year(2001) }),
    item("ITEMCCCC", { date: year(2010) }),
    item("ITEMDDDD", { date: year(2010) }),
    item("ITEMEEEE", { date: null }),
  ];
  const STATUS = reader({
    ITEMAAAA: { status: "b" },
    ITEMBBBB: { status: "a" },
    ITEMCCCC: { status: "a" },
    ITEMDDDD: { status: "b" },
    ITEMEEEE: { status: "a" },
  });

  it("orders a Zotero field then a vault property: the field as the engine ordered it, the vault property inside it", () => {
    const sort: QueryFileSort[] = [
      { property: "date", direction: "ASC" },
      { property: "vault.status", direction: "ASC" },
    ];
    expect(keys(sortByVault(ENGINE_ROWS, sort, STATUS))).toEqual([
      "ITEMBBBB",
      "ITEMAAAA",
      "ITEMCCCC",
      "ITEMDDDD",
      "ITEMEEEE",
    ]);
  });

  it("breaks a tie of the engine's sort key with the vault property, where the dates show differently", () => {
    const date = (raw: string, month: number | null, day: number | null) =>
      ({
        kind: day === null ? "year" : "day",
        value: raw,
        year: 2024,
        month,
        day,
        text: null,
        raw,
      }) as QueryViewValue;
    const rows = [
      item("ITEMAAAA", { date: date("2024", null, null) }),
      item("ITEMBBBB", { date: date("2024-01-01", 1, 1) }),
      item("ITEMCCCC", { date: date("2024-02-01", 2, 1) }),
    ];
    const sort: QueryFileSort[] = [
      { property: "date", direction: "ASC" },
      { property: "vault.rating", direction: "ASC" },
    ];
    const rating = reader({
      ITEMAAAA: { rating: 5 },
      ITEMBBBB: { rating: 1 },
      ITEMCCCC: { rating: 0 },
    });

    expect(keys(sortByVault(rows, sort, rating))).toEqual([
      "ITEMBBBB",
      "ITEMAAAA",
      "ITEMCCCC",
    ]);
  });

  it("orders a vault property then a Zotero field: the field as the engine ordered it, inside each vault value", () => {
    const sort: QueryFileSort[] = [
      { property: "vault.status", direction: "DESC" },
      { property: "date", direction: "DESC" },
    ];
    const engine = [
      ENGINE_ROWS[2]!,
      ENGINE_ROWS[3]!,
      ENGINE_ROWS[0]!,
      ENGINE_ROWS[1]!,
      ENGINE_ROWS[4]!,
    ];
    expect(keys(sortByVault(engine, sort, STATUS))).toEqual([
      "ITEMDDDD",
      "ITEMAAAA",
      "ITEMCCCC",
      "ITEMBBBB",
      "ITEMEEEE",
    ]);
  });
});

describe("limitRows", () => {
  const row = (key: string, group?: string) => ({
    annotationKey: key,
    attachmentKey: key,
    ...(group !== undefined && { group: { key: group, label: group } }),
  });

  it("keeps the first `limit` rows of an ungrouped list, and says it dropped some", () => {
    const { rows, dropped } = limitRows([row("A"), row("B"), row("C")], 2);
    expect(rows.map((r) => r.annotationKey)).toEqual(["A", "B"]);
    expect(dropped).toBe(true);
  });

  it("keeps the first `limit` rows of each group", () => {
    const { rows, dropped } = limitRows(
      [row("A", "x"), row("B", "x"), row("C", "x"), row("D", "y")],
      2,
    );
    expect(rows.map((r) => r.annotationKey)).toEqual(["A", "B", "D"]);
    expect(dropped).toBe(true);
  });

  it("keeps every row with no limit, or with fewer rows than it", () => {
    expect(limitRows([row("A")], null).dropped).toBe(false);
    expect(limitRows([row("A")], 1)).toEqual({
      rows: [row("A")],
      dropped: false,
    });
  });
});

describe("vaultSortOptions", () => {
  it("offers the named vault properties to Items, with their labels and types", () => {
    const options = vaultSortOptions("items", ["status", "pages"], {
      labelOf: (path) => `${path} label`,
      typeOf: (name) => (name === "pages" ? "number" : "text"),
    });
    expect(options.map(({ path, label, kind }) => [path, label, kind])).toEqual(
      [
        ["vault.status", "vault.status label", "text"],
        ["vault.pages", "vault.pages label", "number"],
      ],
    );
    expect(options.map(({ path }) => path)).not.toContain(
      "vault.literatureNote",
    );
  });

  it("offers no vault property to another dataset", () => {
    expect(
      vaultSortOptions("annotations", ["status"], {
        labelOf: (path) => path,
        typeOf: () => "text",
      }),
    ).toEqual([]);
  });
});
