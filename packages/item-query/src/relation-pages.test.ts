import type { Effect } from "effect";
import { Exit } from "effect";
import type { DatabaseSync } from "node:sqlite";
import { StatementSync } from "node:sqlite";
import { expect, it, vi } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { bulkItemKey, openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
import { HYDRATE_CHUNK_SIZE, SCAN_PAGE_SIZE } from "@zotlit/db/item-query";
import {
  openNodeReplica,
  openParityPair,
} from "@zotlit/db/replica/parity-pair";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import {
  relatedAttachments,
  relatedItemAnnotations,
  relatedItemNotes,
  relationChunk,
} from "./relation-hydration.ts";

declare module "node:sqlite" {
  interface StatementSync {
    resetStats(): void;
    stat(counter: "vmStep"): number;
  }
}

const MARKS_PER_PAPER = 200;
const MARKED_PAPERS = 8;

interface Copy extends Disposable {
  readonly db: ZoteroDatabase;
  readonly sqlite: DatabaseSync;
}

const COPIES: readonly { layout: string; open: () => Copy }[] = [
  {
    layout: "Zotero database",
    open: () => openScenarioDatabase(connectClient),
  },
  {
    layout: "Zotero database of the lowest layout",
    open: () => openScenarioDatabase(connectClient, { layout: "lowest" }),
  },
  {
    layout: "Web Library Replica",
    open: () => {
      let sqlite: DatabaseSync | undefined;
      const pair = openParityPair({
        openReplica: () => {
          const replica = openNodeReplica();
          sqlite = replica.sqlite;
          return replica;
        },
      });
      return {
        db: pair.replica.db,
        sqlite: sqlite!,
        [Symbol.dispose]: () => pair[Symbol.dispose](),
      };
    },
  },
];

function seedMarkedChunk(sqlite: DatabaseSync) {
  const { libraryID } = sqlite
    .prepare("select libraryID from libraries where type = 'user'")
    .get() as { libraryID: number };
  const typeID = (name: string) =>
    (
      sqlite
        .prepare("select itemTypeID from itemTypesCombined where typeName = ?")
        .get(name) as { itemTypeID: number }
    ).itemTypeID;
  const insertItem = sqlite.prepare(
    "insert into items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key) values (?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)",
  );
  const item = (type: string, key: string) =>
    Number(insertItem.run(typeID(type), libraryID, key).lastInsertRowid);
  const papers = Array.from({ length: HYDRATE_CHUNK_SIZE }, (_, index) =>
    item("journalArticle", `P${bulkItemKey(index).slice(3)}AA`),
  );
  const marked = Array.from(
    { length: MARKED_PAPERS },
    (_, index) => papers[index * 31 + 3]!,
  );
  for (const [paper, parentID] of marked.entries()) {
    const pdf = item("attachment", `F${bulkItemKey(paper).slice(3)}AA`);
    sqlite
      .prepare(
        "insert into itemAttachments (itemID, parentItemID, linkMode, contentType) values (?, ?, 0, 'application/pdf')",
      )
      .run(pdf, parentID);
    for (let mark = 0; mark < MARKS_PER_PAPER; mark++)
      sqlite
        .prepare(
          "insert into itemAnnotations (itemID, parentItemID, type, sortIndex, position, isExternal) values (?, ?, 1, ?, '{}', 0)",
        )
        .run(
          item(
            "annotation",
            `M${bulkItemKey(paper * MARKS_PER_PAPER + mark).slice(3)}A2`,
          ),
          pdf,
          String(MARKS_PER_PAPER - mark).padStart(5, "0"),
        );
  }
  return { papers, marked };
}

it.each(COPIES)(
  "reads the 1,600 marks of a chunk in 4 pages, each page from the paper of the last row on, on the $layout",
  async ({ open }) => {
    using copy = open();
    const { papers, marked } = seedMarkedChunk(copy.sqlite);

    const steps: number[] = [];
    const all = Object.getOwnPropertyDescriptor(StatementSync.prototype, "all")!
      .value as StatementSync["all"];
    const spy = vi
      .spyOn(StatementSync.prototype, "all")
      .mockImplementation(function (
        this: StatementSync,
        ...args: Parameters<StatementSync["all"]>
      ) {
        if (!this.sourceSQL.includes('"annotationParent"."itemID" in'))
          return all.apply(this, args);
        this.resetStats();
        const rows = all.apply(this, args);
        steps.push(this.stat("vmStep"));
        return rows;
      });
    const run = await runEffect(
      relatedItemAnnotations(relationChunk(), [...papers].reverse()),
      { client: copy.db },
    ).finally(() => spy.mockRestore());
    if (!Exit.isSuccess(run.exit)) throw new Error(String(run.exit.cause));
    expect(run.exit.value.map((row) => row.parent.itemID)).toEqual(
      [...marked]
        .reverse()
        .flatMap((id) => Array<number>(MARKS_PER_PAPER).fill(id)),
    );

    const pages = run.events.flatMap((event) =>
      event.type === "statement" &&
      event.statement.reader === "item-annotations"
        ? [event.statement]
        : [],
    );
    expect(pages.map((page) => page.rows.length)).toEqual([
      SCAN_PAGE_SIZE,
      SCAN_PAGE_SIZE,
      SCAN_PAGE_SIZE,
      MARKED_PAPERS * MARKS_PER_PAPER - 3 * SCAN_PAGE_SIZE,
    ]);
    const sorted = [...papers].sort((a, b) => a - b);
    const bound = pages.map((page) =>
      Object.entries(page.params).flatMap(([name, value]) =>
        /^id\d+$/u.test(name) && value !== null ? [value as number] : [],
      ),
    );
    expect(bound[0]).toEqual(sorted);
    for (let k = 1; k < pages.length; k++) {
      const last = pages[k - 1]!.rows.at(-1) as { parent: { itemID: number } };
      expect(bound[k]).toEqual(sorted.filter((id) => id >= last.parent.itemID));
    }
    const [first, ...later] = steps;
    expect(later).toHaveLength(3);
    for (const page of later)
      expect(page).toBeLessThanOrEqual(
        first! * (1 + MARKS_PER_PAPER / SCAN_PAGE_SIZE),
      );
    expect(later.at(-1)).toBeLessThanOrEqual(
      first! * (MARKS_PER_PAPER / SCAN_PAGE_SIZE),
    );
  },
);

const CHILDREN_PER_PARENT = [250, 250, 0, 100] as const;

it.each(
  COPIES.flatMap((copy) =>
    (["item-attachments", "item-notes"] as const).map((reader) => ({
      ...copy,
      reader,
    })),
  ),
)(
  "ends a $reader page between two parents and binds the next page from the parent of its last row, on the $layout",
  async ({ open, reader }) => {
    using copy = open();
    const { sqlite } = copy;
    const { libraryID } = sqlite
      .prepare("select libraryID from libraries where type = 'user'")
      .get() as { libraryID: number };
    const typeID = (name: string) =>
      (
        sqlite
          .prepare(
            "select itemTypeID from itemTypesCombined where typeName = ?",
          )
          .get(name) as { itemTypeID: number }
      ).itemTypeID;
    const insertItem = sqlite.prepare(
      "insert into items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key) values (?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)",
    );
    const item = (type: string, key: string) =>
      Number(insertItem.run(typeID(type), libraryID, key).lastInsertRowid);
    const parents = CHILDREN_PER_PARENT.map((_, index) =>
      item("journalArticle", `Q${bulkItemKey(index).slice(3)}AA`),
    );
    const insertChild =
      reader === "item-attachments"
        ? sqlite.prepare(
            "insert into itemAttachments (itemID, parentItemID, linkMode, contentType) values (?, ?, 0, 'application/pdf')",
          )
        : sqlite.prepare(
            "insert into itemNotes (itemID, parentItemID, note, title) values (?, ?, '', '')",
          );
    let child = 0;
    for (const [index, count] of CHILDREN_PER_PARENT.entries())
      for (let at = 0; at < count; at++, child++)
        insertChild.run(
          item(
            reader === "item-attachments" ? "attachment" : "note",
            `C${bulkItemKey(child).slice(3)}A2`,
          ),
          parents[index]!,
        );
    const [first, second, empty, last] = parents;

    const chunk = relationChunk();
    const ids = [last!, empty!, second!, first!];
    const read: Effect.Effect<
      readonly { readonly parent: { readonly itemID: number } }[],
      ItemQueryReaderError,
      ItemQueryDatabase
    > =
      reader === "item-attachments"
        ? relatedAttachments(chunk, ids)
        : relatedItemNotes(chunk, ids);
    const run = await runEffect(read, { client: copy.db });
    if (!Exit.isSuccess(run.exit)) throw new Error(String(run.exit.cause));
    expect(run.exit.value.map((row) => row.parent.itemID)).toEqual([
      ...Array<number>(100).fill(last!),
      ...Array<number>(250).fill(second!),
      ...Array<number>(250).fill(first!),
    ]);
    const pages = run.events.flatMap((event) =>
      event.type === "statement" && event.statement.reader === reader
        ? [event.statement]
        : [],
    );
    expect(pages.map((page) => page.rows.length)).toEqual([
      SCAN_PAGE_SIZE,
      100,
    ]);
    expect(
      pages.map((page) =>
        Object.entries(page.params).flatMap(([name, value]) =>
          /^id\d+$/u.test(name) && value !== null ? [value as number] : [],
        ),
      ),
    ).toEqual([
      [first, second, empty, last],
      [second, empty, last],
    ]);
  },
);
