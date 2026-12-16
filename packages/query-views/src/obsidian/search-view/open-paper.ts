import type { LiteratureNoteNavigation } from "#obsidian/query-view/note-ports.ts";
import { Effect } from "effect";
import type { PaneType } from "obsidian";

import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

const recoverOpen = recover(
  (cause) =>
    Effect.logWarning("The Search View could not open the paper").pipe(
      Effect.annotateLogs({ cause }),
    ),
  Effect.void,
);

/** Opens a paper as Enter does in the Library View: its literature note, or a new one. */
export const openPaper = (
  navigation: Pick<LiteratureNoteNavigation["Service"], "openItem">,
  indexedKey: string,
  pane: PaneType | boolean,
) =>
  navigation
    .openItem(indexedKey, pane)
    .pipe(recoverOpen, withLogCategory("search-view"));
