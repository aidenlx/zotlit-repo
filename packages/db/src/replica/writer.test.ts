import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";
import { setLibraryLogSink } from "@zotlit/shared/logging";
import type { LibraryLogRecord } from "@zotlit/shared/logging";
import { sql } from "@zotlit/sqlite";
import type {
  Collection as WebApiCollection,
  Creator as WebApiCreator,
  Group as WebApiGroup,
  Item as WebApiItem,
  ItemData as WebApiItemData,
} from "@zotlit/zotero-api";
import golden from "@zotlit/zotero-api/fixtures/web-api-public-group.json" with { type: "json" };
import sandbox from "@zotlit/zotero-api/fixtures/web-api-sandbox-user.json" with { type: "json" };

import { openNodeReplica } from "./__fixtures__/parity.ts";
import { replicaViolations } from "./__fixtures__/replica-invariants.ts";
import { installStatementMeter } from "./__fixtures__/statement-meter.ts";
import { writeRecords } from "./__fixtures__/write-records.ts";
import { createReplica } from "./create.ts";
import {
  findItemID,
  findItemKey,
  findLibraryID,
  upsertGroupLibrary,
} from "./libraries.ts";
import { REPLICA_INDEX_DDL } from "./schema.ts";
import { WAVE_SIZE } from "./wave.ts";
import { drain, emptyReport, ReplicaWriter } from "./writer.ts";

import { connectClient } from "#desktop/node-client.ts";
import {
  getAttachmentByKey,
  getAttachmentFile,
  getAttachmentsByKey,
} from "#queries/attachments.ts";
import { getItemsByLibrary } from "#queries/items.ts";

const GROUP = golden.group as WebApiGroup;
const GOLDEN_COLLECTIONS = golden.collections as WebApiCollection[];
const GOLDEN_ITEMS = golden.items as WebApiItem[];

afterEach(() => setLibraryLogSink(undefined));

function openReplica(foreignKeys = false) {
  const { sqlite, db } = openNodeReplica({ foreignKeys });
  createReplica(db);
  for (const statement of REPLICA_INDEX_DDL) sqlite.exec(statement);
  return { sqlite, db };
}

function fieldsOf(sqlite: DatabaseSync, libraryID: number, key: string) {
  return Object.fromEntries(
    (
      sqlite
        .prepare(
          `select f.fieldName, v.value from items i join itemData d using (itemID)
          join fieldsCombined f using (fieldID) join itemDataValues v using (valueID)
          where i.libraryID = ? and i.key = ?`,
        )
        .all(libraryID, key) as { fieldName: string; value: string }[]
    ).map((row) => [row.fieldName, row.value]),
  );
}

function scenarioRecords(withoutMeta = false) {
  using desktop = openScenarioDatabase(connectClient, { annotations: true });
  desktop.sqlite.exec(
    `update itemNotes set note = '<div class="zotero-note znv1">' || note || '</div>'`,
  );
  return exportWebApiLibraries(desktop.sqlite, {
    userID: 7654321,
    username: "reader",
    withoutMeta,
  });
}

function applyScenario(
  db: ReturnType<typeof openReplica>["db"],
  withoutMeta = false,
  now?: Temporal.Instant,
) {
  const results = [];
  for (const library of scenarioRecords(withoutMeta)) {
    const libraryID = library.group ? upsertGroupLibrary(db, library.group) : 1;
    results.push(
      writeRecords(
        db,
        {
          libraryID,
          collections: library.collections,
          items: library.items,
        },
        now === undefined ? {} : { now },
      ),
    );
  }
  return results;
}

const DUMPED_TABLES = [
  "items",
  "itemData",
  "itemDataValues",
  "creators",
  "itemCreators",
  "tags",
  "itemTags",
  "itemRelations",
  "relationPredicates",
  "collections",
  "collectionItems",
  "deletedItems",
  "deletedCollections",
  "itemNotes",
  "itemAttachments",
  "itemAnnotations",
  "groupItems",
  "users",
  "libraries",
  "groups",
];

const BY_CONTENT: Readonly<Record<string, string>> = {
  itemDataValues: "select value from itemDataValues order by value",
  itemData:
    "select itemID, fieldID, value from itemData join itemDataValues using (valueID) order by 1, 2",
  creators:
    "select firstName, lastName, fieldMode from creators order by lastName, firstName, fieldMode",
  itemCreators:
    "select itemID, orderIndex, creatorTypeID, firstName, lastName, fieldMode from itemCreators join creators using (creatorID) order by 1, 2",
};

function dump(sqlite: DatabaseSync) {
  return Object.fromEntries(
    DUMPED_TABLES.map((table) => [
      table,
      sqlite
        .prepare(BY_CONTENT[table] ?? `select * from ${table} order by 1, 2`)
        .all(),
    ]),
  );
}

installStatementMeter();

describe("records of a real Web API library", () => {
  it("stores the public group's records as the Zotero client does", () => {
    const { sqlite, db } = openReplica();
    const libraryID = upsertGroupLibrary(db, GROUP);
    expect(libraryID).toBe(2);
    expect(findLibraryID(db, { type: "group", groupID: 4603023 })).toBe(2);
    expect(upsertGroupLibrary(db, GROUP)).toBe(2);
    expect(sqlite.prepare("select * from groups").all()).toEqual([
      {
        groupID: 4603023,
        libraryID: 2,
        name: "zoterro testing",
        description: "",
        version: 2,
      },
    ]);

    const result = writeRecords(db, {
      libraryID,
      collections: GOLDEN_COLLECTIONS,
      items: [...GOLDEN_ITEMS].reverse(),
    });
    expect(result).toEqual({
      written: 3,
      removed: 0,
      pending: [],
      skipped: [],
    });

    expect(fieldsOf(sqlite, libraryID, "KC6WFG78")).toEqual({
      title: "Zotero Web API Documentation",
      abstractNote: "dev:web api:v3:basics",
      websiteTitle: "Zotero Documentation",
      date: "2021-11-05 2021/11/05 05:49",
      citationKey: "ZoteroWebAPI2021",
      url: "https://www.zotero.org/support/dev/web_api/v3/basics",
      accessDate: "2022-02-20 20:28:20",
      language: "en",
    });
    expect(
      sqlite
        .prepare(
          "select itemTypeID, dateAdded, dateModified, clientDateModified, version, synced from items where key = 'KC6WFG78'",
        )
        .get(),
    ).toEqual({
      itemTypeID: 40,
      dateAdded: "2022-02-20 20:28:23",
      dateModified: "2022-03-01 11:37:10",
      clientDateModified: "2022-03-01 11:37:10",
      version: 12,
      synced: 1,
    });
    expect(
      sqlite
        .prepare(
          "select c.collectionName, c.parentCollectionID, c.version, ci.orderIndex from collections c join collectionItems ci using (collectionID)",
        )
        .all(),
    ).toEqual([
      {
        collectionName: "with_robust_links",
        parentCollectionID: null,
        version: 7,
        orderIndex: 0,
      },
    ]);
    expect(
      sqlite
        .prepare(
          "select u.name, g.createdByUserID, g.lastModifiedByUserID from groupItems g join users u on u.userID = g.createdByUserID order by g.itemID",
        )
        .all(),
    ).toEqual([
      {
        name: "Group Member",
        createdByUserID: 1000001,
        lastModifiedByUserID: null,
      },
      {
        name: "Group Member",
        createdByUserID: 1000001,
        lastModifiedByUserID: null,
      },
    ]);

    expect(fieldsOf(sqlite, libraryID, "QK48VF5T")).toEqual({
      title: "Robust Link",
      accessDate: "2022-02-22 16:13:33",
      url: "https://www.zotero.org/support/dev/web_api/v3/basics",
    });
    const attachmentID = findItemID(db, libraryID, "QK48VF5T")!;
    expect(findItemKey(db, attachmentID)).toEqual({
      libraryID,
      key: "QK48VF5T",
    });
    expect(
      sqlite
        .prepare(
          "select parentItemID, linkMode, contentType, charsetID, path, lastRead from itemAttachments where itemID = ?",
        )
        .get(attachmentID),
    ).toEqual({
      parentItemID: findItemID(db, libraryID, "KC6WFG78"),
      linkMode: 3,
      contentType: null,
      charsetID: null,
      path: null,
      lastRead: null,
    });
    const note = sqlite
      .prepare(
        "select parentItemID, note, title from itemNotes where itemID = ?",
      )
      .get(attachmentID) as { parentItemID: null; note: string; title: string };
    expect(note.parentItemID).toBeNull();
    expect(
      note.note.startsWith('<div class="zotero-note znv1">Original URL: <a'),
    ).toBe(true);
    expect(note.note.endsWith("<br></div>")).toBe(true);
    expect(note.title).toBe(
      "Original URL: https://www.zotero.org/support/dev/web_a... Memento URL: https://web.archive.org/web/202202202028...Step 1",
    );
  });
});

function recordedItems(records: readonly object[]): WebApiItem[] {
  return records as WebApiItem[];
}

function withNumericName<T extends { name: string }>(record: T): T {
  Reflect.set(record, "name", 5);
  return record;
}

