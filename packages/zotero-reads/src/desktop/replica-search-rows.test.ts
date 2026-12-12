import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import {
  closeBuild,
  createReplica,
  drain,
  emptyReport,
  ReplicaWriter,
} from "@zotlit/db/replica";
import {
  createReplicaSearchTables,
  followLocalSearchIndex,
  writePendingSearchRecords,
} from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type {
  Creator as WebApiCreator,
  Item as WebApiItem,
  ItemData as WebApiItemData,
} from "@zotlit/zotero-api";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import { searchSource } from "#__fixtures__/full-text-search.ts";

const LIBRARY = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-replica-search-rows-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const person = (firstName: string, lastName: string): WebApiCreator => ({
  creatorType: "author",
  firstName,
  lastName,
});
const SHARED = [person("Ada", "Lovelace"), person("Grace", "Hopper")];

const item = (
  key: string,
  version: number,
  data: Partial<WebApiItemData>,
): WebApiItem =>
  Object.assign({} satisfies Partial<WebApiItem> as WebApiItem, {
    key,
    version,
    library: { type: "user", id: 7, name: "user" },
    data: {
      key,
      version,
      itemType: "journalArticle",
      title: `Search row ${key}`,
      ...data,
    },
  });

const WAVE = [
  item("NOCREAT1", 1, { creators: [] }),
  item("ONECREAT", 1, { creators: [person("Ada", "Lovelace")] }),
  item("TRASHED1", 1, { creators: [person("Kept", "Out")], deleted: 1 }),
  item("MANYCRE1", 1, {
    language: "ja",
    creators: [
      person("太郎", "山田"),
      { creatorType: "author", name: "World Health Organization" },
      person("Jean-Paul", "Sartre"),
    ],
  }),
  item("NOTE0001", 1, { itemType: "note", parentItem: "ONECREAT" }),
  item("ONENAME1", 1, {
    creators: [{ creatorType: "editor", name: "Royal Society" }],
  }),
  item("SAMELST1", 1, { creators: SHARED }),
  item("SAMELST2", 1, { creators: SHARED }),
];

const searchRows = (db: ZoteroDatabase) =>
  db.all(
    "select d.key, s.title, s.shortTitle, s.creators, s.venue, s.year from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID order by d.key",
  );

function writtenRows(later: readonly WebApiItem[]) {
  const handle = nodeReplicaDriver(mkdtempSync(join(root, "file-")), {
    searchTokenizer: { library: LIBRARY!, version: 1 },
  }).open("replica.sqlite");
  const { db } = handle;
  createReplica(db);
  createReplicaSearchTables(db, 1);
  const build = new ReplicaWriter(db, "build");
  drain(
    build.wave(db, { libraryID: 1, items: WAVE }, { report: emptyReport() }),
  );
  drain(closeBuild(db));
  if (later.length > 0) {
    const delta = new ReplicaWriter(db, "delta");
    const report = emptyReport();
    drain(delta.wave(db, { libraryID: 1, items: later }, { report }));
    drain(delta.closePass(db, 1, { report }));
    drain(delta.finish(db));
  }
  const written = searchRows(db);
  followLocalSearchIndex(db, searchSource(db));
  while (db.transaction((tx) => writePendingSearchRecords(tx, 50)) > 0);
  const recorded = searchRows(db);
  handle.close();
  return { written, recorded };
}

describe.skipIf(LIBRARY === null)(
  "the search rows of the replica writer",
  () => {
    it("give each item the creators of the search record of its stored creators, in a build and in a later sync", () => {
      const built = writtenRows([]);
      expect(built.written.map((row) => [row["key"], row["creators"]])).toEqual(
        [
          ["MANYCRE1", expect.stringContaining("World Health Organization")],
          ["NOCREAT1", ""],
          ["ONECREAT", "Ada Lovelace"],
          ["ONENAME1", "Royal Society"],
          ["SAMELST1", "Ada Lovelace; Grace Hopper"],
          ["SAMELST2", "Ada Lovelace; Grace Hopper"],
        ],
      );
      expect(built.written).toEqual(built.recorded);

      const synced = writtenRows([
        item("SAMELST1", 2, { creators: SHARED.toReversed() }),
        item("NOCREAT1", 2, { creators: [person("Alan", "Turing")] }),
        item("ONECREAT", 2, { creators: [] }),
        item("SAMELST2", 2, { creators: SHARED.toReversed() }),
      ]);
      expect(
        synced.written.map((row) => [row["key"], row["creators"]]),
      ).toEqual([
        ["MANYCRE1", built.written[0]!["creators"]],
        ["NOCREAT1", "Alan Turing"],
        ["ONECREAT", ""],
        ["ONENAME1", "Royal Society"],
        ["SAMELST1", "Grace Hopper; Ada Lovelace"],
        ["SAMELST2", "Grace Hopper; Ada Lovelace"],
      ]);
      expect(synced.written).toEqual(synced.recorded);
    });
  },
);
