import type { LiteratureNoteNavigation } from "#obsidian/query-view/note-ports.ts";
import { Effect, Option } from "effect";
import type { PaneType } from "obsidian";

import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";

const recoverOpen = recover(
  (cause) =>
    Effect.logWarning("The Search View could not open the paper").pipe(
      Effect.annotateLogs({ cause }),
    ),
  Effect.void,
);

/** Opens the literature note of a paper, or shows a paper with none in the Library View: the open of a device that cannot create a note. */
export const openNoteOrShow = Effect.fnUntraced(function* (
  navigation: Pick<LiteratureNoteNavigation["Service"], "open">,
  indexedKey: string,
  pane: PaneType | boolean,
) {
  const index = yield* NoteIndex;
  yield* index.whenIndexed;
  const [note] = yield* index.getNotesByItemKey(indexedKey);
  yield* Effect.logDebug(
    "A paper opens its note or shows in the Library View",
  ).pipe(
    Effect.annotateLogs({
      branch: note ? "open-note" : "show-in-library",
      indexedKey,
    }),
  );
  if (note) return yield* navigation.open(note, pane);
  yield* (yield* ShowInLibrary).show(indexedKey);
});

/** Opens a paper as Enter does in the Library View: its literature note, or a new one where the device can create one. */
export const openPaper = (
  navigation: Pick<
    LiteratureNoteNavigation["Service"],
    "open" | "openItem" | "create"
  >,
  indexedKey: string,
  pane: PaneType | boolean,
) =>
  (Option.isSome(navigation.create)
    ? navigation.openItem(indexedKey, pane)
    : openNoteOrShow(navigation, indexedKey, pane)
  ).pipe(recoverOpen, withLogCategory("search-view"));