describe("records of a real personal library", () => {
  const SANDBOX_ITEMS = recordedItems(sandbox.items);

  it("stores a note, an annotation, attachments and creators of a sandbox library as the Zotero client does", () => {
    const { sqlite, db } = openReplica();
    const result = writeRecords(db, {
      libraryID: 1,
      items: [...SANDBOX_ITEMS].reverse(),
    });
    expect([...result.pending, ...result.skipped]).toEqual([]);
    expect(result.written).toBe(SANDBOX_ITEMS.length);
    expect(
      db
        .all<{ key: string }>(sql`select key from items where libraryID = 1`)
        .map((row) => row.key)
        .toSorted(),
    ).toEqual(SANDBOX_ITEMS.map((item) => item.key).toSorted());
    const id = (key: string) => findItemID(db, 1, key)!;

    expect(
      ["SBX23456", "SBXNPQRS", "SBX45678", "SBXBCDEF", "SBXIJKLM"].map(
        (key) => fieldsOf(sqlite, 1, key).date,
      ),
    ).toEqual([
      "2011-01-00 2011-01",
      "2017-02-15 2017 Feb 15",
      "2011-00-00 2011",
      "2010-00-00 2010",
      "2022-05-31 2022-5-31",
    ]);
    expect(fieldsOf(sqlite, 1, "SBX45678")).toMatchObject({
      bookTitle: "Encyclopedia of operations research and management science",
      extra: "tex.mendeley-tags: invented-topic",
    });
    expect(fieldsOf(sqlite, 1, "SBX23456").pages).toBe("62–89");

    expect(
      sqlite
        .prepare(
          `select i.key, c.firstName, c.lastName, c.fieldMode, t.creatorType, ic.orderIndex
          from itemCreators ic join items i using (itemID) join creators c using (creatorID)
          join creatorTypes t using (creatorTypeID) where i.key in ('SBX23456', 'SBX45678', 'SBXBCDEF')
          order by i.key, ic.orderIndex`,
        )
        .all(),
    ).toEqual([
      {
        key: "SBX23456",
        firstName: "David A.",
        lastName: "Hensher",
        fieldMode: 0,
        creatorType: "author",
        orderIndex: 0,
      },
      {
        key: "SBX23456",
        firstName: "Andrew T.",
        lastName: "Collins",
        fieldMode: 0,
        creatorType: "author",
        orderIndex: 1,
      },
      {
        key: "SBX45678",
        firstName: "G.P.",
        lastName: "Richardson",
        fieldMode: 0,
        creatorType: "author",
        orderIndex: 0,
      },
      {
        key: "SBX45678",
        firstName: "Saul",
        lastName: "Gass",
        fieldMode: 0,
        creatorType: "editor",
        orderIndex: 1,
      },
      {
        key: "SBX45678",
        firstName: "Carl",
        lastName: "Harris",
        fieldMode: 0,
        creatorType: "editor",
        orderIndex: 2,
      },
      {
        key: "SBXBCDEF",
        firstName: "",
        lastName: "ITS",
        fieldMode: 1,
        creatorType: "author",
        orderIndex: 0,
      },
      {
        key: "SBXBCDEF",
        firstName: "P",
        lastName: "Goodwin",
        fieldMode: 0,
        creatorType: "author",
        orderIndex: 1,
      },
      {
        key: "SBXBCDEF",
        firstName: "A",
        lastName: "Last",
        fieldMode: 0,
        creatorType: "author",
        orderIndex: 2,
      },
    ]);

    expect(
      sqlite
        .prepare(
          "select i.key, a.parentItemID, a.linkMode, a.contentType, a.path, a.lastRead from itemAttachments a join items i using (itemID) order by i.key",
        )
        .all(),
    ).toEqual([
      {
        key: "SBX9ABCD",
        parentItemID: id("SBX23456"),
        linkMode: 1,
        contentType: "application/pdf",
        path: "storage:invented-attachment.pdf",
        lastRead: 1700000000,
      },
      {
        key: "SBXQRSTU",
        parentItemID: id("SBXIJKLM"),
        linkMode: 3,
        contentType: "text/html",
        path: null,
        lastRead: null,
      },
    ]);
    expect(fieldsOf(sqlite, 1, "SBXQRSTU").accessDate).toBe(
      "2024-03-01 12:00:00",
    );

    expect(
      sqlite
        .prepare(
          "select type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal, parentItemID from itemAnnotations",
        )
        .all(),
    ).toEqual([
      {
        type: 1,
        authorName: null,
        text: "The evidence suggests that there is a great deal of behavioural sense in stated choice responses",
        comment: "An invented comment for the fixture.",
        color: "#2ea8e5",
        pageLabel: "63",
        sortIndex: "00001|000846|00267",
        position:
          '{"pageIndex":1,"rects":[[72.5,512.25,523.75,524.5],[72.5,498,301.25,510.25]]}',
        isExternal: 0,
        parentItemID: id("SBX9ABCD"),
      },
    ]);

    expect(
      sqlite
        .prepare("select itemID, parentItemID, note, title from itemNotes")
        .all(),
    ).toEqual([
      {
        itemID: id("SBXVWXYZ"),
        parentItemID: id("SBXNPQRS"),
        note: '<div class="zotero-note znv1"><div data-schema-version="9"><p>Invented note</p>\n</div></div>',
        title: "Invented note",
      },
    ]);
    expect(
      sqlite
        .prepare("select count(*) as tags from itemTags where itemID = ?")
        .get(id("SBXGHIJK")),
    ).toEqual({ tags: 3 });
    expect(
      sqlite
        .prepare(
          "select p.predicate, r.object from itemRelations r join relationPredicates p using (predicateID) order by r.object",
        )
        .all(),
    ).toEqual([
      {
        predicate: "dc:relation",
        object: "http://zotero.org/users/7654321/items/SBXR2345",
      },
      {
        predicate: "dc:relation",
        object: "http://zotero.org/users/7654321/items/SBXR789A",
      },
    ]);
  });

  it("holds no identifier of the sandbox account", () => {
    const text = JSON.stringify(sandbox);
    const libraries = new Set(
      SANDBOX_ITEMS.map((item) => JSON.stringify(item.library)),
    );
    expect([...libraries]).toEqual([
      JSON.stringify({
        type: "user",
        id: 7654321,
        name: "sandbox-reader",
        links: {
          alternate: {
            href: "https://www.zotero.org/sandbox-reader",
            type: "text/html",
          },
        },
      }),
    ]);
    expect(
      SANDBOX_ITEMS.every((item) => /^SBX[2-9A-Z]{5}$/.test(item.key)),
    ).toBe(true);
    const zoteroLinks =
      text.match(/https?:\/\/(?:api\.|www\.)?zotero\.org\/[^"\s<]*/g) ?? [];
    expect(
      zoteroLinks.filter(
        (link) =>
          !/^https?:\/\/(?:api\.|www\.)?zotero\.org\/(?:users\/7654321|sandbox-reader)(?:\/|$)/.test(
            link,
          ),
      ),
    ).toEqual([]);
    const byKey = new Map(SANDBOX_ITEMS.map((item) => [item.key, item.data]));
    expect(byKey.get("SBXGHIJK")).toMatchObject({
      annotationComment: "An invented comment for the fixture.",
      tags: [
        { tag: "invented-tag-1" },
        { tag: "invented-tag-2" },
        { tag: "invented-tag-3" },
      ],
    });
    expect(byKey.get("SBXVWXYZ")?.note).toBe(
      '<div data-schema-version="9"><p>Invented note</p>\n</div>',
    );
    expect(
      SANDBOX_ITEMS.filter((item) => item.data.itemType === "annotation").map(
        (item) => item.data.annotationAuthorName ?? "",
      ),
    ).toEqual([""]);
    expect(
      [...byKey.values()]
        .map((data) => (typeof data.extra === "string" ? data.extra : ""))
        .filter((extra) => extra.startsWith("tex.mendeley-tags:")),
    ).toEqual([
      "tex.mendeley-tags: invented-topic",
      "tex.mendeley-tags: invented-place",
    ]);
    for (const data of byKey.values()) {
      for (const objects of Object.values(data.relations ?? {})) {
        for (const uri of [objects].flat()) {
          expect(uri).toMatch(
            /^http:\/\/zotero\.org\/users\/7654321\/items\/SBX[2-9A-Z]{5}$/,
          );
        }
      }
    }
    const publisherKeywords = new Set([
      "Choice experiments",
      "attribute processing",
      "evidential rules",
      "heuristics",
      "majority of confirming dimensions",
      "plausible choice",
      "reference revision",
      "referencing",
      "sequence effects",
      "value learning",
      "*Heterozygote",
      "*Mutation",
      "Adult-onset nemaline myopathy",
      "Compound heterozygote",
      "Diagnosis, Differential",
      "Disease Progression",
      "Humans",
      "Male",
      "Middle Aged",
      "Muscle Proteins/*genetics",
      "Muscle Weakness/genetics",
      "Myopathies, Nemaline/diagnosis/*genetics/pathology/physiopathology",
      "Nebulin (NEB)",
      "Respiratory Insufficiency/diagnosis/genetics/pathology/physiopathology",
    ]);
    const inventedTags = new Set([
      "invented-tag-1",
      "invented-tag-2",
      "invented-tag-3",
      "invented-tag-4",
      "invented-topic",
      "invented-place",
    ]);
    expect(
      SANDBOX_ITEMS.flatMap((item) => item.data.tags ?? []).filter(
        ({ tag }) => !inventedTags.has(tag) && !publisherKeywords.has(tag),
      ),
    ).toEqual([]);
    const highlight = byKey.get("SBXGHIJK")!;
    expect(highlight).toMatchObject({
      annotationText:
        "The evidence suggests that there is a great deal of behavioural sense in stated choice responses",
      annotationComment: "An invented comment for the fixture.",
      annotationColor: "#2ea8e5",
      annotationPageLabel: "63",
      annotationSortIndex: "00001|000846|00267",
      annotationPosition:
        '{"pageIndex":1,"rects":[[72.5,512.25,523.75,524.5],[72.5,498,301.25,510.25]]}',
    });
    const data = [...byKey.values()];
    expect(
      data.map(({ dateAdded, dateModified }) => [dateAdded, dateModified]),
    ).toEqual(
      data.map((_, index) => [
        `2024-01-0${index + 1}T10:00:00Z`,
        `2024-02-0${index + 1}T10:00:00Z`,
      ]),
    );
    expect(new Set(data.map((entry) => entry.accessDate || null))).toEqual(
      new Set([null, "2024-03-01T12:00:00Z"]),
    );
    expect(
      data.flatMap((entry) =>
        entry.filename === undefined ? [] : [entry.filename],
      ),
    ).toEqual(["invented-attachment.pdf"]);
    expect(
      data.flatMap((entry) => (entry.md5 === undefined ? [] : [entry.md5])),
    ).toEqual(["0".repeat(32)]);
    expect(
      data.flatMap((entry) =>
        entry.lastRead === undefined ? [] : [entry.lastRead],
      ),
    ).toEqual([1700000000]);
    expect(text).not.toMatch(/"(?:createdByUser|lastModifiedByUser|email)"/);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
});

describe("the file of an attachment", () => {
  const MD5 = "0123456789abcdef0123456789abcdef";
  const NEXT_MD5 = "fedcba9876543210fedcba9876543210";
  const library = { type: "user", id: 1, name: "reader" } as const;
  const attachment = (
    key: string,
    version: number,
    file: {
      readonly md5?: string | null;
      readonly mtime?: number | null;
      readonly length?: number;
      readonly linkMode?: string;
    } = {},
  ): WebApiItem => ({
    key,
    version,
    library,
    links: {
      self: {
        href: `https://api.zotero.org/users/1/items/${key}`,
        type: "application/json",
      },
      ...(file.length !== undefined && {
        enclosure: {
          type: "application/pdf",
          href: `https://api.zotero.org/users/1/items/${key}/file/view`,
          title: "paper.pdf",
          length: file.length,
        },
      }),
    },
    data: {
      key,
      version,
      itemType: "attachment",
      linkMode: file.linkMode ?? "imported_file",
      contentType: "application/pdf",
      filename: "paper.pdf",
      ...(file.md5 !== undefined && { md5: file.md5 }),
      ...(file.mtime !== undefined && { mtime: file.mtime }),
    },
  });
  const fileOf = (db: ReturnType<typeof openReplica>["db"], key: string) =>
    getAttachmentFile(db, 1, key);

  it("keeps the md5, mtime and stored size of a recorded attachment, and none for a linked URL", () => {
    const { sqlite, db } = openReplica();
    using _sqlite = sqlite;
    writeRecords(db, { libraryID: 1, items: recordedItems(sandbox.items) });
    expect(fileOf(db, "SBX9ABCD")).toEqual({
      md5: "00000000000000000000000000000000",
      mtime: 1700000000000,
      size: 100000,
    });
    expect(fileOf(db, "SBXQRSTU")).toBeNull();
  });

  it("keeps a file with no size when the record has no enclosure length, and none when it has no md5 or mtime", () => {
    const { sqlite, db } = openReplica();
    using _sqlite = sqlite;
    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("WEBDAV01", 1, { md5: MD5, mtime: 1700000000000 }),
        attachment("NOFILE01", 1, { md5: null, mtime: null }),
        attachment("LINKED01", 1, { linkMode: "linked_file" }),
      ],
    });
    expect(fileOf(db, "WEBDAV01")).toEqual({
      md5: MD5,
      mtime: 1700000000000,
      size: null,
    });
    expect(fileOf(db, "NOFILE01")).toBeNull();
    expect(fileOf(db, "LINKED01")).toBeNull();
    expect(replicaViolations(db)).toEqual([]);
  });

  it("replaces the file of a later version, and keeps no size when the later version has no enclosure", () => {
    const { sqlite, db } = openReplica();
    using _sqlite = sqlite;
    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("PAPER001", 1, {
          md5: MD5,
          mtime: 1700000000000,
          length: 1000,
        }),
      ],
    });
    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("PAPER001", 2, {
          md5: NEXT_MD5,
          mtime: 1700000001000,
          length: 2000,
        }),
      ],
    });
    expect(fileOf(db, "PAPER001")).toEqual({
      md5: NEXT_MD5,
      mtime: 1700000001000,
      size: 2000,
    });
    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("PAPER001", 3, { md5: NEXT_MD5, mtime: 1700000001000 }),
      ],
    });
    expect(fileOf(db, "PAPER001")).toEqual({
      md5: NEXT_MD5,
      mtime: 1700000001000,
      size: null,
    });
    expect(replicaViolations(db)).toEqual([]);
  });

  it("keeps no size of a deleted attachment for an attachment that reuses its item ID, nor of an item that stops being an attachment", () => {
    const { sqlite, db } = openReplica();
    using _sqlite = sqlite;
    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("GONE0001", 1, {
          md5: MD5,
          mtime: 1700000000000,
          length: 1000,
        }),
      ],
    });
    const itemID = getAttachmentByKey(db, "GONE0001", 1)!.itemID;
    writeRecords(db, { libraryID: 1, deleted: { items: ["GONE0001"] } });
    expect(fileOf(db, "GONE0001")).toBeNull();
    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("REUSED01", 2, { md5: NEXT_MD5, mtime: 1700000002000 }),
      ],
    });
    expect(getAttachmentByKey(db, "REUSED01", 1)!.itemID).toBe(itemID);
    expect(fileOf(db, "REUSED01")).toEqual({
      md5: NEXT_MD5,
      mtime: 1700000002000,
      size: null,
    });

    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("TURNED01", 3, {
          md5: MD5,
          mtime: 1700000000000,
          length: 1000,
        }),
      ],
    });
    writeRecords(db, {
      libraryID: 1,
      items: [
        {
          key: "TURNED01",
          version: 4,
          library,
          data: {
            key: "TURNED01",
            version: 4,
            itemType: "note",
            note: "<p>A note</p>",
          },
        },
      ],
    });
    expect(fileOf(db, "TURNED01")).toBeNull();
    writeRecords(db, {
      libraryID: 1,
      items: [attachment("TURNED01", 5, { md5: MD5, mtime: 1700000000000 })],
    });
    expect(fileOf(db, "TURNED01")).toEqual({
      md5: MD5,
      mtime: 1700000000000,
      size: null,
    });
    expect(replicaViolations(db)).toEqual([]);
  });
});

