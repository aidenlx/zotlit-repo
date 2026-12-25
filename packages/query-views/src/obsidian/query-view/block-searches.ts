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
  source: string;
  /** Null while the block is out of the text of its editor, where an undo or a paste can bring it back. */
  place: NthBlock | null;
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

const hasEqual = (blocks: readonly string[], source: string): boolean =>
  blocks.indexOf(source) !== blocks.lastIndexOf(source);

/** Finds the same source, or a new source at the same place among as many blocks. An equal block can be taken for the block, so it has no sure place. */
export function followBlock(
  { source, place }: Pick<KeptSearch, "source" | "place">,
  next: readonly string[],
): number | "gone" | "equal" {
  if (hasEqual(place?.blocks ?? [], source) || hasEqual(next, source))
    return "equal";
  if (next.includes(source)) return next.indexOf(source);
  if (place?.blocks.length !== next.length) return "gone";
  return place.blocks.includes(next[place.at]!) ? "gone" : place.at;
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
    if (!typed || !slot) return;
    const { pane, note, place } = slot;
    this.#kept.set(block, {
      pane: new WeakRef(pane),
      note,
      typed,
      source: place.blocks[place.at]!,
      place,
    });
  }

  /** Keeps the search but not the block, because a block holds its whole view in memory. */
  release(block: SlottedBlock): void {
    const kept = this.#kept.get(block);
    this.#kept.delete(block);
    if (kept) this.#kept.set({ slot: null }, kept);
  }

  /** `blocks` are those of the note, or of the one `pane`. A block that is gone can come back until the note is `saved`. */
  follow(
    note: TFile,
    blocks: readonly string[],
    { pane, saved = false }: { pane?: HTMLElement; saved?: boolean } = {},
  ): void {
    for (const [block, kept] of this.#kept) {
      if (kept.note !== note || (pane && kept.pane.deref() !== pane)) continue;
      const at = followBlock(kept, blocks);
      // The pane can show only a part of the note. `take` then follows this block in the text of the pane.
      const inPane = block.slot?.place.blocks;
      if (at !== "equal" && inPane && inPane.length < blocks.length) continue;
      if (typeof at === "number") {
        kept.source = blocks[at]!;
        kept.place = { blocks, at };
      } else if (at === "gone" && !saved) kept.place = null;
      else this.#drop(block, kept);
    }
  }

  /** Live Preview gives the element of a block to an equal one below it, also when only the cursor moves into the block. */
  dropMoved(pane: HTMLElement): void {
    for (const [block, kept] of this.#kept) {
      if (kept.pane.deref() !== pane) continue;
      const { slot } = block;
      if (!slot || !hasEqual(slot.place.blocks, kept.source)) continue;
      if (slot.place.at !== kept.place?.at) this.#drop(block, kept);
    }
  }

  /** Takes the search of the block that Obsidian built again at `slot`. */
  take({ pane, note, place: { blocks, at } }: BlockSlot): TypedSearch | null {
    this.follow(note, blocks, { pane });
    for (const [block, kept] of this.#kept) {
      if (kept.note !== note || kept.pane.deref() !== pane) continue;
      if (kept.place?.at !== at) continue;
      this.#kept.delete(block);
      return kept.typed;
    }
    return null;
  }

  #drop(block: SlottedBlock, { pane, typed }: KeptSearch): void {
    this.#kept.delete(block);
    block.dropSearch?.();
    if (pane.deref()?.isConnected) this.#lost(typed);
  }
}
