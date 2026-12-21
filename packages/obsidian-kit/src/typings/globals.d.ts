// Maintained ZotLit subset; credit: the Obsidian and CodeMirror teams.
// Source/version: Obsidian 1.15.1; see README.md for source locations.

import "obsidian";

declare global {
  /** Obsidian bundles Turndown as a global. */
  const TurndownService: typeof import("turndown");

  /** The factories of a window create detached elements in that window's document. */
  interface Window {
    createEl<K extends keyof HTMLElementTagNameMap>(
      tag: K,
      o?: DomElementInfo | string,
      callback?: (el: HTMLElementTagNameMap[K]) => void,
    ): HTMLElementTagNameMap[K];
    createDiv(
      o?: DomElementInfo | string,
      callback?: (el: HTMLDivElement) => void,
    ): HTMLDivElement;
    createSpan(
      o?: DomElementInfo | string,
      callback?: (el: HTMLSpanElement) => void,
    ): HTMLSpanElement;
    createFragment(callback?: (el: DocumentFragment) => void): DocumentFragment;
  }
}
