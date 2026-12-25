import { Effect } from "effect";

import { readMaxItemID } from "./candidate-set.ts";
import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { ITEM_ID_WINDOW_SIZE, itemIdWindow } from "./scan-page.ts";
import { citationKeyWindow } from "./sql/citationKeyWindow.sql";
import { namedPapers } from "./sql/namedPapers.sql";

import { fieldText, jsonList } from "#queries/_shared.ts";

export interface NamedPaper {
  readonly libraryID: number;
  readonly key: string;
  readonly title: string | null;
  readonly citationKey: string | null;
}

/** The papers of the Libraries, out of the trash, that have one of the item keys or a citation key that `isNamed` keeps. */
export function readNamedPapers(
  libraries: readonly { libraryID: number }[],
  {
    keys,
    isNamed,
  }: {
    readonly keys: readonly string[];
    readonly isNamed: (citationKey: string) => boolean;
  },
): Effect.Effect<NamedPaper[], ItemQueryReaderError, ItemQueryDatabase> {
  const libraryIDs = jsonList(libraries.map(({ libraryID }) => libraryID));
  return Effect.gen(function* () {
    const citationKeys = new Map<number, string>();
    const maxItemID = yield* readMaxItemID;
    for (
      let afterItemID = 0;
      afterItemID < maxItemID;
      afterItemID += ITEM_ID_WINDOW_SIZE
    ) {
      const window = yield* readRows(
        "citation-key-window",
        citationKeyWindow({
          ...itemIdWindow(afterItemID),
          afterItemID,
          libraryIDs,
        }),
      );
      yield* Effect.sync(() => {
        for (const { itemID, citationKey } of window) {
          const text = fieldText(citationKey);
          if (text !== null && isNamed(text)) citationKeys.set(itemID, text);
        }
      });
    }
    const papers = yield* readRows(
      "named-papers",
      namedPapers({
        itemIDs: jsonList([...citationKeys.keys()]),
        keys: jsonList(keys),
        libraryIDs,
      }),
    );
    return papers.map(({ itemID, libraryID, key, title }) => ({
      libraryID,
      key,
      title: fieldText(title),
      citationKey: citationKeys.get(itemID) ?? null,
    }));
  });
}