describe("applying records", () => {
  it("changes no row when the same records arrive again", () => {
    const { sqlite, db } = openReplica();
    const now = Temporal.Instant.from("2001-02-03T04:05:06.700Z");
    applyScenario(db, false, now);
    const first = dump(sqlite);
    expect((first.items as unknown[]).length).toBe(44);
    applyScenario(db, false, now);
    expect(dump(sqlite)).toEqual(first);
  });

  it("writes the time of the apply it is given into each time column it fills, so two imports with the same time are equal at any time of day", () => {
    const now = Temporal.Instant.from("2001-02-03T04:05:06.700Z");
    const first = openReplica();
    applyScenario(first.db, false, now);
    const second = openReplica();
    applyScenario(second.db, false, now);
    expect(dump(second.sqlite)).toEqual(dump(first.sqlite));
    const undated = (sqlite: DatabaseSync) => {
      writeRecords(
        connectClient(sqlite),
        {
          libraryID: 1,
          items: [
            {
              key: "UNDATED1",
              version: 1,
              library: { type: "user", id: 1, name: "reader" },
              data: { key: "UNDATED1", version: 1, itemType: "book" },
            },
          ],
        },
        { now },
      );
      return sqlite
        .prepare(
          "select dateAdded, dateModified, clientDateModified from items where key = 'UNDATED1'",
        )
        .get();
    };
    expect(undated(first.sqlite)).toEqual({
      dateAdded: "2001-02-03 04:05:06",
      dateModified: "2001-02-03 04:05:06",
      clientDateModified: "2001-02-03 04:05:06",
    });
    expect(undated(second.sqlite)).toEqual(undated(first.sqlite));
    for (const [table, column] of [
      ["collections", "clientDateModified"],
      ["deletedItems", "dateDeleted"],
      ["deletedCollections", "dateDeleted"],
    ] as const) {
      expect(
        first.sqlite
          .prepare(`select distinct ${column} as time from ${table}`)
          .all(),
      ).toEqual([{ time: "2001-02-03 04:05:06" }]);
    }
  });

  it("reads a two-digit year by the year of the time of the apply when it is given no current year", () => {
    const { sqlite, db } = openReplica();
    writeRecords(
      db,
      {
        libraryID: 1,
        items: [
          {
            key: "BOOK2YR1",
            version: 1,
            library: { type: "user", id: 1, name: "reader" },
            data: {
              key: "BOOK2YR1",
              version: 1,
              itemType: "book",
              date: "02/03/26",
            },
          },
        ],
      },
      { now: Temporal.Instant.from("2001-06-01T00:00:00Z"), timeZone: "UTC" },
    );
    expect(fieldsOf(sqlite, 1, "BOOK2YR1").date).toBe("1926-02-03 02/03/26");
  });

  it("refuses a connection with foreign keys on", () => {
    const { db } = openReplica(true);
    expect(() => writeRecords(db, { libraryID: 1, items: [] })).toThrow(
      "foreign keys off",
    );
  });

  it("derives each date from the date text, not from meta.parsedDate", () => {
    const now = Temporal.Instant.from("2026-01-02T03:04:05Z");
    const withMeta = openReplica();
    applyScenario(withMeta.db, false, now);
    const withoutMeta = openReplica();
    applyScenario(withoutMeta.db, true, now);
    expect(dump(withoutMeta.sqlite)).toEqual(dump(withMeta.sqlite));
    expect(fieldsOf(withoutMeta.sqlite, 1, "BK2MNTH2").date).toBe(
      "2019-11-00 November 2019",
    );
  });

  it("reads a date in the locale it is given, as the client reads it in its own locale", () => {
    const record = (key: string): WebApiItem => ({
      key,
      version: 1,
      library: { type: "user", id: 1, name: "reader" },
      data: { key, version: 1, itemType: "book", date: "01/02/2020 Mai" },
    });
    for (const [locale, multipart] of [
      [undefined, "2020-01-02 01/02/2020 Mai"],
      ["en-GB", "2020-02-01 01/02/2020 Mai"],
    ] as const) {
      const { sqlite, db } = openReplica();
      writeRecords(
        db,
        { libraryID: 1, items: [record("BOOKDATE")] },
        locale === undefined ? {} : { locale },
      );
      expect(fieldsOf(sqlite, 1, "BOOKDATE").date).toBe(multipart);
    }
  });

  it("stores an access date as the fromJSON and setField of the client do, and leaves out a nonzero number, for which the client stores no item", () => {
    const cases = [
      ["2020-01-02", "2020-01-02"],
      ["2020-01-02T03:04:05Z", "2020-01-02 03:04:05"],
      ["2020-01-02T03:04:05.678+01:00", "2020-01-02 02:04:05"],
      ["2020-01-02T03:04Z", "2020-01-02 03:04:00"],
      ["2020-01", "2020-01-01 00:00:00"],
      ["2020", "2020-01-01 00:00:00"],
      ["2020-01-02 03:04:05", undefined],
      ["2020-01-02 03:04:05Z", undefined],
      [" 2020-01-02", undefined],
      ["2020-13-02T03:04:05Z", undefined],
      ["2024-02-29T24:00:00Z", "2024-03-01 00:00:00"],
      ["2024-12-31T24:00Z", "2025-01-01 00:00:00"],
      ["2024-02-29T24:00:00.000+02:00", "2024-02-29 22:00:00"],
      ["2024-02-29T24:00:01Z", undefined],
      ["2024-02-29T24:00:00.5Z", undefined],
      [0, undefined],
      [20200102, undefined],
      ["CURRENT_TIMESTAMP", undefined],
    ] as const;
    const { sqlite, db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      items: cases.map(([accessDate], index) => {
        const key = `ACCESS${String(index).padStart(2, "0")}`;
        return {
          key,
          version: 1,
          library: { type: "user", id: 1, name: "reader" },
          data: {
            key,
            version: 1,
            itemType: "webpage",
            title: "t",
            accessDate,
          },
        };
      }),
    });
    expect(
      cases.map(
        (_, index) =>
          fieldsOf(sqlite, 1, `ACCESS${String(index).padStart(2, "0")}`)
            .accessDate,
      ),
    ).toEqual(cases.map(([, stored]) => stored));
  });

  it("reads an item date at the end of a day as the start of the next day, as the client's Date does", () => {
    const { sqlite, db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      items: [
        {
          key: "BOOK2EOD",
          version: 1,
          library: { type: "user", id: 1, name: "reader" },
          data: {
            key: "BOOK2EOD",
            version: 1,
            itemType: "book",
            dateAdded: "2024-02-29T24:00:00Z",
            dateModified: "2024-12-31T24:00:00Z",
          },
        },
      ],
    });
    expect(
      sqlite
        .prepare(
          "select dateAdded, dateModified from items where key = 'BOOK2EOD'",
        )
        .get(),
    ).toEqual({
      dateAdded: "2024-03-01 00:00:00",
      dateModified: "2025-01-01 00:00:00",
    });
  });

  it("reads a local end-of-day hour in the given time zone as the next local midnight, across a daylight-saving gap", () => {
    const { sqlite, db } = openReplica();
    writeRecords(
      db,
      {
        libraryID: 1,
        items: [
          {
            key: "WEB2GAPS",
            version: 1,
            library: { type: "user", id: 1, name: "reader" },
            data: {
              key: "WEB2GAPS",
              version: 1,
              itemType: "webpage",
              accessDate: "2024-09-08T24:00",
              dateAdded: "2024-09-07T24:00:00",
            },
          },
        ],
      },
      { timeZone: "America/Santiago" },
    );
    expect(fieldsOf(sqlite, 1, "WEB2GAPS").accessDate).toBe(
      "2024-09-09 03:00:00",
    );
    expect(
      sqlite
        .prepare("select dateAdded from items where key = 'WEB2GAPS'")
        .get(),
    ).toEqual({ dateAdded: "2024-09-08 04:00:00" });
  });

  it("stores one value row and one creator row for each link, and shares a tag row between items", () => {
    const { sqlite, db } = openReplica();
    applyScenario(db);
    const count = (query: string) =>
      (sqlite.prepare(query).get() as { n: number }).n;
    expect(
      count(
        "select count(*) as n from itemDataValues where value = 'Journal of Testing'",
      ),
    ).toBe(2);
    expect(
      count(
        "select count(*) as n from itemData d join itemDataValues v using (valueID) where v.value = 'Journal of Testing'",
      ),
    ).toBe(2);
    expect(
      count("select count(*) as n from creators where lastName = 'Lovelace'"),
    ).toBe(3);
    expect(
      count(
        "select count(*) as n from itemCreators join creators using (creatorID) where lastName = 'Lovelace'",
      ),
    ).toBe(3);
    expect(count("select count(*) as n from tags where name = 'to-read'")).toBe(
      1,
    );
    expect(
      sqlite
        .prepare(
          "select firstName, lastName, fieldMode from creators where lastName = 'World Health Organization'",
        )
        .all(),
    ).toEqual([
      { firstName: "", lastName: "World Health Organization", fieldMode: 1 },
    ]);
  });

  it("stores field, creator and tag text with the UTF-8 encoding of a bound string", () => {
    const { db, sqlite } = openReplica();
    const text = "Record📚\ud800";
    const article = GOLDEN_ITEMS[0]!;
    writeRecords(db, {
      libraryID: 1,
      items: [
        {
          ...article,
          data: {
            ...article.data,
            title: text,
            collections: [],
            creators: [{ creatorType: "author", name: text }],
            tags: [{ tag: text }],
          },
        },
      ],
    });
    expect(
      sqlite
        .prepare(`select
      (select hex(value) from itemDataValues where value like 'Record%') as field,
      (select hex(lastName) from creators) as creator, (select hex(name) from tags) as tag`)
        .get(),
    ).toEqual(
      sqlite
        .prepare("select hex(?) as field, hex(?) as creator, hex(?) as tag")
        .get(text, text, text),
    );
  });

  it("keeps the position of a member that the last record of a key keeps, and adds new members in order", () => {
    const { db, sqlite } = openReplica();
    const collection = GOLDEN_COLLECTIONS[0]!;
    const article = GOLDEN_ITEMS[0]!;
    const member = (key: string, joined: boolean): WebApiItem => ({
      ...article,
      key,
      data: {
        ...article.data,
        key,
        collections: joined ? [collection.key] : [],
      },
    });
    writeRecords(db, {
      libraryID: 1,
      collections: [collection],
      items: [member("MEMBER2A", true), member("MEMBER2B", true)],
    });
    writeRecords(db, {
      libraryID: 1,
      items: [
        member("MEMBER2C", true),
        member("MEMBER2B", false),
        member("MEMBER2D", true),
        member("MEMBER2B", true),
      ],
    });
    expect(
      sqlite
        .prepare(`select key, orderIndex from collectionItems join items using (itemID)
      order by orderIndex`)
        .all(),
    ).toEqual([
      { key: "MEMBER2A", orderIndex: 0 },
      { key: "MEMBER2B", orderIndex: 1 },
      { key: "MEMBER2C", orderIndex: 2 },
      { key: "MEMBER2D", orderIndex: 3 },
    ]);
  });

  it("keeps the memberships that a newer version of an item in several collections keeps, and removes the others", () => {
    const { db, sqlite } = openReplica();
    const collections = [
      "SHELF2A1",
      "SHELF2B2",
      "SHELF2C3",
      "SHELF2D4",
      "SHELF2E5",
    ];
    const shelf = (key: string): WebApiCollection => ({
      key,
      version: 1,
      library: { type: "user", id: 1, name: "reader" },
      data: {
        key,
        version: 1,
        name: key,
        parentCollection: false,
        relations: {},
      },
    });
    const filed = (
      key: string,
      version: number,
      shelves: string[],
    ): WebApiItem => ({
      key,
      version,
      library: { type: "user", id: 1, name: "reader" },
      data: {
        key,
        version,
        itemType: "book",
        title: key,
        collections: shelves,
      },
    });
    writeRecords(db, {
      libraryID: 1,
      collections: collections.map(shelf),
      items: [
        filed("FILED2AA", 1, ["SHELF2A1", "SHELF2B2", "SHELF2C3"]),
        filed("FILED2BB", 1, ["SHELF2A1", "SHELF2B2", "SHELF2C3", "SHELF2D4"]),
        filed("FILED2CC", 1, ["SHELF2B2", "SHELF2D4", "SHELF2E5"]),
      ],
    });
    writeRecords(db, {
      libraryID: 1,
      items: [
        filed("FILED2AA", 2, ["SHELF2B2", "SHELF2C3", "SHELF2E5"]),
        filed("FILED2BB", 2, ["SHELF2A1", "SHELF2B2", "SHELF2C3", "SHELF2D4"]),
        filed("FILED2CC", 2, []),
      ],
    });
    expect(
      sqlite
        .prepare(`select c.key as shelf, i.key as item, ci.orderIndex from collectionItems ci
          join collections c using (collectionID) join items i using (itemID) order by 1, 3`)
        .all(),
    ).toEqual([
      { shelf: "SHELF2A1", item: "FILED2BB", orderIndex: 1 },
      { shelf: "SHELF2B2", item: "FILED2AA", orderIndex: 0 },
      { shelf: "SHELF2B2", item: "FILED2BB", orderIndex: 1 },
      { shelf: "SHELF2C3", item: "FILED2AA", orderIndex: 0 },
      { shelf: "SHELF2C3", item: "FILED2BB", orderIndex: 1 },
      { shelf: "SHELF2D4", item: "FILED2BB", orderIndex: 0 },
      { shelf: "SHELF2E5", item: "FILED2AA", orderIndex: 0 },
    ]);
    expect(replicaViolations(db)).toEqual([]);
  });

  it("replaces the rows of an item when a newer version arrives", () => {
    const { sqlite, db } = openReplica();
    applyScenario(db);
    const [personal] = scenarioRecords();
    const article = personal!.items.find((item) => item.key === "ART2FULL")!;
    const itemID = findItemID(db, 1, "ART2FULL")!;
    const data: WebApiItemData = {
      ...article.data,
      version: 99,
      title: "Revised Title",
      date: "March 2021",
      volume: "",
      creators: [
        { creatorType: "editor", firstName: "Ada", lastName: "Lovelace" },
      ],
      tags: [{ tag: "methods" }, { tag: "revised", type: 1 }],
      collections: ["CL2THSIS"],
      relations: {},
    };
    const result = writeRecords(db, {
      libraryID: 1,
      items: [{ ...article, version: 99, data }],
    });
    expect(result.written).toBe(1);
    expect(findItemID(db, 1, "ART2FULL")).toBe(itemID);

    expect(fieldsOf(sqlite, 1, "ART2FULL")).toEqual({
      title: "Revised Title",
      date: "2021-03-00 March 2021",
      publicationTitle: "Journal of Testing",
      DOI: "10.1234/exact",
    });
    expect(
      sqlite
        .prepare(
          "select c.lastName, t.creatorType, ic.orderIndex from itemCreators ic join creators c using (creatorID) join creatorTypes t using (creatorTypeID) where ic.itemID = ?",
        )
        .all(itemID),
    ).toEqual([{ lastName: "Lovelace", creatorType: "editor", orderIndex: 0 }]);
    expect(
      sqlite
        .prepare(
          "select t.name, it.type from itemTags it join tags t using (tagID) where it.itemID = ? order by t.name",
        )
        .all(itemID),
    ).toEqual([
      { name: "methods", type: 0 },
      { name: "revised", type: 1 },
    ]);
    expect(
      sqlite
        .prepare(
          "select c.key from collectionItems ci join collections c using (collectionID) where ci.itemID = ?",
        )
        .all(itemID),
    ).toEqual([{ key: "CL2THSIS" }]);
    const exists = (query: string) => sqlite.prepare(query).get() !== undefined;
    expect(
      exists(
        "select 1 from itemDataValues where value = 'Exact Matching in Literature Review'",
      ),
    ).toBe(false);
    expect(
      exists(
        "select 1 from creators where lastName = 'World Health Organization'",
      ),
    ).toBe(false);
    expect(exists("select 1 from tags where name = 'To-Read'")).toBe(false);
    expect(exists("select 1 from tags where name = 'to-read'")).toBe(true);
  });

  it("removes a deleted item with its child items and unused rows", () => {
    const { sqlite, db } = openReplica();
    applyScenario(db);
    const result = writeRecords(db, {
      libraryID: 1,
      deleted: { items: ["ART2FULL", "NOT2HERE"], collections: ["CL2THSIS"] },
    });
    expect(result.removed).toBe(2);
    const keys = (
      sqlite.prepare("select key from items where libraryID = 1").all() as {
        key: string;
      }[]
    ).map((row) => row.key);
    for (const key of [
      "ART2FULL",
      "PDF2LIVE",
      "ANN2HGHT",
      "NTE2CHLD",
      "PDF2CHLD",
      "IMG2EMBD",
      "ANN2LINK",
    ]) {
      expect(keys).not.toContain(key);
    }
    expect(keys).toContain("BK2MNTH2");
    for (const table of [
      "itemData",
      "itemCreators",
      "itemTags",
      "itemNotes",
      "itemAttachments",
      "itemAnnotations",
      "collectionItems",
      "itemRelations",
      "deletedItems",
    ]) {
      expect(
        sqlite
          .prepare(
            `select count(*) as n from ${table} where itemID not in (select itemID from items)`,
          )
          .get(),
        table,
      ).toEqual({ n: 0 });
    }
    expect(
      (
        sqlite
          .prepare(
            "select key from collections where libraryID = 1 order by key",
          )
          .all() as { key: string }[]
      ).map((row) => row.key),
    ).toEqual(["CL2ARCHV", "CL2ARLD2", "CL2TCHNG", "CL2TCMTH"]);
    expect(
      sqlite
        .prepare(
          "select 1 from creators where lastName = 'World Health Organization'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      sqlite
        .prepare("select 1 from creators where lastName = 'Lovelace'")
        .get(),
    ).toBeDefined();
  });

  it("stores children that arrive before their parent and keeps pending those whose parent is missing", () => {
    const { db } = openReplica();
    const [parent, child] = GOLDEN_ITEMS;
    const orphan: WebApiItem = {
      ...child!,
      key: "ORPH2AN2",
      data: { ...child!.data, key: "ORPH2AN2", parentItem: "GONE2KEY" },
    };
    const result = writeRecords(db, {
      libraryID: upsertGroupLibrary(db, GROUP),
      collections: GOLDEN_COLLECTIONS,
      items: [orphan, child!, parent!],
    });
    expect(result.written).toBe(3);
    expect(result.pending).toEqual([
      {
        objectType: "item",
        key: "ORPH2AN2",
        version: child!.data.version,
        reason: "missingParent",
        detail: "parent item GONE2KEY is not stored",
      },
    ]);
  });

  const userItem = (
    key: string,
    version: number,
    data: Record<string, unknown> = {},
  ): WebApiItem => ({
    key,
    version,
    library: { type: "user", id: 1, name: "reader" },
    data: { key, version, itemType: "book", title: key, ...data },
  });
  const childNote = (key: string, version: number, parentItem: string) =>
    userItem(key, version, {
      itemType: "note",
      note: `<p>${key} ${version}</p>`,
      parentItem,
    });
  const pendingRows = (db: ReturnType<typeof openReplica>["db"]) =>
    db.all(
      sql`select objectType, key, parentKey, json ->> 'version' as version from replicaPending order by key`,
    );
  const parentKeyOf = (db: ReturnType<typeof openReplica>["db"], key: string) =>
    db.get(
      sql`select i.version, p.key as parent from items i
        left join (select itemID, parentItemID from itemNotes union all select itemID, parentItemID from itemAttachments
          union all select itemID, parentItemID from itemAnnotations) c using (itemID)
        left join items p on p.itemID = c.parentItemID where i.libraryID = 1 and i.key = ${key}`,
    );

  it.each([
    ["PARENT01", "PARENT02"],
    ["PARENT02", "PARENT01"],
  ])(
    "keeps one pending row for a record that moves between two absent parents, and writes its last version under its last parent when %s and then %s arrive",
    (first, second) => {
      const { db } = openReplica();
      const writer = new ReplicaWriter(db, "delta");
      drain(
        writer.wave(db, {
          libraryID: 1,
          items: [childNote("CHILD001", 1, "PARENT01")],
        }),
      );
      drain(
        writer.wave(db, {
          libraryID: 1,
          items: [childNote("CHILD001", 2, "PARENT02")],
        }),
      );
      expect(writer.pending).toBe(1);
      expect(pendingRows(db)).toEqual([
        {
          objectType: "item",
          key: "CHILD001",
          parentKey: "PARENT02",
          version: 2,
        },
      ]);
      for (const key of [first, second])
        drain(writer.wave(db, { libraryID: 1, items: [userItem(key, 1)] }));
      expect(writer.pending).toBe(0);
      expect(pendingRows(db)).toEqual([]);
      expect(parentKeyOf(db, "CHILD001")).toEqual({
        version: 2,
        parent: "PARENT02",
      });
      expect(replicaViolations(db)).toEqual([]);
    },
  );

  it("leaves a stored attachment that must wait for a new parent in place with its annotation, and rewrites it in place when the parent arrives", () => {
    const { db } = openReplica();
    const attachment = (version: number, parentItem: string) =>
      userItem("PDF2MOVE", version, {
        itemType: "attachment",
        linkMode: "imported_file",
        filename: "a.pdf",
        parentItem,
      });
    writeRecords(db, {
      libraryID: 1,
      items: [
        userItem("PARENT01", 1),
        attachment(1, "PARENT01"),
        userItem("NOTE2PDF", 1, {
          itemType: "annotation",
          parentItem: "PDF2MOVE",
          annotationType: "note",
          annotationComment: "Kept",
          annotationSortIndex: "00000|000000|00000",
          annotationPosition: "{}",
        }),
      ],
    });
    const moved = writeRecords(db, {
      libraryID: 1,
      items: [attachment(2, "PARENT02")],
    });
    expect(moved.pending.map((problem) => problem.key)).toEqual(["PDF2MOVE"]);
    expect(parentKeyOf(db, "PDF2MOVE")).toEqual({
      version: 1,
      parent: "PARENT01",
    });
    expect(parentKeyOf(db, "NOTE2PDF")).toEqual({
      version: 1,
      parent: "PDF2MOVE",
    });
    expect(replicaViolations(db)).toEqual([]);
    writeRecords(db, { libraryID: 1, items: [userItem("PARENT02", 1)] });
    expect(parentKeyOf(db, "PDF2MOVE")).toEqual({
      version: 2,
      parent: "PARENT02",
    });
    expect(parentKeyOf(db, "NOTE2PDF")).toEqual({
      version: 1,
      parent: "PDF2MOVE",
    });
    expect(pendingRows(db)).toEqual([]);
    expect(replicaViolations(db)).toEqual([]);
  });

  it("writes a changed child under a stored parent that the same wave refuses, and reports only the parent as skipped", () => {
    const { db } = openReplica();
    writeRecords(db, { libraryID: 1, items: [userItem("PARENT01", 1)] });
    const result = writeRecords(db, {
      libraryID: 1,
      items: [
        userItem("PARENT01", 2, { itemType: "spaceship" }),
        childNote("CHILD001", 1, "PARENT01"),
      ],
    });
    expect(result.skipped.map((problem) => problem.key)).toEqual(["PARENT01"]);
    expect(result.pending).toEqual([]);
    expect(parentKeyOf(db, "PARENT01")).toEqual({ version: 1, parent: null });
    expect(parentKeyOf(db, "CHILD001")).toEqual({
      version: 1,
      parent: "PARENT01",
    });
  });

  it("stops at two notes that name each other as parent, in a wave that also holds a record with an absent parent", () => {
    const { db } = openReplica();
    const result = writeRecords(db, {
      libraryID: 1,
      items: [
        childNote("LOOP0001", 1, "LOOP0002"),
        childNote("LOOP0002", 1, "LOOP0001"),
        childNote("WAIT0001", 1, "ABSENT01"),
      ],
    });
    expect(result.pending.map((problem) => problem.key)).toEqual(["WAIT0001"]);
    expect(result.written).toBe(2);
  });

  const userCollection = (
    key: string,
    version: number,
    parentCollection: string | false,
  ): WebApiCollection => ({
    key,
    version,
    library: { type: "user", id: 1, name: "reader" },
    data: { key, version, name: key, parentCollection, relations: {} },
  });
  const parentOf = (db: ReturnType<typeof openReplica>["db"], key: string) =>
    db.get<{ parent: string | null }>(
      sql`select p.key as parent from collections c left join collections p on p.collectionID = c.parentCollectionID
        where c.libraryID = 1 and c.key = ${key}`,
    )?.parent;

  it("stores at the top level the newest collection of a parent cycle that one pass makes, and reports it as skipped", () => {
    const { db } = openReplica();
    const result = writeRecords(db, {
      libraryID: 1,
      collections: [
        userCollection("CYCLE001", 1, "CYCLE002"),
        userCollection("CYCLE002", 1, "CYCLE001"),
        userCollection("BELOW001", 1, "CYCLE001"),
      ],
    });
    expect(
      result.skipped
        .map((problem) => [problem.key, problem.reason])
        .toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([["CYCLE002", "parentCycle"]]);
    expect(parentOf(db, "CYCLE001")).toBe("CYCLE002");
    expect(parentOf(db, "CYCLE002")).toBeNull();
    expect(parentOf(db, "BELOW001")).toBe("CYCLE001");
    expect(replicaViolations(db)).toEqual([]);
  });

  it("stores at the top level a collection whose new parent is its own descendant", () => {
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      collections: [
        userCollection("TOP00001", 1, false),
        userCollection("MIDDLE01", 1, "TOP00001"),
        userCollection("BOTTOM01", 1, "MIDDLE01"),
      ],
    });
    const result = writeRecords(db, {
      libraryID: 1,
      collections: [userCollection("TOP00001", 2, "BOTTOM01")],
    });
    expect(
      result.skipped.map((problem) => [problem.key, problem.reason]),
    ).toEqual([["TOP00001", "parentCycle"]]);
    expect(parentOf(db, "TOP00001")).toBeNull();
    expect(parentOf(db, "BOTTOM01")).toBe("MIDDLE01");
    expect(replicaViolations(db)).toEqual([]);
  });

  it("keeps both parents of a swap of two collections that spans two waves of one pass", () => {
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      collections: [
        userCollection("SWAPB001", 1, false),
        userCollection("SWAPA001", 1, "SWAPB001"),
      ],
    });
    const writer = new ReplicaWriter(db, "delta");
    const report = emptyReport();
    drain(
      writer.wave(
        db,
        {
          libraryID: 1,
          collections: [userCollection("SWAPB001", 2, "SWAPA001")],
        },
        { report },
      ),
    );
    drain(
      writer.wave(
        db,
        { libraryID: 1, collections: [userCollection("SWAPA001", 2, false)] },
        { report },
      ),
    );
    drain(writer.closePass(db, 1, { report }));
    expect(report.skipped).toEqual([]);
    expect(parentOf(db, "SWAPA001")).toBeNull();
    expect(parentOf(db, "SWAPB001")).toBe("SWAPA001");
    expect(replicaViolations(db)).toEqual([]);
  });

  it("gives a collection that a cycle left at the top level its parent again when the server ends the cycle at the other collection", () => {
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      collections: [
        userCollection("CYCLE001", 1, false),
        userCollection("CYCLE002", 1, false),
      ],
    });
    const cycled = writeRecords(db, {
      libraryID: 1,
      collections: [
        userCollection("CYCLE001", 2, "CYCLE002"),
        userCollection("CYCLE002", 3, "CYCLE001"),
      ],
    });
    expect(cycled.skipped.map((problem) => problem.key)).toEqual(["CYCLE002"]);
    expect(parentOf(db, "CYCLE002")).toBeNull();
    writeRecords(db, {
      libraryID: 1,
      collections: [userCollection("CYCLE001", 4, false)],
    });
    expect(parentOf(db, "CYCLE001")).toBeNull();
    expect(parentOf(db, "CYCLE002")).toBe("CYCLE001");
    expect(pendingRows(db)).toEqual([]);
    expect(replicaViolations(db)).toEqual([]);
  });

  it("releases 450 collections that wait for one parent, in slices of at most 200", () => {
    const { db } = openReplica();
    const keys = Array.from(
      { length: 450 },
      (_, n) => `CHILD${String(n).padStart(3, "0")}`,
    );
    writeRecords(db, {
      libraryID: 1,
      collections: keys.map((key) => userCollection(key, 1, "PARENT01")),
    });
    expect(
      db.get(
        sql`select count(*) as n from replicaPending where objectType = 'collection'`,
      ),
    ).toEqual({ n: 450 });
    writeRecords(db, {
      libraryID: 1,
      collections: [userCollection("PARENT01", 1, false)],
    });
    expect(
      db.get(
        sql`select count(*) as n from collections c join collections p on p.collectionID = c.parentCollectionID where p.key = 'PARENT01'`,
      ),
    ).toEqual({ n: 450 });
    expect(replicaViolations(db)).toEqual([]);
  });

  it("gives each collection of a three-level tree its parent when each wave lists children before their parents, as a parent-first order does", () => {
    const roots = [
      userCollection("ROOT0001", 1, false),
      userCollection("ROOT0002", 1, false),
    ];
    const middles = [
      userCollection("MIDL0001", 1, "ROOT0001"),
      userCollection("MIDL0002", 1, "ROOT0002"),
      userCollection("MIDL0003", 1, "ROOT0001"),
    ];
    const leaves = [
      userCollection("LEAF0001", 1, "MIDL0001"),
      userCollection("LEAF0002", 1, "MIDL0002"),
      userCollection("LEAF0003", 1, "MIDL0003"),
      userCollection("LEAF0004", 1, "MIDL0001"),
    ];
    const tree = (db: ReturnType<typeof openReplica>["db"]) =>
      db.all(
        sql`select c.key, p.key as parent from collections c left join collections p on p.collectionID = c.parentCollectionID
          where c.libraryID = 1 order by c.key`,
      );
    const { db } = openReplica();
    const writer = new ReplicaWriter(db, "delta");
    const report = emptyReport();
    for (const collections of [leaves, middles, roots])
      drain(writer.wave(db, { libraryID: 1, collections }, { report }));
    drain(writer.closePass(db, 1, { report }));
    drain(writer.finish(db));
    const parentFirst = openReplica();
    writeRecords(parentFirst.db, {
      libraryID: 1,
      collections: [...roots, ...middles, ...leaves],
    });
    expect(report.pending).toEqual([]);
    expect(pendingRows(db)).toEqual([]);
    expect(tree(db)).toEqual(tree(parentFirst.db));
    expect(tree(db)).toContainEqual({ key: "LEAF0004", parent: "MIDL0001" });
    expect(replicaViolations(db)).toEqual([]);
  });

  it("marks the library for a full comparison when a removed subtree holds an item that waits for another parent", () => {
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      items: [
        userItem("PARENT01", 1),
        childNote("CHILD001", 1, "PARENT01"),
        childNote("STAYS001", 1, "PARENT01"),
      ],
    });
    writeRecords(db, {
      libraryID: 1,
      items: [childNote("CHILD001", 2, "PARENT02")],
    });
    const compare = () =>
      db.all(
        sql`select key from replicaSyncMeta where key like 'compareInFull:%'`,
      );
    expect(compare()).toEqual([]);
    writeRecords(db, { libraryID: 1, deleted: { items: ["PARENT01"] } });
    expect(compare()).toEqual([{ key: "compareInFull:1" }]);
  });

  it("marks the library for a full comparison when a removed subtree holds an item whose newer version is refused", () => {
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      items: [userItem("PARENT01", 1), childNote("CHILD001", 1, "PARENT01")],
    });
    writeRecords(db, {
      libraryID: 1,
      items: [
        userItem("CHILD001", 2, {
          itemType: "spaceship",
          parentItem: "PARENT02",
        }),
      ],
    });
    writeRecords(db, { libraryID: 1, deleted: { items: ["PARENT01"] } });
    expect(
      db.all(
        sql`select key from replicaSyncMeta where key like 'compareInFull:%'`,
      ),
    ).toEqual([{ key: "compareInFull:1" }]);
  });

  it("removes 450 collections that wait for a deleted parent in slices of at most 200", () => {
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      collections: Array.from({ length: 450 }, (_, n) =>
        userCollection(`CHILD${String(n).padStart(3, "0")}`, 1, "PARENT01"),
      ),
    });
    writeRecords(db, { libraryID: 1, deleted: { collections: ["PARENT01"] } });
    expect(pendingRows(db)).toEqual([]);
  });

  it("removes 450 items with one tag each and purges their tags in slices of at most 200", () => {
    const { db } = openReplica();
    const keys = Array.from(
      { length: 450 },
      (_, n) => `TAGGED${String(n).padStart(2, "0")}`,
    );
    writeRecords(db, {
      libraryID: 1,
      items: keys.map((key) => userItem(key, 1, { tags: [{ tag: key }] })),
    });
    writeRecords(db, { libraryID: 1, deleted: { items: keys } });
    expect(db.all(sql`select name from tags`)).toEqual([]);
  });

  it("leaves a plain subtree removal without a mark for a full comparison", () => {
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      items: [
        userItem("PARENT01", 1),
        childNote("CHILD001", 1, "PARENT01"),
        childNote("WAITING1", 1, "ABSENT01"),
      ],
    });
    writeRecords(db, { libraryID: 1, deleted: { items: ["PARENT01"] } });
    expect(
      db.all(
        sql`select key from replicaSyncMeta where key like 'compareInFull:%'`,
      ),
    ).toEqual([]);
  });

  it.each([["build"], ["delta"]] as const)(
    "keeps the stored rows of a key whose new version is refused, in %s mode",
    (mode) => {
      const { db } = openReplica();
      writeRecords(db, {
        libraryID: 1,
        items: [userItem("PARENT01", 1), childNote("CHILD001", 1, "PARENT01")],
      });
      const writer = new ReplicaWriter(db, mode);
      const report = drain(
        writer.wave(db, {
          libraryID: 1,
          items: [userItem("PARENT01", 2, { itemType: "spaceship" })],
        }),
      );
      expect(report.skipped.map((problem) => problem.key)).toEqual([
        "PARENT01",
      ]);
      expect(report.removed).toBe(0);
      expect(parentKeyOf(db, "PARENT01")).toEqual({ version: 1, parent: null });
      expect(parentKeyOf(db, "CHILD001")).toEqual({
        version: 1,
        parent: "PARENT01",
      });
    },
  );

  it("removes from the report the pending entry of a waiting item that a later wave writes under a stored parent", () => {
    const { db } = openReplica();
    writeRecords(db, { libraryID: 1, items: [userItem("PARENT02", 1)] });
    const writer = new ReplicaWriter(db, "delta");
    const report = emptyReport();
    drain(
      writer.wave(
        db,
        { libraryID: 1, items: [childNote("CHILD001", 1, "PARENT01")] },
        { report },
      ),
    );
    expect(report.pending.map((problem) => problem.key)).toEqual(["CHILD001"]);
    drain(
      writer.wave(
        db,
        { libraryID: 1, items: [childNote("CHILD001", 2, "PARENT02")] },
        { report },
      ),
    );
    expect(report.pending).toEqual([]);
    expect(pendingRows(db)).toEqual([]);
  });

  it("counts the records of five waves in the report and holds no key of them", () => {
    const { db } = openReplica();
    const writer = new ReplicaWriter(db, "delta");
    const report = emptyReport();
    for (let wave = 0; wave < 5; wave++)
      drain(
        writer.wave(
          db,
          {
            libraryID: 1,
            items: Array.from({ length: WAVE_SIZE }, (_, n) =>
              userItem(`W${wave}${String(n).padStart(6, "0")}`, 1),
            ),
          },
          { report },
        ),
      );
    drain(writer.closePass(db, 1, { report }));
    expect(report).toEqual({
      written: 5 * WAVE_SIZE,
      removed: 0,
      pending: [],
      skipped: [],
    });
  });

  it("logs a refused record one time in a wave that also holds a waiting record", () => {
    const logs: LibraryLogRecord[] = [];
    setLibraryLogSink((record) => logs.push(record));
    const { db } = openReplica();
    writeRecords(db, {
      libraryID: 1,
      items: [
        userItem("REFUSED1", 1, { itemType: "spaceship" }),
        childNote("WAITING1", 1, "ABSENT01"),
      ],
    });
    expect(
      logs.filter((record) => JSON.stringify(record).includes("REFUSED1")),
    ).toHaveLength(1);
  });

  it("removes a released item from the pending list of the report of the same sync", () => {
    const { db } = openReplica();
    const writer = new ReplicaWriter(db, "delta");
    const report = emptyReport();
    drain(
      writer.wave(
        db,
        { libraryID: 1, items: [childNote("CHILD001", 1, "PARENT01")] },
        { report },
      ),
    );
    expect(report.pending.map((problem) => problem.key)).toEqual(["CHILD001"]);
    drain(
      writer.wave(
        db,
        { libraryID: 1, items: [userItem("PARENT01", 1)] },
        { report },
      ),
    );
    expect(report.pending).toEqual([]);
    expect(report.written).toBe(2);
  });

  it("keeps the embedded images of a library without access to notes pending and out of each reader, and writes them when the notes arrive", () => {
    const { db } = openReplica();
    const image = (key: string) =>
      userItem(key, 1, {
        itemType: "attachment",
        linkMode: "embedded_image",
        contentType: "image/png",
        parentItem: "NOTE0001",
      });
    const images = ["IMAGE001", "IMAGE002"];
    const first = writeRecords(db, {
      libraryID: 1,
      items: [userItem("PARENT01", 1), ...images.map(image)],
    });
    expect(first.pending.map((problem) => problem.key)).toEqual(images);
    expect(getAttachmentsByKey(db, 1, images)).toEqual([]);
    expect(getItemsByLibrary(db, 1).map((item) => item.key)).toEqual([
      "PARENT01",
    ]);
    expect(pendingRows(db).map((row) => (row as { key: string }).key)).toEqual(
      images,
    );
    writeRecords(db, {
      libraryID: 1,
      items: [childNote("NOTE0001", 1, "PARENT01")],
    });
    expect(
      getAttachmentsByKey(db, 1, images).map((attachment) => attachment.key),
    ).toEqual(images);
    expect(pendingRows(db)).toEqual([]);
    expect(replicaViolations(db)).toEqual([]);
  });

  it("skips and logs an unknown item type, and stores an item without its unknown field", () => {
    const logs: LibraryLogRecord[] = [];
    setLibraryLogSink((record) => logs.push(record));
    const { sqlite, db } = openReplica();
    const libraryID = upsertGroupLibrary(db, GROUP);
    const [webpage] = GOLDEN_ITEMS;
    const future: WebApiItem = {
      ...webpage!,
      key: "FUTR2TYP",
      data: {
        ...webpage!.data,
        key: "FUTR2TYP",
        itemType: "hologram",
        collections: [],
      },
    };
    const extended: WebApiItem = {
      ...webpage!,
      data: {
        ...webpage!.data,
        collections: [],
        futureField: "from a newer schema",
      },
    };
    const result = writeRecords(db, { libraryID, items: [future, extended] });
    expect(result.skipped).toEqual([
      {
        objectType: "item",
        key: "FUTR2TYP",
        version: 12,
        reason: "unknownItemType",
        detail: "unknown item type hologram",
      },
    ]);
    expect(result.written).toBe(1);
    expect(fieldsOf(sqlite, libraryID, "KC6WFG78").title).toBe(
      "Zotero Web API Documentation",
    );
    expect(
      logs.map(({ level, properties }) => ({ level, properties })),
    ).toEqual([
      { level: "warn", properties: { key: "FUTR2TYP", itemType: "hologram" } },
      {
        level: "warn",
        properties: {
          key: "KC6WFG78",
          field: "futureField",
          reason: "the Zotero schema of this version has no such field",
        },
      },
    ]);
  });

  it("stores a book without a field that the vendored schema lacks, and leaves its Extra as sent", () => {
    const logs: LibraryLogRecord[] = [];
    setLibraryLogSink((record) => logs.push(record));
    const { sqlite, db } = openReplica();
    const result = writeRecords(db, {
      libraryID: 1,
      items: [
        {
          key: "BOOK2FUT",
          version: 1,
          library: { type: "user", id: 1, name: "reader" },
          data: {
            key: "BOOK2FUT",
            version: 1,
            itemType: "book",
            title: "Kept",
            extra: "Note: kept",
            futureField: "x",
          },
        },
      ],
    });
    expect(result.written).toBe(1);
    expect(result.skipped).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(fieldsOf(sqlite, 1, "BOOK2FUT")).toEqual({
      title: "Kept",
      extra: "Note: kept",
    });
    expect(logs.map(({ properties }) => properties)).toEqual([
      {
        key: "BOOK2FUT",
        field: "futureField",
        reason: "the Zotero schema of this version has no such field",
      },
    ]);
  });

  it("stores what a reader can use from a record that the strict sync of the client rejects", () => {
    const logs: LibraryLogRecord[] = [];
    setLibraryLogSink((record) => logs.push(record));
    const { sqlite, db } = openReplica();
    const base = {
      version: 1,
      library: { type: "user", id: 1, name: "reader" },
    } as const;
    const result = writeRecords(db, {
      libraryID: 1,
      items: [
        {
          ...base,
          key: "BOOK2MAP",
          data: {
            key: "BOOK2MAP",
            version: 1,
            itemType: "book",
            title: "Atlas",
            creators: [
              {
                creatorType: "cartographer",
                firstName: "Ada",
                lastName: "Lovelace",
              },
            ],
          },
        },
        {
          ...base,
          key: "PDF2NOTE",
          data: {
            key: "PDF2NOTE",
            version: 1,
            itemType: "attachment",
            linkMode: "imported_file",
            filename: "a.pdf",
          },
        },
        {
          ...base,
          key: "NOTE2TXT",
          data: {
            key: "NOTE2TXT",
            version: 1,
            itemType: "annotation",
            parentItem: "PDF2NOTE",
            annotationType: "note",
            annotationText: "Body",
            annotationComment: "Comment",
            annotationSortIndex: "00000|000000|00000",
            annotationPosition: "{}",
          },
        },
      ],
    });
    expect([...result.pending, ...result.skipped]).toEqual([]);
    expect(
      sqlite
        .prepare(
          `select t.creatorType, c.firstName, c.lastName from itemCreators join creators c using (creatorID)
          join creatorTypes t using (creatorTypeID)`,
        )
        .all(),
    ).toEqual([
      { creatorType: "author", firstName: "Ada", lastName: "Lovelace" },
    ]);
    expect(
      sqlite.prepare("select type, text, comment from itemAnnotations").all(),
    ).toEqual([{ type: 2, text: null, comment: "Comment" }]);
    expect(logs.map(({ properties }) => properties)).toEqual([
      { key: "BOOK2MAP", creatorType: "cartographer", itemType: "book" },
    ]);
  });

  it("stores the other records that the strict sync of the client rejects", () => {
    const { sqlite, db } = openReplica();
    const library = { type: "user", id: 1, name: "reader" } as const;
    const result = writeRecords(db, {
      libraryID: 1,
      collections: [
        {
          key: "COLL2EMP",
          version: 1,
          library,
          data: {
            key: "COLL2EMP",
            version: 1,
            name: "",
            parentCollection: false,
            relations: {},
          },
        },
      ],
      items: [
        {
          key: "BOOK2FST",
          version: 1,
          library,
          data: {
            key: "BOOK2FST",
            version: 1,
            itemType: "book",
            dateAdded: "2024-02-30T00:00:00Z",
            creators: [
              {
                creatorType: "author",
                firstName: "Ada",
              } satisfies Partial<WebApiCreator> as WebApiCreator,
            ],
          },
        },
        {
          key: "PDF2COLR",
          version: 1,
          library,
          data: {
            key: "PDF2COLR",
            version: 1,
            itemType: "attachment",
            linkMode: "imported_file",
            filename: "a.pdf",
          },
        },
        {
          key: "ANN2COLR",
          version: 1,
          library,
          data: {
            key: "ANN2COLR",
            version: 1,
            itemType: "annotation",
            parentItem: "PDF2COLR",
            annotationType: "highlight",
            annotationText: "Text",
            annotationColor: "red",
            annotationSortIndex: "not a sort index",
            annotationPosition: "{}",
          },
        },
      ],
    });
    expect([...result.pending, ...result.skipped]).toEqual([]);
    expect(
      sqlite.prepare("select collectionName from collections").all(),
    ).toEqual([{ collectionName: "" }]);
    expect(
      sqlite
        .prepare(
          "select c.firstName, c.lastName, c.fieldMode from itemCreators join creators c using (creatorID)",
        )
        .all(),
    ).toEqual([{ firstName: "Ada", lastName: "", fieldMode: 0 }]);
    const added = sqlite
      .prepare("select dateAdded from items where key = 'BOOK2FST'")
      .get() as { dateAdded: string };
    expect(added.dateAdded).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(added.dateAdded).not.toBe("2024-02-30 00:00:00");
    expect(
      sqlite.prepare("select color, sortIndex from itemAnnotations").all(),
    ).toEqual([{ color: "red", sortIndex: "not a sort index" }]);
  });

  it("leaves out a field the item type lacks and an invalid value, and keeps a creator without a name as the client does", () => {
    const logs: LibraryLogRecord[] = [];
    setLibraryLogSink((record) => logs.push(record));
    const { sqlite, db } = openReplica();
    const result = writeRecords(db, {
      libraryID: 1,
      items: [
        {
          key: "BOOK2BAD",
          version: 1,
          library: { type: "user", id: 1, name: "reader" },
          data: {
            key: "BOOK2BAD",
            version: 1,
            itemType: "book",
            title: "Kept",
            websiteTitle: "Not a book field",
            accessDate: "yesterday",
            pages: { from: 1 },
            creators: [
              { creatorType: "author", firstName: " ", lastName: "" },
              { creatorType: "author", name: "Kept" },
            ],
          },
        },
      ],
    });
    expect(result.written).toBe(1);
    expect(fieldsOf(sqlite, 1, "BOOK2BAD")).toEqual({ title: "Kept" });
    expect(
      sqlite
        .prepare(
          "select lastName, orderIndex from itemCreators join creators using (creatorID)",
        )
        .all(),
    ).toEqual([
      { lastName: "", orderIndex: 0 },
      { lastName: "Kept", orderIndex: 1 },
    ]);
    expect(
      logs.map(({ properties }) => properties.reason ?? properties.field),
    ).toEqual([
      "not a field of item type book",
      "invalid access date yesterday",
      "a object is not a field value",
    ]);
  });

  it("skips an annotation of an unknown type and an attachment of an unknown link mode", () => {
    const { sqlite, db } = openReplica();
    const base = {
      version: 1,
      library: { type: "user", id: 1, name: "reader" },
    } as const;
    const result = writeRecords(db, {
      libraryID: 1,
      items: [
        {
          ...base,
          key: "FUTR2LNK",
          data: {
            key: "FUTR2LNK",
            version: 1,
            itemType: "attachment",
            linkMode: "hologram",
          },
        },
        {
          ...base,
          key: "FUTR2ANN",
          data: {
            key: "FUTR2ANN",
            version: 1,
            itemType: "annotation",
            annotationType: "hologram",
          },
        },
      ],
    });
    expect(result.skipped).toEqual([
      {
        objectType: "item",
        key: "FUTR2LNK",
        version: 1,
        reason: "unknownLinkMode",
        detail: "unknown link mode hologram",
      },
      {
        objectType: "item",
        key: "FUTR2ANN",
        version: 1,
        reason: "unknownAnnotationType",
        detail: "unknown annotation type hologram",
      },
    ]);
    expect(sqlite.prepare("select count(*) as n from items").get()).toEqual({
      n: 0,
    });
  });

  it("writes no read time when an update of a personal attachment brings one that is not an integer, where the client keeps the old one (a known difference of @zotlit/zotero-compat)", () => {
    const { sqlite, db } = openReplica();
    const attachment = (version: number, lastRead: unknown): WebApiItem => ({
      key: "PDF2SOON",
      version,
      library: { type: "user", id: 1, name: "reader" },
      data: {
        key: "PDF2SOON",
        version,
        itemType: "attachment",
        linkMode: "imported_file",
        filename: "paper.pdf",
        contentType: "application/pdf",
        lastRead: lastRead as number,
      },
    });
    const stored = () =>
      sqlite
        .prepare(
          "select lastRead from itemAttachments join items using (itemID) where key = 'PDF2SOON'",
        )
        .get();
    writeRecords(db, { libraryID: 1, items: [attachment(1, 123)] });
    expect(stored()).toEqual({ lastRead: 123 });
    writeRecords(db, { libraryID: 1, items: [attachment(2, "soon")] });
    expect(stored()).toEqual({ lastRead: null });
  });

  it("stores the canonical character set of an attachment, as the client's attachmentCharset setter does, and none for a label the client does not know", () => {
    const { sqlite, db } = openReplica();
    const attachment = (key: string, charset: string): WebApiItem => ({
      key,
      version: 1,
      library: { type: "user", id: 1, name: "reader" },
      data: {
        key,
        version: 1,
        itemType: "attachment",
        linkMode: "imported_url",
        filename: "page.html",
        contentType: "text/html",
        charset,
      },
    });
    writeRecords(db, {
      libraryID: 1,
      items: [
        attachment("CHARSET1", " Latin1 "),
        attachment("CHARSET2", "UTF8"),
        attachment("CHARSET3", "big5-hkscs"),
        attachment("CHARSET4", "made-up"),
      ],
    });
    expect(
      sqlite
        .prepare(
          `select i.key, c.charset from itemAttachments a join items i using (itemID)
            left join charsets c using (charsetID) order by i.key`,
        )
        .all(),
    ).toEqual([
      { key: "CHARSET1", charset: "windows-1252" },
      { key: "CHARSET2", charset: "utf-8" },
      { key: "CHARSET3", charset: null },
      { key: "CHARSET4", charset: null },
    ]);
  });

  it("throws on a creator name or a collection name that is a number, as the importer did before the rules moved", () => {
    const { db } = openReplica();
    expect(() =>
      writeRecords(db, {
        libraryID: 1,
        collections: [
          {
            key: "COLLNUM1",
            version: 1,
            library: { type: "user", id: 1, name: "reader" },
            data: withNumericName<WebApiCollection["data"]>({
              key: "COLLNUM1",
              version: 1,
              name: "",
              parentCollection: false,
            }),
          },
        ],
      }),
    ).toThrow(TypeError);
    expect(() =>
      writeRecords(db, {
        libraryID: 1,
        items: [
          {
            key: "BOOK2NUM",
            version: 1,
            library: { type: "user", id: 1, name: "reader" },
            data: {
              key: "BOOK2NUM",
              version: 1,
              itemType: "book",
              creators: [withNumericName({ creatorType: "author", name: "" })],
            },
          },
        ],
      }),
    ).toThrow(TypeError);
  });

  it("keeps lastRead in the personal library only, and the annotation author", () => {
    const { sqlite, db } = openReplica();
    const [parent, link] = GOLDEN_ITEMS;
    const pdf: WebApiItem = {
      ...link!,
      key: "PDF2READ",
      data: {
        ...link!.data,
        key: "PDF2READ",
        linkMode: "imported_file",
        filename: "paper.pdf",
        contentType: "application/pdf",
        note: "",
        lastRead: 1700000000,
      },
    };
    const annotation: WebApiItem = {
      ...link!,
      key: "ANN2AUTH",
      data: {
        key: "ANN2AUTH",
        version: 9,
        itemType: "annotation",
        parentItem: "PDF2READ",
        annotationType: "highlight",
        annotationAuthorName: " Reader Two ",
        annotationText: "quoted",
        annotationComment: "",
        annotationColor: "",
        annotationPageLabel: "3",
        annotationSortIndex: "00002|000100|00050",
        annotationPosition: ' {"pageIndex":2,"rects":[[1,2,3,4]]}',
        tags: [],
        relations: {},
        dateAdded: "2024-01-01T00:00:00Z",
        dateModified: "2024-01-01T00:00:00Z",
      },
    };
    const personal = { ...parent!, data: { ...parent!.data, collections: [] } };
    writeRecords(db, { libraryID: 1, items: [personal, pdf, annotation] });
    const groupID = upsertGroupLibrary(db, GROUP);
    writeRecords(db, { libraryID: groupID, items: [personal, pdf] });
    expect(
      sqlite
        .prepare(
          "select i.libraryID, a.linkMode, a.path, a.lastRead from itemAttachments a join items i using (itemID) where i.key = 'PDF2READ' order by i.libraryID",
        )
        .all(),
    ).toEqual([
      {
        libraryID: 1,
        linkMode: 0,
        path: "storage:paper.pdf",
        lastRead: 1700000000,
      },
      {
        libraryID: groupID,
        linkMode: 0,
        path: "storage:paper.pdf",
        lastRead: null,
      },
    ]);
    expect(
      sqlite
        .prepare(
          "select type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal from itemAnnotations",
        )
        .get(),
    ).toEqual({
      type: 1,
      authorName: "Reader Two",
      text: "quoted",
      comment: null,
      color: "#ffd400",
      pageLabel: "3",
      sortIndex: "00002|000100|00050",
      position: ' {"pageIndex":2,"rects":[[1,2,3,4]]}',
      isExternal: 0,
    });
  });

  it("runs no correlated subquery that scans a table, so a purge reads each table once and probes the rest through an index", () => {
    const { sqlite, db } = openReplica();
    const statements = new Set<string>();
    const prepare = sqlite.prepare.bind(sqlite);
    sqlite.prepare = (source: string) => {
      statements.add(source);
      return prepare(source);
    };
    applyScenario(db);
    applyScenario(db);
    writeRecords(db, {
      libraryID: 1,
      deleted: { items: ["ART2FULL"], collections: ["CL2THSIS"] },
    });
    sqlite.prepare = prepare;
    const purges = [...statements].filter((source) =>
      /^delete from (?:itemDataValues|creators|tags)\s/.test(source),
    );
    expect(purges.length).toBe(3);
    const correlatedScans = [...statements].filter((source) => {
      const plan = prepare(`explain query plan ${source}`).all() as {
        id: number;
        parent: number;
        detail: string;
      }[];
      const inCorrelated = (row: (typeof plan)[number]): boolean => {
        const parent = plan.find((step) => step.id === row.parent);
        if (!parent) return false;
        return parent.detail.includes("CORRELATED") || inCorrelated(parent);
      };
      return plan.some(
        (row) =>
          row.detail.startsWith("SCAN ") &&
          !row.detail.includes("VIRTUAL TABLE") &&
          inCorrelated(row),
      );
    });
    expect(correlatedScans).toEqual([]);
  });
});
