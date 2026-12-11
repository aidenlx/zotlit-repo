import { sql } from "drizzle-orm";

import type { ZoteroDatabase } from "@zotlit/db";

const ITEMS = 200;
const SYLLABLES = ["ka", "lo", "mi", "ne", "ru", "sa", "to", "vi", "pe", "da", "re", "on", "an", "is", "ul", "em", "or", "ti", "ga", "bo"];
const FIELDS = { title: 1, abstractNote: 2, date: 6, publicationTitle: 12 } as const;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const vocabularyRandom = random(1);
const VOCABULARY = Array.from({ length: 4000 }, () =>
  Array.from(
    { length: 2 + Math.floor(vocabularyRandom() * 3) },
    () => SYLLABLES[Math.floor(vocabularyRandom() * SYLLABLES.length)],
  ).join(""),
);

/** Inserts one wave of journal articles into a replica, as one Web API page does, and returns the item count. */
export function libraryWave(db: ZoteroDatabase, wave: number): number {
  const next = random(wave + 1);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const words = (min: number, max: number) =>
    Array.from({ length: min + Math.floor(next() * (max - min)) }, () => pick(VOCABULARY)).join(" ");
  for (let at = 0; at < ITEMS; at++) {
    const index = wave * ITEMS + at;
    const itemID = index + 1;
    const date = `${2000 + (index % 25)}-${String(1 + (index % 12)).padStart(2, "0")}-${String(1 + (index % 28)).padStart(2, "0")} 12:${String(index % 60).padStart(2, "0")}:00`;
    db.run(
      sql`insert into items (itemID, itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key, version) values (${itemID}, 22, ${date}, ${date}, ${date}, 1, ${index.toString(36).toUpperCase().padStart(8, "K")}, ${index})`,
    );
    const values = {
      [FIELDS.title]: words(6, 14),
      [FIELDS.abstractNote]: words(60, 180),
      [FIELDS.date]: `${2000 + (index % 25)}-0${1 + (index % 9)}-00 ${2000 + (index % 25)}-0${1 + (index % 9)}`,
      [FIELDS.publicationTitle]: `Journal of ${words(1, 3)}`,
    };
    for (const [slot, [fieldID, value]] of Object.entries(values).entries()) {
      const valueID = index * 4 + slot + 1;
      db.run(sql`insert into itemDataValues (valueID, value) values (${valueID}, ${value})`);
      db.run(sql`insert into itemData (itemID, fieldID, valueID) values (${itemID}, ${Number(fieldID)}, ${valueID})`);
    }
    for (let order = 0; order < 3; order++) {
      const creatorID = index * 3 + order + 1;
      db.run(
        sql`insert into creators (creatorID, firstName, lastName, fieldMode) values (${creatorID}, ${pick(VOCABULARY)}, ${pick(VOCABULARY)}, 0)`,
      );
      db.run(
        sql`insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex) values (${itemID}, ${creatorID}, 1, ${order})`,
      );
    }
    for (let tag = 0; tag < 2; tag++) {
      const tagID = 1 + Math.floor(next() * 500);
      db.run(sql`insert or ignore into tags (tagID, name) values (${tagID}, ${`tag ${VOCABULARY[tagID]}`})`);
      db.run(sql`insert or ignore into itemTags (itemID, tagID, type) values (${itemID}, ${tagID}, 0)`);
    }
  }
  return ITEMS;
}
