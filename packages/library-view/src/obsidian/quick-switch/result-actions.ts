import type { ItemActionsDeps } from "#obsidian/library/item-actions.ts";
import { Option } from "effect";
import type { Modifier, PaneType } from "obsidian";

import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import { openNoteOrShow } from "@zotlit/query-views/obsidian/search-view/open-paper.ts";

import { openItemPdf } from "#obsidian/library/item-actions.ts";

export type ResultAction = "open-note" | "open-pdf" | "show-in-library";

export type MissingNote = "create" | "show-in-library";

export const missingNoteOf = (
  navigation: Pick<LiteratureNoteNavigation["Service"], "create">,
): MissingNote =>
  Option.isSome(navigation.create) ? "create" : "show-in-library";

export interface ActionKey {
  readonly modifiers: readonly Modifier[];
  readonly action: ResultAction;
  readonly purpose: (missing: MissingNote) => string;
  readonly opensInPane: boolean;
}

export const ACTION_KEYS: readonly ActionKey[] = [
  {
    modifiers: [],
    action: "open-note",
    purpose: (missing) =>
      missing === "create"
        ? m.instruction_open_lit_note()
        : m.instruction_open_note_or_show_in_library(),
    opensInPane: true,
  },
  {
    modifiers: ["Shift"],
    action: "open-pdf",
    purpose: m.instruction_open_pdf,
    opensInPane: true,
  },
  {
    modifiers: ["Alt"],
    action: "show-in-library",
    purpose: m.instruction_show_in_library,
    opensInPane: false,
  },
];

export const PANE_KEY: {
  readonly modifier: Modifier;
  readonly purpose: () => string;
} = { modifier: "Mod", purpose: m.instruction_new_pane };

export function resultActionOf(evt: MouseEvent | KeyboardEvent): ResultAction {
  const key = ACTION_KEYS.find(
    ({ modifiers }) =>
      modifiers.includes("Shift") === evt.shiftKey &&
      modifiers.includes("Alt") === evt.altKey,
  );
  return key?.action ?? "open-note";
}

export type ResultPorts = Pick<
  ItemActionsDeps,
  "app" | "opener" | "registry" | "opens"
> & {
  navigation: Pick<
    LiteratureNoteNavigation["Service"],
    "open" | "openItem" | "create"
  >;
};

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
