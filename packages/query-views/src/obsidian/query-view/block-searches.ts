import type { TypedSearch } from "#core/query-view/typed-search.ts";
import type { MarkdownSectionInformation } from "obsidian";

import { regex } from "@zotlit/config/regex";

/** Finds a Query Block again after Obsidian builds it again: its text and its line can change, and its element is new. */
export interface BlockSlot {
  /** The element of one pane that holds every block of the note. */
  readonly pane: HTMLElement;
  readonly sourcePath: string;
  /** The number of Query Blocks above this one in the note. */
  readonly above: number;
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
 * before it builds the new one, and Reading view does it after.
 */
export class BlockSearches {
  readonly holders = new Set<SearchHolder>();
  #kept: { readonly slot: BlockSlot; readonly typed: TypedSearch }[] = [];

  keep(slot: BlockSlot, typed: TypedSearch): void {
    this.take(slot);
    this.#kept.push({ slot, typed });
  }

  take(slot: BlockSlot): TypedSearch | null {
    const at = this.#kept.findIndex(
      (kept) =>
        kept.slot.pane === slot.pane &&
        kept.slot.sourcePath === slot.sourcePath &&
        kept.slot.above === slot.above,
    );
    return this.#kept.splice(at, at === -1 ? 0 : 1)[0]?.typed ?? null;
  }

  /** Drops the texts of each note that its pane shows no more. */
  dropUnless(shown: (slot: BlockSlot) => boolean): void {
    this.#kept = this.#kept.filter(({ slot }) => shown(slot));
  }
}
