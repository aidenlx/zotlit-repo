import type { ZoteroDatabase } from "#client/database.ts";

import { sql } from "@zotlit/sqlite";

import { REPLICA_INDEX_DDL } from "./schema.ts";
import { closeActivity } from "./sql/closeActivity.sql";
import { closeIndexedItems } from "./sql/closeIndexedItems.sql";
import { closeMembers } from "./sql/closeMembers.sql";
import { deleteSyncMeta } from "./sql/deleteSyncMeta.sql";
import { nextMemberRange } from "./sql/nextMemberRange.sql";
import { nextSearchRange } from "./sql/nextSearchRange.sql";
import { stageAnnotations } from "./sql/stageAnnotations.sql";
import { stageHolders } from "./sql/stageHolders.sql";
import { stageNotes } from "./sql/stageNotes.sql";
import { stageReads } from "./sql/stageReads.sql";
import { syncMetaValue } from "./sql/syncMetaValue.sql";
import { writeSyncMeta } from "./sql/writeSyncMeta.sql";
import { BUILD_ACTIVITY_DDL } from "./sync-tables.ts";

import { KEY_INDEX_DDL } from "#search/ddl.ts";
import { hasTable } from "#search/index-tables.ts";
import { insertTexts, PAPER_TEXTS, PAPER_WORDS } from "#search/text-index.ts";

export const SEARCH_RANGE = 2000;

export const MEMBER_RANGE = 2000;

export const CLOSED_KEY = "closed";

const CURSOR_KEY = "searchCursor";

export type CloseState = "none" | "started" | "closed";

const STAGED_ACTIVITY = [
  stageReads,
  stageNotes,
  stageAnnotations,
  stageHolders,
  closeActivity,
];

export const ACTIVITY_COMMITS = STAGED_ACTIVITY.length;

function* stageActivity(db: ZoteroDatabase): Generator<boolean> {
  db.run("drop table if exists replicaBuildActivity");
  db.run("drop table if exists replicaBuildHolders");
  for (const statement of BUILD_ACTIVITY_DDL) db.run(statement);
  for (const [at, statement] of STAGED_ACTIVITY.entries()) {
    db.run(statement());
    if (at === STAGED_ACTIVITY.length - 1) {
      db.run("drop table replicaBuildActivity");
      db.run("drop table replicaBuildHolders");
    }
    yield true;
  }
}

export function closeState(db: ZoteroDatabase): CloseState {
  if (
    (!hasTable(db, "replicaBuildMembers") &&
      hasTable(db, "replicaBuildSearch")) ||
    hasTable(db, "replicaBuildActivity") ||
    hasTable(db, "replicaBuildHolders")
  )
    return "started";
  return db.get(syncMetaValue({ key: CLOSED_KEY })) === undefined
    ? "none"
    : "closed";
}

export function* closeBuild(
  db: ZoteroDatabase,
  finish?: (db: ZoteroDatabase) => Generator<void>,
): Generator<boolean> {
  if (hasTable(db, "replicaBuildMembers")) {
    for (let after = 0; ;) {
      const { high } = db.get(nextMemberRange({ after, limit: MEMBER_RANGE }))!;
      if (high === null) break;
      db.run(closeMembers({ after, high }));
      after = high;
      yield false;
    }
    db.run("drop table replicaBuildMembers");
    yield true;
  }
  for (const [at, statement] of REPLICA_INDEX_DDL.entries()) {
    if (at > 0) yield false;
    db.run(statement);
  }
  yield true;
  const search = hasTable(db, "itemIndex");
  if (search && hasTable(db, "replicaBuildSearch")) {
    const papers = hasTable(db, PAPER_TEXTS.ends) ? PAPER_TEXTS : PAPER_WORDS;
    for (;;) {
      const after = Number(
        db.get(syncMetaValue({ key: CURSOR_KEY }))?.value ?? 0,
      );
      const { high } = db.get(nextSearchRange({ after, limit: SEARCH_RANGE }))!;
      if (high === null) break;
      insertTexts(
        db,
        papers,
        sql`select itemID, title, shortTitle, creators, venue, year from replicaBuildSearch
          where itemID > ${after} and itemID <= ${high} order by itemID`,
      );
      db.run(closeIndexedItems({ after, high }));
      db.run(writeSyncMeta({ key: CURSOR_KEY, value: String(high) }));
      yield true;
    }
    yield* stageActivity(db);
  }
  if (search)
    for (const [at, statement] of KEY_INDEX_DDL.entries()) {
      if (at > 0) yield false;
      db.run(statement);
    }
  if (hasTable(db, "replicaBuildSearch"))
    db.run("drop table replicaBuildSearch");
  db.run(deleteSyncMeta({ key: CURSOR_KEY }));
  if (finish) for (const _ of finish(db)) yield false;
}
