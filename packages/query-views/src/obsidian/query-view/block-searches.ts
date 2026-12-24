import type { TypedSearch } from "#core/query-view/typed-search.ts";
import type { MarkdownSectionInformation, TFile } from "obsidian";

import { regex } from "@zotlit/config/regex";

/** Tells a block apart from the others in one text of its note. */
export interface BlockPlace {
  /** The source of each Query Block of the note. */
  readonly blocks: readonly string[];
  readonly at: number;
}

export interface BlockSlot {
  /** The element of one pane that holds every block of the note. */
  readonly pane: HTMLElement;
  /** Obsidian keeps this object when the note is renamed, and makes another one for a new note at an old path. */
  readonly note: TFile;
  readonly place: BlockPlace;
}

export interface SlottedBlock {
  /** Null when the block has no place in the note, such as after Obsidian built it again. */
  readonly slot: BlockSlot | null;
}

interface KeptSearch {
  readonly pane: WeakRef<HTMLElement>;
  readonly note: TFile;
  readonly typed: TypedSearch;
  place: BlockPlace;
}

const QUERY_BLOCK = regex("(`{3,}|~{3,})\\s*zotquery\\b.*?(\\1|$)", "gs");

export const queryBlocks = (text: string): readonly string[] =>
  Array.from(text.matchAll(QUERY_BLOCK), ([block]) => block);

/** Null when the section holds several blocks, such as a list, because Obsidian gives each of them the lines of the section. */
export function blockPlace({
  text,
  lineStart,
  lineEnd,
}: MarkdownSectionInformation): BlockPlace | null {
  const countTo = (line: number) =>
    queryBlocks(text.split("\n", line).join("\n")).length;
  const at = countTo(lineStart);
  return countTo(lineEnd + 1) === at + 1
    ? { blocks: queryBlocks(text), at }
    : null;
}

/** Finds a block in the next text of its note: the same source, or a new source at the same place among as many blocks. Null when another block can be there. */
export function followBlock(
  { blocks, at }: BlockPlace,
  next: readonly string[],
): number | null {
  const source = blocks[at];
  const placesIn = (list: readonly string[]) =>
    [...list.keys()].filter((place) => list[place] === source);
  const before = placesIn(blocks);
  const after = placesIn(next);
  if (after.length >= before.length) return after[before.indexOf(at)] ?? null;
  const edited = next.length === blocks.length && !blocks.includes(next[at]!);
  return edited || next[at] === source ? at : null;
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
    const { slot } = block;
    if (slot === null) return;
    this.#kept.delete(block);
    if (typed)
      this.#kept.set(block, { ...slot, pane: new WeakRef(slot.pane), typed });
  }

  /** Keeps the search but not the block, because a block holds its whole view in memory. */
  release(block: SlottedBlock): void {
    const kept = this.#kept.get(block);
    this.#kept.delete(block);
    if (kept) this.#kept.set({ slot: null }, kept);
  }

  /** Finds each block of the note in its next text. With `shown`, only that pane has the text. */
  follow(note: TFile, blocks: readonly string[], shown?: HTMLElement): void {
    for (const [block, kept] of this.#kept) {
      const pane = kept.pane.deref();
      if (kept.note !== note || (shown && pane !== shown)) continue;
      const live = block.slot?.place;
      kept.place = live ?? kept.place;
      // A pane can show a part of the note. Its own next text tells then.
      if (live && live.blocks.length < blocks.length) continue;
      const at = followBlock(kept.place, blocks);
      if (at !== null) {
        kept.place = { blocks, at };
        continue;
      }
      this.#kept.delete(block);
      if (pane?.isConnected) this.#lost(kept.typed);
    }
  }

  /** Takes the search of the block that was at `slot` before Obsidian built it again. */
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
