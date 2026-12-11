import type { Instruction, Modifier } from "obsidian";
import { Keymap, Platform } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { ItemSearchModal } from "@zotlit/plugin-services/obsidian/item-lookup/search-modal.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";

import type { QuickSwitchDeps } from "./register.ts";
import type { MissingNote } from "./result-actions.ts";
import {
  missingNoteOf,
  RESULT_KEYS,
  resultActionOf,
  resultEffect,
  runInView,
} from "./result-actions.ts";

const GLYPHS: Record<Modifier, () => string> = {
  Mod: () => (Platform.isMacOS ? "⌘" : "Ctrl"),
  Shift: () => (Platform.isMacOS ? "⇧" : "Shift"),
  Alt: () => (Platform.isMacOS ? "⌥" : "Alt"),
  Ctrl: () => (Platform.isMacOS ? "⌃" : "Ctrl"),
  Meta: () => (Platform.isMacOS ? "⌘" : "Win"),
};

function resultInstructions(missing: MissingNote): Instruction[] {
  return RESULT_KEYS.flatMap(({ modifiers, purpose }) => {
    if (purpose === null) return [];
    const glyphs = modifiers.map((modifier) => GLYPHS[modifier]()).join("");
    return [{ command: `${glyphs}↵`, purpose: purpose(missing) }];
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
    for (const { modifiers } of RESULT_KEYS) {
      if (modifiers.length === 0) continue;
      this.scope.register([...modifiers], "Enter", (evt) => {
        this.selectActiveSuggestion(evt);
        return false;
      });
    }
  }

  override onChooseSuggestion(
    hit: SearchHit,
    evt: MouseEvent | KeyboardEvent,
    // oxlint-disable-next-line typescript/no-misused-promises -- tests await the returned promise, so the method stays async
  ): Promise<void> {
    return runInView(
      this.#deps.registry,
      resultEffect(this.#deps, {
        indexedKey: hit.item.indexedKey,
        action: resultActionOf(evt),
        pane: Keymap.isModEvent(evt),
      }),
    );
  }
}
