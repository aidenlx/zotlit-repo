import type { TypedSearch } from "#core/query-view/typed-search.ts";
import type { MarkdownSectionInformation } from "obsidian";

import { regex } from "@zotlit/config/regex";

/** Finds a Query Block again after Obsidian builds it again: its text and its line can change, and its element is new. */
export interface BlockSlot {
  /** The element of one pane that holds every block of the note. */
  readonly container: HTMLElement;
  readonly sourcePath: string;
  readonly blocksAbove: number;
}

export interface SearchHolder {
  /** Gives the typed search to `keep` when Obsidian took the block out of the note but did not unload it yet. */
  releaseIfReplaced(): void;
}

const QUERY_FENCE = regex("(`{3,}|~{3,})\\s*zotquery\\b");

export const queryBlocksAbove = ({
  text,
  lineStart,
}: Pick<MarkdownSectionInformation, "text" | "lineStart">): number =>
  text.split("\n", lineStart).filter((line) => QUERY_FENCE.test(line)).length;

/**
 * Owns the typed search of a Query Block while no block shows it. Obsidian
 * builds a block again when its text changes, and Live Preview also takes it
 * away while the cursor is in its source. Live Preview unloads the old block
 * before it builds the new one. Reading view unloads it after.
 */
export class BlockSearches {
  readonly holders = new Set<SearchHolder>();
  readonly #kept = new WeakMap<HTMLElement, Map<string, TypedSearch>>();

  keep(slot: BlockSlot, typed: TypedSearch): void {
    const texts =
      this.#kept.get(slot.container) ?? new Map<string, TypedSearch>();
    texts.set(keyOf(slot), typed);
    this.#kept.set(slot.container, texts);
  }

  take(slot: BlockSlot): TypedSearch | null {
    const texts = this.#kept.get(slot.container);
    const typed = texts?.get(keyOf(slot)) ?? null;
    texts?.delete(keyOf(slot));
    return typed;
  }
}

const keyOf = ({ sourcePath, blocksAbove }: BlockSlot): string =>
  `${blocksAbove} ${sourcePath}`;
