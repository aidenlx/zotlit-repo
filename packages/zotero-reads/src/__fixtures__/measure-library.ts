import { copyFileSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { openPristineDatabase } from "@zotlit/db-testing/scenario";

export function writePristineZotero(target: string): void {
  using pristine = openPristineDatabase();
  writeFileSync(target, pristine.serialize());
}

export function buildMeasureLibrary(
  pristine: string,
  target: string,
  items: number,
): number {
  copyFileSync(pristine, target);
  using sqlite = new DatabaseSync(target);
  const series = (count: number) =>
    `with recursive s(i) as (select 1 union all select i + 1 from s where i < ${count})`;
  sqlite.exec(`
    pragma journal_mode = off;
    pragma synchronous = off;
    pragma cache_size = -200000;
    pragma foreign_keys = off;
    create table if not exists fulltextWords (wordID INTEGER PRIMARY KEY, word TEXT UNIQUE);
    create table if not exists fulltextItemWords (wordID INT, itemID INT, PRIMARY KEY (wordID, itemID));
    create index if not exists fulltextItemWords_itemID on fulltextItemWords (itemID);
    begin;
    ${series(50_000)} insert into fulltextWords select i, 'w' || hex(i * 2654435761) from s;
    ${series(items)} insert into items (itemID, itemTypeID, libraryID, key, version, clientVersion, synced)
      select 1000 + i, 22, 1, printf('S%07d', i), i, i, 1 from s;
    ${series(items)} insert into itemDataValues (valueID, value)
      select 100000 + i, 'A study of topic ' || i || ' in the field of ' || hex(i * 40503) || ' with methods and results' from s;
    ${series(items)} insert into itemDataValues (valueID, value)
      select 10000000 + i, 'Abstract ' || i || ' ' || hex(randomblob(300)) from s;
    ${series(500)} insert into itemDataValues (valueID, value)
      select 20000000 + i, 'Journal of Synthetic Results ' || i from s;
    insert into itemData select itemID, 1, 100000 + itemID - 1000 from items where itemID > 1000;
    insert into itemData select itemID, 2, 10000000 + itemID - 1000 from items where itemID > 1000;
    insert into itemData select itemID, 41, 20000000 + (itemID % 500) + 1 from items where itemID > 1000;
    ${series(20_000)} insert into creators (creatorID, firstName, lastName, fieldMode)
      select 1000 + i, 'First' || i, 'Last' || hex(i * 7919), 0 from s;
    with recursive k(j) as (select 0 union all select j + 1 from k where j < 2)
      insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex)
      select itemID, 1001 + ((itemID * 31 + j * 7919) % 20000), 1, j from items, k where itemID > 1000;
    with recursive k(j) as (select 0 union all select j + 1 from k where j < 23)
      insert or ignore into fulltextItemWords
      select ((itemID * 7919 + j * 104729 + j * j * 31) % 50000) + 1, itemID from items, k where itemID > 1000;
    commit;
  `);
  return statSync(target).size;
}
