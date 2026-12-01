import type { Editor, TFile } from "obsidian";
import { Keymap } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ItemSearchModal } from "@zotlit/plugin-services/obsidian/item-lookup/search-modal.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";

import { CitedItemsAnswer, markCited } from "./cited-items.ts";
import {
  commitCitationInsert,
  resolveCitationInsert,
  writeCitation,
} from "./editor-suggest.ts";
import type { CitationSuggestDeps } from "./register.ts";

export class InsertCitationModal extends ItemSearchModal {
  readonly #deps: CitationSuggestDeps;
  readonly #editor: Editor;
  readonly #file: TFile | null;
  readonly #cited = new CitedItemsAnswer();

  constructor(deps: CitationSuggestDeps, editor: Editor, file: TFile | null) {
    super(deps);
    this.#deps = deps;
    this.#editor = editor;
    this.#file = file;
    this.setInstructions([
      { command: "↑↓", purpose: m.instruction_navigate() },
      { command: "↵", purpose: m.instruction_insert_citation() },
      { command: "⇧↵", purpose: m.instruction_insert_alternate_citation() },
      { command: "esc", purpose: m.instruction_dismiss() },
    ]);
    this.scope.register(["Shift"], "Enter", (evt) => {
      this.selectActiveSuggestion(evt);
      return false;
    });
  }

  override onOpen(): void {
    void this.#cited.start(this.#deps, this.#file, (untouched) =>
      this.#citedArrived(untouched),
    );
    super.onOpen();
  }

  override onClose(): void {
    this.#cited.stop();
    super.onClose();
  }

  override async getSuggestions(query: string): Promise<SearchHit[]> {
    const hits = await super.getSuggestions(query, {
      cited: this.#cited.cited,
    });
    return markCited(hits, this.#cited.cited);
  }

  #citedArrived(untouched: boolean): void {
    if (untouched && this.inputEl.value === "") {
      this.inputEl.dispatchEvent(new Event("input"));
      return;
    }
    this.#cited.markShown(this.chooser);
  }

  override onSelectedChange(
    hit: SearchHit,
    evt: MouseEvent | KeyboardEvent | null,
  ) {
    super.onSelectedChange?.(hit, evt);
    this.#cited.selectionChanged(evt);
  }

  override async onChooseSuggestion(
    hit: SearchHit,
    evt: MouseEvent | KeyboardEvent,
    // oxlint-disable-next-line typescript/no-misused-promises -- tests await the returned promise, so the method stays async
  ): Promise<void> {
    const before = this.#editor.getValue();
    const from = this.#editor.getCursor("from");
    const to = this.#editor.getCursor("to");
    const outcome = await resolveCitationInsert(
      this.#deps,
      hit,
      Keymap.isModifier(evt, "Shift") ? "alt" : "main",
    );
    if (!outcome || this.#editor.getValue() !== before) return;
    if (outcome.kind === "notice") {
      new BaseNotice(outcome.message);
      return;
    }
    commitCitationInsert(this.#deps, {
      indexedKey: hit.item.indexedKey,
      text: outcome.text,
      insert: () => writeCitation(this.#editor, outcome.text, { from, to }),
    });
  }
}
