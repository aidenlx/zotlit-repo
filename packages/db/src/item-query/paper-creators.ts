import { Effect } from "effect";

import type { CreatorName } from "./creator-names.ts";
import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { paperCreators } from "./sql/paperCreators.sql";
import { visiblePapers } from "./sql/visiblePapers.sql";

import { jsonList } from "#queries/_shared.ts";

export interface PaperCreator extends CreatorName {
  readonly itemID: number;
}

/** The creators of the items that are not in the trash, those of one item in their order. */
export const readCreators = (
  itemIDs: readonly number[],
): Effect.Effect<PaperCreator[], ItemQueryReaderError, ItemQueryDatabase> =>
  Effect.map(
    readRows("paper-creators", paperCreators({ itemIDs: jsonList(itemIDs) })),
    (rows) =>
      rows.map(({ itemID, firstName, lastName, fieldMode }) => ({
        itemID,
        firstName: firstName ?? "",
        lastName: lastName ?? "",
        fieldMode: fieldMode ?? 0,
      })),
  );

/** A search that runs beside the read of a library takes turns with it, and gets the worker after each chunk. A chunk of 250 papers made that search wait twice as long. */
const PAPERS_IN_CHUNK = 100;

/** The creators of all papers of the Libraries that are not in the trash. `take` gets one paper at a time, in the order dateModified desc, key, then Library as in `libraries`. */
export const readLibraryCreators = Effect.fnUntraced(function* (
  libraries: readonly { libraryID: number }[],
  take: (itemID: number, creators: readonly CreatorName[]) => void,
): Effect.fn.Return<void, ItemQueryReaderError, ItemQueryDatabase> {
  const libraryIDs = jsonList(libraries.map(({ libraryID }) => libraryID));
  const rows = yield* readRows("visible-papers", visiblePapers({ libraryIDs }));
  const papers = rows.map(({ itemID }) => itemID);
  for (let from = 0; from < papers.length; from += PAPERS_IN_CHUNK) {
    const chunk = papers.slice(from, from + PAPERS_IN_CHUNK);
    const creators = yield* readCreators(chunk);
    yield* Effect.sync(() => {
      const byPaper = Map.groupBy(creators, ({ itemID }) => itemID);
      for (const itemID of chunk) take(itemID, byPaper.get(itemID) ?? []);
    });
    yield* Effect.yieldNow;
  }
});
