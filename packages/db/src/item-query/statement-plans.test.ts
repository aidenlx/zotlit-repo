import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";

import { readerStatementsOf } from "./database.ts";
import "./index.ts";

import { connectClient } from "#desktop/node-client.ts";

const ITEMS_ALIAS = regex('"items" "(?<alias>\\w+)"', "gu");
const SCAN = regex("^SCAN (?<table>\\S+)", "u");
const INDEX_SEARCH = regex(
  "^SEARCH \\S+ USING (?:COVERING )?INDEX (?<index>\\S+) \\((?<terms>[^)]*)\\)",
  "u",
);

function libraryStartsOf(sqlite: DatabaseSync, sql: string): string[] {
  const itemTables = new Set([
    "items",
    ...Array.from(sql.matchAll(ITEMS_ALIAS), (match) => match.groups!.alias),
  ]);
  const itemIndexes = new Set(
    (
      sqlite.prepare("select name from pragma_index_list('items')").all() as {
        name: string;
      }[]
    ).map((row) => row.name),
  );
  return (
    sqlite.prepare(`explain query plan ${sql}`).all() as { detail: string }[]
  )
    .map((row) => row.detail)
    .filter((detail) => {
      const scan = SCAN.exec(detail)?.groups;
      if (scan) return itemTables.has(scan.table);
      const search = INDEX_SEARCH.exec(detail)?.groups;
      if (!search || !itemIndexes.has(search.index)) return false;
      const equalities = search.terms
        .split(" AND ")
        .filter((term) => /^\w+=\?$/u.test(term));
      return equalities.length === 1 && equalities[0] === "libraryID=?";
    });
}

function readPlans() {
  using scenario = openScenarioDatabase(connectClient);
  return readerStatementsOf(scenario.db).map((statement) => ({
    ...statement,
    libraryStarts: libraryStartsOf(scenario.sqlite, statement.sql),
  }));
}

describe("the plan of a reader statement on a Zotero database without sqlite_stat1", () => {
  it("reads no items row by the Library alone, unless the statement declares startsAtLibrary", () => {
    const plans = readPlans();
    expect(plans.length).toBeGreaterThan(0);
    expect(
      plans.filter(
        (plan) => !plan.startsAtLibrary && plan.libraryStarts.length > 0,
      ),
      "Write the Library term with unindexed(items.libraryID). Declare startsAtLibrary only for a statement that reads the whole Library.",
    ).toEqual([]);
  });

  it("reads items by the Library in each statement that declares startsAtLibrary", () => {
    const declared = readPlans().filter((plan) => plan.startsAtLibrary);
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter((plan) => plan.libraryStarts.length === 0)).toEqual(
      [],
    );
  });
});
