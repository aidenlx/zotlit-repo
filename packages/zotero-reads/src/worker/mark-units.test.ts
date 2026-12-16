import type { SearchIndexState } from "#contract/rpc.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { connectClient } from "@zotlit/db/client/node";
import type { MarksRequest, SearchKind, UnitMarks } from "@zotlit/item-query";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { parseSearch } from "@zotlit/shared/search-string";

import { Connection, read } from "./connection.ts";
import {
  ItemSearch,
  layerAbsentItemSearch,
  layerFullTextItemSearch,
} from "./item-search.ts";
import { markUnits } from "./unit-search.ts";

import {
  FIXTURE_LIBRARY,
  indexedFile,
  layerFixtureItemSearch,
  withSearchTokenizer,
} from "#__fixtures__/full-text-search.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import {
  MARKED_ANNOTATIONS,
  MARKED_ANNOTATIONS_SEED,
  unitLibrarySeed,
} from "#__fixtures__/unit-library.ts";
import { DbUnavailable } from "#contract/rpc.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { layerSource } from "#desktop/source.ts";

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

const LONG_COMMENTS = [260, 261, 262] as const;

const LONG_SEED = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    ${LONG_COMMENTS.map((itemID) => `(${itemID}, 4, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'LONG${itemID}')`).join(", ")};
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    ${LONG_COMMENTS.map((itemID) => `(${itemID}, 101, 1, '', '${"tidal notes ".repeat(3500)}', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}')`).join(", ")};`;

const SMALL_CAPS = 270;
const SMALL_CAPS_TEXT =
  'mythologiques of <span style="font-variant:small-caps;">Lévi</span>-Strauss';

const SMALL_CAPS_SEED = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (${SMALL_CAPS}, 4, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'SMCAPS22');
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    (${SMALL_CAPS}, 101, 1, '', '${SMALL_CAPS_TEXT}', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}');`;

const SEED =
  unitLibrarySeed() + MARKED_ANNOTATIONS_SEED + LONG_SEED + SMALL_CAPS_SEED;

const KEYS: ReadonlyMap<
  number,
  { readonly key: string; readonly libraryID: number }
> = (() => {
  using db = new DatabaseSync(":memory:");
  createFixtureSchema(db);
  db.exec(SEED);
  return new Map(
    db
      .prepare("select itemID, key, libraryID from items")
      .all()
      .map(({ itemID, key, libraryID }) => [
        Number(itemID),
        { key: String(key), libraryID: Number(libraryID) },
      ]),
  );
})();

const PROSPECT_THEORY = 2;
const RESEARCH_METHODS = 3;
const THINKING_FAST = 1;
const QUILLON_COMMENT = 201;
const CHILD_NOTE = 301;
const NOTE_TEXT = "wharfage tolls & dues quay\nFees\n";
const { draw, colocated, repeated, twoFields } = MARKED_ANNOTATIONS;

type Unit = readonly [kind: SearchKind, itemID: number];

const request = (search: string, units: readonly Unit[]): MarksRequest => ({
  terms: parseSearch(search, []).terms,
  units: units.map(([kind, itemID]) => ({
    kind,
    itemID,
    ...KEYS.get(itemID)!,
  })),
});

const marksIn = (db: ZoteroDatabase, search: string, units: readonly Unit[]) =>
  markUnits((f) => read(db, f), request(search, units));

const ranged = (marks: readonly UnitMarks[]) =>
  marks.map(({ fields }) =>
    Object.fromEntries(
      fields.flatMap(({ field, ranges }) =>
        ranges.length === 0 ? [] : [[field, ranges]],
      ),
    ),
  );

