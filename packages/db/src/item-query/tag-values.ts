import { Effect } from "effect";

import { readMaxItemID } from "./candidate-set.ts";
import { readRows } from "./database.ts";
import { tagValues } from "./sql/queries.gen.ts";

const TAG_WINDOW_SIZE = 250;
const TAG_PAGE_SIZE = 1_000;
const AFTER_EACH_TAG = Number.MAX_SAFE_INTEGER;

/** Each tag name and type of the Library once. */
export const readTagValues = Effect.fnUntraced(function* (library: {
  libraryID: number;
}) {
  const maxItemID = yield* readMaxItemID;
  const values = new Map<string, { name: string; type: number }>();
  for (
    let windowStart = 0;
    windowStart < maxItemID;
    windowStart += TAG_WINDOW_SIZE
  ) {
    let after = { itemID: windowStart, tagID: AFTER_EACH_TAG };
    let full = true;
    while (full) {
      const rows = yield* readRows(
        "tag-values",
        tagValues({
          libraryID: library.libraryID,
          afterItemID: after.itemID,
          afterTagID: after.tagID,
          throughItemID: windowStart + TAG_WINDOW_SIZE,
          limit: TAG_PAGE_SIZE,
        }),
      );
      for (const { name, type } of rows)
        values.set(`${type}:${name}`, { name, type });
      full = rows.length === TAG_PAGE_SIZE;
      after = rows.at(-1) ?? after;
    }
  }
  return [...values.values()];
});
