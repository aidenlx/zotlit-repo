import { Effect } from "effect";

import { withLogCategory } from "@zotlit/shared/logging";

import { Clipboard } from "#kit/clipboard.ts";
import { Library } from "#kit/library.ts";
import { formatObjectKeys, identityForObject } from "#lib/indexed-key.ts";

type KeyedObject = Pick<Zotero.Item, "key" | "libraryID">;

export const copyObjectKeys = Effect.fnUntraced(
  function* (objects: KeyedObject[]) {
    const library = yield* Library;
    const clipboard = yield* Clipboard;
    const identities = objects
      .map((object) => identityForObject(library, object))
      .filter((identity) => identity !== null);
    if (identities.length === 0) {
      yield* Effect.logError("no selected object carries an Indexed Key").pipe(
        Effect.annotateLogs({ count: objects.length }),
      );
      return;
    }
    yield* clipboard.copy(formatObjectKeys(identities));
  },
  withLogCategory("menus", "copy-key"),
);
