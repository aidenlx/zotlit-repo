import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The last Zotero that opens a database of this `compatibility` is Zotero 9. */
const COMPATIBILITY = 7;

/** What Zotero 9 reads and the schema of Zotero 11 no longer has (`resource/schema/userdata.sql` at 9.0.3). */
const DROPPED_SINCE = `
  create table if not exists fulltextWords (
    wordID integer primary key,
    word text unique
  );
  create table if not exists fulltextItemWords (
    wordID int,
    itemID int,
    primary key (wordID, itemID),
    foreign key (wordID) references fulltextWords(wordID),
    foreign key (itemID) references items(itemID) on delete cascade
  );
  create index if not exists fulltextItemWords_itemID on fulltextItemWords(itemID);
`;

async function isZotero9(applicationDir: string): Promise<boolean> {
  const app = process.platform === "darwin" ? "Contents/Resources/app" : "app";
  const ini = await readFile(join(applicationDir, app, "application.ini"), {
    encoding: "utf-8",
  });
  return /^Version=9\./mu.test(ini);
}

/** Lets a Zotero 9 open the Fixture database, whose schema is from Zotero 11. */
export async function prepareForZotero9(
  applicationDir: string,
  dataDir: string,
): Promise<void> {
  if (!(await isZotero9(applicationDir))) return;
  using db = new DatabaseSync(join(dataDir, "zotero.sqlite"));
  db.exec("begin");
  db.exec(DROPPED_SINCE);
  const hasColumn = (table: string, column: string) =>
    db
      .prepare("select 1 from pragma_table_info(?) where name = ?")
      .get(table, column) !== undefined;
  if (!hasColumn("savedSearchConditions", "required"))
    db.exec("alter table savedSearchConditions add column required none");
  // Zotero 9 inserts a value without the names of the columns.
  if (hasColumn("itemDataValues", "valueNormalized"))
    db.exec("alter table itemDataValues drop column valueNormalized");
  db.prepare(
    "update version set version = ? where schema = 'compatibility'",
  ).run(COMPATIBILITY);
  db.exec("commit");
}
