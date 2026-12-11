import type { ItemActionsDeps } from "#obsidian/library/item-actions.ts";
import type { Scope } from "effect";
import { Cause, Effect, Exit, Option } from "effect";
import type { Modifier, PaneType } from "obsidian";

import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";

import { openItemPdf } from "#obsidian/library/item-actions.ts";

/**
 * What a chosen result does, and the port that does it:
 *
 * | Action | Port |
 * |---|---|
 * | `open-note` | `LiteratureNoteNavigation.openItem`; on Mobile, `ShowInLibrary` for a paper with no note |
 * | `open-pdf` | `TargetOpener`, as a Library View row opens its PDF |
 * | `show-in-library` | `ShowInLibrary` |
 */
export type ResultAction = "open-note" | "open-pdf" | "show-in-library";

/**
 * What `open-note` does for a paper with no Literature Note. The host says
 * which through `LiteratureNoteNavigation.create`: the desktop creates the
 * note; Mobile shows the paper in the Library View, whose row offers Open PDF
 * and the other actions.
 */
export type MissingNote = "create" | "show-in-library";

export const missingNoteOf = (
  navigation: Pick<LiteratureNoteNavigation["Service"], "create">,
): MissingNote =>
  Option.isSome(navigation.create) ? "create" : "show-in-library";

/**
 * A key on a result: Enter with these modifiers. Enter alone is also a tap or
 * a click. `purpose` is the text of the modal's instruction on a host,
 * `null` for a key it does not list.
 */
export interface ResultKey {
  readonly modifiers: readonly Modifier[];
  readonly action: ResultAction;
  readonly purpose: ((missing: MissingNote) => string) | null;
}

/** The keys of a result, in the order of the modal's instructions. */
export const RESULT_KEYS: readonly ResultKey[] = [
  {
    modifiers: [],
    action: "open-note",
    purpose: (missing) =>
      missing === "create"
        ? m.instruction_open_lit_note()
        : m.instruction_open_note_or_show_in_library(),
  },
  { modifiers: ["Mod"], action: "open-note", purpose: m.instruction_new_pane },
  { modifiers: ["Shift"], action: "open-pdf", purpose: m.instruction_open_pdf },
  { modifiers: ["Mod", "Shift"], action: "open-pdf", purpose: null },
  {
    modifiers: ["Alt"],
    action: "show-in-library",
    purpose: m.instruction_show_in_library,
  },
];

/**
 * The action of a chosen result. Shift and Alt pick the action; Mod picks
 * only the pane (`Keymap.isModEvent`).
 */
export function resultActionOf(evt: MouseEvent | KeyboardEvent): ResultAction {
  const key = RESULT_KEYS.find(
    ({ modifiers }) =>
      modifiers.includes("Shift") === evt.shiftKey &&
      modifiers.includes("Alt") === evt.altKey,
  );
  return key?.action ?? "open-note";
}

export type ResultPorts = Pick<
  ItemActionsDeps,
  "app" | "opener" | "registry"
> & {
  navigation: Pick<LiteratureNoteNavigation["Service"], "openItem" | "create">;
};

/** A result the user chose: the paper, the action and the pane. */
export interface ResultChoice {
  readonly indexedKey: string;
  readonly action: ResultAction;
  readonly pane: PaneType | boolean;
}

export function resultEffect(
  ports: ResultPorts,
  { indexedKey, action, pane }: ResultChoice,
) {
  switch (action) {
    case "open-note":
      return missingNoteOf(ports.navigation) === "create"
        ? ports.navigation.openItem(indexedKey, pane)
        : openNoteOrShow(ports.navigation, indexedKey, pane);
    case "open-pdf":
      return openItemPdf(ports, indexedKey, pane);
    case "show-in-library":
      return ShowInLibrary.use((library) => library.show(indexedKey));
  }
}

const openNoteOrShow = Effect.fnUntraced(function* (
  navigation: Pick<LiteratureNoteNavigation["Service"], "openItem">,
  indexedKey: string,
  pane: PaneType | boolean,
) {
  const index = yield* NoteIndex;
  yield* index.whenIndexed;
  const notes = yield* index.getNotesByItemKey(indexedKey);
  if (notes.length > 0) return yield* navigation.openItem(indexedKey, pane);
  yield* (yield* ShowInLibrary).show(indexedKey);
});

/** Runs `effect` in the plugin's view registry and settles when it ends. */
export function runInView<E>(
  registry: ViewRegistryHandle,
  effect: Effect.Effect<void, E, ViewServices | Scope.Scope>,
): Promise<void> {
  const result = Promise.withResolvers<void>();
  const command = viewRuntime.fn((_input: void) =>
    effect.pipe(
      Effect.scoped,
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
            result.reject(Cause.squash(exit.cause));
          else result.resolve();
        }),
      ),
    ),
  );
  const release = registry.mount(command);
  registry.set(command, undefined);
  return result.promise.finally(release);
}
