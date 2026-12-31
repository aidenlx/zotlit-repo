import type { ItemActionsDeps } from "#obsidian/library/item-actions.ts";
import type { Modifier, PaneType } from "obsidian";

import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";

import { openItemPdf } from "#obsidian/library/item-actions.ts";

export type ResultAction = "open-note" | "open-pdf" | "show-in-library";

export interface ActionKey {
  readonly modifiers: readonly Modifier[];
  readonly action: ResultAction;
  readonly purpose: () => string;
  readonly opensInPane: boolean;
}

export const ACTION_KEYS: readonly ActionKey[] = [
  {
    modifiers: [],
    action: "open-note",
    purpose: m.instruction_open_lit_note,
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
  navigation: Pick<LiteratureNoteNavigation["Service"], "openItem">;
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
      return ports.navigation.openItem(indexedKey, pane);
    case "open-pdf":
      return openItemPdf(ports, indexedKey, pane);
    case "show-in-library":
      return ShowInLibrary.use((library) => library.show(indexedKey));
  }
}
