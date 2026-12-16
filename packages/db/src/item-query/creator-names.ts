import type { CreatorFieldMode } from "#lib/zt-creator.ts";
import { and, asc, eq, gt, lte, max, notExists, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { defineStatement, unindexed } from "./database.ts";

import {
  creators,
  deletedItems,
  itemCreators,
  items,
} from "#drizzle/schema.ts";

/** SQLite fails a LIKE pattern longer than 50,000 bytes; a word longer than this limit is left out of the test, which then keeps more creators. */
const MAX_WORD_LENGTH = 1_000;

export interface CreatorName {
  readonly firstName: string;
  readonly lastName: string;
  readonly fieldMode: CreatorFieldMode;
}

export interface NamedCreators {
  /**
   * The words, in lower case, that the first or the last name of a creator holds when `named` finds the creator and its name has only ASCII characters; null when `named` finds no such creator.
   */
  readonly words: readonly string[] | null;
  readonly named: (creator: CreatorName) => boolean;
}

const maxCreatorIDStatement = defineStatement<Record<string, never>>(
  "max-creator-id",
)((db) => db.select({ creatorID: max(creators.creatorID) }).from(creators));

const creatorWindowStatement = defineStatement<{
  afterCreatorID: number;
  throughCreatorID: number;
  words: string;
}>("creator-names")((db, { placeholder }) =>
  db
    .select({
      creatorID: creators.creatorID,
      firstName: creators.firstName,
      lastName: creators.lastName,
      fieldMode: creators.fieldMode,
    })
    .from(creators)
    .where(
      and(
        gt(creators.creatorID, placeholder("afterCreatorID")),
        lte(creators.creatorID, placeholder("throughCreatorID")),
        sql`(octet_length(${creators.firstName}) <> length(${creators.firstName})
          or octet_length(${creators.lastName}) <> length(${creators.lastName})
          or exists (select 1 from json_each(${placeholder("words")}) as value
            where not exists (select 1 from json_each(value.value) as word
              where not (${creators.firstName} like '%' || word.value || '%'
                or ${creators.lastName} like '%' || word.value || '%'))))`,
      ),
    )
    .orderBy(asc(creators.creatorID)),
);

const creatorUseStatement = defineStatement<{
  creatorIDs: string;
  libraryIDs: string;
}>("creator-use")((db, { placeholder }) =>
  db
    .select({ creatorID: itemCreators.creatorID })
    .from(itemCreators)
    .innerJoin(items, eq(items.itemID, itemCreators.itemID))
    .where(
      and(
        sql`${itemCreators.creatorID} in (select value from json_each(${placeholder("creatorIDs")}))`,
        sql`${unindexed(items.libraryID)} in (select value from json_each(${placeholder("libraryIDs")}))`,
        notExists(
          db
            .select({ itemID: deletedItems.itemID })
            .from(deletedItems)
            .where(eq(deletedItems.itemID, items.itemID)),
        ),
      ),
    )
    .limit(1),
);

const readMaxCreatorID = Effect.map(
  maxCreatorIDStatement.all({}),
  (rows) => rows[0]?.creatorID ?? 0,
);

function readCreatorUse(creatorIDs: readonly number[], libraryIDs: string) {
  return creatorUseStatement.all({
    creatorIDs: JSON.stringify(creatorIDs),
    libraryIDs,
  });
}

/**
 * For each value, whether an item of one of the Libraries that is not in the trash has a creator that `named` finds. The creators are read in windows of `pageSize` creator IDs, and SQL gives `named` only a creator whose name has a character outside ASCII or holds the `words` of a value. A use check reads `itemCreators` once for each value that finds a creator, and stops at the first use.
 */
export function readNamedCreators(
  libraries: readonly { libraryID: number }[],
  values: readonly NamedCreators[],
  pageSize: number,
): Effect.Effect<boolean[], ItemQueryReaderError, ItemQueryDatabase> {
  const words = JSON.stringify(
    values.flatMap(({ words }) =>
      words === null
        ? []
        : [words.filter((word) => word.length <= MAX_WORD_LENGTH)],
    ),
  );
  const libraryIDs = JSON.stringify(
    libraries.map(({ libraryID }) => libraryID),
  );
  return Effect.gen(function* () {
    const found = values.map((): number[] => []);
    const maxCreatorID = yield* readMaxCreatorID;
    for (
      let afterCreatorID = 0;
      afterCreatorID < maxCreatorID;
      afterCreatorID += pageSize
    ) {
      const window = yield* creatorWindowStatement.all({
        afterCreatorID,
        throughCreatorID: afterCreatorID + pageSize,
        words,
      });
      yield* Effect.sync(() => {
        for (const row of window) {
          const creator: CreatorName = {
            firstName: row.firstName ?? "",
            lastName: row.lastName ?? "",
            fieldMode: row.fieldMode ?? 0,
          };
          for (const [index, { named }] of values.entries())
            if (named(creator)) found[index]!.push(row.creatorID);
        }
      });
    }
    const used: boolean[] = [];
    for (const creatorIDs of found)
      used.push(
        creatorIDs.length > 0 &&
          (yield* readCreatorUse(creatorIDs, libraryIDs)).length > 0,
      );
    return used;
  });
}
