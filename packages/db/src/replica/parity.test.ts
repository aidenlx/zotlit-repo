import type { ZoteroDatabase } from "#client/database.ts";
import type { ChildNote } from "#queries/notes.ts";
import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { WebApiLibraryExport } from "@zotlit/db-testing/web-api";
import { sql } from "@zotlit/sqlite";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";

import type { ParityPair, ReplicaClient } from "./__fixtures__/parity.ts";
import {
  CITATION_KEYS,
  openParityPair,
  PARITY_LEAVES_OUT,
  PARITY_LEAVES_OUT_SENTINELS,
  PARITY_USER,
  openNodeReplica,
} from "./__fixtures__/parity.ts";
import type { WaveReport } from "./writer.ts";

import {
  readLibraryCitekeys,
  readLibraryItems,
} from "#__fixtures__/library-reads.ts";
import {
  ItemQueryDatabase,
  readActivitySignals,
  readAnnotationScanPage,
  readAttachmentAnnotations,
  readAttachmentScanPage,
  readItemAnnotations,
  readItemAttachments,
  readScanPage,
  readTaggedPapers,
} from "#item-query/index.ts";
import {
  buildNoteContextFromSource,
  fetchNoteSource,
} from "#lib/context/note-context.ts";
import { getZoteroIdentity } from "#queries/account.ts";
import { getAnnotViewAttachments } from "#queries/annot-view.ts";
import {
  getAnnotationParentKeys,
  getAnnotationsByKey,
  getAnnotationsByParents,
} from "#queries/annotations.ts";
import {
  getAttachmentByKey,
  getAttachmentFile,
  getAttachmentsByKey,
  getAttachmentsByParents,
} from "#queries/attachments.ts";
import {
  getIndexedItemIDsByCollection,
  getNoteItemIDsByCollection,
  getNoteItemIDsByLibrary,
} from "#queries/batch-scope.ts";
import { getCollectionNodesByLibrary } from "#queries/collections.ts";
import { getIndexedItemRowsRange } from "#queries/index-items.ts";
import { getItemDisplayRefsByIDs } from "#queries/item-ref.ts";
import { getRelatedKeysByItemID } from "#queries/item-relations.ts";
import { getItemsByKey } from "#queries/items.ts";
import { getLibraries } from "#queries/libraries.ts";
import { getChildNotesByParentIDs, getNotesByKey } from "#queries/notes.ts";
import { getSearchHitItems } from "#queries/search-hit-items.ts";
import { getAllTagNames, getLibraryTagNames } from "#queries/tags.ts";
import { serializeTemplateData } from "#template-data/index.ts";

interface Side {
  readonly db: ZoteroDatabase;
  readonly items: Map<number, string>;
  readonly itemIDs: Map<string, number>;
  readonly libraries: Map<number, string>;
  readonly libraryIDs: Map<string, number>;
  readonly collections: Map<number, string>;
}

function describeSide(db: ZoteroDatabase): Side {
  const libraries = new Map(
    db
      .all<{ libraryID: number; groupID: number | null }>(
        sql`select l.libraryID, g.groupID from libraries l left join groups g using (libraryID)`,
      )
      .map((row) => [
        Number(row.libraryID),
        row.groupID === null ? "user" : `group:${Number(row.groupID)}`,
      ]),
  );
  const items = new Map(
    db
      .all<{ itemID: number; libraryID: number; key: string }>(
        sql`select itemID, libraryID, key from items`,
      )
      .map((row) => [
        Number(row.itemID),
        `${libraries.get(Number(row.libraryID))}/${row.key}`,
      ]),
  );
  const collections = new Map(
    db
      .all<{ collectionID: number; libraryID: number; key: string }>(
        sql`select collectionID, libraryID, key from collections`,
      )
      .map((row) => [
        Number(row.collectionID),
        `${libraries.get(Number(row.libraryID))}/collections/${row.key}`,
      ]),
  );
  return {
    db,
    items,
    itemIDs: new Map([...items].map(([id, key]) => [key, id])),
    libraries,
    libraryIDs: new Map([...libraries].map(([id, ref]) => [ref, id])),
    collections,
  };
}

