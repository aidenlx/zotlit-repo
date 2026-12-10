import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { Effect } from "effect";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";

import type { ItemQueryReaderError } from "./index.ts";
import {
  ItemQueryDatabase,
  readAttachmentAnnotations,
  readItemAnnotations,
  readItemAttachments,
  readItemNotes,
} from "./index.ts";

import { connectClient } from "#desktop/node-client.ts";
import { relations } from "#drizzle/relations.ts";
import { openParityPair } from "#replica/__fixtures__/parity.ts";

const require = createRequire(import.meta.url);
const sqliteWasm = await loadSqliteWasm({
  wasm: readFileSync(require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")),
  storage: "memory",
});

const READERS: readonly (readonly [
  reader: string,
  read: (
    ids: readonly number[],
  ) => Effect.Effect<
    readonly unknown[],
    ItemQueryReaderError,
    ItemQueryDatabase
  >,
  outer: string,
])[] = [
  ["item-annotations", readItemAnnotations, "annotationParent"],
  ["attachment-annotations", readAttachmentAnnotations, "annotationAttachment"],
  ["item-attachments", readItemAttachments, "attachmentParent"],
  ["item-notes", readItemNotes, "noteParent"],
];

function statementTexts(): Map<string, string> {
  using scenario = openScenarioDatabase(connectClient);
  const queries: string[] = [];
  const db = drizzle({
    client: scenario.sqlite,
    relations,
    logger: {
      logQuery(query) {
        queries.push(query);
      },
    },
  });
  return new Map(
    READERS.map(([reader, read]) => {
      Effect.runSync(
        Effect.provideService(read([1]), ItemQueryDatabase, { client: db }),
      );
      return [reader, queries.at(-1)!];
    }),
  );
}

function planOf(db: ZoteroDatabase, text: string): string[] {
  return db
    .all<{ parent: number; detail: string }>(
      sql.raw(`explain query plan ${text}`),
    )
    .filter((row) => Number(row.parent) === 0)
    .map((row) => row.detail);
}

it("reads each Relation List page from the parent, then its children in index order, on both layouts and both engines", () => {
  const texts = statementTexts();
  using highest = openScenarioDatabase(connectClient);
  using lowest = openScenarioDatabase(connectClient, { layout: "lowest" });
  using nodeReplica = openParityPair();
  const wasm = sqliteWasm.open({ file: "/relation-plans.sqlite", relations });
  using wasmReplica = openParityPair({
    openReplica: () => ({ db: wasm.db, close: () => wasm.close() }),
  });
  const sides = {
    "Zotero database": highest.db,
    "Zotero database of the lowest layout": lowest.db,
    "replica on node:sqlite": nodeReplica.replica.db,
    "replica on sqlite-wasm": wasmReplica.replica.db,
  };
  for (const [side, db] of Object.entries(sides))
    for (const [reader, , outer] of READERS) {
      const plan = planOf(db, texts.get(reader)!);
      const loops = plan.filter((detail) => /^(?:SCAN|SEARCH) /u.test(detail));
      expect(loops[0], `${reader} on ${side}`).toBe(
        `SEARCH ${outer} USING INTEGER PRIMARY KEY (rowid=?)`,
      );
      expect(
        plan.filter((detail) => detail.startsWith("USE TEMP B-TREE")),
        `${reader} on ${side}`,
      ).toEqual([
        expect.stringMatching(
          /^USE TEMP B-TREE FOR LAST \d TERMS OF ORDER BY$/u,
        ),
      ]);
    }
});
