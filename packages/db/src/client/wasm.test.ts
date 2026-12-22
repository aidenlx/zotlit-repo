import type { ZoteroDatabase } from "#index.ts";
import { Effect } from "effect";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_ITEMS,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";

import {
  readLibraryCitekeys,
  readLibraryItems,
} from "#__fixtures__/library-reads.ts";
import { connectClient } from "#desktop/node-client.ts";
import {
  ItemQueryDatabase,
  readAnnotationScanPage,
  readAttachmentScanPage,
  readCollectionPaths,
  readFieldVocabulary,
  readHydrateChunk,
  readItemNotes,
  readScanPage,
} from "#item-query/index.ts";
import { getItemDisplayRefByID } from "#queries/item-ref.ts";
import { getLibraries } from "#queries/libraries.ts";

const driverRequire = createRequire(
  createRequire(import.meta.url).resolve("@zotlit/sqlite"),
);
const wasm = readFileSync(
  driverRequire.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);
const sqlite = await loadSqliteWasm({ wasm, storage: "memory" });

const { personal } = SCENARIO_LIBRARIES;

function readAll(db: ZoteroDatabase, articleID: number) {
  const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>): A =>
    Effect.runSync(
      Effect.provideService(effect, ItemQueryDatabase, { client: db }),
    );
  const scan = { libraryID: personal.libraryID };
  return {
    libraries: getLibraries(db),
    items: readLibraryItems(db, personal.libraryID),
    citekeys: readLibraryCitekeys(db, personal.libraryID),
    display: getItemDisplayRefByID(db, articleID),
    scan: run(readScanPage(scan)),
    attachments: run(readAttachmentScanPage(scan)),
    annotations: run(readAnnotationScanPage(scan)),
    notes: run(readItemNotes([articleID])),
    hydrated: run(
      Effect.gen(function* () {
        const vocabulary = yield* readFieldVocabulary;
        const collectionPaths = yield* readCollectionPaths(personal);
        return yield* readHydrateChunk({
          vocabulary,
          itemIDs: [articleID],
          fields: { builtIn: [], custom: [] },
          relations: ["creators"],
          collectionPaths,
        });
      }),
    ),
  };
}

describe("the wasm client", () => {
  it("gives the readers the same results as the Node client on an imported scenario database", () => {
    using scenario = openScenarioDatabase(connectClient, {
      annotations: true,
      layout: "highest",
    });
    const { itemID } = scenario.sqlite
      .prepare("select itemID from items where key = ?")
      .get(SCENARIO_ITEMS.fullDateArticle.key) as { itemID: number };
    using client = sqlite.open({ file: "/zotero.sqlite" });
    client.import(scenario.sqlite.serialize());

    const expected = readAll(scenario.db, itemID);
    expect(expected.scan.length).toBeGreaterThan(0);
    expect(expected.annotations.length).toBeGreaterThan(0);
    expect(readAll(client.db, itemID)).toEqual(expected);
  });
});