const LOCAL_ID_FIELDS = new Set(["tagID", "creatorID", "valueID"]);

const KEPT_ID_FIELDS = new Set([
  "groupID",
  "itemTypeID",
  "fieldID",
  "creatorTypeID",
  "userID",
]);

function byKey(side: Side, value: unknown, field?: string): unknown {
  const id = (map: Map<number, string>, raw: unknown) =>
    raw === null || raw === undefined
      ? raw
      : (map.get(Number(raw)) ?? `missing:${JSON.stringify(raw)}`);
  if (field === "itemID" || field === "parentItemID" || field === "parentID") {
    return id(side.items, value);
  }
  if (field === "libraryID") return id(side.libraries, value);
  if (field === "collectionID" || field === "parentCollectionID") {
    return id(side.collections, value);
  }
  if (
    field?.endsWith("ID") &&
    !KEPT_ID_FIELDS.has(field) &&
    typeof value === "number"
  ) {
    if (!LOCAL_ID_FIELDS.has(field))
      throw new Error(`no key for the ID field ${field}`);
    return "local";
  }
  if (value instanceof Temporal.Instant) return value.toString();
  if (value instanceof Map) {
    const entries: [unknown, unknown][] = [...value];
    return entries.map(([key, entry]) => [
      typeof key === "number" ? id(side.items, key) : key,
      byKey(side, entry),
    ]);
  }
  if (Array.isArray(value)) return value.map((entry) => byKey(side, entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        byKey(side, entry, key),
      ]),
    );
  }
  return value;
}

let desktop: Side;
let replica: Side;
let exported: WebApiLibraryExport[];
let applied: WaveReport[];

let pair: ParityPair;

const require = createRequire(import.meta.url);
const sqliteWasm = await loadSqliteWasm({
  wasm: readFileSync(require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")),
  storage: "memory",
});

function openWasmReplica(): ReplicaClient {
  const database = sqliteWasm.open({ file: "/replica.sqlite" });
  return { db: database.db, close: () => database.close() };
}

const LIBRARIES = ["user", "group:4815"] as const;
const lib = (side: Side, ref: string) => side.libraryIDs.get(ref)!;
const keysOf = (side: Side, ref: string, where: string) =>
  side.db
    .all<{ key: string }>(
      sql`select key from items where libraryID = ${lib(side, ref)} and ${sql.raw(where)} order by key`,
    )
    .map((row) => row.key);
const idsOf = (side: Side, ref: string, where: string) =>
  keysOf(side, ref, where).map((key) => side.itemIDs.get(`${ref}/${key}`)!);
const ITEM_TYPE = (name: string) =>
  `itemTypeID = (select itemTypeID from itemTypesCombined where typeName = '${name}')`;

const indexedRows = (side: Side, ref: string) =>
  getIndexedItemRowsRange(side.db, lib(side, ref), {
    from: 0,
    to: Math.max(...side.items.keys()) + 1,
  }).toSorted((a, b) => a.key.localeCompare(b.key));

function readAll(side: Side): Record<string, unknown> {
  const reads: Record<string, unknown> = {
    libraries: getLibraries(side.db),
    identity: (({ userID, username }) => ({ userID, username }))(
      getZoteroIdentity(side.db),
    ),
    annotView: getAnnotViewAttachments(side.db, "ART2FULL", 1),
    tags: getAllTagNames(side.db),
    relations: getRelatedKeysByItemID(
      side.db,
      side.itemIDs.get("user/ART2FULL")!,
    ),
  };
  for (const ref of LIBRARIES) {
    const id = lib(side, ref);
    const all = idsOf(side, ref, "1");
    const keys = keysOf(side, ref, "1");
    const annotations = keysOf(side, ref, ITEM_TYPE("annotation"));
    reads[ref] = {
      items: readLibraryItems(side.db, id),
      itemsByKey: getItemsByKey(side.db, keys, { libraryID: id }),
      searchHits: getSearchHitItems(side.db, all),
      citekeys: readLibraryCitekeys(side.db, id),
      indexedRows: indexedRows(side, ref),
      annotations: getAnnotationsByKey(side.db, annotations, id),
      annotationParents: getAnnotationParentKeys(side.db, annotations, id),
      annotationsByParent: getAnnotationsByParents(
        side.db,
        idsOf(side, ref, ITEM_TYPE("attachment")),
      ),
      attachments: getAttachmentsByKey(
        side.db,
        id,
        keysOf(side, ref, ITEM_TYPE("attachment")),
      ),
      attachmentsByParents: getAttachmentsByParents(side.db, all),
      files: keysOf(side, ref, ITEM_TYPE("attachment")).map((key) => [
        key,
        getAttachmentFile(side.db, id, key),
      ]),
      notes: getNotesByKey(side.db, id, keysOf(side, ref, ITEM_TYPE("note"))),
      childNotes: getChildNotesByParentIDs(side.db, all),
      noteIDs: getNoteItemIDsByLibrary(side.db, id).map((itemID) =>
        side.items.get(itemID),
      ),
      collections: getCollectionNodesByLibrary(side.db, id),
      tags: getLibraryTagNames(side.db, id),
      displayRefs: getItemDisplayRefsByIDs(side.db, all),
      noteSources: readLibraryItems(side.db, id).map((item) =>
        fetchNoteSource(side.db, item, {
          username: PARITY_USER.username,
        }),
      ),
    };
  }
  for (const collectionKey of ["CL2THSIS", "CL2TCHNG"]) {
    reads[collectionKey] = [
      getIndexedItemIDsByCollection,
      getNoteItemIDsByCollection,
    ].map((read) =>
      read(side.db, { libraryID: 1, collectionKey }).map((itemID) =>
        side.items.get(itemID),
      ),
    );
  }
  const answers: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(
    byKey(side, reads) as Record<string, unknown>,
  )) {
    if (!(LIBRARIES as readonly string[]).includes(name)) answers[name] = value;
    else
      for (const [reader, answer] of Object.entries(
        value as Record<string, unknown>,
      ))
        answers[`${name} ${reader}`] = answer;
  }
  return answers;
}

