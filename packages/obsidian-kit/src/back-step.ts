import type { App } from "obsidian";
import { PopoverSuggest } from "obsidian";

/** A step of Back on Android. Of the popovers of the public API, only an open suggest is one, so this suggest is open and shows nothing. */
export class BackStep extends PopoverSuggest<never> {
  readonly #onBack: () => void;

  constructor(app: App, onBack: () => void) {
    super(app);
    this.#onBack = onBack;
  }

  override open(): void {
    super.open();
    this.suggestEl.remove();
  }

  override onHistoryBack(): void {
    this.#onBack();
  }

  renderSuggestion(): void {}
  selectSuggestion(): void {}
}
