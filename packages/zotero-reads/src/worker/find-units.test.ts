import { describe, expect, it } from "@effect/vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import {
  itemWindow,
  UNIT_WINDOW,
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { parseSearch } from "@zotlit/shared/search-string";

import {
  FIXTURE_LIBRARY,
  indexedFile,
} from "#__fixtures__/full-text-search.ts";
import { unitLibrarySeed } from "#__fixtures__/unit-library.ts";

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

const TITLE_FIELD = 10;
const ADDED = "'2001-01-01 00:00:00'";

const SEED = `${unitLibrarySeed()}
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (8, 1, ${ADDED}, ${ADDED}, 1, 'TWINKEY2'),
    (9, 1, ${ADDED}, ${ADDED}, 2, 'TWINKEY2'),
    (10, 1, ${ADDED}, ${ADDED}, 1, 'ZQUILL22');
  insert into itemDataValues (valueID, value) values
    (9100, 'Quillon twins of the long river towns'), (9101, 'Quillon');
  insert into itemData (itemID, fieldID, valueID) values
    (8, ${TITLE_FIELD}, 9100), (9, ${TITLE_FIELD}, 9100), (10, ${TITLE_FIELD}, 9101);`;

interface ItemSearch {
  readonly libraryIDs?: readonly number[];
  readonly window?: number;
}

function items(
  db: ZoteroDatabase,
  search: string,
  { libraryIDs = [1], window = UNIT_WINDOW }: ItemSearch = {},
) {
  const { terms } = parseSearch(search, []);
  const query = unitQuery(terms, unitTokens(db, terms.map(unitTermText)));
  const found =
    query === null
      ? { more: false, rows: [] }
      : itemWindow(db, { match: unitMatch(query), libraryIDs, window });
  return {
    records: found.rows.map(({ key, libraryID }) => [key, libraryID] as const),
    cut: found.more,
  };
}

const keys = (db: ZoteroDatabase, search: string, options?: ItemSearch) =>
  items(db, search, options).records.map(([key]) => key);

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the search of the item record${skip}`,
  () => {
    it("matches each term as a phrase, and each term in one record", () => {
      using index = indexedFile(SEED);
      expect({
        phrase: keys(index.db, '"prospect theory"'),
        reversed: keys(index.db, '"theory prospect"'),
        creators: keys(index.db, "tversky kahneman").toSorted(),
        columns: keys(index.db, "tversky econometrica"),
        apart: keys(index.db, "tristes econometrica"),
      }).toEqual({
        phrase: ["GAZZZZZ2"],
        reversed: [],
        creators: ["GAZZZZZ2", "GAZZZZZ3"],
        columns: ["GAZZZZZ2"],
        apart: [],
      });
    });

    it("removes the records of an excluded term, and gives no record for excluded terms alone", () => {
      using index = indexedFile(SEED);
      expect({
        excluded: keys(index.db, "kahneman -tversky"),
        alone: keys(index.db, "-kahneman"),
      }).toEqual({ excluded: ["GAZZZZZY"], alone: [] });
    });

    it("matches the last unquoted term of 5 letters as a prefix, and a term of 4 letters or a quoted term exactly", () => {
      using index = indexedFile(SEED);
      expect({
        five: keys(index.db, "tropi"),
        four: keys(index.db, "trop"),
        quoted: keys(index.db, '"tropi"'),
        notLast: keys(index.db, "tropi lévi"),
      }).toEqual({ five: ["GAZZZZZ4"], four: [], quoted: [], notLast: [] });
    });

    it("orders the records by score, best first", () => {
      using index = indexedFile(SEED);
      expect(keys(index.db, "quillon")).toEqual(["ZQUILL22", "TWINKEY2"]);
    });

    it("keeps the requested libraries, and orders records of the same key and score by the place of their library in the request", () => {
      using index = indexedFile(SEED);
      const twins = (libraryIDs: readonly number[]) =>
        items(index.db, '"quillon twins"', { libraryIDs }).records;
      expect({
        first: twins([1, 2]),
        second: twins([2, 1]),
        group: twins([2]),
        none: twins([]),
      }).toEqual({
        first: [
          ["TWINKEY2", 1],
          ["TWINKEY2", 2],
        ],
        second: [
          ["TWINKEY2", 2],
          ["TWINKEY2", 1],
        ],
        group: [["TWINKEY2", 2]],
        none: [],
      });
    });

    it("reads only the newest matches of the window, and says that it cut the answer when a match is older", () => {
      using index = indexedFile(SEED);
      const all = items(index.db, "kahneman", { window: 3 });
      const newest = items(index.db, "kahneman", { window: 2 });
      expect({
        all: [all.records.map(([key]) => key).toSorted(), all.cut],
        newest: [newest.records.map(([key]) => key).toSorted(), newest.cut],
      }).toEqual({
        all: [["GAZZZZZ2", "GAZZZZZ3", "GAZZZZZY"], false],
        newest: [["GAZZZZZ2", "GAZZZZZ3"], true],
      });
    });
  },
);