function expectSameReads(
  actual: Record<string, unknown>,
  expected: Record<string, unknown>,
  context = "",
): void {
  expect(Object.keys(actual)).toEqual(Object.keys(expected));
  for (const [name, answer] of Object.entries(expected))
    expect(actual[name], `${context}${name}`).toEqual(answer);
}

describe("the columns that the replica fills differently from the client", () => {
  it("reach no reader output", () => {
    using local = openParityPair();
    const before = readAll(describeSide(local.replica.db));
    for (const [column, sentinel] of Object.entries(
      PARITY_LEAVES_OUT_SENTINELS,
    )) {
      const [table, name] = column.split(".") as [string, string];
      const changed = local.replica.db.run(
        sql`update ${sql.identifier(table)} set ${sql.identifier(name)} = ${sentinel}`,
      );
      expect(
        Number((changed as { changes: number }).changes),
        column,
      ).toBeGreaterThan(0);
      expectSameReads(
        readAll(describeSide(local.replica.db)),
        before,
        `${column}: `,
      );
    }
  });

  it("names every column of the parity list that has one", () => {
    expect(
      Object.keys(PARITY_LEAVES_OUT).filter((entry) => entry.includes(".")),
    ).toEqual(Object.keys(PARITY_LEAVES_OUT_SENTINELS));
  });
});

function templateData(side: Side): unknown[] {
  const annotation = {
    filePath: () => null,
    fileLink: () => () => null,
    annotationImageLink: () => null,
    authorsShort: () => "",
  };
  const resolvers = {
    item: {
      notePath: () => null,
      noteLink: () => null,
      authorsShort: () => "",
    },
    annotation,
    resolveChildNote: ({ key, indexedKey, title }: ChildNote) => ({
      key,
      indexedKey,
      title,
      noteLink: () => "",
    }),
  };
  return LIBRARIES.flatMap((ref) =>
    readLibraryItems(side.db, lib(side, ref)).map((item) =>
      serializeTemplateData(
        buildNoteContextFromSource(fetchNoteSource(side.db, item), resolvers),
        "note",
      ),
    ),
  );
}

