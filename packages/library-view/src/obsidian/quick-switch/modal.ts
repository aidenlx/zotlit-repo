import type { Instruction, Modifier } from "obsidian";
import { Keymap } from "obsidian";

import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ItemSearchModal } from "@zotlit/plugin-services/obsidian/item-lookup/search-modal.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";

import type { QuickSwitchDeps } from "./register.ts";
import type { MissingNote } from "./result-actions.ts";
import {
  ACTION_KEYS,
  missingNoteOf,
  PANE_KEY,
  resultActionOf,
  resultEffect,
} from "./result-actions.ts";

import { runItemAction } from "#obsidian/library/item-actions.ts";

const GLYPHS: Record<Modifier, () => string> = {
  Mod: () => (Platform.isMacOS ? "⌘" : "Ctrl"),
  Shift: () => (Platform.isMacOS ? "⇧" : "Shift"),
  Alt: () => (Platform.isMacOS ? "⌥" : "Alt"),
  Ctrl: () => (Platform.isMacOS ? "⌃" : "Ctrl"),
  Meta: () => (Platform.isMacOS ? "⌘" : "Win"),
};

const enterCommand = (modifiers: readonly Modifier[]) =>
  `${modifiers.map((modifier) => GLYPHS[modifier]()).join("")}↵`;

function resultInstructions(missing: MissingNote): Instruction[] {
  return ACTION_KEYS.flatMap(({ modifiers, purpose }) => {
    const action = {
      command: enterCommand(modifiers),
      purpose: purpose(missing),
    };
    if (modifiers.length > 0) return [action];
    return [
      action,
      {
        command: enterCommand([PANE_KEY.modifier]),
        purpose: PANE_KEY.purpose(),
      },
    ];
  });
}

export class QuickSwitchModal extends ItemSearchModal {
  readonly #deps: QuickSwitchDeps;

  constructor(deps: QuickSwitchDeps) {
    super(deps);
    this.#deps = deps;
    this.setPlaceholder(m.modal_literature_search_placeholder());
    this.setInstructions([
      { command: "↑↓", purpose: m.instruction_navigate() },
      ...resultInstructions(missingNoteOf(deps.navigation)),
      { command: "esc", purpose: m.instruction_dismiss() },
    ]);
    for (const { modifiers, opensInPane } of ACTION_KEYS) {
      const chords = opensInPane
        ? [modifiers, [PANE_KEY.modifier, ...modifiers]]
        : [modifiers];
      for (const chord of chords.filter((keys) => keys.length > 0))
        this.scope.register([...chord], "Enter", (evt) => {
          this.selectActiveSuggestion(evt);
          return false;
        });
    }
  }

  override onChooseSuggestion(
    hit: SearchHit,
    evt: MouseEvent | KeyboardEvent,
  ): void {
    runItemAction(
      this.#deps.registry,
      resultEffect(this.#deps, {
        indexedKey: hit.item.indexedKey,
        action: resultActionOf(evt),
        pane: Keymap.isModEvent(evt),
      }),
    );
  }
}
