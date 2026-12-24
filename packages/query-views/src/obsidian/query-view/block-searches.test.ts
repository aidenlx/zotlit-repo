import type { TypedSearch } from "#core/query-view/typed-search.ts";
import { describe, expect, it } from "@effect/vitest";

import type { BlockSlot } from "./block-searches.ts";
import { BlockSearches } from "./block-searches.ts";

import { parseQueryFile } from "#core/query-view/query-file.ts";
import { savedSearch } from "#core/query-view/typed-search.ts";

const container = {} as HTMLElement;
const slotAt = (blocksAbove: number): BlockSlot => ({
  container,
  sourcePath: "note.md",
  blocksAbove,
});
const [view] = parseQueryFile("views:\n  - name: Papers").views;
const typedOf = (search: string): TypedSearch =>
  savedSearch({ ...view!, search }, null);

describe("the unsaved searches of the query blocks of a pane", () => {
  it("stay with a block that moves, and go to the block that takes its place", () => {
    const searches = new BlockSearches();
    const block: { slot: BlockSlot | null } = { slot: slotAt(0) };
    searches.keep(block, typedOf("stress"));
    block.slot = slotAt(1);
    expect(searches.take(slotAt(0))).toBeNull();
    block.slot = null;
    expect(searches.take(slotAt(1))?.text).toBe("stress");
    expect(searches.take(slotAt(1))).toBeNull();
  });

  it("come from the last block at the slot, not from one that a person removed before", () => {
    const searches = new BlockSearches();
    const lower: { slot: BlockSlot | null } = { slot: slotAt(1) };
    const upper: { slot: BlockSlot | null } = { slot: slotAt(0) };
    searches.keep(lower, typedOf("stress"));
    searches.keep(upper, typedOf("coping"));
    upper.slot = null;
    lower.slot = slotAt(0);
    searches.follow(container);
    lower.slot = null;
    expect(searches.take(slotAt(0))?.text).toBe("stress");
  });
});