describe("the template data under each Library Source", () => {
  it("is the same when the two databases number a library differently", () => {
    using local = openParityPair({
      seed: (sqlite) => {
        sqlite.exec("pragma foreign_keys = off");
        for (const table of ["libraries", "groups", "items", "collections"])
          sqlite.exec(`update ${table} set libraryID = 40 where libraryID = 2`);
      },
    });
    const desktop = describeSide(local.desktop.db);
    const replica = describeSide(local.replica.db);
    expect(lib(desktop, "group:4815")).not.toBe(lib(replica, "group:4815"));
    const read = templateData(desktop);
    expect(read.length).toBeGreaterThan(5);
    expect(templateData(replica)).toEqual(read);
  });
});

describe("the replica built from Web API records of the scenario database, on sqlite-wasm", () => {
  it("stores each exported record and gives the same answer from each reader", () => {
    using local = openParityPair({ openReplica: openWasmReplica });
    expect(
      local.results.flatMap((result) => [...result.pending, ...result.skipped]),
    ).toEqual([]);
    expectSameReads(
      readAll(describeSide(local.replica.db)),
      readAll(describeSide(local.desktop.db)),
    );
  });
});

describe("the replica built from Web API records of the scenario database, on node:sqlite", () => {
  beforeAll(() => {
    pair = openParityPair({ openReplica: openNodeReplica });
    desktop = describeSide(pair.desktop.db);
    replica = describeSide(pair.replica.db);
    exported = [...pair.records];
    applied = [...pair.results];
  });

  afterAll(() => pair?.[Symbol.dispose]());

  it("stores each exported record", () => {
    const records = exported.flatMap((library) =>
      library.items.map((item) => item.key),
    );
    expect(records.length).toBe(43);
    expect(
      applied.flatMap((result) => [...result.pending, ...result.skipped]),
    ).toEqual([]);
    expect(
      applied.reduce((written, result) => written + result.written, 0),
    ).toBe(records.length + 7);
  });

  it("gives the same answer from each reader", () => {
    expectSameReads(readAll(replica), readAll(desktop));
  });

  it("gives the citation key of an item, a key of digits included", () => {
    for (const [key, libraryID, citationKey] of CITATION_KEYS) {
      const ref = libraryID === 1 ? "user" : "group:4815";
      for (const side of [desktop, replica])
        expect(
          readLibraryCitekeys(side.db, lib(side, ref)).find(
            (row) => row.key === key,
          )?.citekey,
        ).toBe(citationKey);
    }
  });

  it("gives the same answer for each key and each collection, one at a time", () => {
    const sameSize = (read: (side: Side) => unknown) => {
      const expected = byKey(desktop, read(desktop));
      expect(byKey(replica, read(replica))).toEqual(expected);
      return Array.isArray(expected) ? expected.length : expected ? 1 : 0;
    };
    const answers: Record<string, number> = {};
    for (const ref of LIBRARIES) {
      const each = (
        kind: string,
        reads: Record<string, (side: Side, key: string) => unknown>,
      ) => {
        for (const [name, read] of Object.entries(reads)) {
          answers[`${ref} ${name}`] = keysOf(desktop, ref, kind).reduce(
            (total, key) => total + sameSize((side) => read(side, key)),
            0,
          );
        }
      };
      each(ITEM_TYPE("annotation"), {
        annotations: (side, key) =>
          getAnnotationsByKey(side.db, [key], lib(side, ref)),
        annotationParents: (side, key) =>
          getAnnotationParentKeys(side.db, [key], lib(side, ref)),
      });
      each(ITEM_TYPE("attachment"), {
        attachment: (side, key) =>
          getAttachmentByKey(side.db, key, lib(side, ref)),
        attachments: (side, key) =>
          getAttachmentsByKey(side.db, lib(side, ref), [key]),
        file: (side, key) => getAttachmentFile(side.db, lib(side, ref), key),
      });
      each(ITEM_TYPE("note"), {
        notes: (side, key) => getNotesByKey(side.db, lib(side, ref), [key]),
      });
      const collectionKeys = desktop.db
        .all<{ key: string }>(
          sql`select key from collections where libraryID = ${lib(desktop, ref)} order by key`,
        )
        .map((row) => row.key);
      for (const [name, read] of [
        ["collection items", getIndexedItemIDsByCollection],
        ["collection notes", getNoteItemIDsByCollection],
      ] as const)
        answers[`${ref} ${name}`] = collectionKeys.reduce(
          (total, collectionKey) =>
            total +
            sameSize((side) =>
              read(side.db, {
                libraryID: lib(side, ref),
                collectionKey,
              }).map((id) => side.items.get(id)),
            ),
          0,
        );
    }
    expect(answers).toEqual({
      "user annotations": 14,
      "user annotationParents": 14,
      "user attachment": 8,
      "user attachments": 8,
      "user file": 3,
      "user notes": 1,
      "user collection items": 7,
      "user collection notes": 3,
      "group:4815 annotations": 1,
      "group:4815 annotationParents": 1,
      "group:4815 attachment": 1,
      "group:4815 attachments": 1,
      "group:4815 file": 1,
      "group:4815 notes": 1,
      "group:4815 collection items": 1,
      "group:4815 collection notes": 0,
    });
  });

  effectIt.effect.each([
    ["user", 37, 6] as const,
    ["group:4815", 6, 2] as const,
  ])(
    "gives the same activity signals for each item of the %s library",
    ([ref, count, withChildren]) =>
      Effect.gen(function* () {
        const signals = (side: Side) =>
          readActivitySignals(idsOf(side, ref, "1")).pipe(
            Effect.provideService(ItemQueryDatabase, { client: side.db }),
          );
        const expected = yield* signals(desktop);
        const actual = yield* signals(replica);
        expect(byKey(replica, actual)).toEqual(byKey(desktop, expected));
        expect(expected.size).toBe(count);
        expect(
          [...expected.values()].filter(
            (row) =>
              row.read !== null || row.note !== null || row.annotation !== null,
          ),
        ).toHaveLength(withChildren);
      }),
  );

  effectIt.effect(
    "gives the same rows and Relation Lists to the three Query Datasets, a standalone file included",
    () =>
      Effect.gen(function* () {
        const read = (side: Side, ref: string) =>
          Effect.gen(function* () {
            const page = { libraryID: lib(side, ref), afterItemID: 0 };
            const items = yield* readScanPage(page);
            const attachments = yield* readAttachmentScanPage(page);
            const annotations = yield* readAnnotationScanPage(page);
            const tops = items.map(({ itemID }) => itemID);
            const files = attachments.map(({ itemID }) => itemID);
            return Object.fromEntries(
              Object.entries({
                items,
                attachments,
                annotations,
                filesOfItems: yield* readItemAttachments(tops),
                marksOfItems: yield* readItemAnnotations(tops),
                marksOfFiles: yield* readAttachmentAnnotations(files),
              }).map(([name, rows]) => [
                name,
                rows
                  .map((row) => ({
                    key: row.key,
                    itemType: row.itemType,
                    parent: ("parent" in row && row.parent?.key) || null,
                  }))
                  .toSorted((a, b) => a.key.localeCompare(b.key)),
              ]),
            );
          }).pipe(
            Effect.provideService(ItemQueryDatabase, { client: side.db }),
          );
        for (const ref of LIBRARIES) {
          const rows = yield* read(desktop, ref);
          const ofReplica = yield* read(replica, ref);
          expect(ofReplica, ref).toEqual(rows);
          if (ref !== "user") continue;
          const solo = {
            key: "PDF2SOLO",
            itemType: "attachment",
            parent: null,
          };
          expect(rows.items).toContainEqual(solo);
          expect(rows.attachments).toContainEqual(solo);
          expect(rows.filesOfItems).toContainEqual(solo);
        }
      }),
  );

  effectIt.effect("gives the same papers for a tag of their records", () =>
    Effect.gen(function* () {
      for (const side of [desktop, replica]) {
        const papers = yield* readTaggedPapers({
          libraryID: lib(side, "user"),
          name: "method",
          budget: 100,
        }).pipe(Effect.provideService(ItemQueryDatabase, { client: side.db }));
        expect(
          papers!.map((itemID) => side.items.get(itemID)!).toSorted(),
        ).toEqual(["user/ART2FULL", "user/PDF2SOLO", "user/TRS2SHED"]);
      }
    }),
  );
});
