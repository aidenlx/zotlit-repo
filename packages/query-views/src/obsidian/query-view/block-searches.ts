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

export interface SlottedBlock {
  /** Null when the block has no place in the note, such as after Obsidian built it again. */
  readonly slot: BlockSlot | null;
}

interface KeptSearch {
  readonly slot: BlockSlot;
  readonly typed: TypedSearch;
}

const QUERY_FENCE = regex("(`{3,}|~{3,})\\s*zotquery\\b");

export const queryBlocksAbove = ({
  text,
  lineStart,
}: Pick<MarkdownSectionInformation, "text" | "lineStart">): number =>
  text.split("\n", lineStart).filter((line) => QUERY_FENCE.test(line)).length;

const sameSlot = (a: BlockSlot, b: BlockSlot): boolean =>
  a.sourcePath === b.sourcePath && a.blocksAbove === b.blocksAbove;

/** Holds the unsaved search of each Query Block, because Obsidian makes a new block when the text of the block changes. A search goes away with its pane. */
export class BlockSearches {
  readonly #kept = new WeakMap<HTMLElement, Map<SlottedBlock, KeptSearch>>();

  keep(block: SlottedBlock, typed: TypedSearch | null): void {
    const { slot } = block;
    if (slot === null) return;
    const kept =
      this.#kept.get(slot.container) ?? new Map<SlottedBlock, KeptSearch>();
    kept.delete(block);
    if (typed) kept.set(block, { slot, typed });
    this.#kept.set(slot.container, kept);
  }

  /** Reads the slots again, because a new or a removed block moves each block under it. */
  follow(container: HTMLElement): void {
    const searches = [...(this.#kept.get(container) ?? [])];
    for (const [block, { typed }] of searches) this.keep(block, typed);
  }

  /** Takes the search of the last block that was at `slot`. A block that is still in the note keeps its search. */
  take(slot: BlockSlot): TypedSearch | null {
    this.follow(slot.container);
    const kept = this.#kept.get(slot.container);
    let taken: TypedSearch | null = null;
    for (const [block, search] of kept ?? []) {
      if (block.slot !== null || !sameSlot(search.slot, slot)) continue;
      taken = search.typed;
      kept?.delete(block);
    }
    return taken;
  }
}
