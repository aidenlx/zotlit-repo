import { Effect } from "effect";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { tagPage, tagUse } from "./sql/queries.gen.ts";

import { jsonList } from "#queries/_shared.ts";

/** The tag names that `matches` keeps and that an item of one of the Libraries has. The names are read in pages of `pageSize` tag IDs. */
export function readUsedTagNames(
  libraries: readonly { libraryID: number }[],
  matches: (name: string) => boolean,
  pageSize: number,
): Effect.Effect<string[], ItemQueryReaderError, ItemQueryDatabase> {
  const libraryIDs = jsonList(libraries.map(({ libraryID }) => libraryID));
  return Effect.gen(function* () {
    const kept: { tagID: number; name: string }[] = [];
    let afterTagID = Number.MIN_SAFE_INTEGER;
    let full = true;
    while (full) {
      const page = yield* readRows(
        "tag-names",
        tagPage({ afterTagID, limit: pageSize }),
      );
      kept.push(
        ...(yield* Effect.sync(() => page.filter(({ name }) => matches(name)))),
      );
      full = page.length === pageSize;
      afterTagID = page.at(-1)?.tagID ?? afterTagID;
    }
    const used: string[] = [];
    for (const { tagID, name } of kept)
      if (
        (yield* readRows("tag-use", tagUse({ tagID, libraryIDs }))).length > 0
      )
        used.push(name);
    return used;
  });
}
