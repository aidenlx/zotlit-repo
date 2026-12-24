import type { TypedSearch } from "#core/query-view/typed-search.ts";
import type { MarkdownSectionInformation, TFile } from "obsidian";

import { regex } from "@zotlit/config/regex";

export interface NthBlock {
  /** The source of each Query Block in one text: the note, or the part of it that a pane shows. */
  readonly blocks: readonly string[];
  readonly at: number;
}

export interface BlockSlot {
  /** The element of one pane that holds the blocks that it shows. */
  readonly pane: HTMLElement;
  /** Obsidian keeps this object when the note is renamed, and makes another one for a new note at an old path. */
  readonly note: TFile;
  readonly place: NthBlock;
}

export interface SlottedBlock {
  /** Null when the block cannot tell its place, such as after it unloads or in a list with another block. */
  readonly slot: BlockSlot | null;
  /** Takes the unsaved search off the screen. */
  dropSearch?(): void;
}

interface KeptSearch {
  readonly pane: WeakRef<HTMLElement>;
  readonly note: TFile;
  typed: TypedSearch;
  place: NthBlock;
}

const QUERY_BLOCK = regex("(`{3,}|~{3,})\\s*zotquery\\b.*?(\\1|$)", "gs");

export const queryBlocks = (text: string): readonly string[] =>
  Array.from(text.matchAll(QUERY_BLOCK), ([block]) => block);

/** Null when the section holds several blocks, such as a list, because Obsidian gives each of them the lines of the section. */
export function blockPlace({
  text,
  lineStart,
  lineEnd,
}: MarkdownSectionInformation): NthBlock | null {
  const countTo = (line: number) =>
    queryBlocks(text.split("\n", line).join("\n")).length;
  const at = countTo(lineStart);
  return countTo(lineEnd + 1) === at + 1
    ? { blocks: queryBlocks(text), at }
    : null;
}

/** The same source, or a new source at the same place among as many blocks. Null when the block can be gone, or when an equal block can be taken for it. */
export function followBlock(
  { blocks, at }: NthBlock,
  next: readonly string[],
): number | null {
  const source = blocks[at]!;
  const hasEqual = (list: readonly string[]) =>
    list.indexOf(source) !== list.lastIndexOf(source);
  if (hasEqual(blocks) || hasEqual(next)) return null;
  if (next.includes(source)) return next.indexOf(source);
  const edited = next.length === blocks.length && !blocks.includes(next[at]!);
  return edited ? at : null;
}

/** Holds the unsaved search of each Query Block, because Obsidian makes a new block when the text of the block changes. */
export class BlockSearches {
  readonly #kept = new Map<SlottedBlock, KeptSearch>();
  readonly #lost: (typed: TypedSearch) => void;

  /** `lost` gets each search whose block can be gone while its pane is open. */
  constructor(lost: (typed: TypedSearch) => void) {
    this.#lost = lost;
  }

  keep(block: SlottedBlock, typed: TypedSearch | null): void {
    const kept = this.#kept.get(block);
    if (kept && typed) {
      // Live Preview can show the element of a removed block for an equal one, so only the first place is the place of the text.
      kept.typed = typed;
      return;
    }
    this.#kept.delete(block);
    const { slot } = block;
    if (typed && slot)
      this.#kept.set(block, { ...slot, pane: new WeakRef(slot.pane), typed });
  }

  /** Keeps the search but not the block, because a block holds its whole view in memory. */
  release(block: SlottedBlock): void {
    const kept = this.#kept.get(block);
    this.#kept.delete(block);
    if (kept) this.#kept.set({ slot: null }, kept);
  }

  /** With `shown`, only that pane has the text of `blocks`. */
  follow(note: TFile, blocks: readonly string[], shown?: HTMLElement): void {
    for (const [block, kept] of this.#kept) {
      const pane = kept.pane.deref();
      if (kept.note !== note || (shown && pane !== shown)) continue;
      // The pane can show only a part of the note. `take` then follows this block in the text of the pane.
      const inPane = block.slot?.place.blocks;
      if (inPane && inPane.length < blocks.length) continue;
      const at = followBlock(kept.place, blocks);
      if (at !== null) {
        kept.place = { blocks, at };
        continue;
      }
      this.#kept.delete(block);
      block.dropSearch?.();
      if (pane?.isConnected) this.#lost(kept.typed);
    }
  }

  /** Takes the search of the block that Obsidian built again at `slot`. */
  take({ pane, note, place: { blocks, at } }: BlockSlot): TypedSearch | null {
    this.follow(note, blocks, pane);
    for (const [block, kept] of this.#kept) {
      if (kept.note !== note || kept.pane.deref() !== pane) continue;
      if (kept.place.at !== at) continue;
      this.#kept.delete(block);
      return kept.typed;
    }
    return null;
  }
}
