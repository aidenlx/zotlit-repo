import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  BULK_LIBRARY,
  bulkItemKey,
  seedBulkAnnotations,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";

import { scenarioDatabase } from "./__fixtures__/scenario-database.ts";
import type { AnnotationScanRow, ItemQueryReaderError } from "./index.ts";
import {
  ItemQueryDatabase,
  readItemAttachments,
  readItemAnnotations,
  readAttachmentAnnotations,
  readItemNotes,
} from "./index.ts";

it.effect(
  "reads the files and marks of a paper and of a standalone file in source order, excluding trash",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      const ids = (
        scenario.sqlite
          .prepare("select itemID from items where libraryID = 1")
          .all() as { itemID: number }[]
      ).map((row) => row.itemID);
      expect(
        (yield* run(readItemAttachments(ids))).map((row) => [
          row.key,
          row.parent?.key ?? null,
        ]),
      ).toEqual([
        ["PDF2LINK", "ART2FULL"],
        ["PDF2LIVE", "ART2FULL"],
        ["URL2LIVE", "ART2FULL"],
        ["WEB2LIVE", "ART2FULL"],
        ["PDF2SOLO", null],
      ]);
      const marks = [
        "ANN2LINK",
        "ANN2BAD2",
        "ANL2IMAG",
        "ANL2INK2",
        "ANL2UNDR",
        "ANL2TEXT",
        "ANN2HGHT",
        "ANN2NOTE",
        "ANN2IMAG",
        "ANN2INK2",
        "ANN2UNDR",
        "ANN2TEXT",
      ];
      expect(
        (yield* run(readItemAnnotations(ids))).map((row) => row.key),
      ).toEqual([...marks, "ANN2SOLO"]);
      const ofFiles = yield* run(readAttachmentAnnotations(ids));
      expect(ofFiles.map((row) => [row.key, row.parent?.key ?? null])).toEqual([
        ...[...marks.slice(6), ...marks.slice(0, 6)].map((key) => [
          key,
          "ART2FULL",
        ]),
        ["ANN2SOLO", null],
      ]);
    }),
);

it.effect("reads a long Relation List in keyset pages of 500 rows", () =>
  Effect.gen(function* () {
    const scenario = yield* scenarioDatabase();
    const { sqlite } = scenario;
    seedBulkLibrary(sqlite, 1);
    seedBulkAnnotations(sqlite, 1_001);
    const lookup = (key: string) =>
      (
        sqlite.prepare("select itemID from items where key = ?").get(key) as {
          itemID: number;
        }
      ).itemID;
    const paper = lookup(bulkItemKey(0));
    const pdf = lookup("BULKPDF2");
    const attachmentType = (
      sqlite
        .prepare(
          "select itemTypeID from itemTypesCombined where typeName = 'attachment'",
        )
        .get() as { itemTypeID: number }
    ).itemTypeID;
    const fileKeys = Array.from(
      { length: 499 },
      (_, index) => `FIL${bulkItemKey(index).slice(3)}`,
    );
    for (const key of fileKeys) {
      const itemID = Number(
        sqlite
          .prepare(
            "insert into items (itemTypeID, libraryID, key) values (?, ?, ?)",
          )
          .run(attachmentType, BULK_LIBRARY.libraryID, key).lastInsertRowid,
      );
      sqlite
        .prepare(
          "insert into itemAttachments (itemID, parentItemID, linkMode) values (?, ?, 1)",
        )
        .run(itemID, paper);
    }
    const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
      Effect.provideService(effect, ItemQueryDatabase, { client: scenario.db });
    const keys = (rows: readonly { key: string }[]) =>
      rows.map((row) => row.key);

    const marks = Array.from(
      { length: 1_001 },
      (_, index) => `ANN${bulkItemKey(index).slice(3)}`,
    );
    const pages = [
      marks.slice(0, 500),
      marks.slice(500, 1_000),
      marks.slice(1_000),
    ];
    const threePages = Effect.fnUntraced(function* <
      Row extends { key: string },
    >(
      read: (
        after?: Row,
      ) => Effect.Effect<Row[], ItemQueryReaderError, ItemQueryDatabase>,
    ) {
      const first = yield* run(read());
      const second = yield* run(read(first.at(-1)));
      const third = yield* run(read(second.at(-1)));
      return [first, second, third].map(keys);
    });
    const ofPaper = yield* threePages<AnnotationScanRow>((after) =>
      readItemAnnotations([paper], after),
    );
    expect(ofPaper).toEqual(pages);
    const ofPdf = yield* threePages<AnnotationScanRow>((after) =>
      readAttachmentAnnotations([pdf], after),
    );
    expect(ofPdf).toEqual(pages);

    const files = yield* run(readItemAttachments([paper]));
    expect(keys(files)).toEqual(["BULKPDF2", ...fileKeys]);
    const itemAttachments = yield* run(
      readItemAttachments([paper], files.at(-1)),
    );
    expect(itemAttachments).toEqual([]);
  }),
);

it.effect("reads a paper's Child Notes in keyset pages of 500 rows", () =>
  Effect.gen(function* () {
    const scenario = yield* scenarioDatabase();
    const { sqlite } = scenario;
    seedBulkLibrary(sqlite, 1);
    const paper = (
      sqlite
        .prepare("select itemID from items where key = ?")
        .get(bulkItemKey(0)) as { itemID: number }
    ).itemID;
    const noteType = (
      sqlite
        .prepare(
          "select itemTypeID from itemTypesCombined where typeName = 'note'",
        )
        .get() as { itemTypeID: number }
    ).itemTypeID;
    const noteKeys = Array.from(
      { length: 501 },
      (_, index) => `NOT${bulkItemKey(index).slice(3)}`,
    );
    for (const key of noteKeys) {
      const itemID = Number(
        sqlite
          .prepare(
            "insert into items (itemTypeID, libraryID, key) values (?, ?, ?)",
          )
          .run(noteType, BULK_LIBRARY.libraryID, key).lastInsertRowid,
      );
      sqlite
        .prepare(
          "insert into itemNotes (itemID, parentItemID, note, title) values (?, ?, '', ?)",
        )
        .run(itemID, paper, key);
    }
    const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
      Effect.provideService(effect, ItemQueryDatabase, { client: scenario.db });
    const keys = (rows: readonly { key: string }[]) =>
      rows.map((row) => row.key);

    const first = yield* run(readItemNotes([paper]));
    const second = yield* run(readItemNotes([paper], first.at(-1)));
    expect([keys(first), keys(second)]).toEqual([
      noteKeys.slice(0, 500),
      noteKeys.slice(500),
    ]);
  }),
);
