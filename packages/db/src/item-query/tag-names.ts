import { Effect } from "effect";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { tagPage } from "./sql/tagPage.sql";
import { tagUse } from "./sql/tagUse.sql";

import { jsonList } from "#queries/_shared.ts";

/** The tag names that `matches` keeps and that an item of one of the Libraries has. The names are read in pages of `pageSize` tag IDs. */
export function readUsedTagNames(
  libraries: readonly { libraryID: number }[],
  matches: (name: string) => boolean,
  pageSize: number,
): Effect.Effect<string[], ItemQueryReaderError, ItemQueryDatabase> {
  const libraryIDs = jsonList(libraries.map(({ libraryID }) => libraryID));
  return Effect.gen(function* () {
    const used: string[] = [];
    let afterTagID = Number.MIN_SAFE_INTEGER;
    let full = true;
    while (full) {
      const page = yield* readRows(
        "tag-names",
        tagPage({ afterTagID, limit: pageSize }),
      );
      const kept = yield* Effect.sync(() =>
        page.filter(({ name }) => matches(name)),
      );
      if (kept.length > 0) {
        const tagIDs = jsonList(kept.map(({ tagID }) => tagID));
        const rows = yield* readRows("tag-use", tagUse({ tagIDs, libraryIDs }));
        const inUse = new Set(rows.map(({ tagID }) => tagID));
        for (const { tagID, name } of kept)
          if (inUse.has(tagID)) used.push(name);
      }
      full = page.length === pageSize;
      afterTagID = page.at(-1)?.tagID ?? afterTagID;
    }
    return used;
  });
}
