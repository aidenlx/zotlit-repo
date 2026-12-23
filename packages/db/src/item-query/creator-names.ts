import type { CreatorFieldMode } from "#lib/zt-creator.ts";
import { Effect } from "effect";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { itemIdWindow } from "./scan-page.ts";
import { creatorNames } from "./sql/creatorNames.sql";
import { creatorSweepWindow } from "./sql/creatorSweepWindow.sql";
import { creatorUse } from "./sql/creatorUse.sql";
import { maxCreatorID } from "./sql/maxCreatorID.sql";

import { jsonList } from "#queries/_shared.ts";

/** SQLite fails a LIKE pattern longer than 50,000 bytes. */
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

const readMaxCreatorID = Effect.map(
  readRows("max-creator-id", maxCreatorID()),
  (rows) => rows[0]?.creatorID ?? 0,
);

/**
 * For each value, whether an item of one of the Libraries that is not in the trash has a creator that `named` finds. The creators are read in windows of `pageSize` creator IDs, and SQL gives `named` only a creator whose name has a character outside ASCII or holds the `words` of a value.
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
  const libraryIDs = jsonList(libraries.map(({ libraryID }) => libraryID));
  return Effect.gen(function* () {
    const found = values.map(({ named }) => ({
      named,
      creatorIDs: [] as number[],
    }));
    const lastCreatorID = yield* readMaxCreatorID;
    for (
      let afterCreatorID = 0;
      afterCreatorID < lastCreatorID;
      afterCreatorID += pageSize
    ) {
      const window = yield* readRows(
        "creator-names",
        creatorNames({
          afterCreatorID,
          throughCreatorID: afterCreatorID + pageSize,
          words,
        }),
      );
      yield* Effect.sync(() => {
        for (const row of window) {
          const creator: CreatorName = {
            firstName: row.firstName ?? "",
            lastName: row.lastName ?? "",
            fieldMode: row.fieldMode ?? 0,
          };
          for (const { named, creatorIDs } of found)
            if (named(creator)) creatorIDs.push(row.creatorID);
        }
      });
    }
    const used: boolean[] = [];
    for (const { creatorIDs } of found)
      used.push(
        creatorIDs.length > 0 &&
          // oxlint-disable-next-line zotlit-db/keyed-reads -- one read for each creator condition of the search, and the first item ends it
          (yield* readRows(
            "creator-use",
            creatorUse({ creatorIDs: jsonList(creatorIDs), libraryIDs }),
          )).length > 0,
      );
    return used;
  });
}

/**
 * The items in one window of Item IDs with a creator whose first and last name, with a space between them, fit the LIKE pattern, or whose name has a character outside ASCII and passes `named`.
 */
export function readCreatorSweepWindow({
  named,
  ...page
}: {
  libraryID: number;
  afterItemID: number;
  pattern: string | null;
  named: ((name: string) => boolean) | null;
}): Effect.Effect<number[], ItemQueryReaderError, ItemQueryDatabase> {
  return Effect.map(
    readRows(
      "creator-sweep-window",
      creatorSweepWindow({
        ...page,
        ...itemIdWindow(page.afterItemID),
        folded: named ? 1 : 0,
      }),
    ),
    (rows) => [
      ...new Set(
        rows.flatMap(({ itemID, unsureName }) =>
          unsureName === null || named?.(unsureName) ? [itemID] : [],
        ),
      ),
    ],
  );
}
