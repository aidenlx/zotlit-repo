import { copyFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Prototype: a copy of a library whose unitIndexUnits also holds the attachment and the change date of each unit.
// Usage: node stored-rows.mjs <library.sqlite> <copy.sqlite>
import { args, print } from "./script.ts";

const [from, to] = args("<library> <copy>");
copyFileSync(from, to);
const db = new DatabaseSync(to);
const start = performance.now();
db.exec(`begin;
create table stored (unitID integer primary key autoincrement, kind text not null, itemID integer not null, parentItemID integer not null, libraryID integer not null, key text not null, attachmentID integer, modified text not null);
insert into stored select u.unitID, u.kind, u.itemID, u.parentItemID, u.libraryID, u.key, (select n.parentItemID from itemAnnotations n where n.itemID = u.itemID and u.kind = 'annotation'), i.dateModified from unitIndexUnits u join items i using (itemID) order by u.unitID;
drop table unitIndexUnits; alter table stored rename to unitIndexUnits;
create index unitIndexUnitItems on unitIndexUnits (itemID); commit;`);
print(
  "ms",
  Math.round(performance.now() - start),
  "units",
  db.prepare("select count(*) n from unitIndexUnits").get().n,
);
const size = db.prepare(
  "select sum(pgsize) as bytes from dbstat where name = ?",
);
print("unitIndexUnits MB", size.get("unitIndexUnits").bytes / 1e6);
const old = new DatabaseSync(from, { readOnly: true });
print(
  "before MB",
  old
    .prepare(
      "select sum(pgsize) as bytes from dbstat where name = 'unitIndexUnits'",
    )
    .get().bytes / 1e6,
  statSync(from).size,
);