const rangesIn = (db: ZoteroDatabase, search: string, units: readonly Unit[]) =>
  Effect.map(marksIn(db, search, units), (marks) => ranged(marks));

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the marks of a search${skip}`,
  () => {
    it.effect(
      "marks a word of 4 letters only where the text has that word, not a longer word that starts with it",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const marks = yield* rangesIn(index.db, "draw", [
            ["annotation", draw],
          ]);
          expect(marks).toEqual([{ comment: [[0, 4]] }]);
        }),
    );

    it.effect(
      "marks the longer words of the prefix term: the whole word drawn for drawn, and drawing for drawi",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          expect({
            drawn: yield* rangesIn(index.db, "drawn", [["annotation", draw]]),
            drawi: yield* rangesIn(index.db, "drawi", [["annotation", draw]]),
          }).toEqual({
            drawn: [{ comment: [[9, 14]] }],
            drawi: [{ comment: [[22, 29]] }],
          });
        }),
    );

    it.effect(
      "marks each term of the search in one field, the exact word for a term before the prefix term",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const marks = yield* rangesIn(index.db, "draw lines", [
            ["annotation", draw],
          ]);
          expect(marks).toEqual([
            {
              comment: [
                [0, 4],
                [15, 20],
              ],
            },
          ]);
        }),
    );

    it.effect(
      "marks a joined term in the text of its parts, such as selfattention in self-attention",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const marks = yield* rangesIn(index.db, '"selfattention"', [
            ["annotation", colocated],
          ]);
          expect(marks).toEqual([{ text: [[0, 14]] }]);
        }),
    );

    it.effect("marks a quoted phrase as one run", () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        const marks = yield* rangesIn(index.db, '"quillon notes"', [
          ["annotation", QUILLON_COMMENT],
        ]);
        expect(marks).toEqual([{ comment: [[0, 13]] }]);
      }),
    );

    it.effect(
      "marks a CJK term, and a CJK term that stands twice in a row as one range",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          expect({
            abstract: yield* rangesIn(index.db, "研究方法", [
              ["abstract", RESEARCH_METHODS],
            ]),
            twice: yield* rangesIn(index.db, "歴史", [
              ["annotation", repeated],
            ]),
          }).toEqual({
            abstract: [{ abstract: [[0, 4]] }],
            twice: [{ comment: [[0, 4]] }],
          });
        }),
    );

    it.effect(
      "marks each term in the field that has it, and gives each field of the item record that has text",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const [annotation, record] = yield* marksIn(
            index.db,
            "harbour tidal prospect kahneman",
            [
              ["annotation", twoFields],
              ["item", PROSPECT_THEORY],
            ],
          );
          expect({ annotation, record }).toEqual({
            annotation: {
              pageLabel: null,
              fields: [
                { field: "text", text: "harbour charts", ranges: [[0, 7]] },
                { field: "comment", text: "tidal notes", ranges: [[0, 5]] },
              ],
            },
            record: {
              pageLabel: null,
              fields: [
                {
                  field: "title",
                  text: "Prospect Theory: An Analysis of Decision under Risk",
                  ranges: [[0, 8]],
                },
                {
                  field: "creators",
                  text: "Daniel Kahneman; Amos Tversky",
                  ranges: [[7, 15]],
                },
                { field: "venue", text: "Econometrica", ranges: [] },
                { field: "year", text: "1979", ranges: [] },
              ],
            },
          });
        }),
    );

    it.effect(
      "marks a word of a child note in the text of the note, which has no tag, no entity and no link address",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const marks = yield* marksIn(index.db, "dues quay portolan", [
            ["note", CHILD_NOTE],
          ]);
          expect(marks).toEqual([
            {
              pageLabel: null,
              fields: [
                {
                  field: "note",
                  text: NOTE_TEXT,
                  ranges: [
                    [17, 21],
                    [22, 26],
                  ],
                },
              ],
            },
          ]);
        }),
    );

    it.effect(
      "marks no word inside the small-caps tag for a search of two terms, also where a span around a match reaches the tag",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const marks = yield* rangesIn(index.db, "caps strauss", [
            ["annotation", SMALL_CAPS],
          ]);
          const strauss = SMALL_CAPS_TEXT.indexOf("Strauss");
          expect(marks).toEqual([
            { comment: [[strauss, strauss + "Strauss".length]] },
          ]);
        }),
    );

    it.effect(
      "gives the page label of an annotation, and no field for a unit with no stored text",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const [labelled, missing] = yield* marksIn(index.db, "draw", [
            ["annotation", draw],
            ["abstract", THINKING_FAST],
          ]);
          expect({ pageLabel: labelled!.pageLabel, missing }).toEqual({
            pageLabel: "xii",
            missing: { pageLabel: null, fields: [] },
          });
        }),
    );

    it.effect(
      "gives no field for a unit whose itemID now belongs to an item with another key",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const marks = yield* markUnits((f) => read(index.db, f), {
            terms: parseSearch("tidal", []).terms,
            units: [
              {
                kind: "annotation",
                itemID: twoFields,
                key: "DRAWANN2",
                libraryID: 1,
              },
              {
                kind: "annotation",
                itemID: twoFields,
                key: "TIDEANN2",
                libraryID: 1,
              },
            ],
          });
          expect(ranged(marks)).toEqual([{}, { comment: [[0, 5]] }]);
          expect(marks[0]).toEqual({ pageLabel: null, fields: [] });
        }),
    );

    it.effect(
      "gives no field for a unit whose itemID and key now belong to an item of another library",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const units = [2, 1].map((libraryID) => ({
            kind: "annotation" as const,
            itemID: twoFields,
            key: "TIDEANN2",
            libraryID,
          }));
          const marks = yield* markUnits((f) => read(index.db, f), {
            terms: parseSearch("tidal", []).terms,
            units,
          });
          expect(ranged(marks)).toEqual([{}, { comment: [[0, 5]] }]);
          expect(marks[0]).toEqual({ pageLabel: null, fields: [] });
        }),
    );

    it.effect(
      "reads the marks in turns of at most 200 units and 100,000 characters times the number of terms, and a longer text in a turn of its own",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const turnsFor = (search: string, units: readonly Unit[]) => {
            let reads = 0;
            return Effect.map(
              markUnits(
                (f) => {
                  reads++;
                  return read(index.db, f);
                },
                request(search, units),
              ),
              () => reads - 2,
            );
          };
          const long = LONG_COMMENTS.map((itemID): Unit => [
            "annotation",
            itemID,
          ]);
          const short = (length: number) =>
            Array.from({ length }, (): Unit => ["annotation", twoFields]);
          expect({
            short: yield* turnsFor("tidal", short(200)),
            many: yield* turnsFor("tidal", short(201)),
            oneTerm: yield* turnsFor("tidal", long),
            twoTerms: yield* turnsFor("tidal notes", long),
            twoInAGroup: yield* turnsFor("tidal OR notes", long),
          }).toEqual({
            short: 1,
            many: 2,
            oneTerm: 2,
            twoTerms: 3,
            twoInAGroup: 3,
          });
        }),
    );

    it.effect(
      "marks each word of a group that the unit has, in each field",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          expect({
            both: yield* rangesIn(index.db, "tidal OR harbour", TIDAL),
            one: yield* rangesIn(index.db, "zzqx OR tidal", TIDAL),
            withAWord: yield* rangesIn(
              index.db,
              "charts (zzqx OR tidal)",
              TIDAL,
            ),
          }).toEqual({
            both: [{ text: [[0, 7]], comment: [[0, 5]] }],
            one: [{ comment: [[0, 5]] }],
            withAWord: [{ text: [[8, 14]], comment: [[0, 5]] }],
          });
        }),
    );

    it.effect("gives the marks of many units in the order of the request", () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        const units = Array.from({ length: 121 }, (_, place): Unit => [
          "annotation",
          place % 2 === 0 ? draw : twoFields,
        ]);
        const marks = yield* rangesIn(index.db, "tidal", units);
        expect(marks).toEqual(
          units.map(([, itemID]) =>
            itemID === twoFields ? { comment: [[0, 5]] } : {},
          ),
        );
      }),
    );

    it.effect("gives no marks when the terms cannot be read", () =>
      Effect.gen(function* () {
        const marks = yield* markUnits(
          () => Effect.fail(DbUnavailable.make({ message: "no tokenizer" })),
          request("tidal", [["annotation", twoFields]]),
        );
        expect(marks).toEqual([{ pageLabel: null, fields: [] }]);
      }),
    );
  },
);

const TIDAL: readonly Unit[] = [["annotation", twoFields]];
const TIDAL_MARKS = [{ comment: [[0, 5]] }];
const NO_MARKS = [{}];

const marksWith = (
  itemSearch: Layer.Layer<ItemSearch, never, Connection>,
  connection: Layer.Layer<Connection>,
) =>
  Effect.flatMap(Effect.service(ItemSearch), (searching) =>
    searching.marks(request("tidal", TIDAL)),
  ).pipe(
    Effect.map((marks) => ranged(marks)),
    Effect.provide(Layer.provide(itemSearch, connection)),
  );

const connectionOf = (
  db: ZoteroDatabase,
  state?: SearchIndexState,
  borrow: Connection["Service"]["borrow"] = Effect.succeed(db),
) =>
  Layer.succeed(Connection)(
    stubService<Connection["Service"]>("Connection", {
      borrow,
      searchIndex: state && {
        state: Effect.succeed(state),
        changes: Stream.empty,
      },
    }),
  );

const directory = mkdtempSync(join(tmpdir(), "zotlit-mark-units-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function localConfig(searchIndex: "loaded" | "missing" | null) {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  {
    using db = new DatabaseSync(databasePath);
    createFixtureSchema(db);
    db.exec(SEED);
  }
  return {
    ...fileConfig(databasePath, null),
    searchIndex:
      searchIndex === null
        ? null
        : {
            library:
              searchIndex === "loaded"
                ? FIXTURE_LIBRARY!
                : join(directory, "missing-library"),
            version: 1,
            path: join(databasePath, "..", "search.sqlite"),
          },
  };
}

const marksLocal = (searchIndex: "loaded" | "missing" | null) => {
  const config = localConfig(searchIndex);
  return marksWith(
    layerLocalItemSearch(config),
    layerSource({ initial: config }).pipe(Layer.provide(NodeFileSystem.layer)),
  );
};

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the marks of each ItemSearch layer${skip}`,
  () => {
    it.effect(
      "reads the marks of the online library, and none while its item index is unavailable or its connection fails",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const online = layerFullTextItemSearch({ slipTerms: 8 });
          expect({
            ready: yield* marksWith(
              online,
              connectionOf(index.db, { _tag: "Ready", updating: false }),
            ),
            incomplete: yield* marksWith(
              online,
              connectionOf(index.db, { _tag: "Incomplete", problem: "disk" }),
            ),
            failed: yield* marksWith(
              online,
              connectionOf(
                index.db,
                { _tag: "Ready", updating: false },
                Effect.fail(DbUnavailable.make({ message: "closed" })),
              ),
            ),
          }).toEqual({
            ready: TIDAL_MARKS,
            incomplete: TIDAL_MARKS,
            failed: NO_MARKS,
          });
        }),
    );

    it.effect(
      "reads the marks of the local Zotero database while its index builds, and none when the index fails to open or the Search Tokenizer is absent",
      () =>
        Effect.gen(function* () {
          expect({
            loaded: yield* marksLocal("loaded"),
            missing: yield* marksLocal("missing"),
            absent: yield* marksLocal(null),
          }).toEqual({
            loaded: TIDAL_MARKS,
            missing: NO_MARKS,
            absent: NO_MARKS,
          });
        }),
    );

    it.effect(
      "gives no marks when the local Zotero database cannot be read",
      () =>
        Effect.gen(function* () {
          const marks = yield* marksWith(
            layerLocalItemSearch(localConfig("loaded")),
            Layer.succeed(Connection)(
              stubService<Connection["Service"]>("Connection", {
                borrow: Effect.fail(DbUnavailable.make({ message: "closed" })),
                changes: Stream.empty,
              }),
            ),
          );
          expect(marks).toEqual(NO_MARKS);
        }),
    );

    it.effect("gives no marks with no Search Tokenizer", () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        const marks = yield* marksWith(
          layerAbsentItemSearch,
          connectionOf(index.db),
        );
        expect(marks).toEqual(NO_MARKS);
      }),
    );

    it.effect("reads the marks in the test fixture", () =>
      Effect.gen(function* () {
        using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
        withSearchTokenizer(sqlite);
        createFixtureSchema(sqlite);
        sqlite.exec(SEED);
        const marks = yield* marksWith(
          layerFixtureItemSearch,
          connectionOf(connectClient(sqlite)),
        );
        expect(marks).toEqual(TIDAL_MARKS);
      }),
    );
  },
);
