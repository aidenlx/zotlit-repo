import { and, asc, eq, gt, notExists, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { defineStatement, unindexed } from "./database.ts";

import { deletedItems, items, itemTags, tags } from "#drizzle/schema.ts";

const tagPageStatement = defineStatement<{
  afterTagID: number;
  limit: number;
}>("tag-names")((db, { placeholder }) =>
  db
    .select({ tagID: tags.tagID, name: tags.name })
    .from(tags)
    .where(gt(tags.tagID, placeholder("afterTagID")))
    .orderBy(asc(tags.tagID))
    .limit(placeholder("limit")),
);

const tagUseStatement = defineStatement<{
  tagID: number;
  libraryIDs: string;
}>("tag-use")((db, { placeholder }) =>
  db
    .select({ itemID: itemTags.itemID })
    .from(itemTags)
    .innerJoin(items, eq(items.itemID, itemTags.itemID))
    .where(
      and(
        eq(itemTags.tagID, placeholder("tagID")),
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

/** The tag names that `matches` keeps and that an item of one of the Libraries has. The names are read in pages of tag IDs; only a kept name reads `itemTags`, by its index on the tag. */
export function readUsedTagNames(
  libraries: readonly { libraryID: number }[],
  matches: (name: string) => boolean,
  pageSize: number,
): Effect.Effect<string[], ItemQueryReaderError, ItemQueryDatabase> {
  const libraryIDs = JSON.stringify(
    libraries.map(({ libraryID }) => libraryID),
  );
  return Effect.gen(function* () {
    const kept: { tagID: number; name: string }[] = [];
    let afterTagID = Number.MIN_SAFE_INTEGER;
    let full = true;
    while (full) {
      const page = yield* tagPageStatement.all({ afterTagID, limit: pageSize });
      kept.push(
        ...(yield* Effect.sync(() => page.filter(({ name }) => matches(name)))),
      );
      full = page.length === pageSize;
      afterTagID = page.at(-1)?.tagID ?? afterTagID;
    }
    const used: string[] = [];
    for (const { tagID, name } of kept)
      if ((yield* tagUseStatement.all({ tagID, libraryIDs })).length > 0)
        used.push(name);
    return used;
  });
}
